import './style.css';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { Sky } from 'three/addons/objects/Sky.js';
import { samplePlan } from './plan.js';
import { buildModel, DEFAULT_SETTINGS } from './builder.js';
import { createMaterials } from './materials.js';
import { Walker } from './walker.js';
import { createAvatar } from './avatar.js';
import { listProjects, saveProject, updateProject, loadProject, deleteProject, clearProjects, projectId } from './recents.js';
import { initDownload } from './download.js';

const $ = (id) => document.getElementById(id);
const isTouch = matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0;

const state = {
  plan: null,
  model: null,
  settings: { ...DEFAULT_SETTINGS },
  quality: 'auto',
  autoCap: 'high', // automatic quality never goes above this (lowered when the device is too slow)
  view: 'first',   // first | third person while walking
  person: 1.7,     // person height in metres
  fov: 78,
  effectiveQuality: 'medium',
  hour: 15,
  mode: 'overview', // overview | pick | walk
  materials: null,
  rebuildTimer: null,
  home: true,
  projectId: null, // id of the opened project in the recent list (null = sample or nothing)
  label: null,
};
let syncing = false; // true while sliders are set from a saved project (no rebuild per slider)

// ------------------------------------------------------------------ renderer / scene
const canvas = $('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.8;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.shadowMap.autoUpdate = false; // the sun does not move while walking: draw the shadow map only when something changes

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(60, 1, 0.05, 500);
camera.position.set(12, 14, 12);

const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.4;

const sun = new THREE.DirectionalLight(0xfff1dc, 3.2);
sun.castShadow = true;
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.03;
scene.add(sun, sun.target);

const hemi = new THREE.HemisphereLight(0xdfeaff, 0x8a7f72, 0.5);
scene.add(hemi);

// Physically based sky (Preetham): drawn once into a small cube map that serves as the background
const skyMesh = new Sky();
skyMesh.scale.setScalar(1000);
const skyScene = new THREE.Scene();
skyScene.add(skyMesh);
let skyRT = null, skyTimer = 0;
function refreshSky(dir, low) {
  const u = skyMesh.material.uniforms;
  u.turbidity.value = 3 + (1 - low) * 5;
  u.rayleigh.value = 1.2 + (1 - low) * 1.3;
  u.mieCoefficient.value = 0.004;
  u.mieDirectionalG.value = 0.82;
  u.sunPosition.value.copy(dir);
  clearTimeout(skyTimer);
  skyTimer = setTimeout(() => {
    const rt = pmrem.fromScene(skyScene, 0, 0.1, 2000);
    skyRT?.dispose();
    skyRT = rt;
    scene.background = rt.texture;
    scene.backgroundIntensity = 0.55;
  }, 60);
}

// ground: mottled lawn / paving so the horizon is not a flat colour
function groundTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#7b8570'; g.fillRect(0, 0, 256, 256);
  const img = g.getImageData(0, 0, 256, 256);
  for (let i = 0; i < img.data.length; i += 4) {
    const n = (Math.random() - 0.5) * 34;
    img.data[i] += n * 0.9; img.data[i + 1] += n; img.data[i + 2] += n * 0.7;
  }
  g.putImageData(img, 0, 0);
  for (let k = 0; k < 900; k++) {
    g.fillStyle = `rgba(${60 + Math.random() * 40},${80 + Math.random() * 50},${40 + Math.random() * 30},0.18)`;
    g.fillRect(Math.random() * 256, Math.random() * 256, 1 + Math.random() * 3, 2 + Math.random() * 6);
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(700, 700);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}
const ground = new THREE.Mesh(
  new THREE.CircleGeometry(2500, 64).rotateX(-Math.PI / 2),
  new THREE.MeshStandardMaterial({ map: groundTexture(), roughness: 1 }),
);
ground.position.y = -0.02;
ground.receiveShadow = true;
scene.add(ground);

const roomLights = new THREE.Group();
scene.add(roomLights);
const marker = new THREE.Mesh(
  new THREE.RingGeometry(0.18, 0.26, 32).rotateX(-Math.PI / 2),
  new THREE.MeshBasicMaterial({ color: 0x4aa3ff, depthTest: false, transparent: true }),
);
marker.visible = false;
marker.renderOrder = 10;
scene.add(marker);

const orbit = new OrbitControls(camera, canvas);
orbit.enableDamping = true;
orbit.maxPolarAngle = Math.PI / 2 - 0.02;

const walker = new Walker(camera, canvas, {
  joyZone: $('joyZone'), joyBase: $('joyBase'), joyKnob: $('joyKnob'),
});
const avatar = createAvatar();
scene.add(avatar.root);

const VignetteShader = {
  uniforms: { tDiffuse: { value: null }, strength: { value: 0.28 } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
  fragmentShader: 'uniform sampler2D tDiffuse; uniform float strength; varying vec2 vUv; void main(){ vec4 c = texture2D(tDiffuse, vUv); vec2 d = vUv - 0.5; float v = smoothstep(0.75, 0.2, length(d * vec2(1.0, 0.85))); c.rgb *= mix(1.0 - strength, 1.0, v); gl_FragColor = c; }',
};
let bloom = null;
let composer = null;
let gtao = null;
let basePR = 1;
// automatic resolution: lowers the render resolution when frames take too long, raises it back when there is room
const perf = { enabled: !/noperf/.test(location.search), ratio: 1, ceiling: 1, acc: 0, n: 0, slow: 0, fast: 0, cool: 0 };

// ------------------------------------------------------------------ quality
function resolveQuality() {
  if (state.quality !== 'auto') return state.quality;
  const order = ['low', 'medium', 'high'];
  const mem = navigator.deviceMemory ?? 8;
  let q = 'high';
  if (mem <= 2) q = 'low';
  else if (isTouch || Math.min(innerWidth, innerHeight) < 700) q = 'medium';
  return order[Math.min(order.indexOf(q), order.indexOf(state.autoCap))];
}

function applyQuality() {
  const q = resolveQuality();
  state.effectiveQuality = q;
  const dpr = devicePixelRatio || 1;
  basePR = q === 'high' ? Math.min(dpr, 2) : q === 'medium' ? Math.min(dpr, 1.5) : 1;
  renderer.setPixelRatio(basePR * perf.ratio);
  const mapSize = q === 'high' ? 4096 : q === 'medium' ? 2048 : 1024;
  if (sun.shadow.mapSize.x !== mapSize) {
    sun.shadow.mapSize.set(mapSize, mapSize);
    sun.shadow.map?.dispose();
    sun.shadow.map = null;
  }
  renderer.shadowMap.type = q === 'low' ? THREE.BasicShadowMap : THREE.PCFShadowMap;
  applyMaterialCost(q);
  setupComposer(q);
  resize();
  renderer.shadowMap.needsUpdate = true;
  if (state.model) setupLights();
}

// the clear-coat layer doubles the specular cost of a surface: keep it only on the high level
function applyMaterialCost(q) {
  const m = state.materials;
  if (!m) return;
  for (const mat of Object.values(m)) {
    if (!mat?.isMeshPhysicalMaterial) continue;
    mat.userData.cc ??= mat.clearcoat;
    const want = q === 'high' ? mat.userData.cc : 0;
    if (mat.clearcoat !== want) { mat.clearcoat = want; mat.needsUpdate = true; }
  }
}

function setupComposer(q) {
  composer?.dispose?.();
  composer = null; gtao = null; bloom = null;
  if (q !== 'high') return;
  try {
    const rt = new THREE.WebGLRenderTarget(innerWidth, innerHeight, { type: THREE.HalfFloatType, samples: 4 });
    composer = new EffectComposer(renderer, rt);
    composer.addPass(new RenderPass(scene, camera));
    gtao = new GTAOPass(scene, camera, innerWidth, innerHeight);
    gtao.output = GTAOPass.OUTPUT.Default;
    gtao.updateGtaoMaterial?.({ radius: 0.6, distanceExponent: 1.5, thickness: 1, scale: 1.2, samples: 8 });
    composer.addPass(gtao);
    composer.addPass(new OutputPass());
    composer.addPass(new ShaderPass(VignetteShader));
  } catch (err) {
    console.warn('Ambient occlusion non disponibile, uso il rendering base.', err);
    composer = null; gtao = null;
  }
}

// on the home screen (wide windows) the 3D scene sits to the right of the title
function applyHomeOffset() {
  const w = innerWidth, h = innerHeight;
  if (state.home && w > 900) camera.setViewOffset(w, h, -w * 0.2, 0, w, h); else camera.clearViewOffset();
  camera.updateProjectionMatrix();
}

function resize() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  applyHomeOffset();
  composer?.setPixelRatio?.(renderer.getPixelRatio());
  composer?.setSize(w, h);
  gtao?.setSize?.(w, h);
}
addEventListener('resize', resize);

// ------------------------------------------------------------------ sun
function updateSun() {
  const t = state.hour;
  const el = Math.max(0.14, Math.sin(((t - 6) / 12) * Math.PI) * 0.95);
  const az = ((t - 6) / 12) * Math.PI;
  const dir = new THREE.Vector3(Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az) * 0.8 + 0.25).normalize();
  const center = state.model ? state.model.bounds.getCenter(new THREE.Vector3()) : new THREE.Vector3();
  const size = state.model ? state.model.bounds.getSize(new THREE.Vector3()) : new THREE.Vector3(20, 3, 20);
  const radius = Math.max(8, Math.hypot(size.x, size.z) * 0.62);
  sun.position.copy(center).addScaledVector(dir, radius * 2.2);
  sun.target.position.copy(center);
  const c = sun.shadow.camera;
  c.left = -radius; c.right = radius; c.top = radius; c.bottom = -radius;
  c.near = 0.5; c.far = radius * 5;
  c.updateProjectionMatrix();
  const low = THREE.MathUtils.clamp((el - 0.14) / 0.5, 0, 1);
  sun.color.setHex(0xffb878).lerp(new THREE.Color(0xfff3e0), low);
  sun.intensity = 1.8 + low * 2.4;
  const sky = new THREE.Color(0xf0a878).lerp(new THREE.Color(0x9cc7ef), low);
  scene.background ??= sky;
  refreshSky(dir, low);
  const haze = new THREE.Color(0xd9b79a).lerp(new THREE.Color(0xbcd3e8), low);
  const fogFar = Math.max(420, radius * 9);
  scene.fog = new THREE.Fog(haze, fogFar * 0.22, fogFar);
  hemi.color.copy(sky).lerp(new THREE.Color(0xffffff), 0.5);
  renderer.shadowMap.needsUpdate = true;
}

