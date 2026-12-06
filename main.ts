// Rubik's Cube solver for make.fun's rubiks-cube-solver-01-run-20261206.
// Herbert Kociemba's two-phase algorithm, written from scratch in one file:
// a cubie model, combinatorial coordinates with move tables built at start-up,
// pruning tables from breadth-first search, and a deterministic node-budgeted
// depth-first search (no clock, no randomness, no network, no files outside
// /bot, /input, /output, /tmp). Plain JavaScript in a .ts file (Node 22 runs
// it as it is).
//
// How it works: phase 1 turns the cube until every corner and edge is
// oriented and the four middle-slice edges sit in the slice (the subgroup
// <U, D, R2, F2, L2, B2>). Phase 2 finishes the cube using only moves of that
// subgroup. The search runs in three stages per cube: a quick first pass
// takes the first solution of at most 22 moves; a second pass proves the
// best solution whose phase 1 is at most 12 moves; a third pass spends a
// fixed node budget on deeper phase-1 splits (13 and up) looking for a
// shorter one. A shorter solution scores more: each instance is worth
// 200 + 800 * (par / moves)^2 points, par being the scramble length less two.
//
// Move numbering: move = face * 3 + power, faces U R F D L B in that order,
// power 0 a clockwise quarter turn, 1 a half turn, 2 a counter-clockwise
// quarter turn. A move's name is the face letter plus '', '2' or "'".

import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';

// The six face turns as cubie permutations and orientation changes.
// Corners URF UFL ULB UBR DFR DLF DBL DRB; edges UR UF UL UB DR DF DL DB
// FR FL BL BR. newCubie[to] = oldCubie[from], orientation added mod 3 / mod 2.
const FACE_TURNS = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

function freshCube() {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

// Applies one clockwise quarter turn of `face` to the cube, in place.
function quarterTurn(cube, face) {
  const m = FACE_TURNS[face];
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let to = 0; to < 8; to++) {
    const from = m.cp[to];
    cp[to] = cube.cp[from];
    co[to] = (cube.co[from] + m.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    const from = m.ep[to];
    ep[to] = cube.ep[from];
    eo[to] = (cube.eo[from] + m.eo[to]) % 2;
  }
  cube.cp = cp;
  cube.co = co;
  cube.ep = ep;
  cube.eo = eo;
}

// Applies move number m (face * 3 + power) to the cube, in place.
function applyMove(cube, m) {
  const face = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) quarterTurn(cube, face);
}

function isSolved(cube) {
  for (let i = 0; i < 8; i++) if (cube.cp[i] !== i || cube.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (cube.ep[i] !== i || cube.eo[i] !== 0) return false;
  return true;
}

function moveName(m) {
  return FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
}

// ------------------------------------------------------- facelet -> cubie
// The 54-letter facelet string is Kociemba's order: faces U R F D L B, nine
// facelets each, read row by row as the face is seen from outside. Each
// letter names the face whose centre colour the facelet has.

// Facelet indices (face * 9 + position, 0-based) of each corner, the first
// one on the U/D face; and of each edge, the first one on the U/D face for
// the eight U/D-layer edges and on the F/B face for the four slice edges.
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// Map a sorted colour set to the piece that carries it.
const CORNER_BY_COLORS = new Map();
for (let i = 0; i < 8; i++) CORNER_BY_COLORS.set([...CORNER_COLOR[i]].sort().join(''), i);
const EDGE_BY_COLORS = new Map();
for (let i = 0; i < 12; i++) EDGE_BY_COLORS.set([...EDGE_COLOR[i]].sort().join(''), i);

// Parses a 54-letter facelet string into a cube. Throws on a bad string.
function parseFacelets(s) {
  if (s.length !== 54) throw new Error(`facelet string has ${s.length} letters, not 54`);
  const cube = freshCube();
  for (let i = 0; i < 8; i++) {
    const f = CORNER_FACELET[i];
    const colors = [s[f[0]], s[f[1]], s[f[2]]];
    const piece = CORNER_BY_COLORS.get([...colors].sort().join(''));
    if (piece === undefined) throw new Error(`corner ${i} has no piece for colours ${colors.join('')}`);
    cube.cp[i] = piece;
    // Orientation: where the U/D colour sits (0 on the U/D facelet).
    cube.co[i] = colors[0] === 'U' || colors[0] === 'D' ? 0 : colors[1] === 'U' || colors[1] === 'D' ? 1 : 2;
  }
  for (let i = 0; i < 12; i++) {
    const f = EDGE_FACELET[i];
    const colors = [s[f[0]], s[f[1]]];
    const piece = EDGE_BY_COLORS.get([...colors].sort().join(''));
    if (piece === undefined) throw new Error(`edge ${i} has no piece for colours ${colors.join('')}`);
    cube.ep[i] = piece;
    // Orientation: the piece's first colour (EDGE_COLOR's first letter)
    // sits on the first-listed facelet exactly when oriented.
    cube.eo[i] = colors[0] === EDGE_COLOR[piece][0] ? 0 : 1;
  }
  return cube;
}

// ------------------------------------------------------------ combinatorics

function cnk(n, k) {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let s = 1;
  for (let i = 0; i < k; i++) s = (s * (n - i)) / (i + 1);
  return s;
}

function fact(n) {
  let r = 1;
  for (let i = 2; i <= n; i++) r *= i;
  return r;
}

// Factorial-number-system rank of distinct values 0..n-1 in the given order.
function permRank(vals) {
  const n = vals.length;
  let r = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (vals[j] < vals[i]) c++;
    r += c * fact(n - 1 - i);
  }
  return r;
}

