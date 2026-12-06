// Two-phase Rubik's Cube solver (Kociemba-style) for rubiks-cube-solver-01.
//
// Reads /input/<id>/cube.txt (54 facelets, Kociemba order, faces U R F D L B)
// and writes /output/<id>/solution.txt with a space-separated move string in
// the half-turn metric. One run answers the whole set.
//
// Method: phase 1 drives the cube into the subgroup G1 (corners and edges
// oriented, slice edges in the slice) by enumerating phase-1 depths shallow
// first; every G1 state reached is completed by an optimal phase-2 search
// (U/D turns plus half turns of the side faces). The search is repeated on
// the cube and its inverse under each of the three choices of up/down axis,
// and the shortest solution found wins. All work is counted in nodes, never
// in wall time, so the two grading executions agree byte for byte.
//
// Pruning tables are built at startup by breadth-first search over
// coordinates: twist/slice, flip/slice and twist/flip for phase 1, and
// corner-permutation/slice-permutation plus edge-permutation/slice-permutation
// for phase 2. A phase-2 attempt only tries depths up to one past the
// coordinate lower bound: a leaf whose shortest completion is further out is
// left for another leaf, which keeps the search from sinking its budget into
// long completions.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Cubie model. Corners URF UFL ULB UBR DFR DLF DBL DRB, edges UR UF UL UB DR
// DF DL DB FR FL BL BR, as the competition's cube definition fixes them.
// ---------------------------------------------------------------------------
const FACES = 'URFDLB';
const f = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [f('U', 9), f('R', 1), f('F', 3)], [f('U', 7), f('F', 1), f('L', 3)],
  [f('U', 1), f('L', 1), f('B', 3)], [f('U', 3), f('B', 1), f('R', 3)],
  [f('D', 3), f('F', 9), f('R', 7)], [f('D', 1), f('L', 9), f('F', 7)],
  [f('D', 7), f('B', 9), f('L', 7)], [f('D', 9), f('R', 9), f('B', 7)],
];
const EDGE_FACELET = [
  [f('U', 6), f('R', 2)], [f('U', 8), f('F', 2)], [f('U', 4), f('L', 2)], [f('U', 2), f('B', 2)],
  [f('D', 6), f('R', 8)], [f('D', 2), f('F', 8)], [f('D', 4), f('L', 8)], [f('D', 8), f('B', 8)],
  [f('F', 6), f('R', 4)], [f('F', 4), f('L', 6)], [f('B', 6), f('L', 4)], [f('B', 4), f('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// The six clockwise quarter turns as cubie permutations and orientation deltas.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// out = a followed by b: the cubie at position i comes from b's table lookup.
function mulC(a, b) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = a.cp[b.cp[i]]; co[i] = (a.co[b.cp[i]] + b.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = a.ep[b.ep[i]]; eo[i] = (a.eo[b.ep[i]] + b.eo[i]) & 1; }
  return { cp, co, ep, eo };
}
const ID_CUBE = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };

// The 18 moves: for each face, quarter, half, counter-quarter.
const MOVES = [];
for (let face = 0; face < 6; face++) {
  const q = BASIC[face];
  MOVES.push(q, mulC(q, q), mulC(mulC(q, q), q));
}
const MOVE_NAME = [];
for (let face = 0; face < 6; face++) MOVE_NAME.push(FACES[face], FACES[face] + '2', FACES[face] + "'");

function fromFacelets(s) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    const cols = CORNER_FACELET[i].map((ix) => s[ix]);
    let j = 0;
    while (cols[j] !== 'U' && cols[j] !== 'D') j++;
    cp[i] = CORNER_COLOR.indexOf(cols[j] + cols[(j + 1) % 3] + cols[(j + 2) % 3]);
    co[i] = j;
  }
  for (let i = 0; i < 12; i++) {
    const cols = EDGE_FACELET[i].map((ix) => s[ix]);
    for (let j = 0; j < 2; j++) {
      const k = EDGE_COLOR.indexOf(cols[j] + cols[(j + 1) % 2]);
      if (k >= 0) { ep[i] = k; eo[i] = j; break; }
    }
  }
  return { cp, co, ep, eo };
}
function invertCube(c) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[c.cp[i]] = i; co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[c.ep[i]] = i; eo[c.ep[i]] = c.eo[i]; }
  return { cp, co, ep, eo };
}