// ------------------------------------------------------------------ model
function setRepeat(mat, r) {
  for (const k of ['map', 'normalMap', 'roughnessMap']) {
    if (mat[k]) { mat[k].repeat.set(r, r); mat[k].needsUpdate = true; }
  }
}

function disposeModel() {
  if (!state.model) return;
  scene.remove(state.model.group);
  state.model.group.traverse((o) => o.geometry?.dispose());
  state.model = null;
}

function disposeMaterials() {
  const m = state.materials;
  if (!m) return;
  for (const set of m.textures) for (const t of Object.values(set)) t.dispose();
  for (const v of Object.values(m)) if (v?.isMaterial) v.dispose();
  state.materials = null;
}

// Interior lights: only a few real lights exist at any time (each one costs on every pixel); they move to the
// light spots nearest to the viewer, so the rooms around you are lit and the cost stays constant.
let lightSpots = [];
function collectLightSpots(model) {
  const spots = [];
  for (const r of model.rooms) {
    const nx = Math.max(1, Math.round(r.w / 8)), nz = Math.max(1, Math.round(r.d / 8));
    for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) {
      spots.push(new THREE.Vector3(r.minX + ((i + 0.5) * r.w) / nx, model.wallHeight - 0.35, -(r.minY + ((j + 0.5) * r.d) / nz)));
    }
  }
  return spots;
}
function setupLights() {
  roomLights.clear();
  const n = state.effectiveQuality === 'high' ? 4 : state.effectiveQuality === 'medium' ? 3 : 2;
  for (let i = 0; i < Math.min(n, lightSpots.length); i++) {
    const l = new THREE.PointLight(0xfff0d8, 11, 16, 2);
    l.position.copy(lightSpots[i]);
    l.userData.spot = lightSpots[i];
    roomLights.add(l);
  }
  lightTimer = 1; // reassign on the next frame
}
const lampGeo = new THREE.CylinderGeometry(0.17, 0.2, 0.035, 24);
const lampMat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xffe9c4, emissiveIntensity: 5, roughness: 0.4 });
const lampRim = new THREE.MeshStandardMaterial({ color: 0xe8e8e8, roughness: 0.5, metalness: 0.2 });
function addLampFixtures(model) {
  if (!lightSpots.length) return;
  const n = Math.min(lightSpots.length, 600);
  const disc = new THREE.InstancedMesh(lampGeo, lampMat, n);
  const rim = new THREE.InstancedMesh(new THREE.TorusGeometry(0.2, 0.012, 8, 24).rotateX(Math.PI / 2), lampRim, n);
  const m = new THREE.Matrix4();
  for (let i = 0; i < n; i++) {
    m.makeTranslation(lightSpots[i].x, model.wallHeight - 0.025, lightSpots[i].z);
    disc.setMatrixAt(i, m);
    rim.setMatrixAt(i, m);
  }
  disc.frustumCulled = rim.frustumCulled = false;
  model.group.add(disc, rim);
}
let lightTimer = 0;
function updateLights(dt, focus, snap = false) {
  if (!roomLights.children.length) return;
  lightTimer -= dt;
  if (lightTimer <= 0) {
    lightTimer = 0.25;
    const taken = new Set();
    const lights = roomLights.children;
    // nearest free spot for each light, nearest spots first
    const order = lightSpots.map((p, i) => ({ i, d: Math.hypot(p.x - focus.x, p.z - focus.z) })).sort((a, b) => a.d - b.d).slice(0, lights.length);
    const spots = order.map((o) => lightSpots[o.i]);
    // keep lights that already sit on a wanted spot, give the others to the remaining ones
    const free = lights.filter((l) => !spots.includes(l.userData.spot));
    const wanted = spots.filter((p) => !lights.some((l) => l.userData.spot === p));
    free.forEach((l, i) => { l.userData.spot = wanted[i] ?? l.userData.spot; });
    void taken;
  }
  const k = snap ? 1 : Math.min(1, dt * 5);
  for (const l of roomLights.children) l.position.lerp(l.userData.spot, k);
}

