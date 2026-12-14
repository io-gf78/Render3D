import * as THREE from 'three';

// Procedural PBR materials (no external files, works offline). Every set has colour, normal and roughness
// maps painted per pixel from tileable noise, so they repeat without visible seams.

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

// ---- tileable value noise -------------------------------------------------------------
function lattice(cx, cy, rand) {
  const g = new Float32Array(cx * cy);
  for (let i = 0; i < g.length; i++) g[i] = rand();
  const at = (a, b) => g[(((b % cy) + cy) % cy) * cx + (((a % cx) + cx) % cx)];
  return (u, v) => {
    const x = u * cx, y = v * cy;
    const x0 = Math.floor(x), y0 = Math.floor(y);
    const fx = x - x0, fy = y - y0;
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    const a = at(x0, y0) + (at(x0 + 1, y0) - at(x0, y0)) * sx;
    const b = at(x0, y0 + 1) + (at(x0 + 1, y0 + 1) - at(x0, y0 + 1)) * sx;
    return a + (b - a) * sy;
  };
}

// fractal noise, period 1 in both directions. cx, cy = cells of the first octave
function fbm(cx, cy, octaves, rand, gain = 0.5) {
  const layers = [];
  let amp = 1, total = 0;
  for (let o = 0; o < octaves; o++) {
    layers.push({ f: lattice(cx << o, cy << o, rand), amp });
    total += amp; amp *= gain;
  }
  return (u, v) => {
    let s = 0;
    for (const l of layers) s += l.f(u, v) * l.amp;
    return s / total;
  };
}

function makeCanvas(size) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  return c;
}

// height field (Float32Array, 0..1) -> normal map canvas
function normalFromHeight(h, size, strength) {
  const at = (x, y) => h[(((y % size) + size) % size) * size + (((x % size) + size) % size)];
  const c = makeCanvas(size), ctx = c.getContext('2d');
  const img = ctx.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * strength;
      const dy = (at(x, y + 1) - at(x, y - 1)) * strength;
      const l = Math.hypot(dx, dy, 1);
      const i = (y * size + x) * 4;
      img.data[i] = (-dx / l * 0.5 + 0.5) * 255;
      img.data[i + 1] = (dy / l * 0.5 + 0.5) * 255;
      img.data[i + 2] = (1 / l * 0.5 + 0.5) * 255;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

function toTexture(canvas, srgb, anisotropy) {
  const t = new THREE.CanvasTexture(canvas);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = anisotropy;
  t.needsUpdate = true;
  return t;
}

// Builds {map, normalMap, roughnessMap} from one per-pixel function fn(u, v, x, y, out) that fills
// out = [r, g, b, height, roughness], all 0..1.
function buildSet(size, aniso, normalStrength, fn) {
  const cc = makeCanvas(size), cctx = cc.getContext('2d');
  const rc = makeCanvas(size), rctx = rc.getContext('2d');
  const cimg = cctx.createImageData(size, size), rimg = rctx.createImageData(size, size);
  const h = new Float32Array(size * size);
  const out = [0, 0, 0, 0, 0];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      fn(x / size, y / size, x, y, out);
      const i = y * size + x;
      cimg.data[i * 4] = out[0] * 255; cimg.data[i * 4 + 1] = out[1] * 255; cimg.data[i * 4 + 2] = out[2] * 255; cimg.data[i * 4 + 3] = 255;
      h[i] = out[3];
      const r = out[4] * 255;
      rimg.data[i * 4] = rimg.data[i * 4 + 1] = rimg.data[i * 4 + 2] = r; rimg.data[i * 4 + 3] = 255;
    }
  }
  cctx.putImageData(cimg, 0, 0);
  rctx.putImageData(rimg, 0, 0);
  return {
    map: toTexture(cc, true, aniso),
    normalMap: toTexture(normalFromHeight(h, size, normalStrength), false, aniso),
    roughnessMap: toTexture(rc, false, aniso),
  };
}

// ---- Painted plaster: soft mottling, very fine grain, no coarse bumps ----------------------
function plasterSet(size, aniso) {
  const rand = rng(11);
  const blotch = fbm(3, 3, 4, rand), grain = fbm(128, 128, 2, rand, 0.6), fine = fbm(256, 256, 1, rand);
  return buildSet(size, aniso, 0.9, (u, v, x, y, o) => {
    const m = blotch(u, v), g = grain(u, v), f = fine(u, v);
    const tone = 0.955 + (m - 0.5) * 0.07 + (g - 0.5) * 0.03;
    o[0] = 0.945 * tone; o[1] = 0.93 * tone; o[2] = 0.905 * tone;
    o[3] = 0.5 + (g - 0.5) * 0.35 + (f - 0.5) * 0.25 + (m - 0.5) * 0.15;
    o[4] = 0.78 + (g - 0.5) * 0.18;
  });
}