// ---------------------------------------------------------------------------
// Coordinates: corner twist (2187), edge flip (2048), slice-edge choice
// (495), corner permutation (40320), UD-edge permutation (40320) and slice
// permutation (24). Move tables and BFS distance tables over pairs of them.
// ---------------------------------------------------------------------------
const Cnk = [];
for (let n = 0; n <= 12; n++) {
  Cnk.push(new Array(13).fill(0));
  for (let k = 0; k <= n; k++) Cnk[n][k] = (k === 0 || k === n) ? 1 : Cnk[n - 1][k - 1] + Cnk[n - 1][k];
}
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const twistCoord = (co) => { let s = 0; for (let i = 0; i < 7; i++) s = s * 3 + co[i]; return s; };
const flipCoord = (eo) => { let s = 0; for (let i = 0; i < 11; i++) s = s * 2 + eo[i]; return s; };
const sliceCoord = (ep) => { let s = 0, n = 0; for (let p = 0; p < 12; p++) if (ep[p] >= 8) { n++; s += Cnk[p][n]; } return s; };
function permCoord(p, n) {
  let s = 0;
  for (let i = 0; i < n - 1; i++) { let c = 0; for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++; s = s * (n - i) + c; }
  return s;
}
function setPerm(out, s, n, base) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i + base);
  for (let i = 0; i < n; i++) { const f = FACT[n - 1 - i]; const ix = (s / f) | 0; s -= ix * f; out[i] = avail[ix]; avail.splice(ix, 1); }
}
function setTwist(co, s) {
  let sum = 0;
  for (let i = 6; i >= 0; i--) { co[i] = s % 3; sum += co[i]; s = (s / 3) | 0; }
  co[7] = (3 - (sum % 3)) % 3;
}
function setFlip(eo, s) {
  let sum = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = s & 1; sum += eo[i]; s >>= 1; }
  eo[11] = (2 - (sum & 1)) & 1;
}
function setSlice(ep, s) {
  let rem = s, n = 4;
  const chosen = new Array(12).fill(false);
  for (let p = 11; p >= 0 && n > 0; p--) {
    if (rem >= Cnk[p][n]) { rem -= Cnk[p][n]; chosen[p] = true; n--; }
  }
  let e = 8, o = 0;
  for (let p = 0; p < 12; p++) ep[p] = chosen[p] ? e++ : o++;
}

// Move tables, built by direct coordinate manipulation (no cubie products).
function buildMoveTables() {
  const twistMove = new Int32Array(2187 * 18);
  { const co = new Array(8), oc = new Array(8); for (let s = 0; s < 2187; s++) { setTwist(co, s); for (let m = 0; m < 18; m++) { const mv = MOVES[m]; for (let i = 0; i < 8; i++) oc[i] = (co[mv.cp[i]] + mv.co[i]) % 3; twistMove[s * 18 + m] = twistCoord(oc); } } }
  const flipMove = new Int32Array(2048 * 18);
  { const eo = new Array(12), oe = new Array(12); for (let s = 0; s < 2048; s++) { setFlip(eo, s); for (let m = 0; m < 18; m++) { const mv = MOVES[m]; for (let i = 0; i < 12; i++) oe[i] = (eo[mv.ep[i]] + mv.eo[i]) & 1; flipMove[s * 18 + m] = flipCoord(oe); } } }
  const sliceMove = new Int32Array(495 * 18);
  { const ep = new Array(12), oe = new Array(12); for (let s = 0; s < 495; s++) { setSlice(ep, s); for (let m = 0; m < 18; m++) { const mv = MOVES[m]; for (let i = 0; i < 12; i++) oe[i] = ep[mv.ep[i]]; sliceMove[s * 18 + m] = sliceCoord(oe); } } }
  const cornMove = new Int32Array(40320 * 18);
  { const cp = new Array(8), oc = new Array(8); for (let s = 0; s < 40320; s++) { setPerm(cp, s, 8, 0); for (let m = 0; m < 18; m++) { const mv = MOVES[m]; for (let i = 0; i < 8; i++) oc[i] = cp[mv.cp[i]]; cornMove[s * 18 + m] = permCoord(oc, 8); } } }
  // Edge permutation of the eight UD edges. Only phase-2 moves keep the UD
  // edges in place, so only those entries are meaningful (and only those are
  // ever read); the same holds for the slice permutation below.
  const edgeMove = new Int32Array(40320 * 18);
  { const ep = new Array(12), oe = new Array(12); for (let s = 0; s < 40320; s++) { setPerm(ep, s, 8, 0); ep[8] = 8; ep[9] = 9; ep[10] = 10; ep[11] = 11; for (let m = 0; m < 18; m++) { const mv = MOVES[m]; for (let i = 0; i < 12; i++) oe[i] = ep[mv.ep[i]]; edgeMove[s * 18 + m] = permCoord(oe, 8); } } }
  const slicePermMove = new Int32Array(24 * 18);
  { const ep = new Array(12), oe = new Array(12), sub = new Array(4); for (let s = 0; s < 24; s++) { for (let i = 0; i < 8; i++) ep[i] = i; setPerm(sub, s, 4, 8); for (let i = 0; i < 4; i++) ep[8 + i] = sub[i]; for (let m = 0; m < 18; m++) { const mv = MOVES[m]; for (let i = 0; i < 12; i++) oe[i] = ep[mv.ep[i]]; slicePermMove[s * 18 + m] = permCoord([oe[8] - 8, oe[9] - 8, oe[10] - 8, oe[11] - 8], 4); } } }
  return { twistMove, flipMove, sliceMove, cornMove, edgeMove, slicePermMove };
}

