// Loose furniture: 2D symbols drawn directly in model space (no blocks), e.g. a bed drawn as a closed
// polyline with arcs for the blanket. Entities are grouped into "pieces", then each piece is classified
// from its size and details so furniture.js can give it a matching 3D shape.
//
// Input entities (metres, plan coordinates):
//   { t: 'L'|'P'|'A'|'C', pts: [[x,y],...], closed?: bool, c?: [x,y], r?: number }

const bboxOfPts = (pts) => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return { x0, y0, x1, y1 };
};
const area = (b) => (b.x1 - b.x0) * (b.y1 - b.y0);
const overlap = (a, b, e) => a.x0 <= b.x1 + e && a.x1 >= b.x0 - e && a.y0 <= b.y1 + e && a.y1 >= b.y0 - e;
const centerIn = (b, o) => {
  const cx = (o.x0 + o.x1) / 2, cy = (o.y0 + o.y1) / 2;
  return cx >= b.x0 - 0.02 && cx <= b.x1 + 0.02 && cy >= b.y0 - 0.02 && cy <= b.y1 + 0.02;
};

export function groupLoose(ents, opts = {}) {
  const maxSide = opts.maxSide ?? 4.8;
  const items = ents.map((e, i) => {
    const pts = e.t === 'C' ? [[e.c[0] - e.r, e.c[1] - e.r], [e.c[0] + e.r, e.c[1] + e.r]] : e.pts;
    return { ...e, i, bb: bboxOfPts(pts) };
  }).filter((e) => isFinite(e.bb.x0));

  // 1. seeds: closed outlines big enough to be a piece, outermost first
  const seeds = items
    .filter((e) => e.t === 'P' && e.closed)
    .filter((e) => { const w = e.bb.x1 - e.bb.x0, d = e.bb.y1 - e.bb.y0; return Math.min(w, d) >= 0.22 && Math.max(w, d) <= maxSide; })
    .sort((a, b) => area(b.bb) - area(a.bb));
  const pieces = [];
  for (const s of seeds) {
    // inside a bigger piece already: a detail of it
    if (pieces.some((p) => p.bb.x0 <= s.bb.x0 + 0.02 && p.bb.x1 >= s.bb.x1 - 0.02 && p.bb.y0 <= s.bb.y0 + 0.02 && p.bb.y1 >= s.bb.y1 - 0.02)) continue;
    pieces.push({ bb: { ...s.bb }, ents: [s], seed: s });
  }
  // 2. everything else: into the smallest piece containing its centre, otherwise leftovers
  const rest = [];
  const pieceOf = (e) => {
    let best = null;
    for (const p of pieces) if (centerIn(p.bb, e.bb) && (!best || area(p.bb) < area(best.bb))) best = p;
    return best;
  };
  for (const e of items) {
    if (pieces.some((p) => p.seed === e)) continue;
    const p = pieceOf(e);
    if (p) p.ents.push(e); else rest.push(e);
  }
  // 3. leftovers: connected clusters
  const par = rest.map((_, i) => i);
  const find = (i) => { while (par[i] !== i) { par[i] = par[par[i]]; i = par[i]; } return i; };
  const cell = 0.5, grid = new Map();
  rest.forEach((e, i) => {
    for (let gx = Math.floor((e.bb.x0 - 0.03) / cell); gx <= Math.floor((e.bb.x1 + 0.03) / cell); gx++)
      for (let gy = Math.floor((e.bb.y0 - 0.03) / cell); gy <= Math.floor((e.bb.y1 + 0.03) / cell); gy++) {
        const key = gx * 100003 + gy;
        const arr = grid.get(key);
        if (!arr) grid.set(key, [i]);
        else {
          for (const j of arr) if (overlap(rest[j].bb, e.bb, 0.03)) par[find(i)] = find(j);
          arr.push(i);
        }
      }
  });
  const clusters = new Map();
  rest.forEach((e, i) => { const r = find(i); if (!clusters.has(r)) clusters.set(r, []); clusters.get(r).push(e); });
  for (const list of clusters.values()) {
    const bb = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    for (const e of list) { bb.x0 = Math.min(bb.x0, e.bb.x0); bb.y0 = Math.min(bb.y0, e.bb.y0); bb.x1 = Math.max(bb.x1, e.bb.x1); bb.y1 = Math.max(bb.y1, e.bb.y1); }
    const w = bb.x1 - bb.x0, d = bb.y1 - bb.y0;
    if (Math.max(w, d) > maxSide || Math.min(w, d) < 0.12 && list.length < 3) continue;
    pieces.push({ bb, ents: list, seed: null });
  }

  // 4. classify
  const out = [];
  for (const p of pieces) {
    const w = p.bb.x1 - p.bb.x0, d = p.bb.y1 - p.bb.y0;
    const a = Math.min(w, d), b = Math.max(w, d);
    const lines = [], arcs = [], circles = [];
    for (const e of p.ents) {
      if (e.t === 'C') circles.push([e.c[0], e.c[1], e.r]);
      else if (e.t === 'A') arcs.push(e.pts);
      else {
        const n = e.closed ? e.pts.length : e.pts.length - 1;
        for (let i = 0; i < n; i++) {
          const q = e.pts[i], r = e.pts[(i + 1) % e.pts.length];
          lines.push([q[0], q[1], r[0], r[1]]);
        }
      }
    }
    // short parallel strokes inside a long cabinet = clothes rail / comb pattern
    const alongX = w >= d;
    let comb = 0;
    for (const [x1, y1, x2, y2] of lines) {
      const len = Math.hypot(x2 - x1, y2 - y1);
      if (len < 0.5 * a && len > 0.04) {
        const acrossLong = alongX ? Math.abs(x2 - x1) < 0.01 : Math.abs(y2 - y1) < 0.01;
        if (acrossLong) comb++;
      }
    }
    const small = circles.filter((c) => c[2] <= 0.12).length;
    let kind = 'generic';
    let bb = p.bb, L = lines, A = arcs, C = circles;
    // a bed has a big blanket arc; sinks, hobs and kitchen strips only have tiny ones
    const arcExt = Math.max(0, ...arcs.map((q) => { const t = bboxOfPts(q); return Math.max(t.x1 - t.x0, t.y1 - t.y0); }));
    if (arcs.length >= 2 && arcExt >= 0.55 && circles.length <= 6 && a >= 0.8 && b >= 1.8 && b <= 3.4) {
      // a bed, possibly clustered with its bedside tables: use the best matching closed outline
      let best = null;
      for (const e of p.ents) {
        if (e.t !== 'P' || !e.closed) continue;
        const ew = e.bb.x1 - e.bb.x0, ed = e.bb.y1 - e.bb.y0, ea = Math.min(ew, ed), eb = Math.max(ew, ed);
        if (ea >= 0.8 && ea <= 2.3 && eb >= 1.8 && eb <= 2.5 && (!best || area(e.bb) > area(best.bb))) best = e;
      }
      if (!best) {
        kind = 'bed';
        // outline not closed: fine when the whole piece already is bed-sized, otherwise furniture.js
        // looks for the bed rectangle inside the cluster
        if (!(a <= 2.3 && b <= 2.6)) { out.push({ kind, bb, lines, arcs, circles: [], needRect: true }); continue; }
      } else {
        kind = 'bed'; bb = best.bb;
        const ins = (x, y) => x >= bb.x0 - 0.03 && x <= bb.x1 + 0.03 && y >= bb.y0 - 0.03 && y <= bb.y1 + 0.03;
        L = lines.filter((l) => ins(l[0], l[1]) && ins(l[2], l[3]));
        A = arcs.filter((q) => q.every(([x, y]) => ins(x, y)));
        C = [];
      }
    }
    if (kind === 'generic') {
      if (comb >= 6 && a <= 0.95 && b >= 0.8) kind = 'wardrobe';
      else if (a >= 0.5 && a <= 0.7 && b <= 0.75 && small >= 4) kind = 'hob';
      else if (a >= 0.4 && a <= 0.85 && b >= 0.9 && b <= 4 && circles.length >= 2) kind = 'kitchen';
      else if (a >= 0.45 && a <= 0.85 && b >= 1.5 && b <= 4 && lines.length >= 10) kind = 'kitchen';
      else if (a <= 0.5 && b <= 0.9 && arcs.length >= 2 && circles.length <= 5) kind = b >= 0.5 && a <= 0.42 ? 'toilet' : 'sink';
      else if (a <= 0.65 && b <= 0.75 && lines.length <= 8) kind = 'nightstand';
    }
    out.push({ kind, bb, lines: L, arcs: A, circles: C, alongX: (bb.x1 - bb.x0) >= (bb.y1 - bb.y0) });
  }
  return out;
}
