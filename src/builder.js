import * as THREE from 'three';
import { detectSwingDoors, buildDoorMeshes } from './doors.js';
import { buildFurniture } from './furniture.js';

export const DEFAULT_SETTINGS = {
  wallHeight: 2.7,
  windowSill: 0.9,
  windowHead: 2.1,
  doorHeight: 2.1,
  thinThickness: 0.1,   // thickness for single (unpaired) wall lines
  pairMin: 0.06,        // two parallel lines closer than this are not a wall
  pairMax: 0.6,         // ... and further than this either
  unitOverride: 'auto', // 'auto' | 'mm' | 'cm' | 'm'
  skirting: true,
};

const UNIT_FACTORS = { mm: 0.001, cm: 0.01, m: 1 };

// ------------------------------------------------------------------ geometry accumulator
class Mesher {
  constructor() { this.pos = []; this.nor = []; this.uv = []; this.idx = []; }

  // a, b, c, d: [x,y,z] in three-space, listed around the quad. `ref` is a point inside the solid so
  // the quad is always wound to face away from it. uvs: 4 x [u,v].
  quad(a, b, c, d, uvs, ref) {
    const e1 = sub(b, a), e2 = sub(c, a);
    let n = cross(e1, e2);
    const l = Math.hypot(n[0], n[1], n[2]);
    if (l < 1e-12) return;
    n = [n[0] / l, n[1] / l, n[2] / l];
    const cx = (a[0] + b[0] + c[0] + d[0]) / 4 - ref[0];
    const cy = (a[1] + b[1] + c[1] + d[1]) / 4 - ref[1];
    const cz = (a[2] + b[2] + c[2] + d[2]) / 4 - ref[2];
    let v = [a, b, c, d], t = uvs;
    if (n[0] * cx + n[1] * cy + n[2] * cz < 0) {
      v = [a, d, c, b]; t = [uvs[0], uvs[3], uvs[2], uvs[1]];
      n = [-n[0], -n[1], -n[2]];
    }
    const base = this.pos.length / 3;
    for (let i = 0; i < 4; i++) {
      this.pos.push(...v[i]); this.nor.push(...n); this.uv.push(...t[i]);
    }
    this.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  // Prism over a plan quad (p0,p1,p2,p3 = [x,y] in plan coords, going around) from height z0 to z1.
  prism(p, z0, z1, { top = true, bottom = false } = {}) {
    const P = (q, z) => [q[0], z, -q[1]];
    let cx = 0, cy = 0;
    for (const q of p) { cx += q[0]; cy += q[1]; }
    const ref = [cx / 4, (z0 + z1) / 2, -cy / 4];
    let dist = 0;
    for (let i = 0; i < 4; i++) {
      const a = p[i], b = p[(i + 1) % 4];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 1e-6) { continue; }
      this.quad(P(a, z0), P(b, z0), P(b, z1), P(a, z1),
        [[dist, z0], [dist + len, z0], [dist + len, z1], [dist, z1]], ref);
      dist += len;
    }
    if (top) this.quad(P(p[0], z1), P(p[1], z1), P(p[2], z1), P(p[3], z1), p.map((q) => [q[0], q[1]]), ref);
    if (bottom) this.quad(P(p[0], z0), P(p[1], z0), P(p[2], z0), P(p[3], z0), p.map((q) => [q[0], q[1]]), ref);
  }

  build() {
    if (!this.idx.length) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    return g;
  }
}
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