// ---- Oak parquet: individual planks, real grain, bevelled joints, satin varnish ---------------
function parquetSet(size, aniso) {
  const rand = rng(23);
  const ROWS = 8, plankW = size / ROWS, plankL = size / 2;
  const offsets = Array.from({ length: ROWS }, () => Math.floor(rand() * plankL));
  const tint = {};
  const plank = (r, s) => {
    const k = r * 2 + s;
    if (!tint[k]) tint[k] = { v: 0.82 + rand() * 0.3, warm: rand(), seed: Math.floor(rand() * 1000) };
    return tint[k];
  };
  const grainA = fbm(6, 200, 3, rand, 0.55);   // long streaks along the plank
  const grainB = fbm(14, 70, 2, rand, 0.5);
  const pores = fbm(256, 256, 1, rand);
  return buildSet(size, aniso, 3.2, (u, v, x, y, o) => {
    const row = Math.floor(y / plankW);
    const lx = (x - offsets[row] + size * 4) % size;
    const seg = lx >= plankL ? 1 : 0;
    const px = lx % plankL, py = y - row * plankW;
    const p = plank(row, seg);
    const gx = (u + p.seed * 0.137) % 1, gy = (v + p.seed * 0.071) % 1;
    const streak = grainA(gx, gy), ring = grainB(gx, gy);
    const wave = 0.5 + 0.5 * Math.sin((gy * 30 + ring * 1.6) * Math.PI * 2);
    const pore = pores(u, v);
    const dark = 0.84 + 0.16 * wave + (streak - 0.5) * 0.2 + (pore - 0.5) * 0.06;
    const e = Math.min(px, plankL - px, py, plankW - py); // distance to the plank edge
    const joint = e < 1.6 ? 0 : e < 3 ? (e - 1.6) / 1.4 : 1;
    const f = p.v * dark * (0.35 + 0.65 * joint);
    o[0] = (0.66 + p.warm * 0.07) * f; o[1] = (0.46 + p.warm * 0.04) * f; o[2] = (0.28 + p.warm * 0.02) * f;
    o[3] = 0.55 * joint + 0.3 + (wave - 0.5) * 0.06 + (pore - 0.5) * 0.04;
    o[4] = 0.5 - joint * 0.1 + (1 - joint) * 0.45 + (wave - 0.5) * 0.08;
  });
}

// ---- Wood (doors, furniture): grain follows U, base colour from `base` (r, g, b in 0..1) ---------
function woodSet(size, aniso, base, seed) {
  const rand = rng(seed);
  const streak = fbm(3, 120, 3, rand, 0.55), ring = fbm(5, 40, 3, rand, 0.5), pores = fbm(200, 200, 1, rand);
  return buildSet(size, aniso, 1.6, (u, v, x, y, o) => {
    const s = streak(u, v), r = ring(u, v), p = pores(u, v);
    const wave = 0.5 + 0.5 * Math.sin((v * 12 + r * 1.8) * Math.PI * 2);
    const f = 0.82 + 0.16 * wave + (s - 0.5) * 0.24 + (p - 0.5) * 0.05;
    o[0] = base[0] * f; o[1] = base[1] * f; o[2] = base[2] * f;
    o[3] = 0.5 + (wave - 0.5) * 0.12 + (p - 0.5) * 0.06;
    o[4] = 0.48 + (p - 0.5) * 0.12 + (1 - wave) * 0.08;
  });
}

// ---- Woven fabric (sofas, bedding): neutral grey so the material colour tints it ---------------
function fabricSet(size, aniso) {
  const rand = rng(77);
  const slub = fbm(24, 24, 3, rand, 0.55);
  return buildSet(size, aniso, 2.4, (u, v, x, y, o) => {
    const T = size / 64; // 64 threads across
    const wx = Math.sin((x / T) * Math.PI * 2), wy = Math.sin((y / T) * Math.PI * 2);
    const over = (Math.floor(x / T) + Math.floor(y / T)) % 2 === 0;
    const weave = over ? wx * 0.5 + 0.5 : wy * 0.5 + 0.5;
    const s = slub(u, v);
    const f = 0.8 + 0.12 * weave + (s - 0.5) * 0.18;
    o[0] = o[1] = o[2] = f;
    o[3] = 0.4 + 0.3 * weave + (s - 0.5) * 0.15;
    o[4] = 0.92;
  });
}