function rebuild({ refit = false } = {}) {
  if (!state.plan) return;
  if (!state.materials) {
    state.materials = createMaterials(renderer, state.effectiveQuality);
    setRepeat(state.materials.wall, 0.5);
    setRepeat(state.materials.floor, 1 / 1.6);
    setRepeat(state.materials.ceiling, 0.5);
    state.materials.ceiling.side = THREE.BackSide;
  }
  applyMaterialCost(state.effectiveQuality);
  disposeModel();
  const model = buildModel(state.plan, state.materials, state.settings);
  state.model = model;
  scene.add(model.group);
  walker.setColliders(model.colliders);

  lightSpots = collectLightSpots(model);
  addLampFixtures(model);
  setupLights();
  prewarm();
  updateSun();
  renderer.shadowMap.needsUpdate = true;
  $('btnMode').disabled = false;
  if (refit) fitOverview();
  if (state.mode === 'walk') {
    // keep walking, but make sure we are not stuck inside a new wall
    walker.setColliders(model.colliders);
  }
}

// compile shaders and upload textures now, so that walking into a new room does not stall the first frame there
function prewarm() {
  try {
    for (const set of state.materials?.textures ?? []) for (const t of Object.values(set)) renderer.initTexture(t);
    renderer.compileAsync?.(scene, camera).catch(() => {});
  } catch { /* optional */ }
}