// Breadth-first distances over a coordinate pair, from the goal.
function bfsTable(sizeA, sizeB, moveA, moveB, moves, goalA, goalB) {
  const size = sizeA * sizeB;
  const dist = new Uint8Array(size).fill(255);
  const q = new Int32Array(size);
  let qh = 0, qt = 0;
  dist[goalA * sizeB + goalB] = 0;
  q[qt++] = goalA * sizeB + goalB;
  while (qh < qt) {
    const cur = q[qh++];
    const a = (cur / sizeB) | 0, b = cur - a * sizeB, d = dist[cur] + 1;
    for (let k = 0; k < moves.length; k++) {
      const m = moves[k];
      const nix = moveA[a * 18 + m] * sizeB + moveB[b * 18 + m];
      if (dist[nix] === 255) { dist[nix] = d; q[qt++] = nix; }
    }
  }
  return dist;
}

const ALL_MOVES = Array.from({ length: 18 }, (_, i) => i);
// Phase-2 moves: any turn of U/D, half turns of R/F/L/B.
const PHASE2_MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];
const IN_PHASE2 = new Set(PHASE2_MOVES);
const OPP = [3, 4, 5, 0, 1, 2]; // opposite face of U R F D L B

const T = buildMoveTables();
const GOAL_SLICE = sliceCoord(ID_CUBE.ep);
const pruneTwistSlice = bfsTable(2187, 495, T.twistMove, T.sliceMove, ALL_MOVES, 0, GOAL_SLICE);
const pruneFlipSlice = bfsTable(2048, 495, T.flipMove, T.sliceMove, ALL_MOVES, 0, GOAL_SLICE);
const pruneTwistFlip = bfsTable(2187, 2048, T.twistMove, T.flipMove, ALL_MOVES, 0, 0);
const pruneCornSlice = bfsTable(40320, 24, T.cornMove, T.slicePermMove, PHASE2_MOVES, 0, 0);
const pruneEdgeSlice = bfsTable(40320, 24, T.edgeMove, T.slicePermMove, PHASE2_MOVES, 0, 0);

// ---------------------------------------------------------------------------
// Search. Everything is counted in nodes, never in time.
// ---------------------------------------------------------------------------
const VIEW_BUDGET = 5500000; // nodes per view (3 axes x cube/inverse = 6 views)
const PHASE1_MAX = 12; // deepest phase-1 depth enumerated
const STOP_AT = 16; // a solution this short ends the search for the cube
const PHASE2_SLACK = 1; // try phase-2 completions up to this far past the bound

