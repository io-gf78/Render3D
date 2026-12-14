import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { groupLoose } from './loose.js';

// Furniture comes from the drawing's blocks. A block is only 2D linework, so each one is turned into
// simple 3D volumes: beds and shelving are recognised by name, everything else by the rectangles
// found in its lines (cushions, table tops, seats...), extruded to typical heights.

const BED_RE = /bed|letto|lett[io]\b|cama|кроват/i;
const SHELF_RE = /shelf|rack|scaff|gondol|espos|shelv/i;
// name archetypes: block name -> shape (anything else is read from its linework)
const NAME_KINDS = [
  ['toilet', /\bwc\b|toilet|water|vaso|sanitar/i],
  ['sink', /bidet|lavabo|lavand|sink|basin|washbasin|lavell/i],
  ['hob', /hob|fornell|piano.?cottura|cooktop/i],
  ['kitchen', /cucina|kitchen|cottura/i],
  ['fridge', /frigo|fridge|refrig/i],
  ['washer', /lavatrice|washer|lavastov|dishwash|asciug/i],
  ['wardrobe', /armadio|wardrobe|closet|guardaroba|cabina/i],
  ['nightstand', /comodino|nightstand|bedside|cassettiera|drawer|cabinet|credenza|mobile\b/i],
  ['shower', /doccia|shower/i],
  ['bath', /vasca|bath\b|bathtub|tub\b/i],
  ['tv', /\btv\b|televis/i],
];

const PRODUCT_COLORS = ['#d62d20', '#f5c518', '#1e63c9', '#2f9e44', '#f2f2f2', '#ff8c1a', '#8e44ad', '#e84a8a', '#7a5238', '#00a5b8'];

function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

// ------------------------------------------------------------------ spec helpers
// A spec is a box in the block's own metre frame: centre (cx, cy), size (sx, sy), heights z0..z1,
// optional rotation about the vertical axis, a material name and an optional colour.
const B = (specs, x0, x1, y0, y1, z0, z1, mat, extra = {}) => {
  if (x1 - x0 < 1e-4 || y1 - y0 < 1e-4 || z1 - z0 < 1e-4) return;
  specs.push({ cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, sx: x1 - x0, sy: y1 - y0, z0, z1, rot: 0, mat, ...extra });
};

const CY = (specs, cx, cy, r, z0, z1, mat) => {
  if (r < 0.004 || z1 - z0 < 1e-4) return;
  specs.push({ cx, cy, sx: r * 2, sy: r * 2, z0, z1, rot: 0, mat, cyl: true });
};

// ------------------------------------------------------------------ rectangle detection
function makeSnap(tol = 0.006) {
  const reps = [];
  return (v) => {
    for (const r of reps) if (Math.abs(r - v) <= tol) return r;
    reps.push(v);
    return v;
  };
}
function mergeIv(list, gap = 0.012) {
  const s = list.slice().sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const iv of s) {
    const last = out[out.length - 1];
    if (last && iv[0] <= last[1] + gap) last[1] = Math.max(last[1], iv[1]);
    else out.push([iv[0], iv[1]]);
  }
  return out;
}
function cover(ivs, a, b) {
  if (!ivs) return 0;
  let c = 0;
  // lines stop short of rounded corners: forgive up to 4.5 cm at each end
  for (const [s, e] of ivs) { const lo = Math.max(s - 0.045, a), hi = Math.min(e + 0.045, b); if (hi > lo) c += hi - lo; }
  return Math.min(1, c / (b - a));
}

