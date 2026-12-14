import * as THREE from 'three';

const TWO_PI = Math.PI * 2;
const normAngle = (a) => {
  while (a > Math.PI) a -= TWO_PI;
  while (a < -Math.PI) a += TWO_PI;
  return a;
};

// ------------------------------------------------------------------ detection
// A swing door is drawn as a quarter-circle arc: its centre is the hinge, its radius is the leaf width.
// The arc ends at the closed position (lying along the wall) and at the open position (square to it).
//
// arcs   : [{cx, cy, r, p0, p1, ccw, sweep}] already in centred metres
// walls  : [{x1, y1, x2, y2, thick}]        wall centre lines near which the door must sit
export function detectSwingDoors(arcs, walls, leaves = []) {
  const found = [];
  const near = (p, q, t) => Math.hypot(p[0] - q[0], p[1] - q[1]) < t;
  for (const a of arcs) {
    if (a.r < 0.55 || a.r > 1.35) continue;
    const sweep = a.ccw ? a.sweep : TWO_PI - a.sweep;
    const sw = sweep > Math.PI ? TWO_PI - sweep : sweep;
    if (sw < 0.87 || sw > 2.18) continue; // 50..125 degrees

    const h = [a.cx, a.cy];
    // The drawing shows the leaf open at its end: a line from the hinge to one end of the arc. The other end
    // of the arc is where the leaf sits when closed, so that gives the true direction of the opening.
    let open = null, closed = null;
    for (const l of leaves) {
      const e = near([l.x1, l.y1], h, 0.05) ? [l.x2, l.y2] : near([l.x2, l.y2], h, 0.05) ? [l.x1, l.y1] : null;
      if (!e) continue;
      if (near(e, a.p0, 0.08)) { open = a.p0; closed = a.p1; break; }
      if (near(e, a.p1, 0.08)) { open = a.p1; closed = a.p0; break; }
    }
    const fromLeaf = !!open;

    // the wall the door sits in: parallel to the closed direction when known, otherwise the nearest one
    const cands = [];
    for (const w of walls) {
      const dx = w.x2 - w.x1, dy = w.y2 - w.y1, L2 = dx * dx + dy * dy;
      if (L2 < 0.04) continue;
      const L = Math.sqrt(L2);
      let t = ((h[0] - w.x1) * dx + (h[1] - w.y1) * dy) / L2;
      t = Math.max(-0.15, Math.min(1.15, t));
      const d = Math.hypot(h[0] - (w.x1 + dx * t), h[1] - (w.y1 + dy * t));
      if (d < 0.9) cands.push({ w, d, dir: [dx / L, dy / L] });
    }
    cands.sort((p, q) => p.d - q.d);
    let best = null;
    if (fromLeaf) {
      const cv = [closed[0] - h[0], closed[1] - h[1]];
      const cl = Math.hypot(cv[0], cv[1]) || 1;
      best = cands.find((c) => Math.abs(cv[0] * c.dir[1] - cv[1] * c.dir[0]) / cl < 0.06 && c.d < 0.3) ?? null;
    } else best = cands[0] ?? null;
    const thick = best ? best.w.thick : (cands[0]?.w.thick ?? 0.2);

    let hinge = h, axis, thO;
    if (fromLeaf) {
      const cv = [closed[0] - h[0], closed[1] - h[1]];
      const cl = Math.hypot(cv[0], cv[1]);
      axis = [cv[0] / cl, cv[1] / cl];
      if (best) { // put the hinge on the wall centre line
        const t = (h[0] - best.w.x1) * best.dir[0] + (h[1] - best.w.y1) * best.dir[1];
        const c = [best.w.x1 + best.dir[0] * t, best.w.y1 + best.dir[1] * t];
        if (Math.hypot(c[0] - h[0], c[1] - h[1]) < 0.15) hinge = c;
      }
      thO = Math.atan2(open[1] - h[1], open[0] - h[0]);
    } else {
      // arc only: keep the old guess (axis along the nearest wall)
      const v0 = [a.p0[0] - h[0], a.p0[1] - h[1]], v1 = [a.p1[0] - h[0], a.p1[1] - h[1]];
      let cl = v1, op = v0;
      if (best) {
        const dir = best.dir;
        const c0 = Math.abs(v0[0] * dir[0] + v0[1] * dir[1]) / Math.hypot(v0[0], v0[1]);
        const c1 = Math.abs(v1[0] * dir[0] + v1[1] * dir[1]) / Math.hypot(v1[0], v1[1]);
        if (c0 > c1) { cl = v0; op = v1; }
      }
      axis = [cl[0] / Math.hypot(cl[0], cl[1]), cl[1] / Math.hypot(cl[0], cl[1])];
      if (best) {
        const sgn = Math.sign(cl[0] * best.dir[0] + cl[1] * best.dir[1]) || 1;
        axis = [best.dir[0] * sgn, best.dir[1] * sgn];
        const t = (h[0] - best.w.x1) * best.dir[0] + (h[1] - best.w.y1) * best.dir[1];
        hinge = [best.w.x1 + best.dir[0] * t, best.w.y1 + best.dir[1] * t];
      }
      const thC0 = Math.atan2(axis[1], axis[0]);
      const cr = axis[0] * op[1] - axis[1] * op[0];
      thO = thC0 + (cr >= 0 ? 1 : -1) * Math.min(Math.PI / 2 + 0.1, Math.max(Math.PI / 2 - 0.1, sw));
    }
    const w = a.r;
    const thC = Math.atan2(axis[1], axis[0]);
    found.push({
      kind: 'swing', x1: hinge[0], y1: hinge[1], x2: hinge[0] + axis[0] * w, y2: hinge[1] + axis[1] * w,
      len: w, ux: axis[0], uy: axis[1], half: thick / 2, cut: true, thC, thO,
    });
  }
  // two arcs describing the same door (hinge within 15 cm) -> keep one
  return found.filter((d, i) => !found.some((o, j) => j < i && Math.hypot(o.x1 - d.x1, o.y1 - d.y1) < 0.15 && Math.hypot(o.x2 - d.x2, o.y2 - d.y2) < 0.15));
}

