// Converts a parsed DWG database into a simple 2D "plan": segments, closed outlines, door/window inserts.
// All coordinates are returned in metres.

const TWO_PI = Math.PI * 2;

export function unitScale(insunits) {
  const table = {
    1: 0.0254, 2: 0.3048, 3: 1609.344, 4: 0.001, 5: 0.01, 6: 1, 7: 1000,
    8: 2.54e-8, 9: 2.54e-5, 10: 0.9144, 14: 0.1, 15: 10, 16: 100,
  };
  return table[insunits] ?? null;
}

// Angles come from LibreDWG in radians; accept degrees defensively.
function ang(v) {
  if (v == null || Number.isNaN(v)) return 0;
  return Math.abs(v) > TWO_PI + 0.01 ? (v * Math.PI) / 180 : v;
}

// 2D affine matrix [a, b, c, d, e, f]: x' = a*x + c*y + e ; y' = b*x + d*y + f
const IDENT = [1, 0, 0, 1, 0, 0];
function mul(m, n) {
  return [
    m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}
function apply(m, x, y) {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}
function insertMatrix(e) {
  const r = ang(e.rotation);
  const cos = Math.cos(r), sin = Math.sin(r);
  const sx = e.xScale || 1, sy = e.yScale || 1;
  const p = e.insertionPoint || { x: 0, y: 0 };
  return [cos * sx, sin * sx, -sin * sy, cos * sy, p.x, p.y];
}

function arcPoints(cx, cy, r, a0, a1, steps) {
  let sweep = a1 - a0;
  while (sweep <= 0) sweep += TWO_PI;
  const n = Math.max(4, Math.ceil((steps * sweep) / TWO_PI));
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + (sweep * i) / n;
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return pts;
}

// Polyline vertices with bulges -> dense point list.
function expandBulges(verts, closed) {
  const out = [];
  const n = verts.length;
  const last = closed ? n : n - 1;
  for (let i = 0; i < last; i++) {
    const a = verts[i], b = verts[(i + 1) % n];
    out.push([a.x, a.y]);
    const bulge = a.bulge || 0;
    if (Math.abs(bulge) > 1e-6) {
      const dx = b.x - a.x, dy = b.y - a.y;
      const chord = Math.hypot(dx, dy);
      if (chord < 1e-9) continue;
      const theta = 4 * Math.atan(bulge);
      const r = chord / (2 * Math.sin(Math.abs(theta) / 2));
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      // Centre lies on the left of the chord for CCW arcs (bulge > 0), on the right for CW arcs.
      const h = r * Math.cos(Math.abs(theta) / 2);
      const nx = -dy / chord, ny = dx / chord;
      const sign = bulge > 0 ? 1 : -1;
      const cx = mx + sign * nx * h;
      const cy = my + sign * ny * h;
      const a0 = Math.atan2(a.y - cy, a.x - cx);
      const steps = Math.max(2, Math.ceil(Math.abs(theta) / (Math.PI / 12)));
      for (let k = 1; k < steps; k++) {
        const t = a0 + (theta * k) / steps;
        out.push([cx + r * Math.cos(t), cy + r * Math.sin(t)]);
      }
    }
  }
  if (!closed && n > 0) out.push([verts[n - 1].x, verts[n - 1].y]);
  return out;
}

const DOOR_RE = /(^|[^a-z])(door|porta|port|doors|porte)([^a-z]|$)|a-door|^dr/i;
const WINDOW_RE = /window|finestr|serram|infiss|a-glaz|vetr|glass/i;
const OPENING_RE = /(port[ae]|door).*(finestr|window)|(finestr|window).*(port[ae]|door)|serramenti|infissi|aperture/i;
const WALL_RE = /wall|mur[oi]|parete|pareti|a-wall|tramezz|struttur|muratur|divisor/i;
const ROOM_RE = /room|stanz|local[ei]|pavim|floor|a-area|ambient|superf|campitur/i;
const FURNITURE_RE = /mobil|arred|furnit|furn|attrezz|schema_funz|a-furn/i;

// 'opening' = one layer holding both doors and windows (typical in Italian drawings, e.g. PORTE_FINESTRE).
export function guessRole(name) {
  if (OPENING_RE.test(name)) return 'opening';
  if (WINDOW_RE.test(name)) return 'window';
  if (DOOR_RE.test(name)) return 'door';
  if (WALL_RE.test(name)) return 'wall';
  if (ROOM_RE.test(name)) return 'room';
  if (FURNITURE_RE.test(name)) return 'furniture';
  return 'ignore';
}

// Lines and arcs of a block in the block's own coordinates (nested blocks flattened).
// Arcs are sampled to short polylines so the caller does not care about mirroring.
function collectBlock(entities, blocks, m = IDENT, depth = 0, out = { lines: [], arcs: [], circles: [] }) {
  for (const e of entities) {
    switch (e.type) {
      case 'LINE': {
        const a = apply(m, e.startPoint.x, e.startPoint.y), b = apply(m, e.endPoint.x, e.endPoint.y);
        out.lines.push([a[0], a[1], b[0], b[1]]);
        break;
      }
      case 'LWPOLYLINE':
      case 'POLYLINE2D': {
        if (!(e.vertices?.length > 1)) break;
        const closed = !!(e.flag & 1) || !!(e.flag & 512);
        const pts = expandBulges(e.vertices, closed).map(([x, y]) => apply(m, x, y));
        const n = closed ? pts.length : pts.length - 1;
        for (let i = 0; i < n; i++) {
          const a = pts[i], b = pts[(i + 1) % pts.length];
          out.lines.push([a[0], a[1], b[0], b[1]]);
        }
        break;
      }
      case 'ARC': {
        const flip = (e.extrusionDirection?.z ?? 1) < 0;
        let pts = arcPoints(e.center.x, e.center.y, e.radius, ang(e.startAngle), ang(e.endAngle), 24);
        if (flip) pts = pts.map(([x, y]) => [-x, y]);
        out.arcs.push(pts.map(([x, y]) => apply(m, x, y)));
        break;
      }
      case 'CIRCLE': {
        const pts = arcPoints(e.center.x, e.center.y, e.radius, 0, TWO_PI, 20).map(([x, y]) => apply(m, x, y));
        out.arcs.push(pts);
        out.circles.push([...apply(m, e.center.x, e.center.y), e.radius * Math.hypot(m[0], m[1])]);
        break;
      }
      case 'INSERT': {
        const def = blocks.get(e.name);
        if (!def || depth > 3) break;
        const im = mul(m, mul(insertMatrix(e), [1, 0, 0, 1, -def.base[0], -def.base[1]]));
        collectBlock(def.entities, blocks, im, depth + 1, out);
        break;
      }
      default:
        break;
    }
  }
  return out;
}

export function extractPlan(db, opts = {}) {
  const layerInfo = new Map();
  for (const l of db.tables?.LAYER?.entries ?? []) {
    layerInfo.set(l.name, { off: !!(l.off || l.frozen), colorIndex: l.colorIndex });
  }

  const blocks = new Map();
  for (const b of db.tables?.BLOCK_RECORD?.entries ?? []) {
    if (/^\*(model|paper)/i.test(b.name)) continue;
    blocks.set(b.name, { entities: b.entities ?? [], base: [b.basePoint?.x ?? 0, b.basePoint?.y ?? 0] });
  }
  const blockGeom = {}; // name -> { lines, arcs } in the block's own coordinates (for furniture)
  const arcs = [];      // top-level arcs (door swings): world coordinates
  const loose = [];     // top-level loose entities {layer,t,pts|c,r,closed}: furniture drawn as plain 2D symbols

  const segments = []; // {layer, x1, y1, x2, y2}
  const outlines = []; // {layer, pts:[[x,y]], closed}
  const inserts = [];  // {layer, name, x, y, rot, sx, sy}
  const stats = new Map(); // layer -> {segs, closed, inserts}
  const stat = (layer) => {
    if (!stats.has(layer)) stats.set(layer, { segs: 0, closed: 0, inserts: 0 });
    return stats.get(layer);
  };

  const pushPoly = (layer, pts, closed, m, curve = false) => {
    const tp = pts.map(([x, y]) => apply(m, x, y));
    const s = stat(layer);
    for (let i = 0; i < tp.length - 1; i++) {
      segments.push({ layer, x1: tp[i][0], y1: tp[i][1], x2: tp[i + 1][0], y2: tp[i + 1][1], curve });
      s.segs++;
    }
    if (closed && tp.length > 2) {
      const a = tp[tp.length - 1], b = tp[0];
      if (Math.hypot(a[0] - b[0], a[1] - b[1]) > 1e-9) {
        segments.push({ layer, x1: a[0], y1: a[1], x2: b[0], y2: b[1], curve });
        s.segs++;
      }
      outlines.push({ layer, pts: tp, closed: true });
      s.closed++;
    }
  };

  const walk = (entities, m, via, depth) => {
    for (const e of entities) {
      if (e.isInPaperSpace) continue;
      if (e.isVisible === false) continue;
      // Content of a block takes the layer of the INSERT that placed it (a block on MOBILI is furniture
      // even if its lines were drawn on another layer).
      const layer = via ?? e.layer ?? '0';
      if (layerInfo.get(layer)?.off) continue;
      const ez = e.extrusionDirection?.z ?? 1;

      switch (e.type) {
        case 'LINE':
          pushPoly(layer, [[e.startPoint.x, e.startPoint.y], [e.endPoint.x, e.endPoint.y]], false, m);
          if (depth === 0) loose.push({ layer, t: 'L', pts: [[e.startPoint.x, e.startPoint.y], [e.endPoint.x, e.endPoint.y]] });
          break;
        case 'LWPOLYLINE': {
          // DXF stores "closed" as bit 1, the DWG binary format as bit 512 (LibreDWG keeps the DWG value).
          const closed = !!(e.flag & 1) || !!(e.flag & 512);
          if (e.vertices?.length > 1) {
            const pp = expandBulges(e.vertices, closed);
            pushPoly(layer, pp, closed, m, e.vertices.some((v) => Math.abs(v.bulge || 0) > 1e-6));
            if (depth === 0) loose.push({ layer, t: 'P', pts: pp, closed });
          }
          break;
        }
        case 'POLYLINE2D': {
          const closed = !!(e.flag & 1);
          if (e.vertices?.length > 1) {
            const pp = expandBulges(e.vertices, closed);
            pushPoly(layer, pp, closed, m, e.vertices.some((v) => Math.abs(v.bulge || 0) > 1e-6));
            if (depth === 0) loose.push({ layer, t: 'P', pts: pp, closed });
          }
          break;
        }
        case 'ARC': {
          const a0 = ang(e.startAngle), a1 = ang(e.endAngle);
          const flip = ez < 0; // arc drawn in a mirrored coordinate system (extrusion -Z)
          const raw = arcPoints(e.center.x, e.center.y, e.radius, a0, a1, 32);
          const pts = flip ? raw.map(([x, y]) => [-x, y]) : raw;
          pushPoly(layer, pts, false, m, true);
          if (depth === 0) loose.push({ layer, t: 'A', pts: raw.length > 16 ? raw.filter((_, i) => i % 2 === 0 || i === raw.length - 1).map(([x, y]) => [flip ? -x : x, y]) : pts });
          if (via == null) {
            const c = flip ? [-e.center.x, e.center.y] : [e.center.x, e.center.y];
            const p0 = raw[0], p1 = raw[raw.length - 1];
            const q0 = apply(m, flip ? -p0[0] : p0[0], p0[1]), q1 = apply(m, flip ? -p1[0] : p1[0], p1[1]);
            const cw = apply(m, c[0], c[1]);
            const det = m[0] * m[3] - m[1] * m[2];
            arcs.push({
              layer, cx: cw[0], cy: cw[1], r: e.radius * Math.hypot(m[0], m[1]),
              p0: q0, p1: q1, ccw: (!flip) === (det >= 0),
              sweep: (() => { let sw = a1 - a0; while (sw <= 0) sw += TWO_PI; return sw; })(),
            });
          }
          break;
        }
        case 'CIRCLE': {
          const pts = arcPoints(e.center.x, e.center.y, e.radius, 0, TWO_PI, 24);
          pts.pop();
          pushPoly(layer, pts, true, m, true);
          if (depth === 0) loose.push({ layer, t: 'C', c: [e.center.x, e.center.y], r: e.radius });
          break;
        }
        case 'INSERT': {
          const def = blocks.get(e.name);
          const base = def?.base ?? [0, 0];
          const im = mul(m, mul(insertMatrix(e), [1, 0, 0, 1, -base[0], -base[1]]));
          stat(layer).inserts++;
          if (depth === 0) {
            inserts.push({ layer, name: e.name ?? '', m: im });
            if (def && !blockGeom[e.name]) blockGeom[e.name] = collectBlock(def.entities, blocks);
          }
          if (def && depth < 4) walk(def.entities, im, via ?? layer, depth + 1);
          break;
        }
        default:
          break;
      }
    }
  };
  walk(db.entities ?? [], IDENT, null, 0);

  // Scale to metres: header units first, otherwise guess from the drawing size.
  let scale = unitScale(db.header?.INSUNITS);
  let unitsGuessed = false;
  const bbox = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const s of segments) {
    bbox.minX = Math.min(bbox.minX, s.x1, s.x2); bbox.maxX = Math.max(bbox.maxX, s.x1, s.x2);
    bbox.minY = Math.min(bbox.minY, s.y1, s.y2); bbox.maxY = Math.max(bbox.maxY, s.y1, s.y2);
  }
  const size = Math.max(bbox.maxX - bbox.minX, bbox.maxY - bbox.minY) || 1;
  if (scale == null) {
    unitsGuessed = true;
    scale = size > 1000 ? 0.001 : size > 150 ? 0.01 : 1; // mm / cm / m
  }

  // very busy layers (walls, texts) are never furniture: do not keep their loose geometry
  const perLayer = new Map();
  for (const l of loose) perLayer.set(l.layer, (perLayer.get(l.layer) || 0) + 1);
  const looseKept = loose.filter((l) => perLayer.get(l.layer) <= 12000);

  const layers = [...stats.entries()].map(([name, s]) => ({
    name, ...s, role: guessRole(name),
  }));
  // If nothing looked like a wall, pre-select the busiest layer so the user sees something immediately.
  if (!layers.some((l) => l.role === 'wall') && layers.length) {
    const best = [...layers].sort((a, b) => b.segs - a.segs)[0];
    if (best && best.segs > 0) best.role = 'wall';
  }
  layers.sort((a, b) => b.segs - a.segs);

  return { segments, outlines, inserts, arcs, loose: looseKept, blocks: blockGeom, layers, scale, unitsGuessed, bbox, sourceUnits: db.header?.INSUNITS ?? 0 };
}