// Inverse of permRank: the ordering of 0..n-1 with the given rank.
function permUnrank(rank, n) {
  const pool = [];
  for (let i = 0; i < n; i++) pool.push(i);
  const out = [];
  for (let i = 0; i < n; i++) {
    const f = fact(n - 1 - i);
    const k = (rank / f) | 0;
    rank -= k * f;
    out.push(pool.splice(k, 1)[0]);
  }
  return out;
}

// -------------------------------------------------------------- coordinates
// twist: corner orientation as seven base-3 digits (the eighth is forced),
//   0..2186. flip: edge orientation as eleven bits, 0..2047.
// slice: where the four slice edges (pieces 8..11) sit and in what order:
//   comb * 24 + perm, 0..11879. comb ranks the four slots so that 0 means the
//   slice slots themselves (8, 9, 10, 11); perm ranks the pieces in slot order.
// corner6: corners 0..5 among the eight corner slots: comb * 720 + perm,
//   0..20159. edge6: edges 0..5 among the eight non-slice slots (only
//   meaningful inside phase 2's subgroup, where they stay there):
//   comb * 720 + perm, 0..20159. edge3a / edge3b: edges 0..2 / 3..5 among all
//   twelve slots: comb * 6 + perm, 0..1319 each.

function twistOf(co) {
  let v = 0;
  for (let i = 0; i <= 6; i++) v = 3 * v + co[i];
  return v;
}

function setTwist(cube, twist) {
  let parity = 0;
  for (let i = 6; i >= 0; i--) {
    const o = twist % 3;
    twist = (twist / 3) | 0;
    cube.co[i] = o;
    parity += o;
  }
  cube.co[7] = (3 - (parity % 3)) % 3;
}

function flipOf(eo) {
  let v = 0;
  for (let i = 0; i <= 10; i++) v = 2 * v + eo[i];
  return v;
}

function setFlip(cube, flip) {
  let parity = 0;
  for (let i = 10; i >= 0; i--) {
    const o = flip % 2;
    flip = (flip / 2) | 0;
    cube.eo[i] = o;
    parity += o;
  }
  cube.eo[11] = (2 - (parity % 2)) % 2;
}

// Binomial rank of the slice-edge slots: scanning from slot 11 down, a slice
// edge found as the x-th one adds C(11 - slot, x + 1). Slots 8,9,10,11 rank 0.
function sliceCombOf(ep) {
  let a = 0;
  let x = 0;
  for (let j = 11; j >= 0; j--) {
    if (ep[j] >= 8) {
      a += cnk(11 - j, x + 1);
      x++;
    }
  }
  return a;
}

function slicePermOf(ep) {
  const vals = [];
  for (let j = 0; j <= 11; j++) if (ep[j] >= 8) vals.push(ep[j] - 8);
  return permRank(vals);
}

function sliceOf(ep) {
  return sliceCombOf(ep) * 24 + slicePermOf(ep);
}

// The four slots holding slice edges for a combination rank, ascending.
function sliceSlots(comb) {
  const slots = [];
  let x = 4;
  let a = comb;
  for (let j = 0; j <= 11; j++) {
    const c = cnk(11 - j, x);
    if (a >= c) {
      slots.push(j);
      a -= c;
      x--;
      if (x === 0) break;
    }
  }
  return slots;
}

