import * as THREE from 'three';

// Procedural PBR textures (no external assets needed, works offline).
// Each set provides colour, normal and roughness maps generated on a canvas.

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function makeCanvas(size) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  return c;
}

// Height field -> normal map (Sobel).
function heightToNormal(heightCanvas, strength = 2) {
  const size = heightCanvas.width;
  const src = heightCanvas.getContext('2d').getImageData(0, 0, size, size).data;
  const out = makeCanvas(size);
  const ctx = out.getContext('2d');
  const img = ctx.createImageData(size, size);
  const h = (x, y) => src[(((y + size) % size) * size + ((x + size) % size)) * 4] / 255;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (h(x + 1, y) - h(x - 1, y)) * strength;
      const dy = (h(x, y + 1) - h(x, y - 1)) * strength;
      const len = Math.hypot(dx, dy, 1);
      const i = (y * size + x) * 4;
      img.data[i] = ((-dx / len) * 0.5 + 0.5) * 255;
      img.data[i + 1] = ((dy / len) * 0.5 + 0.5) * 255;
      img.data[i + 2] = ((1 / len) * 0.5 + 0.5) * 255;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return out;
}

function noiseLayer(ctx, size, rand, count, minA, maxA, minR, maxR, color) {
  for (let i = 0; i < count; i++) {
    const x = rand() * size, y = rand() * size;
    const r = minR + rand() * (maxR - minR);
    ctx.fillStyle = `rgba(${color},${minA + rand() * (maxA - minA)})`;
    ctx.fillRect(x, y, r, r);
  }
}

function toTexture(canvas, srgb, anisotropy) {
  const t = new THREE.CanvasTexture(canvas);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = anisotropy;
  t.needsUpdate = true;
  return t;
}

// ---- Plaster / painted wall ----
function plasterSet(size, aniso) {
  const rand = rng(11);
  const color = makeCanvas(size), cx = color.getContext('2d');
  cx.fillStyle = '#eeebe4'; cx.fillRect(0, 0, size, size);
  noiseLayer(cx, size, rand, size * 14, 0.02, 0.07, 1, 3, '120,110,100');
  noiseLayer(cx, size, rand, size * 10, 0.02, 0.06, 1, 3, '255,255,255');
  const height = makeCanvas(size), hx = height.getContext('2d');
  hx.fillStyle = '#808080'; hx.fillRect(0, 0, size, size);
  noiseLayer(hx, size, rand, size * 30, 0.1, 0.5, 1, 3, '255,255,255');
  noiseLayer(hx, size, rand, size * 30, 0.1, 0.5, 1, 3, '0,0,0');
  const rough = makeCanvas(size), rx = rough.getContext('2d');
  rx.fillStyle = '#d6d6d6'; rx.fillRect(0, 0, size, size);
  noiseLayer(rx, size, rand, size * 12, 0.05, 0.2, 1, 4, '120,120,120');
  return {
    map: toTexture(color, true, aniso),
    normalMap: toTexture(heightToNormal(height, 1.2), false, aniso),
    roughnessMap: toTexture(rough, false, aniso),
  };
}

// ---- Oak parquet (planks with offsets) ----
function parquetSet(size, aniso) {
  const rand = rng(23);
  const color = makeCanvas(size), cx = color.getContext('2d');
  const height = makeCanvas(size), hx = height.getContext('2d');
  const rough = makeCanvas(size), rx = rough.getContext('2d');
  hx.fillStyle = '#909090'; hx.fillRect(0, 0, size, size);
  rx.fillStyle = '#9a9a9a'; rx.fillRect(0, 0, size, size);
  const plankW = size / 8, plankL = size / 2;
  for (let row = 0; row < 8; row++) {
    const offset = rand() * plankL;
    for (let k = -1; k < 3; k++) {
      const x = offset + k * plankL, y = row * plankW;
      const base = 120 + rand() * 40;
      const r = base, g = base * 0.68, b = base * 0.42;
      cx.fillStyle = `rgb(${r},${g},${b})`;
      cx.fillRect(x, y, plankL, plankW);
      // grain
      for (let i = 0; i < 70; i++) {
        const gy = y + rand() * plankW;
        cx.strokeStyle = `rgba(${40 + rand() * 40},${25 + rand() * 20},10,${0.05 + rand() * 0.12})`;
        cx.lineWidth = 0.5 + rand() * 1.2;
        cx.beginPath();
        cx.moveTo(x, gy);
        cx.bezierCurveTo(x + plankL * 0.3, gy + (rand() - 0.5) * 4, x + plankL * 0.6, gy + (rand() - 0.5) * 4, x + plankL, gy);
        cx.stroke();
      }
      // gaps between planks
      for (const c of [hx, cx]) {
        c.strokeStyle = c === hx ? '#202020' : 'rgba(30,18,8,0.7)';
        c.lineWidth = 2;
        c.strokeRect(x, y, plankL, plankW);
      }
    }
  }
  rx.globalAlpha = 0.3;
  noiseLayer(rx, size, rand, size * 6, 0.05, 0.25, 2, 8, '60,60,60');
  rx.globalAlpha = 1;
  return {
    map: toTexture(color, true, aniso),
    normalMap: toTexture(heightToNormal(height, 3), false, aniso),
    roughnessMap: toTexture(rough, false, aniso),
  };
}