function scheduleRebuild() {
  clearTimeout(state.rebuildTimer);
  state.rebuildTimer = setTimeout(() => { persistMeta(); rebuild(); }, 120);
}

function fitOverview() {
  const b = state.model.bounds;
  const c = b.getCenter(new THREE.Vector3());
  const s = b.getSize(new THREE.Vector3());
  const r = Math.max(s.x, s.z, 6);
  orbit.target.copy(c);
  camera.position.set(c.x + r * 0.55, r * 0.95, c.z + r * 0.95);
  camera.near = 0.1; camera.far = Math.max(r * 40, 3000);
  camera.updateProjectionMatrix();
  orbit.update();
  marker.visible = false;
}

// ------------------------------------------------------------------ modes
function setMode(mode) {
  state.mode = mode;
  const btn = $('btnMode');
  orbit.enabled = mode === 'overview' || mode === 'pick';
  $('crosshair').hidden = mode !== 'walk' || state.view === 'third';
  if (mode === 'walk') {
    btn.textContent = 'Vista dall’alto';
    ground.visible = true;
    $('hint').textContent = isTouch
      ? 'Joystick a sinistra per muoverti · trascina a destra per guardare'
      : 'Clicca per guardare col mouse · W A S D per muoverti · Maiusc per correre · V cambia vista · M per la vista dall’alto';
    camera.fov = state.fov; camera.near = state.view === 'third' ? 0.1 : 0.05; camera.updateProjectionMatrix();
    $('btnView').hidden = false;
  } else {
    btn.textContent = 'Cammina';
    camera.fov = 60; camera.near = 0.1; camera.updateProjectionMatrix();
    walker.disable();
    $('btnView').hidden = true;
    avatar.root.visible = false;
    $('hint').textContent = mode === 'pick'
      ? 'Tocca un punto della pianta per entrare e iniziare a camminare'
      : 'Trascina per ruotare · rotella o pizzico per zoomare · poi premi “Cammina”';
  }
}

function startWalking(x, z) {
  setMode('walk');
  const yaw = Math.atan2(-(orbit.target.x - x), -(orbit.target.z - z));
  walker.height = state.person; walker.view = state.view; walker.ceilY = state.model?.wallHeight ?? 2.7;
  avatar.setHeading(Number.isFinite(yaw) ? yaw : 0);
  walker.enable(x, z, Number.isFinite(yaw) ? yaw : 0);
  marker.visible = false;
}

