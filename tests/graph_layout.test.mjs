// tests/graph_layout.test.mjs — property tests for the client layout engine.
// RULING 2026-11-08 (Simo): "Determinism? Can still be done... Matching exact node
// locations was never a requirement as it not important at all. Edge-overlap
// reduction is important and so is label fitting. Neither of those require nodes to
// be in the same location." These tests therefore assert PROPERTIES — spread,
// separation, labels-on-canvas, label non-overlap, crossing reduction (flag off vs
// on), determinism (same input -> same output) — never specific coordinates.
// Ported from tests/test_graph_layout.py (which tested the old server kernel).
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
const require = createRequire(import.meta.url);
const G = require(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "assets", "graph.js"));

let failures = 0;
function check(name, cond, extra) {
  if (cond) console.log(`PASS ${name}`);
  else { failures++; console.log(`FAIL ${name}${extra ? " — " + extra : ""}`); }
}

function build(n = 40) {
  const nodes = [];
  for (let i = 0; i < n; i++) nodes.push({ path: `entities/n${String(i).padStart(2, "0")}`, title: `N${i}` });
  const edges = [];
  for (let i = 0; i < n; i++) edges.push([nodes[i].path, nodes[(i + 1) % n].path]);
  for (let i = 0; i < n; i += 3) edges.push([nodes[i].path, nodes[(i + 11) % n].path]);
  for (const hub of [nodes[0].path, nodes[7].path])
    for (const nd of nodes) if (nd.path !== hub) edges.push([nd.path, hub]);
  return { nodes, edges };
}

function longStemBuild(n = 30) {
  const words = ("infrastructure architecture sandbox runbook diagnostics maintainability " +
    "checkpoints").split(" ");
  const nodes = [];
  for (let i = 0; i < n; i++)
    nodes.push({ path: `queries/note-${words[i % words.length]}-${words[(i * 3) % words.length]}-${String(i).padStart(2, "0")}`, title: `N${i}` });
  const edges = [];
  for (let i = 0; i < n; i++) edges.push([nodes[i].path, nodes[(i + 1) % n].path]);
  for (const nd of nodes.slice(1)) edges.push([nd.path, nodes[0].path]);
  return { nodes, edges };
}

function pts(L) { return Object.keys(L.pos).map((p) => L.pos[p]); }

// label boxes as RENDERED (with the right-edge flip markup does), and as
// right-hanging boxes (the kernel's own collision model)
function labelsRendered(L) {
  const out = [];
  Object.keys(L.pos).forEach((p) => {
    const [x, y] = L.pos[p];
    const stem = G.lbl(G.stemOf(p), L.cap);
    const w = stem.length * L.fontW;
    let x0 = x + 8;
    if (x + 8 + w > L.W - 4) x0 = x - 8 - w;
    out.push([x0, x0 + w, y, stem]);
  });
  return out;
}
function edgeClip(L) {
  return labelsRendered(L).filter((l) => l[0] < -0.5 || l[1] > L.W + 0.5).length;
}
function labOver(ls) {
  let bad = 0;
  for (let i = 0; i < ls.length; i++) for (let j = i + 1; j < ls.length; j++) {
    const [a0, a1, ay] = ls[i], [b0, b1, by] = ls[j];
    const ox = Math.min(a1, b1) - Math.max(a0, b0);
    const oy = Math.min(ay + 11, by + 11) - Math.max(ay, by);
    if (ox > 0 && oy > 0) bad++;
  }
  return bad;
}
function crossings(L) {
  const seen = new Set();
  const eids = [];
  L._edges.forEach(([a, b]) => {
    if (a === b) return;
    const k = a < b ? a + "\x00" + b : b + "\x00" + a;
    if (seen.has(k)) return;
    seen.add(k); eids.push([a, b]);
  });
  let c = 0;
  for (let i = 0; i < eids.length; i++) for (let j = i + 1; j < eids.length; j++) {
    const [a1, a2] = eids[i], [b1, b2] = eids[j];
    if (a1 === b1 || a1 === b2 || a2 === b1 || a2 === b2) continue;
    if (G.segsCross(L.pos[a1], L.pos[a2], L.pos[b1], L.pos[b2])) c++;
  }
  return c;
}

// ---- the 40-node dense fixture (two hubs + rings): the live-ish shape ---------
const g = build();
const L = G.layout(g.nodes, g.edges, {});
L._edges = g.edges;
const P = pts(L);
check("all nodes placed", P.length === g.nodes.length, `${P.length}/${g.nodes.length}`);