export function detectRects(lines) {
  const snapX = makeSnap(), snapY = makeSnap();
  const H = new Map(), V = new Map();
  for (const [x1, y1, x2, y2] of lines) {
    const dx = x2 - x1, dy = y2 - y1;
    if (Math.abs(dy) < 0.004 && Math.abs(dx) > 0.012) {
      const y = snapY((y1 + y2) / 2);
      if (!H.has(y)) H.set(y, []);
      H.get(y).push([Math.min(x1, x2), Math.max(x1, x2)]);
    } else if (Math.abs(dx) < 0.004 && Math.abs(dy) > 0.012) {
      const x = snapX((x1 + x2) / 2);
      if (!V.has(x)) V.set(x, []);
      V.get(x).push([Math.min(y1, y2), Math.max(y1, y2)]);
    }
  }
  for (const [k, v] of H) H.set(k, mergeIv(v));
  for (const [k, v] of V) V.set(k, mergeIv(v));
  const Xs = [...V.keys()].sort((a, b) => a - b), Ys = [...H.keys()].sort((a, b) => a - b);
  if (Xs.length > 45 || Ys.length > 45) return null;

  const rects = [];
  for (let i = 0; i < Xs.length; i++) for (let j = i + 1; j < Xs.length; j++) {
    const x0 = Xs[i], x1 = Xs[j];
    if (x1 - x0 < 0.04) continue;
    for (let k = 0; k < Ys.length; k++) for (let l = k + 1; l < Ys.length; l++) {
      const y0 = Ys[k], y1 = Ys[l];
      if (y1 - y0 < 0.04) continue;
      if (cover(H.get(y0), x0, x1) < 0.96 || cover(H.get(y1), x0, x1) < 0.96) continue;
      if (cover(V.get(x0), y0, y1) < 0.96 || cover(V.get(x1), y0, y1) < 0.96) continue;
      // subdivided: a line crosses the whole rectangle
      let sub = false;
      for (const x of Xs) if (x > x0 + 0.015 && x < x1 - 0.015 && cover(V.get(x), y0, y1) >= 0.9) { sub = true; break; }
      if (!sub) for (const y of Ys) if (y > y0 + 0.015 && y < y1 - 0.015 && cover(H.get(y), x0, x1) >= 0.9) { sub = true; break; }
      rects.push({ x0, x1, y0, y1, w: x1 - x0, d: y1 - y0, area: (x1 - x0) * (y1 - y0), sub });
    }
  }
  return rects;
}

const inside = (A, B2, e = 0.012) => A.x0 <= B2.x0 + e && A.x1 >= B2.x1 - e && A.y0 <= B2.y0 + e && A.y1 >= B2.y1 - e;

// ------------------------------------------------------------------ archetypes (block frame, metres)
function bboxOf(lines) {
  const b = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };
  for (const [x1, y1, x2, y2] of lines) {
    b.x0 = Math.min(b.x0, x1, x2); b.x1 = Math.max(b.x1, x1, x2);
    b.y0 = Math.min(b.y0, y1, y2); b.y1 = Math.max(b.y1, y1, y2);
  }
  return b;
}

// Maps (u along the long side from "start", v across) to block coordinates.
function lengthFrame(bb, headAtMax) {
  const alongX = (bb.x1 - bb.x0) >= (bb.y1 - bb.y0);
  const L = alongX ? bb.x1 - bb.x0 : bb.y1 - bb.y0;
  const W = alongX ? bb.y1 - bb.y0 : bb.x1 - bb.x0;
  const cv = alongX ? (bb.y0 + bb.y1) / 2 : (bb.x0 + bb.x1) / 2;
  const mk = (specs, u0, u1, v0, v1, z0, z1, mat, extra) => {
    const a = headAtMax ? (alongX ? bb.x1 - u1 : bb.y1 - u1) : (alongX ? bb.x0 + u0 : bb.y0 + u0);
    const b2 = headAtMax ? (alongX ? bb.x1 - u0 : bb.y1 - u0) : (alongX ? bb.x0 + u1 : bb.y0 + u1);
    if (alongX) B(specs, a, b2, cv + v0, cv + v1, z0, z1, mat, extra);
    else B(specs, cv + v0, cv + v1, a, b2, z0, z1, mat, extra);
  };
  return { L, W, mk, alongX, cv };
}