$('btnMode').addEventListener('click', () => {
  if (!state.model) return;
  if (state.mode === 'walk') { setMode('overview'); return; }
  if (state.mode === 'pick') { setMode('overview'); return; }
  // put the camera in a good top-down-ish view and wait for the user's tap
  const b = state.model.bounds;
  const c = b.getCenter(new THREE.Vector3());
  const s = b.getSize(new THREE.Vector3());
  orbit.target.copy(c);
  camera.position.set(c.x + 0.01, Math.max(s.x, s.z) * 1.15, c.z + 0.01 + Math.max(s.x, s.z) * 0.25);
  orbit.update();
  setMode('pick');
});

addEventListener('keydown', (e) => {
  if (e.code === 'KeyM' && state.model) setMode('overview');
  if (e.code === 'KeyV' && state.mode === 'walk' && !(e.target instanceof HTMLInputElement)) setView(state.view === 'third' ? 'first' : 'third');
});

// tap on the floor while in "pick" mode
const ray = new THREE.Raycaster();
const floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
let downAt = null;
canvas.addEventListener('pointerdown', (e) => { downAt = { x: e.clientX, y: e.clientY, t: performance.now() }; });
canvas.addEventListener('pointerup', (e) => {
  if (state.mode !== 'pick' || !downAt) return;
  const moved = Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y);
  if (moved > 8 || performance.now() - downAt.t > 600) return;
  const ndc = new THREE.Vector2((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  const hit = new THREE.Vector3();
  if (ray.ray.intersectPlane(floorPlane, hit)) startWalking(hit.x, hit.z);
});

// ------------------------------------------------------------------ UI
const ROLE_LABELS = { ignore: 'Ignora', wall: 'Muro', opening: 'Porte e vetrate', window: 'Finestra', door: 'Porta (varco)', furniture: 'Mobili (blocchi)', room: 'Stanza (pavimento)' };

function renderLayers() {
  const box = $('layers');
  box.textContent = '';
  for (const layer of state.plan.layers) {
    const row = document.createElement('div');
    row.className = 'layer-row' + (layer.visible === false ? ' off' : '');
    const left = document.createElement('label');
    left.className = 'eye';
    const vis = document.createElement('input');
    vis.type = 'checkbox'; vis.checked = layer.visible !== false; vis.title = 'Mostra / nascondi il layer';
    vis.addEventListener('change', () => { layer.visible = vis.checked; row.classList.toggle('off', !vis.checked); scheduleRebuild(); });
    const txt = document.createElement('div');
    txt.style.minWidth = '0';
    const name = document.createElement('div');
    name.className = 'name'; name.textContent = layer.name; name.title = layer.name;
    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.textContent = `${layer.segs} linee${layer.closed ? ` · ${layer.closed} chiuse` : ''}`;
    txt.append(name, meta);
    left.append(vis, txt);
    const sel = document.createElement('select');
    for (const [v, label] of Object.entries(ROLE_LABELS)) {
      const o = document.createElement('option');
      o.value = v; o.textContent = label; sel.append(o);
    }
    sel.value = layer.role;
    sel.addEventListener('change', () => { layer.role = sel.value; scheduleRebuild(); });
    row.append(left, sel);
    box.append(row);
  }
}

function bindSlider(id, outId, key, fmt, isSetting = true) {
  const el = $(id), out = $(outId);
  const show = () => { out.textContent = fmt(+el.value); };
  show();
  el.addEventListener('input', () => {
    show();
    if (isSetting && !syncing) { state.settings[key] = +el.value; scheduleRebuild(); }
  });
  return el;
}
bindSlider('height', 'oHeight', 'wallHeight', (v) => `${v.toFixed(2)} m`);
bindSlider('thin', 'oThin', 'thinThickness', (v) => `${Math.round(v * 100)} cm`);
bindSlider('sill', 'oSill', 'windowSill', (v) => `${Math.round(v * 100)} cm`);
bindSlider('door', 'oDoor', 'doorHeight', (v) => `${Math.round(v * 100)} cm`);
bindSlider('sun', 'oSun', 'hour', (v) => `${String(Math.floor(v)).padStart(2, '0')}:${String(Math.round((v % 1) * 60)).padStart(2, '0')}`, false)
  .addEventListener('input', (e) => { state.hour = +e.target.value; updateSun(); });

$('unit').addEventListener('change', (e) => { state.settings.unitOverride = e.target.value; rebuild({ refit: true }); });
$('quality').addEventListener('change', (e) => {
  state.quality = e.target.value;
  applyQuality();
  disposeMaterials();
  rebuild();
});
bindSlider('person', 'oPerson', 'person', (v) => `${v.toFixed(2)} m`, false)
  .addEventListener('input', (e) => { state.person = +e.target.value; walker.height = state.person; if (state.mode === 'walk') walker.update(0); persistMeta(); });
bindSlider('fov', 'oFov', 'fov', (v) => `${Math.round(v)}°`, false)
  .addEventListener('input', (e) => { state.fov = +e.target.value; if (state.mode === 'walk') { camera.fov = state.fov; camera.updateProjectionMatrix(); } persistMeta(); });
function setView(v) {
  state.view = v;
  walker.view = v;
  $('viewSel').value = v;
  $('btnView').textContent = v === 'third' ? '1ª persona' : '3ª persona';
  $('crosshair').hidden = state.mode !== 'walk' || v === 'third';
  if (state.mode === 'walk') {
    if (v === 'third') avatar.setHeading(walker.yaw);
    walker.update(0);
    camera.near = v === 'third' ? 0.1 : 0.05; camera.updateProjectionMatrix();
  }
  persistMeta();
}
$('viewSel').addEventListener('change', (e) => setView(e.target.value));
function setGender(g) {
  state.gender = g === 'female' ? 'female' : 'male';
  $('gender').value = state.gender;
  avatar.setGender(state.gender);
  try { localStorage.setItem('p3d.gender', state.gender); } catch { /* private mode */ }
}
$('gender').addEventListener('change', (e) => setGender(e.target.value));
try { setGender(localStorage.getItem('p3d.gender') || 'male'); } catch { setGender('male'); }
$('btnView').addEventListener('click', () => setView(state.view === 'third' ? 'first' : 'third'));

$('btnPanel').addEventListener('click', () => { $('panel').hidden = !$('panel').hidden; });
$('btnClose').addEventListener('click', () => { $('panel').hidden = true; });

function showStatus(text, error = false) {
  const s = $('status');
  s.hidden = !text;
  s.textContent = text ?? '';
  s.classList.toggle('error', error);
}

function renderReport(plan) {
  const box = $('report');
  const r = plan.report;
  if (!box) return;
  box.textContent = '';
  if (!r) return;
  const add = (cls, text) => { const d = document.createElement('div'); d.className = cls; d.textContent = text; box.appendChild(d); };
  add('rep-line', `Formato: ${r.version || 'n.d.'} · ${r.entities} entità lette`);
  if (r.counts?.length) add('rep-line', r.counts.map((c) => `${c.type} ${c.n}`).join(' · '));
  if (r.ignored?.length) add('rep-line rep-warn', 'Non convertite: ' + r.ignored.map((c) => `${c.type} ${c.n}`).join(', '));
  for (const w of r.warnings ?? []) add('rep-line ' + (w.level === 'warn' || w.level === 'error' ? 'rep-warn' : ''), (w.level === 'info' ? 'ℹ ' : '⚠ ') + w.text);
  if (!(r.warnings ?? []).length) add('rep-line rep-ok', '✓ Nessuna anomalia rilevata nella lettura.');
}

function usePlan(plan, label, opts = {}) {
  state.plan = plan;
  state.label = opts.background ? null : label;
  if (opts.roles) for (const l of plan.layers) if (opts.roles[l.name]) l.role = opts.roles[l.name];
  for (const l of plan.layers) l.visible = !(opts.settings?.hidden ?? []).includes(l.name);
  if (opts.settings) applySavedSettings(opts.settings);
  else { state.settings.unitOverride = 'auto'; $('unit').value = 'auto'; }
  renderLayers();
  renderReport(plan);
  setMode('overview');
  rebuild({ refit: true });
  setHome(!!opts.background);
  if (opts.background) return;
  const st = state.model.stats;
  const guess = plan.unitsGuessed ? ' · unità stimate dalle dimensioni: controlla in Impostazioni' : '';
  if (!st.walls && !st.windows) {
    showStatus('Nessun muro trovato: apri Impostazioni e assegna il layer dei muri.', true);
    setTimeout(() => showStatus(null), 6000);
  } else {
    showStatus(`${label}: ${st.solids} muri, ${st.doors} porte, ${st.windows} finestre, ${st.furniture} mobili${guess}`);
    setTimeout(() => showStatus(null), 5000);
  }
}

const SLIDERS = [['height', 'wallHeight'], ['thin', 'thinThickness'], ['sill', 'windowSill'], ['door', 'doorHeight']];
function applySavedSettings(saved) {
  syncing = true;
  Object.assign(state.settings, saved.settings ?? {});
  for (const [id, key] of SLIDERS) {
    const el = $(id);
    if (state.settings[key] != null) { el.value = state.settings[key]; el.dispatchEvent(new Event('input')); }
  }
  if (saved.hour != null) { state.hour = saved.hour; $('sun').value = saved.hour; $('sun').dispatchEvent(new Event('input')); }
  $('unit').value = state.settings.unitOverride ?? 'auto';
  if (saved.person) { $('person').value = saved.person; $('person').dispatchEvent(new Event('input')); }
  if (saved.fov) { $('fov').value = saved.fov; $('fov').dispatchEvent(new Event('input')); }
  if (saved.view) { $('viewSel').value = saved.view; setView(saved.view); }
  syncing = false;
}

function hiddenLayers() {
  return state.plan.layers.filter((l) => l.visible === false).map((l) => l.name);
}
function savedSettings() {
  return { settings: { ...state.settings }, hour: state.hour, hidden: hiddenLayers(), person: state.person, view: state.view, fov: state.fov };
}
function currentRoles() {
  return Object.fromEntries(state.plan.layers.map((l) => [l.name, l.role]));
}
function persistMeta() {
  if (!state.projectId || !state.plan) return;
  updateProject(state.projectId, { roles: currentRoles(), settings: savedSettings() });
}

// Small JPEG of the current view for the recent-projects card.
function snapshot(w = 480, h = 300) {
  try {
    if (composer) composer.render(0); else renderer.render(scene, camera);
    const src = renderer.domElement;
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d');
    const k = Math.max(w / src.width, h / src.height);
    const sw = w / k, sh = h / k;
    ctx.drawImage(src, (src.width - sw) / 2, (src.height - sh) / 2, sw, sh, 0, 0, w, h);
    return c.toDataURL('image/jpeg', 0.78);
  } catch { return null; }
}

async function openBytes(bytes, name, saved = null) {
  showStatus(saved ? 'Riapro il progetto…' : 'Lettura del disegno in corso…');
  await new Promise((r) => setTimeout(r, 30)); // let the message paint
  const { loadPlan } = await import('./dwgLoader.js');
  const plan = await loadPlan(bytes, name);
  if (!plan.segments.length) throw new Error('Il disegno non contiene linee leggibili nello spazio modello.');
  state.projectId = projectId(name, bytes.byteLength);
  usePlan(plan, name, saved ? { roles: saved.roles, settings: saved.settings } : {});
  // remember it (after the first frame so the thumbnail shows the model)
  requestAnimationFrame(() => {
    const thumb = snapshot();
    const st = state.model.stats;
    saveProject({
      id: state.projectId, name, bytes, thumb,
      stats: { solids: st.solids, doors: st.doors, furniture: st.furniture, rooms: st.rooms },
      roles: currentRoles(), settings: savedSettings(),
    }).then(refreshRecents);
  });
}

async function openFile(file) {
  if (!file) return;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    await openBytes(bytes, file.name);
  } catch (err) {
    console.error(err);
    showStatus(`Errore: ${err.message ?? err}`, true);
    setHome(state.home);
  }
}