// ------------------------------------------------------------------ meshes
function box(w, h, d, x, y, z, mat, shadow = true) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  m.castShadow = shadow;
  m.receiveShadow = true;
  return m;
}

// Every door lives in a group whose origin is the start of its axis and whose +X runs along the opening.
// Plan angle -> three.js rotation.y is the identity because plan Y maps to -Z.
function placeGroup(door) {
  const g = new THREE.Group();
  g.position.set(door.x1, 0, -door.y1);
  g.rotation.y = Math.atan2(door.uy, door.ux);
  return g;
}

function swingDoor(door, M, S) {
  const g = placeGroup(door);
  const w = door.len, hD = S.doorHeight, depth = door.half * 2 + 0.03;
  const jamb = 0.05;
  g.add(box(jamb, hD, depth, jamb / 2, hD / 2, 0, M.frame));
  g.add(box(jamb, hD, depth, w - jamb / 2, hD / 2, 0, M.frame));
  g.add(box(w, jamb, depth, w / 2, hD - jamb / 2, 0, M.frame));

  const pivot = new THREE.Group();
  pivot.position.set(jamb * 0.6, 0, 0);
  const lw = w - jamb * 1.6 - 0.006, lh = hD - jamb - 0.005, th = 0.042;
  const slab = box(lw, lh, th, lw / 2, lh / 2 + 0.003, 0, M.door);
  pivot.add(slab);
  // raised panels on both faces
  for (const side of [1, -1]) {
    for (const [yc, hh] of [[lh * 0.27, lh * 0.34], [lh * 0.72, lh * 0.34]]) {
      pivot.add(box(lw * 0.66, hh, 0.008, lw / 2, yc, side * (th / 2 + 0.003), M.door, false));
    }
  }
  // lever handle on the free edge, both sides
  for (const side of [1, -1]) {
    pivot.add(box(0.045, 0.045, 0.012, lw - 0.06, 1.0, side * (th / 2 + 0.006), M.brass, false));
    pivot.add(box(0.13, 0.018, 0.018, lw - 0.1, 1.0, side * (th / 2 + 0.024), M.brass, false));
  }
  g.add(pivot);

  const delta = normAngle(door.thO - door.thC);
  return {
    group: g,
    centre: [door.x1 + door.ux * w * 0.5, -(door.y1 + door.uy * w * 0.5)],
    reach: w * 0.5 + 1.5,
    speed: 1.1,
    apply(t) { pivot.rotation.y = delta * t; },
  };
}