// ---- Ceiling (matt white) ----
function ceilingSet(size, aniso) {
  const set = plasterSet(size, aniso);
  const c = makeCanvas(8); const x = c.getContext('2d');
  x.fillStyle = '#f7f6f2'; x.fillRect(0, 0, 8, 8);
  set.map = toTexture(c, true, aniso);
  return set;
}

export function createMaterials(renderer, quality) {
  const size = quality === 'high' ? 1024 : quality === 'medium' ? 512 : 256;
  const aniso = Math.min(renderer.capabilities.getMaxAnisotropy(), quality === 'high' ? 8 : 4);

  const plaster = plasterSet(size, aniso);
  const parquet = parquetSet(size, aniso);
  const ceil = ceilingSet(size, aniso);

  const wall = new THREE.MeshStandardMaterial({
    ...plaster, color: 0xffffff, roughness: 1, metalness: 0, normalScale: new THREE.Vector2(0.6, 0.6),
  });
  const floor = new THREE.MeshStandardMaterial({
    ...parquet, color: 0xffffff, roughness: 1, metalness: 0, normalScale: new THREE.Vector2(1, 1),
  });
  const ceiling = new THREE.MeshStandardMaterial({
    ...ceil, color: 0xffffff, roughness: 1, metalness: 0,
  });
  const glass = new THREE.MeshPhysicalMaterial({
    color: 0xcfe6f0, roughness: 0.04, metalness: 0, transmission: 0, transparent: true, opacity: 0.22,
    envMapIntensity: 1.4, side: THREE.DoubleSide, depthWrite: false,
  });
  const frame = new THREE.MeshStandardMaterial({ color: 0xf2f2f0, roughness: 0.45, metalness: 0.1 });
  const door = new THREE.MeshStandardMaterial({ color: 0xc9a36b, roughness: 0.55, metalness: 0 });
  const trim = new THREE.MeshStandardMaterial({ color: 0xf4f2ee, roughness: 0.5, metalness: 0 });

  const alu = new THREE.MeshStandardMaterial({ color: 0x9aa0a6, roughness: 0.38, metalness: 0.85 });
  const brass = new THREE.MeshStandardMaterial({ color: 0xc9a24a, roughness: 0.3, metalness: 0.9 });
  const ceramic = new THREE.MeshPhysicalMaterial({ color: 0xf4f4f1, roughness: 0.12, metalness: 0, clearcoat: 0.8, clearcoatRoughness: 0.1 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x1b1d20, roughness: 0.35, metalness: 0.6 });
  const fabric = new THREE.MeshStandardMaterial({ color: 0x77828f, roughness: 0.96, metalness: 0 });
  const woodDark = new THREE.MeshStandardMaterial({ color: 0x8a5e3b, roughness: 0.55, metalness: 0 });
  const metal = new THREE.MeshStandardMaterial({ color: 0xc4c8cc, roughness: 0.42, metalness: 0.7 });
  const mattress = new THREE.MeshStandardMaterial({ color: 0xf1efea, roughness: 0.92, metalness: 0 });
  const bedding = new THREE.MeshStandardMaterial({ color: 0x9db3c9, roughness: 0.95, metalness: 0 });
  const product = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.55, metalness: 0 });

  return {
    wall, floor, ceiling, glass, frame, door, trim, alu, brass, ceramic, dark, fabric, woodDark, metal, mattress, bedding, product,
    textures: [plaster, parquet, ceil],
  };
}