let nodes1 = 0, nodes2 = 0, nodeBudget = 0, aborted = false;
let best = null, bestLen = 23;
let viewCube = null;
const path1 = new Array(40).fill(0);
const path2 = new Array(40).fill(0);
let p2len = 0;

function replay(path, depth) {
  let a = { cp: viewCube.cp.slice(), co: viewCube.co.slice(), ep: viewCube.ep.slice(), eo: viewCube.eo.slice() };
  for (let i = 0; i < depth; i++) a = mulC(a, MOVES[path[i]]);
  return a;
}

// IDA* over phase-2 coordinates; on success path2[0..p2len) holds the moves.
function dfs2(cp, ep, sp, depth, limit, lastFace) {
  if (aborted) return false;
  nodes2++;
  if (nodes1 + nodes2 > nodeBudget) { aborted = true; return false; }
  const h = Math.max(pruneCornSlice[cp * 24 + sp], pruneEdgeSlice[ep * 24 + sp]);
  if (depth + h > limit) return false;
  if (h === 0) { p2len = depth; return true; }
  for (let k = 0; k < PHASE2_MOVES.length; k++) {
    const m = PHASE2_MOVES[k], face = (m / 3) | 0;
    if (face === lastFace) continue;
    if (lastFace >= 0 && OPP[face] === lastFace && face < lastFace) continue;
    path2[depth] = m;
    if (dfs2(T.cornMove[cp * 18 + m], T.edgeMove[ep * 18 + m], T.slicePermMove[sp * 18 + m], depth + 1, limit, face)) return true;
    if (aborted) return false;
  }
  return false;
}

// Phase-1 enumeration at one exact depth: paths of length `d1` that end in
// G1 get their shortest phase-2 completion (up to one past the coordinate
// bound) if it beats the best solution so far. Depths run shallow first.
function dfs1(tw, fl, sl, depth, d1, lastFace) {
  if (aborted) return;
  nodes1++;
  if (nodes1 + nodes2 > nodeBudget) { aborted = true; return; }
  const h1 = Math.max(pruneTwistSlice[tw * 495 + sl], pruneFlipSlice[fl * 495 + sl], pruneTwistFlip[tw * 2048 + fl]);
  if (h1 > d1 - depth) return;
  if (depth === d1) {
    if (h1 !== 0) return;
    if (depth > 0 && IN_PHASE2.has(path1[depth - 1])) return; // that move belongs to phase 2
    // Phase-2 coordinates only exist inside G1: replay the path to get them.
    const st = replay(path1, depth);
    const cp = permCoord(st.cp, 8), ep = permCoord(st.ep.slice(0, 8), 8);
    const sp = permCoord([st.ep[8] - 8, st.ep[9] - 8, st.ep[10] - 8, st.ep[11] - 8], 4);
    const h2 = Math.max(pruneCornSlice[cp * 24 + sp], pruneEdgeSlice[ep * 24 + sp]);
    const R = Math.min(bestLen - 1, 22, depth + h2 + PHASE2_SLACK) - depth;
    if (h2 <= R && depth + h2 < bestLen) {
      for (let d2 = h2; d2 <= R; d2++) {
        if (dfs2(cp, ep, sp, 0, d2, lastFace)) {
          const sol = path1.slice(0, depth).concat(path2.slice(0, p2len));
          if (sol.length < bestLen) { best = sol; bestLen = sol.length; }
          break;
        }
        if (aborted) return;
      }
    }
    return;
  }
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === lastFace) continue;
    if (lastFace >= 0 && OPP[face] === lastFace && face < lastFace) continue;
    path1[depth] = m;
    dfs1(T.twistMove[tw * 18 + m], T.flipMove[fl * 18 + m], T.sliceMove[sl * 18 + m], depth + 1, d1, face);
    if (aborted) return;
  }
}

function solveView(cube) {
  nodes1 = 0; nodes2 = 0; nodeBudget = VIEW_BUDGET; aborted = false;
  best = null; bestLen = 23;
  viewCube = cube;
  const tw = twistCoord(cube.co), fl = flipCoord(cube.eo), sl = sliceCoord(cube.ep);
  const h1root = Math.max(pruneTwistSlice[tw * 495 + sl], pruneFlipSlice[fl * 495 + sl], pruneTwistFlip[tw * 2048 + fl]);
  for (let d1 = h1root; d1 <= PHASE1_MAX && d1 < bestLen && !aborted; d1++) {
    dfs1(tw, fl, sl, 0, d1, -1);
  }
  return best;
}