function setSlice(cube, slice) {
  const comb = (slice / 24) | 0;
  const perm = slice % 24;
  const slots = sliceSlots(comb);
  const order = permUnrank(perm, 4);
  const placed = new Set(slots);
  for (let k = 0; k < 4; k++) cube.ep[slots[k]] = 8 + order[k];
  let next = 0;
  for (let j = 0; j <= 11; j++) {
    if (!placed.has(j)) cube.ep[j] = next++;
  }
}

// Binomial rank of the slots holding the given pieces (ascending scan), and
// the factorial rank of those pieces in slot order. `pieces` is [lo..hi]
// among `slots` slots; returns comb * fact(n) + perm.
function placedIndex(perm, pieces, slots) {
  const lo = pieces[0];
  const hi = pieces[1];
  const n = hi - lo + 1;
  let a = 0;
  let x = 0;
  const vals = [];
  for (let j = 0; j < slots; j++) {
    const p = perm[j];
    if (p >= lo && p <= hi) {
      a += cnk(j, x + 1);
      vals.push(p - lo);
      x++;
    }
  }
  return a * fact(n) + permRank(vals);
}

// Inverse of placedIndex: place pieces lo..hi by the index, the rest of the
// slots (0..slots-1) take the remaining pieces in ascending order.
function setPlaced(perm, index, pieces, slots) {
  const lo = pieces[0];
  const hi = pieces[1];
  const n = hi - lo + 1;
  const maxB = fact(n);
  let a = (index / maxB) | 0;
  const order = permUnrank(index % maxB, n);
  const chosen = [];
  let x = n;
  for (let j = slots - 1; j >= 0; j--) {
    const c = cnk(j, x);
    if (a >= c) {
      chosen.push(j);
      a -= c;
      x--;
      if (x === 0) break;
    }
  }
  chosen.reverse();
  const used = new Set(chosen);
  for (let k = 0; k < n; k++) perm[chosen[k]] = lo + order[k];
  let next = lo === 0 ? n : 0;
  for (let j = 0; j < slots; j++) {
    if (!used.has(j)) {
      while (next >= lo && next <= hi) next++;
      perm[j] = next++;
    }
  }
  return perm;
}

function corner6Of(cp) {
  return placedIndex(cp, [0, 5], 8);
}

function edge6Of(ep) {
  return placedIndex(ep, [0, 5], 8);
}

function edge3aOf(ep) {
  return placedIndex(ep, [0, 2], 12);
}

function edge3bOf(ep) {
  return placedIndex(ep, [3, 5], 12);
}

// Corner parity: the inversion count of cp, mod 2. A quarter turn flips it,
// a half turn does not.
function cornerParity(cp) {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (cp[j] > cp[i]) s++;
  return s % 2;
}

// ------------------------------------------------------------------ tables

const N_TWIST = 2187;
const N_FLIP = 2048;
const N_SLICE = 11880;
const N_SLICE_COMB = 495;
const N_CORNER6 = 20160;
const N_EDGE6 = 20160;
const N_EDGE3 = 1320;

// Phase 2's moves: U, U2, U', R2, F2, D, D2, D', L2, B2.
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

// Moves allowed after a move of face `last` (6 means none yet): no face twice
// running, and of an opposite pair only the first face may be followed by the
// second (U then D, R then L, F then B), so no sequence is tried twice.
function allowedMoves(last, moves) {
  const out = [];
  for (const m of moves) {
    const face = (m / 3) | 0;
    if (last !== 6 && (face === last || face === last - 3)) continue;
    out.push(m);
  }
  return out;
}
const ALL_MOVES = Array.from({ length: 18 }, (_, m) => m);
const NEXT1 = Array.from({ length: 7 }, (_, last) => allowedMoves(last, ALL_MOVES));
const NEXT2 = Array.from({ length: 7 }, (_, last) => allowedMoves(last, MOVES2));

const T = {};

// A move table: table[i * 18 + m] is the coordinate after move m from
// coordinate i. Built by decoding i into a scratch cube, turning the face,
// and re-encoding; `moves` lists which moves get a real entry (the rest stay
// 0 and must never be used). `decode` writes the coordinate's part of the
// cube; `encode` reads it back. One scratch cube is reused throughout: each
// decode overwrites every slot the encode reads, and the moves only permute
// within what the decode wrote for that coordinate.
function buildMoveTable(size, moves, decode, encode) {
  const table = new Uint16Array(size * 18);
  const cube = freshCube();
  for (let i = 0; i < size; i++) {
    for (const m of moves) {
      decode(cube, i);
      applyMove(cube, m);
      table[i * 18 + m] = encode(cube);
    }
  }
  return table;
}