function bedTemplate(lines, arcs) {
  const bb = bboxOf(lines);
  const alongX = (bb.x1 - bb.x0) >= (bb.y1 - bb.y0);
  // head end = the side where the drawing has its arcs (folded sheet / pillows)
  let sum = 0, n = 0;
  for (const poly of arcs) for (const p of poly) { sum += alongX ? p[0] : p[1]; n++; }
  const mid = alongX ? (bb.x0 + bb.x1) / 2 : (bb.y0 + bb.y1) / 2;
  const headAtMax = n ? sum / n >= mid : true;
  const f = lengthFrame(bb, headAtMax);
  const { L, W, mk } = f;
  const specs = [];
  const hw = W / 2;
  mk(specs, 0.0, 0.07, -hw, hw, 0, 0.95, 'woodDark');                 // headboard
  mk(specs, L - 0.05, L, -hw, hw, 0, 0.5, 'woodDark');                // footboard
  mk(specs, 0.07, L - 0.05, -hw, hw, 0.12, 0.3, 'woodDark');          // frame
  mk(specs, 0.07, L - 0.05, -hw + 0.04, -hw + 0.07, 0, 0.12, 'woodDark'); // legs / side rails
  mk(specs, 0.07, L - 0.05, hw - 0.07, hw - 0.04, 0, 0.12, 'woodDark');
  mk(specs, 0.08, L - 0.06, -hw + 0.03, hw - 0.03, 0.3, 0.52, 'mattress');
  mk(specs, 0.14, 0.14 + 0.32, -hw * 0.82, hw * 0.82, 0.52, 0.64, 'bedding'); // pillow
  mk(specs, 0.14 + 0.5, L - 0.06, -hw + 0.0, hw - 0.0, 0.5, 0.58, 'bedding'); // duvet
  const cols = [{ x0: bb.x0, x1: bb.x1, y0: bb.y0, y1: bb.y1 }];
  return { specs, cols };
}

function shelfTemplate(lines, seed) {
  const bb = bboxOf(lines);
  const f = lengthFrame(bb, false);
  const { L, W, mk } = f;
  const hw = W / 2, top = 1.8;
  const specs = [];
  const bays = Math.max(1, Math.round(L / 1.3));
  mk(specs, 0.02, L - 0.02, -hw + 0.01, hw - 0.01, 0, 0.1, 'metal');
  mk(specs, 0.02, L - 0.02, -0.012, 0.012, 0.1, top, 'metal');
  for (let i = 0; i <= bays; i++) {
    const u = (L * i) / bays;
    mk(specs, Math.max(0, u - 0.02), Math.min(L, u + 0.02), -hw, hw, 0, top, 'metal');
  }
  const rand = rng(seed);
  const levels = 5;
  for (let lv = 0; lv < levels; lv++) {
    const z = 0.16 + lv * 0.37;
    for (const side of [1, -1]) {
      const v0 = side > 0 ? 0.012 : -(hw - 0.01), v1 = side > 0 ? hw - 0.01 : -0.012;
      mk(specs, 0.02, L - 0.02, v0, v1, z, z + 0.03, 'metal');
      // stocked products
      let u = 0.07;
      while (u < L - 0.1) {
        const w = 0.09 + rand() * 0.11;
        if (u + w > L - 0.07) break;
        if (rand() > 0.08) {
          const h = 0.14 + rand() * 0.15;
          const depth = Math.min(hw - 0.07, 0.14 + rand() * 0.1);
          const front = hw - 0.04;
          const pv0 = side > 0 ? front - depth : -front, pv1 = side > 0 ? front : -(front - depth);
          mk(specs, u, u + w, pv0, pv1, z + 0.03, z + 0.03 + h, 'product', { color: PRODUCT_COLORS[Math.floor(rand() * PRODUCT_COLORS.length)] });
        }
        u += w + 0.008 + rand() * 0.02;
      }
    }
  }
  return { specs, cols: [{ x0: bb.x0, x1: bb.x1, y0: bb.y0, y1: bb.y1 }] };
}