// ------------------------------------------------------------------ wall pairing
// Drawn walls are usually two parallel lines. Find those pairs and turn each into one solid wall.
function pairWalls(segs, minD, maxD) {
  const cell = 1;
  const grid = new Map();
  const key = (i, j) => `${i},${j}`;
  segs.forEach((s, idx) => {
    const x0 = Math.floor((Math.min(s.x1, s.x2) - maxD) / cell), x1 = Math.floor((Math.max(s.x1, s.x2) + maxD) / cell);
    const y0 = Math.floor((Math.min(s.y1, s.y2) - maxD) / cell), y1 = Math.floor((Math.max(s.y1, s.y2) + maxD) / cell);
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > 4000) return; // absurdly long segment: skip pairing
    for (let i = x0; i <= x1; i++) for (let j = y0; j <= y1; j++) {
      const k = key(i, j);
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k).push(idx);
    }
  });

  const covered = segs.map(() => []);
  const solids = [];
  const seen = new Set();
  for (const list of grid.values()) {
    for (let a = 0; a < list.length; a++) {
      for (let b = a + 1; b < list.length; b++) {
        const i = Math.min(list[a], list[b]), j = Math.max(list[a], list[b]);
        const pk = i * 1e7 + j;
        if (seen.has(pk)) continue;
        seen.add(pk);
        const A = segs[i], B = segs[j];
        if (A.len < 0.05 || B.len < 0.05) continue;
        const sinT = A.ux * B.uy - A.uy * B.ux;
        if (Math.abs(sinT) > 0.035) continue;
        const dxm = B.x1 - A.x1, dym = B.y1 - A.y1;
        const d = A.ux * dym - A.uy * dxm; // signed perpendicular distance of B from A
        const dist = Math.abs(d);
        if (dist < minD || dist > maxD) continue;
        const t0 = dxm * A.ux + dym * A.uy;
        const t1 = (B.x2 - A.x1) * A.ux + (B.y2 - A.y1) * A.uy;
        const lo = Math.max(0, Math.min(t0, t1)), hi = Math.min(A.len, Math.max(t0, t1));
        if (hi - lo < 0.05) continue;
        const dirDot = B.ux * A.ux + B.uy * A.uy; // +-1
        const onB = (t) => {
          const s = (t - t0) / dirDot;
          return [B.x1 + B.ux * s, B.y1 + B.uy * s];
        };
        const pa = (t) => [A.x1 + A.ux * t, A.y1 + A.uy * t];
        solids.push({ p: [pa(lo), pa(hi), onB(hi), onB(lo)], side: Math.sign(d), A, lo, hi, dist, i, j });
        covered[i].push([lo, hi]);
        // coverage along B (in B's own parameter)
        const sB0 = (lo - t0) / dirDot, sB1 = (hi - t0) / dirDot;
        covered[j].push([Math.max(0, Math.min(sB0, sB1)), Math.min(B.len, Math.max(sB0, sB1))]);
      }
    }
  }
  return { solids, covered };
}

function uncovered(len, intervals) {
  if (!intervals.length) return [[0, len]];
  const sorted = intervals.slice().sort((a, b) => a[0] - b[0]);
  const out = [];
  let cur = 0;
  for (const [a, b] of sorted) {
    if (a > cur + 0.03) out.push([cur, a]);
    cur = Math.max(cur, b);
  }
  if (cur < len - 0.03) out.push([cur, len]);
  return out;
}

// Without room outlines, floors and ceilings are made per building: wall segments that lie within
// 1.5 m of each other form one building, and its bounding rectangle becomes the floor.
function footprints(segs) {
  const cell = 0.5, R = 3;
  const occ = new Map();
  const touch = (x, y) => {
    const i = Math.floor(x / cell), j = Math.floor(y / cell), k = `${i},${j}`;
    let c = occ.get(k);
    if (!c) { c = { i, j, minX: x, maxX: x, minY: y, maxY: y, seen: false }; occ.set(k, c); }
    c.minX = Math.min(c.minX, x); c.maxX = Math.max(c.maxX, x);
    c.minY = Math.min(c.minY, y); c.maxY = Math.max(c.maxY, y);
  };
  for (const s of segs) {
    const n = Math.max(1, Math.ceil(s.len / 0.25));
    for (let t = 0; t <= n; t++) touch(s.x1 + ((s.x2 - s.x1) * t) / n, s.y1 + ((s.y2 - s.y1) * t) / n);
  }
  const out = [];
  for (const start of occ.values()) {
    if (start.seen) continue;
    start.seen = true;
    const stack = [start];
    const box = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
    while (stack.length) {
      const c = stack.pop();
      box.minX = Math.min(box.minX, c.minX); box.maxX = Math.max(box.maxX, c.maxX);
      box.minY = Math.min(box.minY, c.minY); box.maxY = Math.max(box.maxY, c.maxY);
      for (let di = -R; di <= R; di++) for (let dj = -R; dj <= R; dj++) {
        const n = occ.get(`${c.i + di},${c.j + dj}`);
        if (n && !n.seen) { n.seen = true; stack.push(n); }
      }
    }
    if (box.maxX - box.minX >= 3 && box.maxY - box.minY >= 3) {
      out.push([[box.minX, box.minY], [box.maxX, box.minY], [box.maxX, box.maxY], [box.minX, box.maxY]]);
    }
  }
  return out;
}