// Breadth-first pruning table: dist[i] is the fewest `moves` from 0 to i.
// `next(i, m)` gives the neighbour of i under move m. Unreachable states
// keep -1 (none occur for the tables built here).
function bfsPrune(size, moves, next) {
  const dist = new Int8Array(size).fill(-1);
  const queue = new Int32Array(size);
  dist[0] = 0;
  queue[0] = 0;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const i = queue[head++];
    const d = dist[i] + 1;
    for (let k = 0; k < moves.length; k++) {
      const j = next(i, moves[k]);
      if (j >= 0 && j < size && dist[j] === -1) {
        dist[j] = d;
        queue[tail++] = j;
      }
    }
  }
  return dist;
}

// The merge table: edges 0..2 (edge3a) and 3..5 (edge3b), each under 336
// once the cube is in phase 2's subgroup (the pieces sit in the eight
// non-slice slots), merge into the edge6 coordinate, or -1 when the two
// placements overlap. Only the under-336 range is ever looked up.
function buildMerge() {
  const merge = new Int16Array(336 * 336);
  for (let x = 0; x < 336; x++) {
    for (let y = 0; y < 336; y++) {
      const a = freshCube();
      setPlaced(a.ep, x, [0, 2], 12);
      const b = freshCube();
      setPlaced(b.ep, y, [3, 5], 12);
      // Merge the two placements into one edge array. A decoded edge3a
      // holds pieces 0..2 (the rest are fillers >= 3); a decoded edge3b
      // holds pieces 3..5 (the rest are fillers outside 3..5). Slots where
      // neither placed a piece are free and take pieces 6 and 7.
      const ep = new Array(12).fill(-1);
      let ok = true;
      for (let i = 0; i < 8; i++) {
        if (a.ep[i] <= 2) {
          if (b.ep[i] >= 3 && b.ep[i] <= 5) {
            ok = false;
            break;
          }
          ep[i] = a.ep[i];
        } else if (b.ep[i] >= 3 && b.ep[i] <= 5) {
          ep[i] = b.ep[i];
        }
      }
      if (!ok) {
        merge[x * 336 + y] = -1;
        continue;
      }
      let next = 6;
      for (let i = 0; i < 8; i++) if (ep[i] === -1) ep[i] = next++;
      for (let j = 8; j <= 11; j++) ep[j] = j;
      merge[x * 336 + y] = edge6Of(ep);
    }
  }
  return merge;
}