function genericTemplate(lines, arcs) {
  const bb = bboxOf(lines);
  const rects = detectRects(lines);
  const specs = [], cols = [];
  if (!rects || !rects.length) {
    B(specs, bb.x0, bb.x1, bb.y0, bb.y1, 0, 0.5, 'woodDark');
    cols.push({ ...bb });
    return { specs, cols };
  }
  const BASE = 0.4, SEAT = 0.47;
  const comp = rects.filter((r) => r.sub);
  const maxComp = comp.filter((c) => !comp.some((o) => o !== c && o.area > c.area * 1.02 && inside(o, c)));
  const plain = rects.filter((r) => !r.sub && Math.min(r.w, r.d) >= 0.04).sort((a, b) => b.area - a.area);

  for (const c of maxComp) {
    B(specs, c.x0, c.x1, c.y0, c.y1, 0, BASE, 'fabric');
    cols.push(c);
  }
  const placed = []; // rectangles already extruded, with their top height
  const seats = [];
  for (const r of plain) {
    const a = Math.min(r.w, r.d), b = Math.max(r.w, r.d);
    let z0 = 0;
    const inComp = maxComp.some((c) => inside(c, r));
    if (inComp) z0 = BASE;
    // seats drawn inside a table outline are tucked under it, anything else stacks on its container
    for (const p of placed) if (p.kind !== 'table' && p.top > z0 && inside(p, r) && p.area > r.area * 1.02) z0 = p.top;
    let top, mat = inComp ? 'fabric' : 'woodDark';
    if (a < 0.16) { top = b > 1.0 ? 0.85 : 0.7; mat = 'fabric'; }
    else if (r.area >= 1.1 && a >= 0.7 && !inComp) {
      // table: slab on four legs
      B(specs, r.x0, r.x1, r.y0, r.y1, 0.72, 0.76, 'woodDark');
      const lg = 0.05, ins = 0.05;
      for (const [lx, ly] of [[r.x0 + ins, r.y0 + ins], [r.x1 - ins - lg, r.y0 + ins], [r.x0 + ins, r.y1 - ins - lg], [r.x1 - ins - lg, r.y1 - ins - lg]]) {
        B(specs, lx, lx + lg, ly, ly + lg, 0, 0.72, 'woodDark');
      }
      cols.push(r);
      placed.push({ ...r, top: 0.76, kind: 'table' });
      continue;
    } else if (r.area >= 1.1) { top = 0.9; mat = 'woodDark'; }
    else { top = SEAT; seats.push(r); }
    if (top <= z0 + 0.01) top = z0 + 0.012;
    B(specs, r.x0, r.x1, r.y0, r.y1, z0, top, mat);
    placed.push({ ...r, top });
    if (!inComp && a >= 0.2 && top >= 0.4) cols.push(r);
  }
  // chair backs: arcs next to a free-standing seat
  for (const poly of arcs) {
    if (poly.length < 3) continue;
    const p0 = poly[0], p1 = poly[poly.length - 1];
    const chord = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
    if (chord < 0.25) continue;
    const mp = poly[Math.floor(poly.length / 2)];
    const near = seats.some((r) => mp[0] > r.x0 - 0.5 && mp[0] < r.x1 + 0.5 && mp[1] > r.y0 - 0.5 && mp[1] < r.y1 + 0.5);
    if (!near) continue;
    for (let i = 0; i < poly.length - 1; i++) {
      const a = poly[i], b2 = poly[i + 1];
      const len = Math.hypot(b2[0] - a[0], b2[1] - a[1]);
      if (len < 1e-4) continue;
      specs.push({
        cx: (a[0] + b2[0]) / 2, cy: (a[1] + b2[1]) / 2, sx: len + 0.004, sy: 0.035, z0: SEAT, z1: 0.92,
        rot: Math.atan2(b2[1] - a[1], b2[0] - a[0]), mat: 'woodDark',
      });
    }
  }
  return { specs, cols };
}