// ------------------------------------------------------------------ home screen
function setHome(on) {
  state.home = on;
  document.body.classList.toggle('is-home', on);
  orbit.autoRotate = on;
  orbit.autoRotateSpeed = 0.7;
  applyHomeOffset();
  $('btnResume').hidden = !(on && state.plan && state.label);
  if (on) { if (state.mode === 'walk') setMode('overview'); refreshRecents(); }
}

const whenText = (t) => {
  const d = new Date(t), now = new Date();
  const hm = d.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return `Oggi, ${hm}`;
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return `Ieri, ${hm}`;
  return d.toLocaleDateString('it-IT', { day: 'numeric', month: 'short', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
};

async function refreshRecents() {
  const list = await listProjects();
  const box = $('recents');
  $('recentsBox').hidden = !list.length;
  box.textContent = '';
  for (const p of list) {
    const card = document.createElement('div');
    card.className = 'card'; card.tabIndex = 0; card.setAttribute('role', 'button');
    const img = document.createElement('img');
    img.className = 'thumb'; img.alt = ''; img.loading = 'lazy';
    if (p.thumb) img.src = p.thumb;
    const body = document.createElement('div'); body.className = 'body';
    const name = document.createElement('div'); name.className = 'name'; name.textContent = p.name; name.title = p.name;
    const meta = document.createElement('div'); meta.className = 'meta';
    const st = p.stats || {};
    meta.textContent = `${st.solids ?? 0} muri · ${st.doors ?? 0} porte · ${st.furniture ?? 0} mobili`;
    const when = document.createElement('div'); when.className = 'when'; when.textContent = `${whenText(p.openedAt)} · ${(p.size / 1048576).toFixed(1)} MB`;
    body.append(name, meta, when);
    const del = document.createElement('button');
    del.className = 'del'; del.type = 'button'; del.textContent = '×'; del.setAttribute('aria-label', `Rimuovi ${p.name} dai recenti`);
    del.addEventListener('click', async (e) => { e.stopPropagation(); await deleteProject(p.id); refreshRecents(); });
    card.append(img, body, del);
    const open = async () => {
      try {
        const rec = await loadProject(p.id);
        if (!rec) { await deleteProject(p.id); refreshRecents(); showStatus('Questo progetto non è più disponibile.', true); setTimeout(() => showStatus(null), 4000); return; }
        document.body.classList.remove('is-home');
        await openBytes(rec.bytes, p.name, rec.meta);
      } catch (err) { console.error(err); showStatus(`Errore: ${err.message ?? err}`, true); setHome(true); }
    };
    card.addEventListener('click', open);
    card.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
    box.append(card);
  }
}

$('file').addEventListener('change', (e) => { openFile(e.target.files[0]); e.target.value = ''; });
const openSample = () => { state.projectId = null; usePlan(samplePlan(), 'Appartamento di esempio'); };
$('btnSample').addEventListener('click', openSample);
$('btnSampleHome').addEventListener('click', openSample);
$('fileHome').addEventListener('change', (e) => { openFile(e.target.files[0]); e.target.value = ''; });
$('btnHome').addEventListener('click', () => setHome(true));
$('btnResume').addEventListener('click', () => { setHome(false); setMode('overview'); });
$('btnClearRecents').addEventListener('click', async () => { await clearProjects(); refreshRecents(); });
$('drop').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('fileHome').click(); } });
addEventListener('dragenter', () => $('drop').classList.add('over'));
addEventListener('dragleave', (e) => { if (!e.relatedTarget) $('drop').classList.remove('over'); });
addEventListener('drop', () => $('drop').classList.remove('over'));