function slidingDoor(door, M, S) {
  const g = placeGroup(door);
  const w = door.len, hD = Math.max(S.doorHeight, 2.2), depth = door.half * 2 + 0.03;
  const bar = 0.045;
  // fixed frame: head rail, track and the two end posts
  g.add(box(w, 0.1, depth, w / 2, hD - 0.05, 0, M.alu));
  g.add(box(w, 0.02, depth * 0.6, w / 2, 0.01, 0, M.alu, false));
  g.add(box(bar, hD, depth, bar / 2, hD / 2, 0, M.alu));
  g.add(box(bar, hD, depth, w - bar / 2, hD / 2, 0, M.alu));

  const double = w >= 1.4;
  const lw = double ? (w - bar) / 2 : w - bar * 2;
  const lh = hD - 0.12;
  const leaves = [];
  const makeLeaf = (x0, z) => {
    const l = new THREE.Group();
    l.position.set(x0, 0.02, z);
    const f = 0.05;
    l.add(box(lw, f, 0.05, lw / 2, f / 2, 0, M.alu));
    l.add(box(lw, f, 0.05, lw / 2, lh - f / 2, 0, M.alu));
    l.add(box(f, lh, 0.05, f / 2, lh / 2, 0, M.alu));
    l.add(box(f, lh, 0.05, lw - f / 2, lh / 2, 0, M.alu));
    l.add(box(lw - 2 * f, lh - 2 * f, 0.012, lw / 2, lh / 2, 0, M.glass, false));
    // push bar at hand height
    l.add(box(0.025, 0.5, 0.025, f * 1.5, 1.0, 0.04, M.alu, false));
    g.add(l);
    return l;
  };
  if (double) {
    leaves.push({ node: makeLeaf(bar, 0.035), x0: bar, dir: -1 });
    leaves.push({ node: makeLeaf(bar + lw, -0.035), x0: bar + lw, dir: 1 });
  } else {
    leaves.push({ node: makeLeaf(bar * 2, 0.035), x0: bar * 2, dir: -1 });
  }
  const travel = lw * 0.94;
  return {
    group: g,
    centre: [door.x1 + door.ux * w * 0.5, -(door.y1 + door.uy * w * 0.5)],
    reach: w * 0.5 + 1.7,
    speed: 1.4,
    apply(t) { for (const l of leaves) l.node.position.x = l.x0 + l.dir * travel * t; },
  };
}

// Builds the animated doors. Returns the three.js group and an update(dt, x, z, active) function:
// doors open when the walker is close (x, z in three.js space) and close when they walk away.
export function buildDoorMeshes(doors, M, S) {
  const root = new THREE.Group();
  const list = [];
  for (const d of doors) {
    if (d.kind !== 'swing' && d.kind !== 'glass') continue;
    const item = d.kind === 'swing' ? swingDoor(d, M, S) : slidingDoor(d, M, S);
    item.t = 0; item.open = false;
    item.apply(0);
    root.add(item.group);
    list.push(item);
  }
  function update(dt, x, z, active) {
    let moving = false;
    for (const it of list) {
      const dist = Math.hypot(x - it.centre[0], z - it.centre[1]);
      if (!active) it.open = false;
      else if (dist < it.reach) it.open = true;
      else if (dist > it.reach + 0.5) it.open = false;
      const target = it.open ? 1 : 0;
      if (it.t === target) continue;
      moving = true;
      const step = it.speed * dt;
      it.t = it.t < target ? Math.min(target, it.t + step) : Math.max(target, it.t - step);
      // ease in / out
      it.apply(it.t * it.t * (3 - 2 * it.t));
    }
    return moving;
  }
  return { group: root, update, count: list.length };
}