// ---------------------------------------------------------------------------
// Whole-cube rotations, used to solve the same cube with a different axis as
// the two-phase solver's up/down axis. Facelets get 3D coordinates (position
// and outward normal) from the net; a rotation is a signed permutation matrix
// applied to both. A move made in the rotated frame maps back through the
// inverse rotation of its face normal, its turn amount unchanged.
// ---------------------------------------------------------------------------
const FACE_NORMAL = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
const FACE_POS = [
  (r, c) => [c - 1, 1, r - 1], (r, c) => [1, 1 - r, 1 - c], (r, c) => [c - 1, 1 - r, 1],
  (r, c) => [c - 1, -1, 1 - r], (r, c) => [-1, 1 - r, c - 1], (r, c) => [1 - c, 1 - r, -1],
];
const GEO = [];
for (let fi = 0; fi < 6; fi++) for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) GEO.push({ p: FACE_POS[fi](r, c), n: FACE_NORMAL[fi] });
const GEO_KEY = new Map();
GEO.forEach((g, i) => GEO_KEY.set(g.p.join(',') + '|' + g.n.join(','), i));
const applyMat = (M, v) => [
  M[0][0] * v[0] + M[0][1] * v[1] + M[0][2] * v[2],
  M[1][0] * v[0] + M[1][1] * v[1] + M[1][2] * v[2],
  M[2][0] * v[0] + M[2][1] * v[1] + M[2][2] * v[2],
];
const ROTATIONS = [
  [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
  [[1, 0, 0], [0, 0, 1], [0, -1, 0]], // old F becomes up
  [[0, -1, 0], [1, 0, 0], [0, 0, 1]], // old R becomes up
];
function rotateFacelets(s, M) {
  const out = new Array(54).fill('');
  for (let i = 0; i < 54; i++) {
    const p = applyMat(M, GEO[i].p), n = applyMat(M, GEO[i].n);
    out[GEO_KEY.get(p.join(',') + '|' + n.join(','))] = s[i];
  }
  return out.join('');
}
// moveMap[m] = the move in the original frame equal to move m in the rotated one.
function moveMapFor(M) {
  const map = [];
  for (let face = 0; face < 6; face++) {
    const n = FACE_NORMAL[face];
    const orig = [
      M[0][0] * n[0] + M[1][0] * n[1] + M[2][0] * n[2],
      M[0][1] * n[0] + M[1][1] * n[1] + M[2][1] * n[2],
      M[0][2] * n[0] + M[1][2] * n[1] + M[2][2] * n[2],
    ];
    const of = FACE_NORMAL.findIndex((v) => v[0] === orig[0] && v[1] === orig[1] && v[2] === orig[2]);
    for (let t = 0; t < 3; t++) map[face * 3 + t] = of * 3 + t;
  }
  return map;
}

function solveCube(facelets) {
  let bestSol = null;
  for (const M of ROTATIONS) {
    const view = fromFacelets(rotateFacelets(facelets, M));
    const mmap = moveMapFor(M);
    for (const inv of [false, true]) {
      const sol = solveView(inv ? invertCube(view) : view);
      if (sol) {
        let mapped = inv
          ? sol.slice().reverse().map((m) => { const face = (m / 3) | 0, t = m % 3; return face * 3 + (t === 1 ? 1 : 2 - t); })
          : sol.slice();
        mapped = mapped.map((m) => mmap[m]);
        if (!bestSol || mapped.length < bestSol.length) bestSol = mapped;
      }
      if (bestSol && bestSol.length <= STOP_AT) return bestSol;
    }
    if (bestSol && bestSol.length <= STOP_AT) return bestSol;
  }
  return bestSol;
}

// ---------------------------------------------------------------------------
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const sol = solveCube(facelets) ?? [];
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), sol.map((m) => MOVE_NAME[m]).join(' ') + '\n');
}
