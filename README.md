# Rubik's Cube Solver

A Rubik's Cube solver written from scratch in a single TypeScript file
(`main.ts`, no dependencies, Node 22 runs it as is). It implements Herbert
Kociemba's two-phase algorithm: a cubie model, combinatorial coordinates with
move tables built at start-up, pruning tables from breadth-first search, and
a deterministic node-budgeted depth-first search (no clock, no randomness,
no network).

How it solves: phase 1 turns the cube until every corner and edge is
oriented and the four middle-slice edges sit in the slice (the subgroup
<U, D, R2, F2, L2, B2>). Phase 2 finishes the cube using only moves of that
subgroup. The search runs in three stages per cube: a quick first pass takes
the first solution of at most 22 moves; a second pass proves the best
solution whose phase 1 is at most 12 moves; a third pass spends a fixed node
budget (25,000,000 nodes per cube) on deeper phase-1 splits (13 and up)
looking for a shorter one. Every cube is always answered, and the output is
identical on every run, because every budget is counted in nodes, never in
seconds.

Run it on a set of instances (each `cube.txt` holds a 54-letter facelet
string, Kociemba's order):

```
MAKEFUN_INPUT_DIR=<input> MAKEFUN_OUTPUT_DIR=<output> node main.ts
```

It writes `<output>/<id>/solution.txt` for every instance: moves separated
by spaces (`U`, `U2`, `U'` each count one move).

Built for make.fun's "Build the best Rubik's Cube solver, 6 December 2026"
bounty. Practice-set score: 672,250 of 1,000,000 (the house two-phase
baseline scores 585,405 on the same set); a fresh set of ten random
16–18-move scrambles scores 700,519. The whole set solves in about
25 seconds on one CPU, well inside the 60-second wall.