// ------------------------------------------------------------------ shapes by kind (used by loose pieces and name matches)
function kindTemplate(kind, pc) {
  const { bb, lines, arcs, circles = [] } = pc;
  const f = lengthFrame(bb, false);
  const { L, W, mk } = f;
  const hw = W / 2;
  const specs = [];
  const col = [{ x0: bb.x0, x1: bb.x1, y0: bb.y0, y1: bb.y1 }];
  const cyls = (z, mat, filter) => {
    for (const [x, y, r] of circles) if (filter(r)) CY(specs, x, y, r * 0.92, z, z + 0.012, mat);
  };
  switch (kind) {
    case 'bed': return bedTemplate(lines, arcs);
    case 'wardrobe': {
      mk(specs, 0, L, -hw, hw, 0.02, 2.2, 'woodDark');
      mk(specs, 0, L, -hw, hw, 0, 0.02, 'dark');
      const bays = Math.max(1, Math.round(L / 0.55));
      for (let i = 1; i < bays; i++) {
        const u = (L * i) / bays;
        mk(specs, u - 0.004, u + 0.004, -hw - 0.003, hw + 0.003, 0.05, 2.15, 'dark');
      }
      return { specs, cols: col };
    }
    case 'kitchen': {
      mk(specs, 0.01, L - 0.01, -hw + 0.015, hw - 0.015, 0.08, 0.86, 'woodDark');
      mk(specs, 0.01, L - 0.01, -hw + 0.03, hw - 0.03, 0, 0.08, 'dark');
      mk(specs, 0, L, -hw, hw, 0.86, 0.9, 'alu');
      cyls(0.9, 'dark', (r) => r <= 0.12);
      for (const [x, y, r] of circles) if (r > 0.12) CY(specs, x, y, r * 0.9, 0.9, 0.905, 'metal');
      return { specs, cols: col };
    }
    case 'hob': {
      mk(specs, 0.01, L - 0.01, -hw + 0.01, hw - 0.01, 0, 0.9, 'woodDark');
      mk(specs, 0, L, -hw, hw, 0.9, 0.915, 'dark');
      cyls(0.915, 'metal', (r) => r <= 0.12);
      return { specs, cols: col };
    }
    case 'nightstand': {
      mk(specs, 0.01, L - 0.01, -hw + 0.01, hw - 0.01, 0.06, 0.48, 'woodDark');
      mk(specs, 0, L, -hw, hw, 0.48, 0.5, 'trim');
      mk(specs, 0.02, L - 0.02, -hw + 0.02, hw - 0.02, 0, 0.06, 'dark');
      return { specs, cols: col };
    }
    case 'toilet': {
      mk(specs, 0, L * 0.3, -hw * 0.85, hw * 0.85, 0.38, 0.8, 'ceramic');
      mk(specs, 0.02, L, -hw, hw, 0.1, 0.42, 'ceramic');
      mk(specs, 0.3 * L, L, -hw * 0.9, hw * 0.9, 0.42, 0.44, 'ceramic');
      mk(specs, 0.12 * L, 0.8 * L, -hw * 0.5, hw * 0.5, 0, 0.12, 'ceramic');
      return { specs, cols: col };
    }
    case 'sink': {
      mk(specs, 0.02, L - 0.02, -hw * 0.18, hw * 0.18, 0, 0.8, 'ceramic');
      mk(specs, 0, L, -hw, hw, 0.8, 0.9, 'ceramic');
      CY(specs, bb.x0 + (bb.x1 - bb.x0) / 2, bb.y0 + (bb.y1 - bb.y0) / 2, Math.min(L, W) * 0.3, 0.9, 0.905, 'metal');
      return { specs, cols: col };
    }
    case 'fridge': {
      mk(specs, 0, L, -hw, hw, 0.02, 1.85, 'alu');
      mk(specs, 0, L, -hw, hw, 1.2, 1.205, 'dark');
      return { specs, cols: col };
    }
    case 'washer': {
      mk(specs, 0, L, -hw, hw, 0.02, 0.85, 'ceramic');
      CY(specs, bb.x0 + (bb.x1 - bb.x0) / 2, bb.y0 + (bb.y1 - bb.y0) / 2, Math.min(L, W) * 0.3, 0.85, 0.86, 'dark');
      return { specs, cols: col };
    }
    case 'shower': {
      mk(specs, 0, L, -hw, hw, 0, 0.07, 'ceramic');
      return { specs, cols: [] };
    }
    case 'bath': {
      mk(specs, 0, L, -hw, hw, 0, 0.55, 'ceramic');
      mk(specs, 0.06, L - 0.06, -hw + 0.06, hw - 0.06, 0.5, 0.56, 'dark');
      return { specs, cols: col };
    }
    case 'tv': {
      mk(specs, 0, L, -hw * 0.15, hw * 0.15, 0.6, 1.1, 'dark');
      return { specs, cols: [] };
    }
    case 'radiator': {
      mk(specs, 0, L, -hw, hw, 0.1, 0.75, 'metal');
      return { specs, cols: [] };
    }
    default: return genericTemplate(lines, arcs);
  }
}