// ------------------------------------------------------------------ main builder
export function buildModel(plan, materials, userSettings = {}) {
  const S = { ...DEFAULT_SETTINGS, ...userSettings };
  const k = S.unitOverride !== 'auto' ? UNIT_FACTORS[S.unitOverride] : plan.scale;
  const cx = ((plan.bbox.minX + plan.bbox.maxX) / 2) * k;
  const cy = ((plan.bbox.minY + plan.bbox.maxY) / 2) * k;
  const H = S.wallHeight;

  // a layer switched off in the panel counts as ignored
  const effRole = (l) => (l.visible === false ? 'ignore' : l.role);
  const roleOf = new Map(plan.layers.map((l) => [l.name, effRole(l)]));
  const roleSet = new Set(plan.layers.map(effRole));
  const conv = (s) => {
    const x1 = s.x1 * k - cx, y1 = s.y1 * k - cy, x2 = s.x2 * k - cx, y2 = s.y2 * k - cy;
    const len = Math.hypot(x2 - x1, y2 - y1);
    return { x1, y1, x2, y2, len, ux: len ? (x2 - x1) / len : 1, uy: len ? (y2 - y1) / len : 0, curve: s.curve };
  };

  const walls = [], windows = [], doors = [], openings = [];
  for (const s of plan.segments) {
    const role = roleOf.get(s.layer);
    if (!role || role === 'ignore' || role === 'room') continue;
    const c = conv(s);
    if (c.len < 0.02) continue;
    if (role === 'wall') walls.push(c);
    else if (c.curve) continue;                  // door swing arcs and round window symbols
    else if (role === 'opening') { if (c.len >= 0.5) openings.push(c); }
    else if (role === 'window') windows.push(c);
    else if (role === 'door') { if (c.len >= 0.5 && c.len <= 2.6) doors.push({ ...c, kind: 'gap' }); }
  }

  // Solid walls from line pairs (needed early: doors are matched against them)
  const { solids, covered } = pairWalls(walls, S.pairMin, S.pairMax);

  // Combined door/window layer. The drawing only shows doors here (arcs = swing doors) plus rectangles
  // (two long parallel lines) lying on a wall: those are glazed doors / shop entrances.
  const swingDoors = [], glassDoors = [];
  if (roleSet.has('opening') || roleSet.has('door')) {
    // swing doors from their arcs
    const wallAxes = solids.map((s) => ({
      x1: (s.p[0][0] + s.p[3][0]) / 2, y1: (s.p[0][1] + s.p[3][1]) / 2,
      x2: (s.p[1][0] + s.p[2][0]) / 2, y2: (s.p[1][1] + s.p[2][1]) / 2, thick: s.dist,
    }));
    walls.forEach((w, i) => { if (!covered[i].length) wallAxes.push({ x1: w.x1, y1: w.y1, x2: w.x2, y2: w.y2, thick: S.thinThickness }); });
    const arcsM = (plan.arcs ?? [])
      .filter((a) => { const r = roleOf.get(a.layer); return r === 'opening' || r === 'door'; })
      .map((a) => ({
        cx: a.cx * k - cx, cy: a.cy * k - cy, r: a.r * k, ccw: a.ccw, sweep: a.sweep,
        p0: [a.p0[0] * k - cx, a.p0[1] * k - cy], p1: [a.p1[0] * k - cx, a.p1[1] * k - cy],
      }));
    const leaves = [...openings, ...doors].map((l) => ({ x1: l.x1, y1: l.y1, x2: l.x2, y2: l.y2 }));
    swingDoors.push(...detectSwingDoors(arcsM, wallAxes, leaves));
  }
  if (openings.length) {
    const wallEnds = [];
    for (const w of walls) wallEnds.push([w.x1, w.y1], [w.x2, w.y2]);
    const near = (q) => wallEnds.some((e) => Math.abs(e[0] - q[0]) < 0.12 && Math.abs(e[1] - q[1]) < 0.12);
    // the rectangle's long line lies on top of a wall line (wall drawn continuous behind it)
    const overlapsWall = (p) => walls.some((w) => {
      if (Math.abs(w.ux * p.A.uy - w.uy * p.A.ux) > 0.035) return false;
      const d = Math.abs(p.A.ux * (w.y1 - p.A.y1) - p.A.uy * (w.x1 - p.A.x1));
      if (d > 0.06 && Math.abs(d - p.dist) > 0.06) return false;
      const t0 = (w.x1 - p.A.x1) * p.A.ux + (w.y1 - p.A.y1) * p.A.uy;
      const t1 = (w.x2 - p.A.x1) * p.A.ux + (w.y2 - p.A.y1) * p.A.uy;
      const ov = Math.min(p.hi, Math.max(t0, t1)) - Math.max(p.lo, Math.min(t0, t1));
      return ov > 0.5 * (p.hi - p.lo);
    });
    const { solids: pairs } = pairWalls(openings, 0.15, 0.6);
    for (const p of pairs) {
      if (p.hi - p.lo < 0.6 || !(p.p.some(near) || overlapsWall(p))) continue;
      const a = [(p.p[0][0] + p.p[3][0]) / 2, (p.p[0][1] + p.p[3][1]) / 2];
      const b = [(p.p[1][0] + p.p[2][0]) / 2, (p.p[1][1] + p.p[2][1]) / 2];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      glassDoors.push({ kind: 'glass', x1: a[0], y1: a[1], x2: b[0], y2: b[1], len, ux: (b[0] - a[0]) / len, uy: (b[1] - a[1]) / len, half: p.dist / 2, cut: true });
    }
  }
  const doorList = [...doors, ...swingDoors, ...glassDoors];

  const colliders = []; // {x1,y1,x2,y2,r}  (plan metres, centred)
  const wallMesh = new Mesher();
  const trimMesh = new Mesher();
  const glassMesh = new Mesher();
  const frameMesh = new Mesher();
  const thresholdFloor = new Mesher();
  const thresholdCeiling = new Mesher();

  // ---- solid walls from line pairs
  const cutters = [...windows, ...doorList].filter((w) => w.cut);
  const lerp2 = (u, v, t) => [u[0] + (v[0] - u[0]) * t, u[1] + (v[1] - u[1]) * t];
  for (const s of solids) {
    const L = s.hi - s.lo;
    const mx = (s.p[0][0] + s.p[3][0]) / 2, my = (s.p[0][1] + s.p[3][1]) / 2;
    const cuts = [];
    for (const w of cutters) {
      if (Math.abs(w.ux * s.A.uy - w.uy * s.A.ux) > 0.035) continue;
      const off = Math.abs((w.x1 - mx) * -s.A.uy + (w.y1 - my) * s.A.ux);
      if (off > 0.1 || Math.abs(w.half * 2 - s.dist) > 0.12) continue;
      const t0 = (w.x1 - mx) * s.A.ux + (w.y1 - my) * s.A.uy;
      const t1 = (w.x2 - mx) * s.A.ux + (w.y2 - my) * s.A.uy;
      const lo = Math.max(0, Math.min(t0, t1)), hi = Math.min(L, Math.max(t0, t1));
      if (hi - lo > 0.05) cuts.push([lo, hi]);
    }
    for (const [a, b] of uncovered(L, cuts)) {
      if (b - a < 0.03) continue;
      const q = [lerp2(s.p[0], s.p[1], a / L), lerp2(s.p[0], s.p[1], b / L), lerp2(s.p[3], s.p[2], b / L), lerp2(s.p[3], s.p[2], a / L)];
      wallMesh.prism(q, 0, H);
      colliders.push({
        x1: (q[0][0] + q[3][0]) / 2, y1: (q[0][1] + q[3][1]) / 2,
        x2: (q[1][0] + q[2][0]) / 2, y2: (q[1][1] + q[2][1]) / 2, r: s.dist / 2,
      });
      if (S.skirting) {
        const e = 0.012;
        const nA = [-s.A.uy * s.side, s.A.ux * s.side]; // direction from A towards B
        trimMesh.prism([
          [q[0][0] - nA[0] * e, q[0][1] - nA[1] * e], [q[1][0] - nA[0] * e, q[1][1] - nA[1] * e],
          [q[2][0] + nA[0] * e, q[2][1] + nA[1] * e], [q[3][0] + nA[0] * e, q[3][1] + nA[1] * e],
        ], 0, 0.09, { top: true });
      }
    }
  }
  // ---- unpaired remainders as thin walls
  const thin = S.thinThickness / 2;
  const thinBox = (s, a, b, z0, z1, mesh, half = s.half ?? thin) => {
    const nx = -s.uy * half, ny = s.ux * half;
    const p0 = [s.x1 + s.ux * a, s.y1 + s.uy * a], p1 = [s.x1 + s.ux * b, s.y1 + s.uy * b];
    mesh.prism([[p0[0] - nx, p0[1] - ny], [p1[0] - nx, p1[1] - ny], [p1[0] + nx, p1[1] + ny], [p0[0] + nx, p0[1] + ny]], z0, z1);
    return [p0, p1];
  };
  walls.forEach((s, i) => {
    for (const [a, b] of uncovered(s.len, covered[i])) {
      if (b - a < 0.03) continue;
      const [p0, p1] = thinBox(s, a, b, 0, H, wallMesh);
      colliders.push({ x1: p0[0], y1: p0[1], x2: p1[0], y2: p1[1], r: thin });
    }
  });

  // ---- windows: sill + head wall pieces, glass in between
  for (const s of windows) {
    thinBox(s, 0, s.len, 0, S.windowSill, wallMesh);
    thinBox(s, 0, s.len, S.windowHead, H, wallMesh);
    const fr = 0.035;
    thinBox(s, 0, s.len, S.windowSill, S.windowSill + 0.05, frameMesh, fr);
    thinBox(s, 0, s.len, S.windowHead - 0.05, S.windowHead, frameMesh, fr);
    thinBox(s, 0, 0.05, S.windowSill, S.windowHead, frameMesh, fr);
    thinBox(s, s.len - 0.05, s.len, S.windowSill, S.windowHead, frameMesh, fr);
    if (s.len > 1.6) thinBox(s, s.len / 2 - 0.025, s.len / 2 + 0.025, S.windowSill, S.windowHead, frameMesh, fr * 0.8);
    thinBox(s, 0.05, s.len - 0.05, S.windowSill + 0.05, S.windowHead - 0.05, glassMesh, 0.004);
    colliders.push({ x1: s.x1, y1: s.y1, x2: s.x2, y2: s.y2, r: s.half ?? 0.06 });
  }
  // ---- doors: wall above the opening (lintel) and floor/ceiling under it; leaves are separate meshes
  for (const s of doorList) {
    const hD = s.kind === 'glass' ? Math.max(S.doorHeight, 2.2) : S.doorHeight;
    thinBox(s, 0, s.len, hD, H, wallMesh);
    if (s.kind === 'gap') {
      thinBox(s, -0.04, 0.04, 0, S.doorHeight, frameMesh, thin);
      thinBox(s, s.len - 0.04, s.len + 0.04, 0, S.doorHeight, frameMesh, thin);
    }
    const hw = s.half != null ? s.half + 0.06 : 0.3;
    const nx = -s.uy * hw, ny = s.ux * hw;
    const strip = [[s.x1 - nx, s.y1 - ny], [s.x2 - nx, s.y2 - ny], [s.x2 + nx, s.y2 + ny], [s.x1 + nx, s.y1 + ny]];
    thresholdFloor.prism(strip, -0.01, 0, { top: true });
    thresholdCeiling.prism(strip, H - 0.01, H, { top: true });
  }

  // ---- floor and ceiling
  const roomShapes = [];
  for (const o of plan.outlines) {
    if (roleOf.get(o.layer) !== 'room') continue;
    const pts = o.pts.map(([x, y]) => [x * k - cx, y * k - cy]);
    if (pts.length < 3) continue;
    let area = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      area += a[0] * b[1] - b[0] * a[1];
    }
    if (Math.abs(area) < 1) continue; // < 0.5 m2: not a room
    if (area < 0) pts.reverse();
    roomShapes.push(pts);
  }
  const wallBounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const s of [...walls, ...windows, ...doorList]) {
    wallBounds.minX = Math.min(wallBounds.minX, s.x1, s.x2); wallBounds.maxX = Math.max(wallBounds.maxX, s.x1, s.x2);
    wallBounds.minY = Math.min(wallBounds.minY, s.y1, s.y2); wallBounds.maxY = Math.max(wallBounds.maxY, s.y1, s.y2);
  }
  if (!roomShapes.length && Number.isFinite(wallBounds.minX)) {
    for (const r of footprints([...walls, ...windows, ...doorList])) roomShapes.push(r);
  }
  const floorGeos = roomShapes.map((pts) => {
    const shape = new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y)));
    const g = new THREE.ShapeGeometry(shape);
    g.rotateX(-Math.PI / 2);
    return g;
  });

  // ---- assemble
  const group = new THREE.Group();
  const add = (geo, mat, { cast = true, receive = true, name } = {}) => {
    if (!geo) return null;
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = cast; m.receiveShadow = receive; m.name = name ?? '';
    group.add(m);
    return m;
  };
  add(wallMesh.build(), materials.wall, { name: 'walls' });
  add(trimMesh.build(), materials.trim, { name: 'skirting' });
  add(frameMesh.build(), materials.frame, { name: 'frames' });
  add(thresholdFloor.build(), materials.floor, { cast: false, name: 'thresholds' });
  add(thresholdCeiling.build(), materials.ceiling, { name: 'ceiling-thresholds' });
  add(glassMesh.build(), materials.glass, { cast: false, receive: false, name: 'glass' });
  for (const g of floorGeos) {
    add(g, materials.floor, { cast: false, name: 'floor' });
    const c = g.clone();
    c.translate(0, H, 0);
    add(c, materials.ceiling, { cast: true, receive: true, name: 'ceiling' });
  }

  const doorMeshes = buildDoorMeshes(doorList, materials, S);
  group.add(doorMeshes.group);
  const furniture = buildFurniture(plan, roleOf, k, cx, cy, materials);
  group.add(furniture.group);
  colliders.push(...furniture.colliders);

  const bounds = new THREE.Box3().setFromObject(group);
  // Rooms: centroid for lights and a good starting position.
  const rooms = roomShapes.map((pts) => {
    let x = 0, y = 0;
    for (const p of pts) { x += p[0]; y += p[1]; }
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of pts) { minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]); minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]); }
    return { x: x / pts.length, y: y / pts.length, w: maxX - minX, d: maxY - minY, minX, minY };
  });

  return {
    group, colliders, bounds, rooms, wallHeight: H,
    update: doorMeshes.update,
    doors: doorList,
    stats: {
      walls: walls.length, solids: solids.length, windows: windows.length, doors: doorList.length,
      swing: swingDoors.length, glass: glassDoors.length, furniture: furniture.count, rooms: roomShapes.length,
    },
  };
}