function initTables() {
  if (T.ready) return;
  T.twist = buildMoveTable(N_TWIST, ALL_MOVES, (c, i) => setTwist(c, i), (c) => twistOf(c.co));
  T.flip = buildMoveTable(N_FLIP, ALL_MOVES, (c, i) => setFlip(c, i), (c) => flipOf(c.eo));
  T.slice = buildMoveTable(N_SLICE, ALL_MOVES, (c, i) => setSlice(c, i), (c) => sliceOf(c.ep));
  T.corner6 = buildMoveTable(N_CORNER6, ALL_MOVES, (c, i) => setPlaced(c.cp, i, [0, 5], 8), (c) => corner6Of(c.cp));
  T.edge3a = buildMoveTable(N_EDGE3, ALL_MOVES, (c, i) => setPlaced(c.ep, i, [0, 2], 12), (c) => edge3aOf(c.ep));
  T.edge3b = buildMoveTable(N_EDGE3, ALL_MOVES, (c, i) => setPlaced(c.ep, i, [3, 5], 12), (c) => edge3bOf(c.ep));
  // edge6 is only ever stepped with phase-2 moves (inside the subgroup the
  // six edges stay in the eight non-slice slots); other entries stay 0.
  T.edge6 = buildMoveTable(N_EDGE6, MOVES2, (c, i) => {
    setPlaced(c.ep, i, [0, 5], 8);
    for (let j = 8; j <= 11; j++) c.ep[j] = j;
  }, (c) => edge6Of(c.ep));
  T.merge = buildMerge();
  // Phase 1: how far (twist, slice-comb) and (flip, slice-comb) are from the
  // subgroup, each a lower bound on the moves phase 1 still needs.
  T.sliceTwist = bfsPrune(N_SLICE_COMB * N_TWIST, ALL_MOVES, (i, m) => {
    const slice = i % N_SLICE_COMB;
    const twist = (i / N_SLICE_COMB) | 0;
    return T.twist[twist * 18 + m] * N_SLICE_COMB + ((T.slice[slice * 24 * 18 + m] / 24) | 0);
  });
  // The combined (twist, flip) table: a third, often tighter, lower bound
  // for phase 1. It costs one breadth-first search over 2187 * 2048 states
  // at start-up and pays for itself in the search below.
  T.flipTwist = bfsPrune(N_TWIST * N_FLIP, ALL_MOVES, (i, m) => {
    const flip = i % N_FLIP;
    const twist = (i / N_FLIP) | 0;
    return T.twist[twist * 18 + m] * N_FLIP + T.flip[flip * 18 + m];
  });
  T.sliceFlip = bfsPrune(N_SLICE_COMB * N_FLIP, ALL_MOVES, (i, m) => {
    const slice = i % N_SLICE_COMB;
    const flip = (i / N_SLICE_COMB) | 0;
    return T.flip[flip * 18 + m] * N_SLICE_COMB + ((T.slice[slice * 24 * 18 + m] / 24) | 0);
  });
  // Phase 2: how far (edge6, slice-perm, parity) and (corner6, slice-perm,
  // parity) are from solved. A slice-perm row of the slice table (combination
  // 0, the slice slots) stays in combination 0 under phase-2 moves, so its
  // value is the new permutation outright.
  T.prunEdge = bfsPrune(N_EDGE6 * 24 * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const slicePerm = ((i / 2) | 0) % 24;
    const e = ((i / 2 / 24) | 0);
    const slice2 = T.slice[slicePerm * 18 + m] % 24;
    const parity2 = parity ^ (m % 3 === 1 ? 0 : 1);
    return (T.edge6[e * 18 + m] * 24 + slice2) * 2 + parity2;
  });
  T.prunCorner = bfsPrune(N_CORNER6 * 24 * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const slicePerm = ((i / 2) | 0) % 24;
    const c = ((i / 2 / 24) | 0);
    const slice2 = T.slice[slicePerm * 18 + m] % 24;
    const parity2 = parity ^ (m % 3 === 1 ? 0 : 1);
    return (T.corner6[c * 18 + m] * 24 + slice2) * 2 + parity2;
  });
  T.ready = true;
}

// ------------------------------------------------------------------ search