// drag & drop on desktop
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', (e) => { e.preventDefault(); openFile(e.dataTransfer?.files?.[0]); });

// ------------------------------------------------------------------ automatic resolution
function perfTick(dt) {
  if (!perf.enabled || state.home || document.hidden) { perf.acc = 0; perf.n = 0; return; }
  if (dt > 0.12) return; // a one-off hitch (new room, tab switch): not a sign of a slow device
  perf.acc += dt; perf.n++;
  if (perf.cool > 0) { perf.cool--; perf.acc = 0; perf.n = 0; return; } // let the frame times settle after a change
  if (perf.n < 24) return;
  const avg = perf.acc / perf.n;
  perf.acc = 0; perf.n = 0;
  let changed = false;
  if (avg > 0.021 && perf.ratio > 0.5) { // below ~48 fps: lower the resolution a little
    perf.ceiling = Math.min(perf.ceiling, perf.ratio * 0.97); // do not climb back to a ratio that was too slow
    perf.ratio = Math.max(0.5, perf.ratio * 0.86); changed = true; perf.slow = 0;
  } else if (avg < 0.0145 && perf.ratio < Math.min(1, perf.ceiling)) { // comfortably above 60 fps
    if (++perf.fast >= 4) { perf.ratio = Math.min(1, perf.ceiling, perf.ratio * 1.08); changed = true; perf.fast = 0; }
  } else perf.fast = 0;
  // still slow at the lowest resolution: take away the heavy effects (automatic level only)
  if (avg > 0.028 && perf.ratio <= 0.6 && state.quality === 'auto' && state.autoCap !== 'low') {
    if (++perf.slow >= 2) {
      state.autoCap = resolveQuality() === 'high' ? 'medium' : 'low';
      perf.slow = 0; perf.ratio = 0.85; perf.ceiling = 1; perf.cool = 30;
      applyQuality();
      return;
    }
  }
  if (changed) { renderer.setPixelRatio(basePR * perf.ratio); resize(); perf.cool = 20; }
}

// ------------------------------------------------------------------ loop
let frameNo = 0;
const timer = new THREE.Timer();
function frame() {
  timer.update();
  const dt = timer.getDelta();
  if (state.mode === 'walk') walker.update(dt);
  else orbit.update();
  const moving = state.model?.update?.(dt, camera.position.x, camera.position.z, state.mode === 'walk');
  if (moving && (frameNo++ & 1) === 0) renderer.shadowMap.needsUpdate = true; // a door is swinging (every other frame)
  if (state.mode === 'walk') avatar.sync(walker, dt);
  if (state.model) updateLights(dt, state.mode === 'walk' ? camera.position : orbit.target);
  perfTick(dt);
  if (composer) composer.render(dt); else renderer.render(scene, camera);
  requestAnimationFrame(frame);
}

applyQuality();
updateSun();
setMode('overview');
$('hint').textContent = 'Apri un file DWG, oppure prova l’esempio';
frame();
// home screen: the sample flat turns slowly behind the title
usePlan(samplePlan(), 'sfondo', { background: true });
initDownload();

// PWA: works offline once opened
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

window.__app = { perf, avatar, setGender, setView, state, setHome, refreshRecents, usePlan, samplePlan, startWalking, setMode, walker, camera, renderer, orbit };