// canvas hugs content (v0.4.5 contract): no dead space island
const xs = P.map((p) => p[0]), ys = P.map((p) => p[1]);
const widest = Math.max(...g.nodes.map((nd) => G.stemOf(nd.path).length)) * L.fontW;
check("canvas fits content (no dead-space island)",
  L.W <= (Math.max(...xs) - Math.min(...xs)) + widest + 130 &&
  L.H <= (Math.max(...ys) - Math.min(...ys)) + L.labelH + 130,
  `canvas ${L.W.toFixed(0)}x${L.H.toFixed(0)} content ${Math.max(...xs) - Math.min(...xs) | 0}x${Math.max(...ys) - Math.min(...ys) | 0}`);

// corner-jam / wall-stacking property (v0.4.3 (6): nodes must not pile on borders)
const border = P.filter((p) => p[0] <= 31 || p[1] <= 27 || p[1] >= L.H - 21).length;
check("not corner-jammed (<30% on borders)", border / P.length < 0.30, `${border}/${P.length} on borders`);

// labels fully on canvas (Simo's "graph cuts off" incident class)
check("no labels clipped by canvas", edgeClip(L) === 0, `${edgeClip(L)} clipped`);

// hard separation floor: no dots closer than 30px (Simo: "nodes still overlapping")
let close = 0;
for (let i = 0; i < P.length; i++) for (let j = i + 1; j < P.length; j++)
  if (Math.hypot(P[i][0] - P[j][0], P[i][1] - P[j][1]) < 30) close++;
check("no pairs closer than 30px", close === 0, `${close} pairs`);

// determinism: same input, same output (the layout is a pure function — no PRNG)
const L2 = G.layout(g.nodes, g.edges, {});
check("determinism (pure function)", JSON.stringify(L2.pos) === JSON.stringify(L.pos));

// ---- label overlap property on the long-shared-stem fixture -------------------
const g2 = longStemBuild();
const L3 = G.layout(g2.nodes, g2.edges, { cap: 16 });
const ls = labelsRendered(L3);
const tot = (ls.length * (ls.length - 1)) / 2;
const bad = labOver(ls);
check("labels barely overlap (<1% of pairs)", bad / tot < 0.01, `${bad}/${tot}`);

// ---- crossing reduction must be PROVEN: flag off vs on, identical input ------
const g3 = build(24);
const off = G.layout(g3.nodes, g3.edges, { edgePass: false });
off._edges = g3.edges;
const on = G.layout(g3.nodes, g3.edges, { edgePass: true });
on._edges = g3.edges;
const cOff = crossings(off), cOn = crossings(on);
check("edge-overlap reduction works (ON < OFF)", cOn < cOff, `ON=${cOn} OFF=${cOff}`);

// ---- small-graph tier rule (labels readable on small graphs) -----------------
check("small graph gets bigger labels", G.tierFor(10) >= 13 && G.tierFor(1) === 16,
  `tier(10)=${G.tierFor(10)} tier(1)=${G.tierFor(1)}`);
check("big graph labels stay at body scale", G.tierFor(20) === 11 && G.tierFor(219) === 11);

// ---- shared viewer contracts (not coordinate snapshots) ----------------------
const full = G.buildSvg(g, "full", null);
check("full graph SVG has intrinsic numeric dimensions",
  /<svg[^>]*\swidth="\d+(?:\.\d+)?"\sheight="\d+(?:\.\d+)?"/.test(full.svg),
  full.svg.slice(0, 180));
check("full graph SVG uses no inline style", !/\sstyle\s*=/.test(full.svg));
check("legend swatches use shared category classes",
  ["sw-entity", "sw-concept", "sw-note", "sw-other"].some((c) => full.legend.includes(c)));

const labelFont = G.fontSizeForViewBox(20, 200, 400);
check("viewBox font preserves physical label size",
  Math.abs(parseFloat(labelFont) * 400 / 200 - 20) < 0.01, labelFont);
const frame = G.mobileFrame([0, 0, 400, 200], 0.5, { a: [100, 50], b: [300, 150] });
check("mobile frame opens at no more than 45% graph width",
  frame[2] <= 400 * 0.45 + 0.001, frame);
check("mobile frame follows the measured box aspect",
  Math.abs(frame[3] / frame[2] - 0.5) < 0.03, frame);
check("empty graph frame remains finite",
  G.mobileFrame([0, 0, 400, 200], 0.5, {}).every(Number.isFinite));

console.log(failures ? `\n${failures} FAILURE(S)` : "\nALL GREEN");
process.exit(failures ? 1 : 0);