// Solves `cube` with the two-phase search. `maxLen` caps the solution
// length; `nodes` caps the search nodes (Infinity: no cap); `first` stops at
// the first solution found; `d1min`/`d1max` bound the phase-1 depth the
// search tries. Returns { moves, nodes }; moves is null when no solution
// within maxLen was found in the budget. Deterministic: the search counts
// nodes, never the clock.
function solve(cube, { maxLen = 22, nodes = Infinity, first = false, d1min = 0, d1max = 99 } = {}) {
  initTables();
  const flip0 = flipOf(cube.eo);
  const twist0 = twistOf(cube.co);
  const slice0 = sliceOf(cube.ep);
  const sliceComb0 = (slice0 / 24) | 0;
  const parity0 = cornerParity(cube.cp);
  const corner60 = corner6Of(cube.cp);
  const edge3a0 = edge3aOf(cube.ep);
  const edge3b0 = edge3bOf(cube.ep);

  // Hoist the tables into locals: the search below touches them millions of
  // times a second, and a property lookup per touch would show up.
  const flipT = T.flip;
  const twistT = T.twist;
  const sliceT = T.slice;
  const corner6T = T.corner6;
  const edge6T = T.edge6;
  const edge3aT = T.edge3a;
  const edge3bT = T.edge3b;
  const mergeT = T.merge;
  const flipTwistT = T.flipTwist;
  const sliceFlipT = T.sliceFlip;
  const sliceTwistT = T.sliceTwist;
  const prunEdgeT = T.prunEdge;
  const prunCornerT = T.prunCorner;

  const path = new Int8Array(64);
  let best = null;
  let bestLen = maxLen + 1;
  let spent = 0;
  let stop = false;

  // Phase-1 lower bound: the most of the three pruning tables.
  const d1bound = (flip, twist, sliceComb) => {
    const a = flipTwistT[twist * N_FLIP + flip];
    const b = sliceFlipT[N_SLICE_COMB * flip + sliceComb];
    const c = sliceTwistT[N_SLICE_COMB * twist + sliceComb];
    return a > b ? (a > c ? a : c) : (b > c ? b : c);
  };
  // Phase-2 lower bound: the most of the edge and corner tables.
  const d2bound = (edge6, corner6, slicePerm, parity) => {
    const a = prunEdgeT[(edge6 * 24 + slicePerm) * 2 + parity];
    const b = prunCornerT[(corner6 * 24 + slicePerm) * 2 + parity];
    return a > b ? a : b;
  };

  function phase2(depth, togo, edge6, corner6, sliceIdx, parity, last) {
    if (++spent > nodes) {
      stop = true;
      return false;
    }
    const d = d2bound(edge6, corner6, sliceIdx % 24, parity);
    if (d > togo) return false;
    if (togo === 0) return true;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (phase2(
        depth + 1, togo - 1,
        edge6T[edge6 * 18 + m],
        corner6T[corner6 * 18 + m],
        sliceT[sliceIdx * 18 + m],
        parity ^ (m % 3 === 1 ? 0 : 1),
        (m / 3) | 0,
      )) return true;
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1) {
    let corner6 = corner60;
    let sliceIdx = slice0;
    let parity = parity0;
    let edge3a = edge3a0;
    let edge3b = edge3b0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      corner6 = corner6T[corner6 * 18 + m];
      sliceIdx = sliceT[sliceIdx * 18 + m];
      parity = parity ^ (m % 3 === 1 ? 0 : 1);
      edge3a = edge3aT[edge3a * 18 + m];
      edge3b = edge3bT[edge3b * 18 + m];
    }
    if (edge3a >= 336 || edge3b >= 336) return;
    const edge6 = mergeT[edge3a * 336 + edge3b];
    if (edge6 < 0) return;
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = d2bound(edge6, corner6, sliceIdx % 24, parity);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, edge6, corner6, sliceIdx, parity, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        if (first) stop = true;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(depth, togo, flip, twist, sliceComb, last) {
    if (++spent > nodes) {
      stop = true;
      return;
    }
    if (togo === 0) {
      // In the subgroup, and the last phase-1 move is not itself a phase-2
      // move (that sequence is found with a shorter phase 1 instead).
      if (d1bound(flip, twist, sliceComb) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) {
        startPhase2(depth);
      }
      return;
    }
    if (d1bound(flip, twist, sliceComb) > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(
        depth + 1, togo - 1,
        flipT[flip * 18 + m],
        twistT[twist * 18 + m],
        (sliceT[sliceComb * 24 * 18 + m] / 24) | 0,
        (m / 3) | 0,
      );
      if (stop) return;
    }
  }

  for (let d1 = d1min; d1 < bestLen && d1 <= d1max && !stop; d1++) {
    phase1(0, d1, flip0, twist0, sliceComb0, 6);
  }
  return { moves: best, nodes: Math.min(spent, nodes) };
}

// --------------------------------------------------------------------- main

// Node budgets per cube. The first pass takes the quickest solution of at
// most 22 moves; the second proves the best solution with phase 1 at most
// 12 moves; the third spends this many nodes on deeper phase-1 splits.
// Budgets are counted in nodes, never in seconds, so two runs answer alike.
const FIRST_NODES = 50000000;
const STAGE2_NODES = 25000000;
const STAGE3_NODES = 25000000;

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const isMain = process.argv[1] !== undefined && process.argv[1].endsWith('main.ts');
if (isMain) {
  initTables();
  for (const id of readdirSync(INPUT_DIR).sort()) {
    let st;
    try {
      st = statSync(join(INPUT_DIR, id));
    } catch {
      continue;
    }
    if (!st.isDirectory()) continue;
    const facelets = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
    const cube = parseFacelets(facelets);
    let solution = solve(cube, { maxLen: 22, first: true, nodes: FIRST_NODES }).moves;
    if (!solution) solution = solve(cube, { maxLen: 26, first: true, nodes: FIRST_NODES }).moves;
    if (solution) {
      const shorter = solve(cube, { maxLen: solution.length - 1, first: false, nodes: STAGE2_NODES, d1max: 12 }).moves;
      if (shorter) solution = shorter;
      const deeper = solve(cube, { maxLen: solution.length - 1, first: false, nodes: STAGE3_NODES, d1min: 13 }).moves;
      if (deeper) solution = deeper;
    }
    mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
    writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), (solution || []).map(moveName).join(' ') + '\n');
  }
}
