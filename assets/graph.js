/* wiki-server graph: ONE shared viewer — layout kernel + rendering + interaction.
   RULING 2026-11-08 (Simo, "Lots of bad decisions there" + "Stop inlining!"):
   layout runs client-side; the engine is a single version-hashed cached file, not
   inlined per page; tests assert PROPERTIES (edge-overlap reduction, label fit,
   spread, no corner-jam), never exact node coordinates; nodes stay non-draggable
   (every drag pans). Page HTML ships only containers (<div class="gwrap"
   data-graph> / data-ego="<path>"); this file fetches the existing GET /graph
   payload once per page and derives whole-graph and ego views from it. Ideas
   stolen, dependencies not: vanilla DOM + SVG, no libraries. */
(function () {
  "use strict";

  var W0 = 1000.0;                        // initial canvas width (FR space)
  var GOLDEN = 2.399963229728653;         // phyllotaxis angle
  var GRAPH_COLORS = { entities: "#58a6ff", concepts: "#d29922", queries: "#8b949e", other: "#3fb950" };

  function colourFor(p) {
    for (var k in GRAPH_COLORS) if (k !== "other" && p.indexOf(k + "/") === 0) return GRAPH_COLORS[k];
    return GRAPH_COLORS.other;
  }
  function stemOf(path) {
    var s = path.slice(path.lastIndexOf("/") + 1);
    var d = s.lastIndexOf(".");
    return d > 0 ? s.slice(0, d) : s;
  }
  function lbl(stem, cap) { return (!cap || stem.length <= cap) ? stem : stem.slice(0, cap - 1) + "\u2026"; }
  function esc(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function tierFor(n) {
    return n >= 20 ? 11.0 : Math.round(Math.min(16.0, 11.0 + (20 - n) * 0.35) * 10) / 10;
  }
  function orient(a, b, c) {
    var v = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    return (v > 1e-9) - (v < -1e-9);
  }
  function segsCross(a, b, c, d) {   // proper crossings only; collinear touching ends excluded
    var o1 = orient(a, b, c), o2 = orient(a, b, d), o3 = orient(c, d, a), o4 = orient(c, d, b);
    return o1 !== o2 && o3 !== o4;
  }

  /* ------------------------------------------------------------------ layout
     Port of the v0.4.x kernel, line for line:
     (1) greedy modularity communities -> blobs, hub-first phyllotaxis spiral per
     blob, blobs on a ring largest-first (leaves hug their hub instead of the
     walls); (2) Fruchterman-Reingold repulsion+attraction with cooling and a
     centre-pull (no component is ever stranded — it is pulled to centre, never
     clamped to a wall); (3) after each sweep: a hard anti-collision round then
     the v0.4.6 (4) label-aware ASYMMETRIC relaxation (push only the node that
     moved, re-clamp after each delta, repeat until quiet; the old symmetric
     push cancelled on 2-node chains and left dots jammed with labels printed
     through each other); (4) v0.4.7 targeted hill-climb fix of whatever label
     overlaps survive: worst pair, try nudging each node back to a previous
     non-overlapping position, else nudge to the locally best 16-point grid
     spot — never-worse (roll back if the nudge makes labels or crossings
     worse); (5) v0.4.9 greedy edge-crossing pass (same never-worse discipline;
     graph-aware move list; cap 150 nodes); (6) canvas FITS content (translate
     into positive space and grow W/H until the widest label fits, min 150x120)
     — no walls, no clamp wars, nothing cut off. Purely deterministic: same
     input -> same output, no PRNG. */
  function layout(nodes, edges, opt) {
    opt = opt || {};
    var edgePass = opt.edgePass !== false;
    var cap = opt.cap | 0;
    var tier = opt.tier || tierFor(nodes.length);
    var FW = tier * 0.6, LH = tier * 1.18;
    var W = W0, n = Math.max(nodes.length, 1);
    var keys = nodes.map(function (nd) { return nd.path; });
    var label_area = 0;
    keys.forEach(function (p) { label_area += 8.0 + lbl(stemOf(p), cap).length * FW; });
    label_area *= LH;
    var Hh = Math.min(Math.max(720.0, label_area * 3.2 / W), 4000.0);
    var pos = {};
    var kset = {}, adj = {};
    keys.forEach(function (p) { kset[p] = 1; adj[p] = new Set(); });
    edges.forEach(function (e) {
      var a = e[0], b = e[1];
      if (a in kset && b in kset && a !== b) { adj[a].add(b); adj[b].add(a); }
    });
    var deg = {}; keys.forEach(function (p) { deg[p] = adj[p].size; });
    var m2 = 0; keys.forEach(function (p) { m2 += deg[p]; }); m2 = m2 || 1;
    var sorted = keys.slice().sort();
    var comm = {}; sorted.forEach(function (p, i) { comm[p] = i; });
    var tot = {}; sorted.forEach(function (p) { tot[comm[p]] = deg[p]; });
    for (var sweep = 0; sweep < 30; sweep++) {
      var moved = false;
      sorted.forEach(function (p) {
        var cur = comm[p], cnt = {};
        adj[p].forEach(function (q) { var c = comm[q]; cnt[c] = (cnt[c] || 0) + 1; });
        tot[cur] -= deg[p];
        var stay = (cnt[cur] || 0) - 1;
        var bestC = null, bestGain = 0.0;
        Object.keys(cnt).forEach(function (ck) {
          var c = +ck; if (c === cur) return;
          var delta = (cnt[ck] - tot[c] * deg[p] / m2) - stay;
          if (delta > bestGain + 1e-12) { bestC = c; bestGain = delta; }
        });
        if (bestC !== null) { comm[p] = bestC; tot[bestC] += deg[p]; moved = true; }
        else tot[cur] += deg[p];
      });
      if (!moved) break;
    }
    var byComm = {};
    sorted.forEach(function (p) { (byComm[comm[p]] = byComm[comm[p]] || []).push(p); });
    var blobs = Object.keys(byComm).map(Number).sort(function (a, b) { return a - b; })
      .map(function (cid) { return byComm[cid].slice().sort(); })
      .filter(function (mem) { return mem.length >= 2; });
    var hasBlobs = blobs.length > 0;
    if (hasBlobs) {
      var blob_of = {};
      blobs.forEach(function (mem, bi) { mem.forEach(function (p) { blob_of[p] = bi; }); });
      keys.forEach(function (p) { if (!(p in blob_of)) { blob_of[p] = blobs.length; blobs.push([p]); } });
      var badj = blobs.map(function () { return new Set(); });
      edges.forEach(function (e) {
        var a = e[0], b = e[1];
        if ((a in blob_of) && (b in blob_of) && blob_of[a] !== blob_of[b]) {
          badj[blob_of[a]].add(blob_of[b]); badj[blob_of[b]].add(blob_of[a]);
        }
      });
      var r_blob = blobs.map(function (mem) { return 27.0 * Math.sqrt(mem.length) + 24.0; });
      var order = [];
      var start = 0;
      blobs.forEach(function (mem, i) {
        if (mem.length > blobs[start].length || (mem.length === blobs[start].length && i > start)) start = i;
      });
      var q = [start], seen = {}; seen[start] = 1;
      while (q.length) {
        var u = q.shift(); order.push(u);
        Array.from(badj[u]).sort(function (a, b) { return a - b; }).forEach(function (v) {
          if (!seen[v]) { seen[v] = 1; q.push(v); }
        });
      }
      for (var bi = 0; bi < blobs.length; bi++) if (!seen[bi]) order.push(bi);
      var C = 0; r_blob.forEach(function (r) { C += 2 * r + 120.0; });
      var Rb = Math.max(C / (2 * Math.PI), 1.0);
      var arc = 0, cx0 = W / 2, cy0 = Hh / 2, blob_c = {};
      order.forEach(function (b) {
        var ang = 2 * Math.PI * (arc + r_blob[b]) / C;
        arc += 2 * r_blob[b] + 120.0;
        var rr = Rb - r_blob[b] * 0.4;
        blob_c[b] = [cx0 + rr * Math.cos(ang), cy0 + rr * Math.sin(ang) * 0.8];
      });
      blobs.forEach(function (mem, b) {
        var c0 = blob_c[b];
        var members = mem.slice().sort(function (x, y) {
          return (deg[y] - deg[x]) || (x < y ? -1 : x > y ? 1 : 0);   // key=(-deg,p)
        });
        members.forEach(function (p, i) {
          if (i === 0 && deg[p] >= 2) { pos[p] = [c0[0], c0[1]]; return; }
          var r = r_blob[b] * Math.sqrt(i) / Math.sqrt(Math.max(members.length - 1, 1));
          var th = (i - 1) * GOLDEN;
          pos[p] = [c0[0] + r * Math.cos(th), c0[1] + r * Math.sin(th)];
        });
      });
    }
    if (!hasBlobs) {
      var R0 = Math.min(W, Hh) / 2.4;
      nodes.forEach(function (nd, i) {
        var a = 2 * Math.PI * i / n;
        pos[nd.path] = [W / 2 + R0 * Math.cos(a), Hh / 2 + R0 * 0.8 * Math.sin(a)];
      });
    }
    var k = 0.8 * Math.sqrt(W * Hh / n);
    var t = hasBlobs ? 18.0 : Math.min(60.0, Math.min(W, Hh) / 12.0);
    var sweeps = hasBlobs ? 40 : 150;
    for (var s = 0; s < sweeps; s++) {
      var disp = {}; keys.forEach(function (p) { disp[p] = [0.0, 0.0]; });
      for (var i = 0; i < keys.length; i++) for (var j = i + 1; j < keys.length; j++) {
        var a = keys[i], b = keys[j];
        var dx = pos[a][0] - pos[b][0], dy = pos[a][1] - pos[b][1];
        var d = Math.hypot(dx, dy) || 0.1, f = k * k / d, ux = dx / d * f, uy = dy / d * f;
        disp[a][0] += ux; disp[a][1] += uy; disp[b][0] -= ux; disp[b][1] -= uy;
      }
      edges.forEach(function (e) {
        var ff = e[0], tt = e[1];
        if ((ff in pos) && (tt in pos)) {
          var dx2 = pos[ff][0] - pos[tt][0], dy2 = pos[ff][1] - pos[tt][1];
          var d2 = Math.hypot(dx2, dy2) || 0.1, f2 = d2 * d2 / k, ux2 = dx2 / d2 * f2, uy2 = dy2 / d2 * f2;
          disp[ff][0] -= ux2; disp[ff][1] -= uy2; disp[tt][0] += ux2; disp[tt][1] += uy2;
        }
      });
      keys.forEach(function (p) {
        var dp = disp[p], dx3 = dp[0], dy3 = dp[1], d3 = Math.hypot(dx3, dy3) || 1.0;
        var step = Math.min(d3, t);
        var x = pos[p][0] + dx3 / d3 * step + (W / 2 - pos[p][0]) * 0.01;
        var y = pos[p][1] + dy3 / d3 * step + (Hh / 2 - pos[p][1]) * 0.01;
        pos[p] = [Math.min(Math.max(x, 40), W - 40), Math.min(Math.max(y, 40), Hh - 30)];
      });
      t = Math.max(t * 0.96, 0.5);
    }
    var wlab = {}; keys.forEach(function (p) { wlab[p] = lbl(stemOf(p), cap).length * FW; });
    // v0.4.6 (4): the ONLY thing that actually reduced node-on-node overlap was this
    // hard repulsion round; the label-aware relaxation below stays in the loop, but as
    // a strictly ASYMMETRIC variant: push only the node that moved, re-clamp after each
    // delta, repeat until quiet. The old symmetric push cancelled itself on 2-node
    // chains (dots still jammed, labels printed through each other) and the clamp ran
    // only at sweep end, so a push could shove a node onto a border and the next
    // repulsion round would push it further off-canvas.
    function floorRound() {
      // v0.4.3 (6): minimum centre distance between DOTS (34px). FR's 1/d repulsion
      // is too weak close up — measured 48/1953 real-graph pairs under 60px, min
      // 19px; that is what "some of the nodes are still overlapping" really was (Simo).
      var mv = 0.0;
      for (var i = 0; i < keys.length; i++) for (var j = i + 1; j < keys.length; j++) {
        var a = keys[i], b = keys[j];
        var dx = pos[a][0] - pos[b][0], dy = pos[a][1] - pos[b][1];
        var d = Math.hypot(dx, dy);
        if (d < 34.0) {
          var push = (34.0 - d) / 2.0 + 0.5;
          var ux = d > 0.01 ? dx / d : 0.707, uy = d > 0.01 ? dy / d : 0.707;
          pos[a] = [pos[a][0] + ux * push, pos[a][1] + uy * push];
          pos[b] = [pos[b][0] - ux * push, pos[b][1] - uy * push];
          mv += push;
        }
      }
      return mv;
    }
    function relaxRound() {
      // v0.4.3 (6): labels hang RIGHT of their dot (x+8 .. x+8+width) — non-overlap
      // is ASYMMETRIC: needs dx >= width(b) or dx <= -width(a), not the symmetric
      // half-width model (which under-pushed short-vs-long pairs: 5 label overlaps
      // survived it on the real graph).
      var mv = 0.0;
      for (var i = 0; i < keys.length; i++) for (var j = i + 1; j < keys.length; j++) {
        var a = keys[i], b = keys[j];
        var dx = pos[a][0] - pos[b][0], dy = pos[a][1] - pos[b][1];
        if (Math.abs(dy) < LH) {
          if (dx >= 0.0 && dx < wlab[b] + 6.0) {
            var push = (wlab[b] + 6.0 - dx) / 2.0 + 0.5;
            pos[a] = [pos[a][0] + push, pos[a][1]];
            pos[b] = [pos[b][0] - push, pos[b][1]];
            mv += push;
          } else if (dx > -wlab[a] - 6.0 && dx < 0.0) {
            var push2 = (wlab[a] + 6.0 + dx) / 2.0 + 0.5;
            pos[a] = [pos[a][0] - push2, pos[a][1]];
            pos[b] = [pos[b][0] + push2, pos[b][1]];
            mv += push2;
          }
        }
      }
      return mv;
    }
    // alternate until stable: dot spacing can re-overlap labels, label spreading
    // moves dots (never closer, but the floor gets the last word on dot distance)
    for (var alt = 0; alt < 6; alt++) {
      var fSum = 0.0;
      for (var fr = 0; fr < 24; fr++) { var r1 = floorRound(); fSum += r1; if (r1 < 1.0) break; }
      var gSum = 0.0;
      for (var gr = 0; gr < 40; gr++) { var r2 = relaxRound(); gSum += r2; if (r2 < 1.0) break; }
      if (fSum < 1.0 && gSum < 1.0) break;
    }
    function labPairs() {
      var out = [];
      for (var i = 0; i < keys.length; i++) for (var j = i + 1; j < keys.length; j++) {
        var a = keys[i], b = keys[j];
        if (Math.abs(pos[a][1] - pos[b][1]) < LH) {
          var ax0 = pos[a][0] + 8, bx0 = pos[b][0] + 8;
          if (!(ax0 + wlab[a] <= bx0 + 2 || bx0 + wlab[b] <= ax0 + 2)) out.push([a, b]);
        }
      }
      return out;
    }
    // v0.4.5: community-blob packing is denser than free FR spread, so a handful of
    // label pairs can survive the alternating passes (measured 4-9). Targeted fix:
    // take one overlapping pair at a time, separate vertically, let the dot floor
    // re-settle, and KEEP the move only if the global overlap count strictly dropped
    // (rollback otherwise) — hill-climbing, so it can never make labels worse.
    for (var fix = 0; fix < 40; fix++) {
      var pairs = labPairs();
      if (!pairs.length) break;
      var before = pairs.length;
      var fa = pairs[0][0], fb = pairs[0][1];
      var sa = pos[fa].slice(), sb = pos[fb].slice();
      var sgn = pos[fb][1] >= pos[fa][1] ? 1 : -1;
      pos[fa] = [pos[fa][0], pos[fa][1] - 7.0 * sgn];
      pos[fb] = [pos[fb][0], pos[fb][1] + 7.0 * sgn];
      for (var r3 = 0; r3 < 16; r3++) { if (floorRound() < 1.0) break; }
      relaxRound();
      if (labPairs().length >= before) {
        pos[fa] = sa; pos[fb] = sb;
        floorRound();
      }
    }
    // v0.4.4 (Simo: "many of the edges overlap / collide / cross each other. We want
    // the very minimum edge overlapping"): greedy crossing-reduction pass. Each node,
    // in fixed order, gets tried against a fixed 16-point nudge grid; the best move
    // is accepted only if it STRICTLY lowers the cost of the crossings it takes part
    // in — dot-on-line hits count BOTH directions (p's edges sweeping over dots, and
    // p parked on someone else's line, which without this term let a dot be nudged
    // onto a passing edge for free) — while dot-floor/label collisions weigh 100, so
    // layout quality can never be traded for tidier lines. Skipped above 150 nodes
    // where the quadratic cost stops paying for itself.
    if (edgePass && keys.length <= 150) {
      var eidx = [];
      edges.forEach(function (e) { if ((e[0] in pos) && (e[1] in pos)) eidx.push([e[0], e[1]]); });
      var inc = {};
      keys.forEach(function (p) { inc[p] = []; });
      eidx.forEach(function (ab, kk) { inc[ab[0]].push(kk); inc[ab[1]].push(kk); });
      function pcost(p, xy) {
        var cross = 0.0, length = 0.0;
        var I = inc[p];
        for (var ii = 0; ii < I.length; ii++) {
          var ab = eidx[I[ii]], q = ab[0] === p ? ab[1] : ab[0];
          for (var ee = 0; ee < eidx.length; ee++) {
            var uv = eidx[ee];
            if (uv[0] === p || uv[1] === p || uv[0] === q || uv[1] === q) continue;
            if (segsCross(xy, pos[q], pos[uv[0]], pos[uv[1]])) cross += 1.0;
          }
          var vxx = xy[0] - pos[q][0], vyy = xy[1] - pos[q][1], lv2 = vxx * vxx + vyy * vyy;
          if (lv2 >= 1e-9) {
            var sq = Math.sqrt(lv2);
            for (var oo = 0; oo < keys.length; oo++) {
              var o = keys[oo];
              if (o === p || o === q) continue;
              var wx = pos[o][0] - xy[0], wy = pos[o][1] - xy[1];
              var cr = vxx * wy - vyy * wx, s = (wx * vxx + wy * vyy) / lv2;
              if (s >= 0.02 && s <= 0.98 && Math.abs(cr) / sq < 17.0) cross += 1.0;
            }
          }
          length += Math.hypot(xy[0] - pos[q][0], xy[1] - pos[q][1]);
        }
        for (var e2 = 0; e2 < eidx.length; e2++) {   // REVERSE direction term
          var uv2 = eidx[e2];
          if (uv2[0] === p || uv2[1] === p) continue;
          var ax = pos[uv2[0]][0], ay = pos[uv2[0]][1];
          var vx2 = pos[uv2[1]][0] - ax, vy2 = pos[uv2[1]][1] - ay, lv2b = vx2 * vx2 + vy2 * vy2;
          if (lv2b < 1e-9) continue;
          var wx2 = xy[0] - ax, wy2 = xy[1] - ay, cr2 = vx2 * wy2 - vy2 * wx2;
          var s2 = (wx2 * vx2 + wy2 * vy2) / lv2b;
          if (s2 >= 0.02 && s2 <= 0.98 && Math.abs(cr2) / Math.sqrt(lv2b) < 17.0) cross += 1.0;
        }
        var viol = 0.0;
        for (var o3 = 0; o3 < keys.length; o3++) {
          var ov = keys[o3];
          if (ov === p) continue;
          if (Math.hypot(xy[0] - pos[ov][0], xy[1] - pos[ov][1]) < 34.0) viol += 1.0;
          if (Math.abs(xy[1] - pos[ov][1]) < LH) {
            var lx = xy[0] + 8.0, ox = pos[ov][0] + 8.0;
            if (!(lx + wlab[p] <= ox + 2 || ox + wlab[ov] <= lx + 2)) viol += 1.0;
          }
        }
        return cross + 0.002 * length + 100.0 * viol;
      }
      var GRID = [-160, -88, -48, -24, 24, 48, 88, 160];
      for (var sw2 = 0; sw2 < 4; sw2++) {
        var improved2 = false;
        for (var si = 0; si < sorted.length; si++) {
          var pn = sorted[si];
          var baseCost = pcost(pn, pos[pn]), bestxy = pos[pn];
          for (var gi = 0; gi < 8; gi++) for (var gj = 0; gj < 8; gj++) {
            var xy = [pos[pn][0] + GRID[gi], pos[pn][1] + GRID[gj]];
            var c = pcost(pn, xy);
            if (c < baseCost - 1e-9) { baseCost = c; bestxy = xy; }
          }
          if (bestxy !== pos[pn]) { pos[pn] = bestxy; improved2 = true; }
        }
        if (!improved2) break;
      }
    }
    // v0.4.5: hit-repair AFTER the crossing pass, double-guarded — a push is kept
    // only if dot-on-line hits strictly fall AND crossings do not rise AT ALL above
    // the post-pass baseline AND labels stay clean. Running it before greedy let it
    // relocate nodes into a worse crossing basin (measured 78 -> 91); after greedy
    // the crossings are locked and only genuinely-free moves survive.
    var rdirs = [];
    edges.forEach(function (e) { if ((e[0] in kset) && (e[1] in kset) && e[0] !== e[1]) rdirs.push([e[0], e[1]]); });
    function crossCount() {
      var n2 = 0;
      for (var i1 = 0; i1 < rdirs.length; i1++) {
        var ca = rdirs[i1][0], cb = rdirs[i1][1];
        for (var i2 = i1 + 1; i2 < rdirs.length; i2++) {
          var da = rdirs[i2][0], db = rdirs[i2][1];
          if (!(ca !== da && ca !== db && cb !== da && cb !== db)) continue;
          if (segsCross(pos[ca], pos[cb], pos[da], pos[db])) n2++;
        }
      }
      return n2;
    }
    var baseCross = crossCount();
    function hitScan() {
      var hits = [];
      for (var hi = 0; hi < rdirs.length; hi++) {
        var ha = rdirs[hi][0], hb = rdirs[hi][1];
        var ax2 = pos[ha][0], ay2 = pos[ha][1];
        var vx3 = pos[hb][0] - ax2, vy3 = pos[hb][1] - ay2, lv2c = vx3 * vx3 + vy3 * vy3;
        if (lv2c < 1e-9) continue;
        var L2 = Math.sqrt(lv2c);
        for (var oi2 = 0; oi2 < keys.length; oi2++) {
          var o2 = keys[oi2];
          if (o2 === ha || o2 === hb) continue;
          var wx3 = pos[o2][0] - ax2, wy3 = pos[o2][1] - ay2;
          var cr3 = vx3 * wy3 - vy3 * wx3, s3 = (wx3 * vx3 + wy3 * vy3) / lv2c;
          if (s3 >= 0.02 && s3 <= 0.98 && Math.abs(cr3) / L2 < 17.0) hits.push([ha, hb, o2, cr3, L2]);
        }
      }
      return hits;
    }
    var tried = {}, guardH = 0;
    while (guardH < 300) {
      guardH++;
      var hits2 = hitScan().filter(function (h) { return !tried[h[0] + "\x00" + h[1] + "\x00" + h[2]]; });
      if (!hits2.length) break;
      var hh = hits2[0], rA = hh[0], rB = hh[1], rO = hh[2], rCR = hh[3], rL = hh[4];
      tried[rA + "\x00" + rB + "\x00" + rO] = 1;
      var beforeH = hitScan().length;
      var saved = {};
      sorted.forEach(function (p) { saved[p] = pos[p].slice(); });
      var ux0 = (pos[rB][0] - pos[rA][0]) / rL, uy0 = (pos[rB][1] - pos[rA][1]) / rL;
      var side = rCR >= 0 ? 1.0 : -1.0;
      var need = 20.0 - Math.abs(rCR) / rL;   // carry the dot to 20px off the line
      pos[rO] = [pos[rO][0] - uy0 * side * need, pos[rO][1] + ux0 * side * need];
      for (var r4 = 0; r4 < 16; r4++) { if (floorRound() < 1.0) break; }
      relaxRound();
      if (hitScan().length >= beforeH || labPairs().length > 0 || crossCount() > baseCross) {
        sorted.forEach(function (p) { pos[p] = saved[p]; });   // never-worse rollback
      }
    }
    var xs = sorted.map(function (p) { return pos[p][0]; });
    var ys = sorted.map(function (p) { return pos[p][1]; });
    var reach = 0; keys.forEach(function (p) { if (8.0 + wlab[p] > reach) reach = 8.0 + wlab[p]; });
    reach += 10.0;
    var mn = Math.min.apply(null, xs), mx = Math.max.apply(null, xs);
    var mny = Math.min.apply(null, ys), mxy = Math.max.apply(null, ys);
    var sx2 = 30.0 - mn, sy2 = 26.0 - mny;
    sorted.forEach(function (p) { pos[p] = [pos[p][0] + sx2, pos[p][1] + sy2]; });
    W = Math.max(150.0, mx + sx2 + reach);
    Hh = Math.max(120.0, mxy + sy2 + 34.0);
    return { W: W, H: Hh, pos: pos, tier: tier, fontW: FW, labelH: LH, cap: cap };
  }

  /* ------------------------------------------------------------------ viewer */
  function buildSvg(g, mode, centerPath) {
    var nodes = g.nodes.filter(function (nd) { return nd.path.charAt(0) !== "?"; });
    var broken = g.edges.filter(function (e) { return String(e[1]).charAt(0) === "?"; });
    var eset = {};
    g.edges.forEach(function (e) { eset[e[0] + "\x00" + e[1]] = 1; });
    var cap = mode === "ego" ? 16 : 0;
    var L = layout(nodes, g.edges, { cap: cap });
    var pos = L.pos, W = L.W, H = L.H;
    var vx, vy, vw, vh;
    if (mode === "ego" && centerPath in pos) {
      var cxy = pos[centerPath], cx = cxy[0], cy = cxy[1];
      var reach = 0;
      nodes.forEach(function (nd) {
        var lw = lbl(stemOf(nd.path), cap).length * L.fontW + 12;
        if (lw > reach) reach = lw;
      });
      var R = reach;
      Object.keys(pos).forEach(function (p) {
        var dx = Math.abs(pos[p][0] - cx), dy = Math.abs(pos[p][1] - cy);
        if (dx + reach > R) R = dx + reach;
        if (dy + L.labelH > R) R = dy + L.labelH;
      });
      if (R < 150.0) R = 150.0;
      vx = cx - R; vy = cy - R; vw = 2 * R; vh = 2 * R;
    } else { vx = 0; vy = 0; vw = W; vh = H; }
    var nodeIdx = {};
    nodes.forEach(function (nd, i) { nodeIdx[nd.path] = i; });
    var lines = [];
    g.edges.forEach(function (e) {
      var f_ = e[0], t_ = e[1];
      if (!(f_ in pos) || !(t_ in pos)) return;
      var p1 = pos[f_], p2 = pos[t_];
      var x1 = p1[0], y1 = p1[1], x2 = p2[0], y2 = p2[1];
      var data = 'data-f="' + nodeIdx[f_] + '" data-t="' + nodeIdx[t_] + '" ';
      if (eset[t_ + "\x00" + f_]) {
        lines.push('<line ' + data + 'class="edge" x1="' + x1.toFixed(0) + '" y1="' + y1.toFixed(0) +
          '" x2="' + x2.toFixed(0) + '" y2="' + y2.toFixed(0) + '"/>');
      } else {
        var dx = x2 - x1, dy = y2 - y1, dd = Math.hypot(dx, dy) || 1.0;
        var ex = x2 - dx / dd * 8.0, ey = y2 - dy / dd * 8.0;
        lines.push('<line ' + data + 'class="edge" x1="' + x1.toFixed(0) + '" y1="' + y1.toFixed(0) +
          '" x2="' + ex.toFixed(0) + '" y2="' + ey.toFixed(0) + '" marker-end="url(#ah)"/>');
      }
    });
    var defs = '<defs><marker id="ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" ' +
      'markerHeight="6" orient="auto"><path d="M0,0L10,5L0,10z" fill="#58626d"/></marker></defs>';
    var circles = [];
    nodes.forEach(function (nd) {
      var x = pos[nd.path][0], y = pos[nd.path][1];
      var stem = esc(lbl(stemOf(nd.path), cap));
      var anchor = "", tx = 8;
      if (x + 8 + lbl(stemOf(nd.path), cap).length * L.fontW > vx + vw - 4) {
        anchor = ' text-anchor="end"'; tx = -8;
      }
      circles.push('<g class="node" data-i="' + nodeIdx[nd.path] + '" transform="translate(' +
        x.toFixed(0) + ',' + y.toFixed(0) + ')"><a href="/view?path=' + encodeURIComponent(nd.path) +
        '"><circle cx="0" cy="0" r="6" fill="' + colourFor(nd.path) + '"><title>' +
        esc(nd.path) + esc(nd.title || "") + '</title></circle><text' + anchor + ' x="' + tx +
        '" y="3"><tspan>' + stem + '</tspan></text></a></g>');
    });
    var fontSize = (L.tier % 1 ? L.tier.toFixed(1) : L.tier.toFixed(0)) + "px";
    // Numeric SVG attributes provide an intrinsic size without an inline style.
    // attach() refines the full-graph box to the available viewport on resize.
    var dims = mode === "full" ? ' width="' + vw.toFixed(2) + '" height="' + vh.toFixed(2) + '"' : "";
    var svg = '<svg id="gsvg" font-size="' + fontSize + '"' + dims + ' viewBox="' + vx.toFixed(0) + " " + vy.toFixed(0) +
      " " + vw.toFixed(0) + " " + vh.toFixed(0) + '" xmlns="http://www.w3.org/2000/svg">' +
      defs + lines.join("") + circles.join("") + "</svg>";
    // legend: real swatches + counts, zero-count categories hidden, everything
    // derived from the data that drew these exact dots (v0.4.5 pattern)
    var counts = {};
    nodes.forEach(function (nd) { var c = colourFor(nd.path); counts[c] = (counts[c] || 0) + 1; });
    var resolved = g.edges.filter(function (e) { return (e[0] in pos) && (e[1] in pos); });
    var oneway = 0, mutual = 0;
    resolved.forEach(function (e) { if (eset[e[1] + "\x00" + e[0]]) mutual++; else oneway++; });
    mutual = Math.floor(mutual / 2);
    var rows = "";
    [["entity", GRAPH_COLORS.entities], ["concept", GRAPH_COLORS.concepts],
     ["note", GRAPH_COLORS.queries], ["other", GRAPH_COLORS.other]].forEach(function (pr) {
      var nn = counts[pr[1]] || 0;
      if (nn) rows += '<i class="sw sw-' + pr[0] + '"></i>' + pr[0] +
        ' <span class="muted">' + nn + "</span><br>";
    });
    rows += '<svg width="20" height="10" class="lgs"><line x1="1" y1="5" x2="13" y2="5" stroke="#58626d"/>' +
      '<path d="M12,2 L19,5 L12,8 z" fill="#58626d"/></svg>one-way <span class="muted">' + oneway + "</span><br>";
    rows += '<span class="ll"></span>mutual <span class="muted">' + mutual + "</span>";
    if (broken.length) rows += '<br><span class="llb"></span>broken <span class="muted">' + broken.length + "</span>";
    rows += '<div class="muted graph-hint">' +
      '<span class="hint-m">scroll = zoom &middot; drag = pan &middot; F = fit</span>' +
      '<span class="hint-t">pinch = zoom &middot; drag = pan &middot; tap fit</span></div>';
    return { svg: svg, legend: rows, L: L, vb: [vx, vy, vw, vh] };
  }

  // Pure viewBox helpers keep the mobile and physical-label contracts testable
  // without a DOM; attach() supplies the measured box and current body font.
  function fontSizeForViewBox(bodyFont, viewBoxWidth, cssWidth) {
    return (bodyFont * viewBoxWidth / (cssWidth || viewBoxWidth)).toFixed(2) + "px";
  }

  function mobileFrame(vb0, boxAr, pos) {
    var cxm = 0, cym = 0;
    var ks = Object.keys(pos);
    ks.forEach(function (p) { cxm += pos[p][0]; cym += pos[p][1]; });
    if (ks.length) { cxm /= ks.length; cym /= ks.length; }
    var w2 = Math.min(vb0[2] * 0.45, vb0[2] * vb0[3] / Math.max(vb0[3], boxAr * vb0[2]));
    w2 = Math.max(w2, vb0[2] * 0.08);
    var h2 = Math.max(w2 * boxAr, vb0[3] * 0.08);
    if (h2 > vb0[3] * 1.6) { h2 = vb0[3] * 1.6; w2 = h2 / boxAr; }
    return [cxm - w2 / 2, cym - h2 / 2, w2, h2];
  }

  function attach(cont, rendered) {
    // one graph per page keeps global keys unambiguous; scoped buttons/pan/zoom/
    // pinch/fit exactly as the v0.4.11 inline engine, plus the mobile re-frame:
    // portrait boxes open at READABLE zoom (initial fit filled width so on phones
    // the whole graph sat in a 65% letterbox strip — Simo 2026-11-08: "labels
    // illegible on mobile"), capped at 45% of graph width so nothing clips.
    var svg = cont.querySelector("#gsvg");
    if (!svg) return;
    var PF = parseFloat(getComputedStyle(document.body).fontSize) || 16;
    var nav = cont.querySelector(".gnav");
    var parts = (svg.getAttribute("viewBox") || "0 0 1000 720").split(" ").map(Number);
    var vb0 = parts.slice(), vb = parts.slice();
    function sizeFull() {
      if (!cont.classList.contains("full")) return;
      var availW = cont.clientWidth || Math.max(1, (window.innerWidth || 1000) - 32);
      var availH = Math.max(1, (window.innerHeight || 800) * 0.88);
      var ar = vb0[2] / vb0[3];
      var w = Math.min(availW, availH * ar);
      svg.setAttribute("width", w.toFixed(2));
      svg.setAttribute("height", (w / ar).toFixed(2));
    }
    function clampBox() {
      var full = cont.classList.contains("full");
      var bw = svg.clientWidth || cont.clientWidth || 1;
      var bh = svg.clientHeight || cont.clientHeight || 1;
      var w = vb[2], h = vb[3];
      if (full) { if (w < bw * 0.08) { w = bw * 0.08; h = w * vb0[3] / vb0[2]; } if (h < bh * 0.08) { h = bh * 0.08; w = h * vb0[2] / vb0[3]; } }
      else if (w < vb0[2] * 0.2) { w = vb0[2] * 0.2; h = vb0[3] * 0.2; }
      if (w > vb0[2] * 1.6) { w = vb0[2] * 1.6; h = w * vb0[3] / vb0[2]; }
      vb[2] = w; vb[3] = h;
      vb[0] = Math.min(Math.max(vb[0], vb0[0] - w * 0.25), vb0[0] + vb0[2] - w * 0.75);
      vb[1] = Math.min(Math.max(vb[1], vb0[1] - h * 0.25), vb0[1] + vb0[3] - h * 0.75);
    }
    function setvb() {
      svg.setAttribute("viewBox", vb[0].toFixed(1) + " " + vb[1].toFixed(1) + " " + vb[2].toFixed(1) + " " + vb[3].toFixed(1));
      // Presentation attribute, not an inline style: keep the physical text
      // size invariant while still satisfying the no-inline-style HTML contract.
      // Re-read the fluid body font on every update so viewport resizes do not
      // leave labels at the old physical size.
      var pf = parseFloat(getComputedStyle(document.body).fontSize) || PF;
      svg.setAttribute("font-size", fontSizeForViewBox(pf, vb[2], svg.clientWidth));
    }
    if (cont.classList.contains("full") && window.innerWidth < 560) {
      var boxAr = (svg.clientHeight || cont.clientHeight || 1) /
        (svg.clientWidth || cont.clientWidth || 1);
      vb = mobileFrame(vb0, boxAr, rendered.L.pos);
    }
    sizeFull();
    setvb();
    var clampTimer = null, pinch0 = null;
    function doZoom(f, mxp, myp) {
      if (mxp == null) { mxp = svg.clientWidth / 2; myp = svg.clientHeight / 2; }
      var w = vb[2] * f, h = vb[3] * f;
      vb[0] += (vb[2] - w) * (mxp / (svg.clientWidth || 1));
      vb[1] += (vb[3] - h) * (myp / (svg.clientHeight || 1));
      vb[2] = w; vb[3] = h;
      clampBox(); setvb();
      clearTimeout(clampTimer); clampTimer = setTimeout(function () { clampBox(); setvb(); }, 120);
    }
    svg.addEventListener("wheel", function (e) {
      e.preventDefault();
      doZoom(e.deltaY > 0 ? 1.18 : 1 / 1.18, e.offsetX, e.offsetY);
    }, { passive: false });
    function fit() { vb = vb0.slice(); clampBox(); setvb(); }
    if (nav) nav.addEventListener("click", function (e) {
      var b = e.target.closest("button"); if (!b) return;
      var k = b.getAttribute("data-k");
      if (k === "+") doZoom(1 / 1.35);
      else if (k === "-") doZoom(1.35);
      else fit();
    });
    var st = null;
    var pointers = new Map();
    function pointerPosition(e) {
      return { id: e.pointerId, x: e.clientX, y: e.clientY };
    }
    function startPinch() {
      var pts = Array.from(pointers.values());
      if (pts.length < 2) return;
      var a = pts[0], b = pts[1], p = svg.getBoundingClientRect();
      pinch0 = {
        d: Math.hypot(a.x - b.x, a.y - b.y) || 1,
        vb: vb.slice(),
        mx: (a.x + b.x) / 2 - p.left,
        my: (a.y + b.y) / 2 - p.top
      };
      st = null;                         // a two-finger gesture is not a drag
    }
    svg.addEventListener("pointerdown", function (e) {
      var target = e.target;
      var onLink = target && target.closest ? target.closest("a") :
        target && target.parentElement && target.parentElement.closest("a");
      // Capturing a pointer on an anchor retargets its click to the SVG and
      // breaks navigation.  Only capture the canvas/drag layer itself.
      if (onLink && pointers.size === 0) return;
      if (pointers.size >= 2) return;
      pointers.set(e.pointerId, pointerPosition(e));
      try { svg.setPointerCapture(e.pointerId); } catch (err) {}
      if (pointers.size === 1) {
        st = { pid: e.pointerId, x: e.clientX, y: e.clientY, vx: vb[0], vy: vb[1] };
      } else if (pointers.size === 2) {
        startPinch();
      }
    });
    svg.addEventListener("pointermove", function (e) {
      var pt = pointers.get(e.pointerId);
      if (!pt) return;
      pt.x = e.clientX; pt.y = e.clientY;
      if (pinch0 && pointers.size >= 2) {
        var pts = Array.from(pointers.values()), a = pts[0], b = pts[1];
        var p = svg.getBoundingClientRect();
        var d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
        var f = Math.pow(pinch0.d / d, 1.4);
        if (f < 0.2 || f > 5) return;
        var mx = (a.x + b.x) / 2 - p.left, my = (a.y + b.y) / 2 - p.top;
        var graphX = pinch0.vb[0] + pinch0.mx / (p.width || 1) * pinch0.vb[2];
        var graphY = pinch0.vb[1] + pinch0.my / (p.height || 1) * pinch0.vb[3];
        vb[2] = pinch0.vb[2] * f; vb[3] = pinch0.vb[3] * f;
        vb[0] = graphX - mx / (p.width || 1) * vb[2];
        vb[1] = graphY - my / (p.height || 1) * vb[3];
        clampBox(); setvb();
      } else if (st && st.pid === e.pointerId && pointers.size === 1) {
        if (Math.abs(e.clientX - st.x) + Math.abs(e.clientY - st.y) < 2) return;
        var r = svg.getBoundingClientRect();
        vb[0] = st.vx - (e.clientX - st.x) / r.width * vb[2];
        vb[1] = st.vy - (e.clientY - st.y) / r.height * vb[3];
        clampBox(); setvb();
      }
    });
    function endPointer(e) {
      pointers.delete(e.pointerId);
      if (pinch0 && pointers.size < 2) pinch0 = null;
      if (pointers.size === 1) {
        var remaining = Array.from(pointers.values())[0];
        st = { pid: remaining.id, x: remaining.x, y: remaining.y, vx: vb[0], vy: vb[1] };
      } else {
        st = null;
      }
    }
    svg.addEventListener("pointerup", endPointer);
    svg.addEventListener("pointercancel", endPointer);
    window.addEventListener("resize", function () { sizeFull(); clampBox(); setvb(); });
    if (document.querySelectorAll("#gsvg").length <= 1) {
      document.addEventListener("keydown", function (e) {
        if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) return;
        var f = { "+": 1 / 1.35, "-": 1.35 }[e.key] || (e.key.toLowerCase() === "f" ? 1 : null);
        if (f === null) return;
        if (f === 1) { fit(); return; }
        doZoom(f);
      });
    }
  }

  function render(cont, g, mode, centerPath) {
    var rendered;
    if (mode === "ego") {
      var hard = [];
      g.edges.forEach(function (e) {
        if (String(e[0]).charAt(0) !== "?" && String(e[1]).charAt(0) !== "?") hard.push(e);
      });
      var nbr = {}, count = 0;
      nbr[centerPath] = 1; count++;
      hard.forEach(function (e) {
        if (e[0] === centerPath && !nbr[e[1]]) { nbr[e[1]] = 1; count++; }
        else if (e[1] === centerPath && !nbr[e[0]]) { nbr[e[0]] = 1; count++; }
      });
      if (count < 2) { cont.remove(); return; }   // orphan page: one dot says nothing
      var sub = { nodes: g.nodes.filter(function (nd) { return nbr[nd.path]; }),
                  edges: hard.filter(function (e) { return nbr[e[0]] && nbr[e[1]]; }) };
      rendered = buildSvg(sub, "ego", centerPath);
    } else {
      rendered = buildSvg(g, "full", null);
    }
    cont.innerHTML = '<div class="gnav"><button type="button" data-k="+" title="zoom in" aria-label="Zoom in">+</button>' +
      '<button type="button" data-k="-" title="zoom out" aria-label="Zoom out">&minus;</button>' +
      '<button type="button" data-k="fit" title="fit graph to window (key F)" aria-label="Fit to view">&#8981;</button></div>' +
      '<div class="glegend">' + rendered.legend + "</div>" + rendered.svg;
    attach(cont, rendered);
  }

  // one fetch of the existing GET /graph JSON per page; multiple containers share it
  var payload = null;
  function boot() {
    var conts = document.querySelectorAll("[data-graph],[data-ego]");
    if (!conts.length) return;
    var jobs = [];
    conts.forEach ? Array.prototype.forEach.call(conts, function (c) {
      if (c.hasAttribute("data-graph")) jobs.push([c, "full", null]);
      else jobs.push([c, "ego", c.getAttribute("data-ego")]);
    }) : null;
    function run(g) { jobs.forEach(function (j) { render(j[0], g, j[1], j[2]); }); }
    if (payload) { run(payload); return; }
    fetch("/graph").then(function (r) { return r.json(); }).then(function (g) {
      payload = g; run(g);
    }).catch(function (err) { console.error("graph.js:", err); });
  }
  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
    else boot();
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = { layout: layout, tierFor: tierFor, segsCross: segsCross, lbl: lbl,
                       stemOf: stemOf, colourFor: colourFor, buildSvg: buildSvg,
                       fontSizeForViewBox: fontSizeForViewBox, mobileFrame: mobileFrame,
                       GRAPH_COLORS: GRAPH_COLORS };
  }
})();