// ---- Matt white ceiling ----------------------------------------------------------------------
function ceilingSet(size, aniso) {
  const rand = rng(31);
  const grain = fbm(160, 160, 2, rand, 0.6), blotch = fbm(2, 2, 3, rand);
  return buildSet(size, aniso, 0.5, (u, v, x, y, o) => {
    const g = grain(u, v), b = blotch(u, v);
    const t = 0.975 + (b - 0.5) * 0.03;
    o[0] = 0.975 * t; o[1] = 0.972 * t; o[2] = 0.96 * t;
    o[3] = 0.5 + (g - 0.5) * 0.3;
    o[4] = 0.9;
  });
}

export function createMaterials(renderer, quality) {
  const size = quality === 'high' ? 1024 : quality === 'medium' ? 512 : 256;
  const small = Math.max(128, size / 2);
  const aniso = Math.min(renderer.capabilities.getMaxAnisotropy(), quality === 'high' ? 8 : 4);

  const plaster = plasterSet(size, aniso);
  const parquet = parquetSet(size, aniso);
  const ceil = ceilingSet(Math.max(128, size / 2), aniso);
  const oak = woodSet(small, aniso, [0.82, 0.6, 0.36], 5);
  const walnut = woodSet(small, aniso, [0.46, 0.28, 0.16], 9);
  const weave = fabricSet(small, aniso);
  for (const t of [weave.map, weave.normalMap, weave.roughnessMap]) t.repeat.set(5, 5);

  const wall = new THREE.MeshStandardMaterial({
    ...plaster, color: 0xffffff, roughness: 1, metalness: 0, normalScale: new THREE.Vector2(0.18, 0.18),
  });
  const floor = new THREE.MeshPhysicalMaterial({
    ...parquet, color: 0xffffff, roughness: 1, metalness: 0, normalScale: new THREE.Vector2(0.9, 0.9),
    clearcoat: 0.35, clearcoatRoughness: 0.35, envMapIntensity: 0.9,
  });
  const ceiling = new THREE.MeshStandardMaterial({
    ...ceil, color: 0xffffff, roughness: 1, metalness: 0, normalScale: new THREE.Vector2(0.3, 0.3),
  });
  const glass = new THREE.MeshPhysicalMaterial({
    color: 0xcfe6f0, roughness: 0.03, metalness: 0, transmission: 0, transparent: true, opacity: 0.2,
    envMapIntensity: 1.6, side: THREE.DoubleSide, depthWrite: false, ior: 1.5,
  });
  const frame = new THREE.MeshPhysicalMaterial({ color: 0xf2f2f0, roughness: 0.4, metalness: 0.05, clearcoat: 0.2, clearcoatRoughness: 0.4 });
  const door = new THREE.MeshPhysicalMaterial({
    ...oak, color: 0xffffff, roughness: 1, metalness: 0, normalScale: new THREE.Vector2(0.6, 0.6), clearcoat: 0.25, clearcoatRoughness: 0.45,
  });
  const trim = new THREE.MeshPhysicalMaterial({ color: 0xf4f2ee, roughness: 0.45, metalness: 0, clearcoat: 0.15, clearcoatRoughness: 0.5 });

  const alu = new THREE.MeshStandardMaterial({ color: 0xaab0b6, roughness: 0.32, metalness: 0.9 });
  const brass = new THREE.MeshStandardMaterial({ color: 0xd4af5a, roughness: 0.25, metalness: 1 });
  const ceramic = new THREE.MeshPhysicalMaterial({ color: 0xf6f6f3, roughness: 0.1, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.05, envMapIntensity: 1.2 });
  const dark = new THREE.MeshPhysicalMaterial({ color: 0x15171a, roughness: 0.25, metalness: 0.5, clearcoat: 0.6, clearcoatRoughness: 0.2 });
  const fabric = new THREE.MeshStandardMaterial({ ...weave, color: 0x7a8794, roughness: 1, metalness: 0, normalScale: new THREE.Vector2(0.8, 0.8) });
  const woodDark = new THREE.MeshPhysicalMaterial({
    ...walnut, color: 0xffffff, roughness: 1, metalness: 0, normalScale: new THREE.Vector2(0.6, 0.6), clearcoat: 0.3, clearcoatRoughness: 0.4,
  });
  const metal = new THREE.MeshStandardMaterial({ color: 0xc8ccd0, roughness: 0.3, metalness: 0.85 });
  const mattress = new THREE.MeshStandardMaterial({ ...weave, color: 0xf1efea, roughness: 1, metalness: 0, normalScale: new THREE.Vector2(0.5, 0.5) });
  const bedding = new THREE.MeshStandardMaterial({ ...weave, color: 0x9db3c9, roughness: 1, metalness: 0, normalScale: new THREE.Vector2(0.6, 0.6) });
  const product = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.5, metalness: 0 });

  return {
    wall, floor, ceiling, glass, frame, door, trim, alu, brass, ceramic, dark, fabric, woodDark, metal, mattress, bedding, product,
    textures: [plaster, parquet, ceil, oak, walnut, weave],
  };
}
