# Rubik's Cube solver — make.fun rubiks-cube-solver-01-run-20261206

A Kociemba-style two-phase solver in a single `main.ts` (Node 22, no
dependencies). It reads `/input/<id>/cube.txt` and writes
`/output/<id>/solution.txt` for every instance in one run.

Method: phase 1 drives the cube into the subgroup G1 (oriented corners and
edges, slice edges in the slice) by enumerating phase-1 depths shallow
first; each G1 state reached is completed by an optimal phase-2 search.
The search runs on the cube and its inverse under each of the three
choices of up/down axis, and the shortest solution wins. Pruning tables
(twist/slice, flip/slice, twist/flip, corner/slice, edge/slice) are built
at startup by breadth-first search. All work is counted in nodes, never
in wall time, so repeated executions write byte-identical outputs.

Local practice-set result: score 702,992 (lengths 19, 20, 20, 20, 19, 20,
20, 18, 19, 16; house baseline on the same set: 585,405), in about 20 s
for the whole set.