export function makeTemplate(name, blk, sx, sy, seed) {
  const lines = blk.lines.map(([x1, y1, x2, y2]) => [x1 * sx, y1 * sy, x2 * sx, y2 * sy]);
  const arcs = blk.arcs.map((poly) => poly.map(([x, y]) => [x * sx, y * sy]));
  if (!lines.length) return null;
  if (BED_RE.test(name)) return bedTemplate(lines, arcs);
  if (SHELF_RE.test(name)) return shelfTemplate(lines, seed);
  const hit = NAME_KINDS.find(([, re]) => re.test(name));
  const bb = bboxOf(lines);
  if (hit && Math.max(bb.x1 - bb.x0, bb.y1 - bb.y0) < 4.5) {
    const circles = (blk.circles || []).map(([x, y, r]) => [x * sx, y * sy, r * Math.min(sx, sy)]);
    return kindTemplate(hit[0], { bb, lines, arcs, circles });
  }
  return genericTemplate(lines, arcs);
}

// ------------------------------------------------------------------ instances
export function buildFurniture(plan, roleOf, k, cx, cy, M) {
  const group = new THREE.Group();
  const colliders = [];
  const cache = new Map();
  const parts = new Map(); // material key -> geometries
  let count = 0;
  const push = (key, g) => { if (!parts.has(key)) parts.set(key, []); parts.get(key).push(g); };

  const place = (tpl, M4, flip, toPlan) => {
    for (const s of tpl.specs) {
      const g = s.cyl ? new THREE.CylinderGeometry(s.sx / 2, s.sx / 2, s.z1 - s.z0, 18) : new THREE.BoxGeometry(s.sx, s.z1 - s.z0, s.sy);
      if (s.rot) g.rotateY(s.rot);
      g.translate(s.cx, (s.z0 + s.z1) / 2, -s.cy);
      g.applyMatrix4(M4);
      if (flip) {
        const ix = g.index;
        for (let i = 0; i < ix.count; i += 3) { const t = ix.array[i + 1]; ix.array[i + 1] = ix.array[i + 2]; ix.array[i + 2] = t; }
      }
      if (s.color) {
        const c = new THREE.Color(s.color);
        const n = g.attributes.position.count, arr = new Float32Array(n * 3);
        for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
        g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      }
      push(s.mat, g);
    }
    for (const c of tpl.cols) {
      const w = c.x1 - c.x0, d = c.y1 - c.y0;
      const r = Math.min(w, d) / 2;
      if (r < 0.08) continue;
      const alongX = w >= d;
      const a = alongX ? [c.x0 + r, (c.y0 + c.y1) / 2] : [(c.x0 + c.x1) / 2, c.y0 + r];
      const b = alongX ? [c.x1 - r, (c.y0 + c.y1) / 2] : [(c.x0 + c.x1) / 2, c.y1 - r];
      const pa = toPlan(a[0], a[1]), pb = toPlan(b[0], b[1]);
      colliders.push({ x1: pa[0], y1: pa[1], x2: pb[0], y2: pb[1], r });
    }
  };

  plan.inserts.forEach((ins, idx) => {
    if (roleOf.get(ins.layer) !== 'furniture') return;
    const blk = plan.blocks?.[ins.name];
    if (!blk) return;
    const im = ins.m;
    const h1 = Math.hypot(im[0], im[1]), h2 = Math.hypot(im[2], im[3]);
    if (h1 < 1e-12 || h2 < 1e-12) return;
    const sx = h1 * k, sy = h2 * k;
    const key = `${ins.name}|${sx.toPrecision(5)}|${sy.toPrecision(5)}`;
    if (!cache.has(key)) cache.set(key, makeTemplate(ins.name, blk, sx, sy, hash(key)));
    const tpl = cache.get(key);
    if (!tpl) return;

    const u1 = [im[0] / h1, im[1] / h1], u2 = [im[2] / h2, im[3] / h2];
    const T = [im[4] * k - cx, im[5] * k - cy];
    const M4 = new THREE.Matrix4().set(
      u1[0], 0, -u2[0], T[0],
      0, 1, 0, 0,
      -u1[1], 0, u2[1], -T[1],
      0, 0, 0, 1,
    );
    const flip = M4.determinant() < 0;
    const toPlan = (x, y) => [u1[0] * x + u2[0] * y + T[0], u1[1] * x + u2[1] * y + T[1]];

    place(tpl, M4, flip, toPlan);
    count++;
  });

  // furniture drawn as loose 2D symbols (no blocks) on furniture layers
  const looseEnts = [];
  for (const l of plan.loose ?? []) {
    if (roleOf.get(l.layer) !== 'furniture') continue;
    if (l.t === 'C') looseEnts.push({ t: 'C', c: [l.c[0] * k, l.c[1] * k], r: l.r * k });
    else looseEnts.push({ t: l.t, closed: l.closed, pts: l.pts.map(([x, y]) => [x * k, y * k]) });
  }
  if (looseEnts.length) {
    // plan (x, y) -> three (x - cx, -(y - cy)); local z = -y so only a shift is needed
    const M4 = new THREE.Matrix4().set(1, 0, 0, -cx, 0, 1, 0, 0, 0, 0, 1, cy, 0, 0, 0, 1);
    const toPlan = (x, y) => [x, y];
    for (const pc of groupLoose(looseEnts)) {
      if (pc.needRect) {
        const rects = detectRects(pc.lines);
        const cand = (rects || []).filter((r) => Math.min(r.w, r.d) >= 1.0 && Math.min(r.w, r.d) <= 2.3 && Math.max(r.w, r.d) >= 1.8 && Math.max(r.w, r.d) <= 2.4).sort((a, b) => b.area - a.area)[0];
        if (!cand) continue;
        pc.bb = { x0: cand.x0, x1: cand.x1, y0: cand.y0, y1: cand.y1 };
        const ins = (x, y) => x >= cand.x0 - 0.03 && x <= cand.x1 + 0.03 && y >= cand.y0 - 0.03 && y <= cand.y1 + 0.03;
        pc.lines = pc.lines.filter((q) => ins(q[0], q[1]) && ins(q[2], q[3]));
        pc.arcs = pc.arcs.filter((q) => q.every(([x, y]) => ins(x, y)));
      }
      const w = pc.bb.x1 - pc.bb.x0, d = pc.bb.y1 - pc.bb.y0;
      let kind = pc.kind;
      if (kind === 'generic') {
        if (Math.min(w, d) > 2.2 || Math.max(w, d) > 3.2) continue;
        if (Math.min(w, d) < 0.25) kind = 'radiator';
      }
      const tpl = kindTemplate(kind, pc);
      if (!tpl) continue;
      place(tpl, M4, false, toPlan);
      count++;
    }
  }

  for (const [key, geos] of parts) {
    const mat = M[key];
    if (!mat || !geos.length) continue;
    const merged = mergeGeometries(geos, false);
    geos.forEach((g) => g.dispose());
    if (!merged) continue;
    const mesh = new THREE.Mesh(merged, mat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.name = `furniture-${key}`;
    group.add(mesh);
  }
  return { group, colliders, count };
}