// ---- Demo plan (no DWG needed): a small flat, already in metres ----
export function samplePlan() {
  const segments = [];
  const outlines = [];
  const inserts = [];
  const seg = (layer, x1, y1, x2, y2) => segments.push({ layer, x1, y1, x2, y2 });
  const T = 0.3; // wall thickness
  const wall = (x1, y1, x2, y2) => {
    // two parallel lines like a real drawn wall
    const dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy);
    const nx = (-dy / L) * (T / 2), ny = (dx / L) * (T / 2);
    seg('A-WALL', x1 + nx, y1 + ny, x2 + nx, y2 + ny);
    seg('A-WALL', x1 - nx, y1 - ny, x2 - nx, y2 - ny);
  };
  // outer box 10 x 7
  wall(0, 0, 10, 0); wall(10, 0, 10, 7); wall(10, 7, 0, 7); wall(0, 7, 0, 0);
  // interior partitions with door gaps
  wall(4, 0, 4, 2.4); wall(4, 3.4, 4, 7);
  wall(4, 4, 7.2, 4); wall(8.2, 4, 10, 4);
  wall(7, 4, 7, 7);
  // windows (lines on window layer)
  seg('A-GLAZ', 1.2, 0, 3, 0); seg('A-GLAZ', 5, 0, 8, 0);
  seg('A-GLAZ', 10, 4.6, 10, 6.4); seg('A-GLAZ', 0, 2, 0, 5);
  // door lintels
  seg('A-DOOR', 4, 2.4, 4, 3.4); seg('A-DOOR', 7.2, 4, 8.2, 4);
  // rooms
  const room = (pts) => outlines.push({ layer: 'A-AREA', pts, closed: true });
  room([[0.15, 0.15], [3.85, 0.15], [3.85, 6.85], [0.15, 6.85]]);
  room([[4.15, 0.15], [9.85, 0.15], [9.85, 3.85], [4.15, 3.85]]);
  room([[4.15, 4.15], [6.85, 4.15], [6.85, 6.85], [4.15, 6.85]]);
  room([[7.15, 4.15], [9.85, 4.15], [9.85, 6.85], [7.15, 6.85]]);
  return {
    segments, outlines, inserts, arcs: [], loose: [], blocks: {},
    layers: [
      { name: 'A-WALL', segs: segments.filter((s) => s.layer === 'A-WALL').length, closed: 0, inserts: 0, role: 'wall' },
      { name: 'A-GLAZ', segs: 4, closed: 0, inserts: 0, role: 'window' },
      { name: 'A-DOOR', segs: 2, closed: 0, inserts: 0, role: 'door' },
      { name: 'A-AREA', segs: 0, closed: 4, inserts: 0, role: 'room' },
    ],
    scale: 1, unitsGuessed: false, sourceUnits: 6,
    bbox: { minX: -0.15, minY: -0.15, maxX: 10.15, maxY: 7.15 },
  };
}
