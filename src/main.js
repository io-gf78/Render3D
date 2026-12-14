import './style.css';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { samplePlan } from './plan.js';
import { buildModel, DEFAULT_SETTINGS } from './builder.js';
import { createMaterials } from './materials.js';
import { Walker } from './walker.js';
import { listProjects, saveProject, updateProject, loadProject, deleteProject, clearProjects, projectId } from './recents.js';
import { initDownload } from './download.js';

const $ = (id) => document.getElementById(id);
const isTouch = matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0;

const state = {
  plan: null,
  model: null,
  settings: { ...DEFAULT_SETTINGS },
  quality: 'auto',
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

const ground = new THREE.Mesh(
  new THREE.CircleGeometry(300, 64).rotateX(-Math.PI / 2),
  new THREE.MeshStandardMaterial({ color: 0x6f7a68, roughness: 1 }),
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

let composer = null;
let gtao = null;

// ------------------------------------------------------------------ quality
function resolveQuality() {
  if (state.quality !== 'auto') return state.quality;
  const mem = navigator.deviceMemory ?? 8;
  if (mem <= 2) return 'low';
  if (isTouch || Math.min(innerWidth, innerHeight) < 700) return 'medium';
  return 'high';
}

function applyQuality() {
  const q = resolveQuality();
  state.effectiveQuality = q;
  const dpr = devicePixelRatio || 1;
  renderer.setPixelRatio(q === 'high' ? Math.min(dpr, 2) : q === 'medium' ? Math.min(dpr, 1.5) : 1);
  const mapSize = q === 'high' ? 4096 : q === 'medium' ? 2048 : 1024;
  if (sun.shadow.mapSize.x !== mapSize) {
    sun.shadow.mapSize.set(mapSize, mapSize);
    sun.shadow.map?.dispose();
    sun.shadow.map = null;
  }
  renderer.shadowMap.type = q === 'low' ? THREE.BasicShadowMap : THREE.PCFShadowMap;
  setupComposer(q);
  resize();
}

function setupComposer(q) {
  composer?.dispose?.();
  composer = null; gtao = null;
  if (q !== 'high') return;
  try {
    composer = new EffectComposer(renderer);
    composer.addPass(new RenderPass(scene, camera));
    gtao = new GTAOPass(scene, camera, innerWidth, innerHeight);
    gtao.output = GTAOPass.OUTPUT.Default;
    gtao.updateGtaoMaterial?.({ radius: 0.6, distanceExponent: 1.5, thickness: 1, scale: 1.2, samples: 12 });
    composer.addPass(gtao);
    composer.addPass(new OutputPass());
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
  scene.background = sky;
  hemi.color.copy(sky).lerp(new THREE.Color(0xffffff), 0.5);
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

function rebuild({ refit = false } = {}) {
  if (!state.plan) return;
  if (!state.materials) {
    state.materials = createMaterials(renderer, state.effectiveQuality);
    setRepeat(state.materials.wall, 0.5);
    setRepeat(state.materials.floor, 1 / 1.6);
    setRepeat(state.materials.ceiling, 0.5);
    state.materials.ceiling.side = THREE.BackSide;
  }
  disposeModel();
  const model = buildModel(state.plan, state.materials, state.settings);
  state.model = model;
  scene.add(model.group);
  walker.setColliders(model.colliders);

  // interior lights, one per room (not on low quality)
  roomLights.clear();
  if (state.effectiveQuality !== 'low') {
    const rooms = model.rooms.slice().sort((a, b) => b.w * b.d - a.w * a.d).slice(0, 6);
    const maxLights = state.effectiveQuality === 'high' ? 24 : 10;
    let used = 0;
    for (const r of rooms) {
      // big halls get a grid of lights (about one every 8 m), small rooms a single one
      const nx = Math.max(1, Math.round(r.w / 8)), nz = Math.max(1, Math.round(r.d / 8));
      for (let i = 0; i < nx && used < maxLights; i++) {
        for (let j = 0; j < nz && used < maxLights; j++) {
          const l = new THREE.PointLight(0xfff0d8, 9, 14, 2);
          l.position.set(r.minX + ((i + 0.5) * r.w) / nx, model.wallHeight - 0.35, -(r.minY + ((j + 0.5) * r.d) / nz));
          roomLights.add(l);
          used++;
        }
      }
    }
  }
  updateSun();
  $('btnMode').disabled = false;
  if (refit) fitOverview();
  if (state.mode === 'walk') {
    // keep walking, but make sure we are not stuck inside a new wall
    walker.setColliders(model.colliders);
  }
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
  camera.near = 0.1; camera.far = r * 40;
  camera.updateProjectionMatrix();
  orbit.update();
  marker.visible = false;
}

// ------------------------------------------------------------------ modes
function setMode(mode) {
  state.mode = mode;
  const btn = $('btnMode');
  orbit.enabled = mode === 'overview' || mode === 'pick';
  $('crosshair').hidden = mode !== 'walk';
  if (mode === 'walk') {
    btn.textContent = 'Vista dall’alto';
    ground.visible = true;
    $('hint').textContent = isTouch
      ? 'Joystick a sinistra per muoverti · trascina a destra per guardare'
      : 'Clicca per guardare col mouse · W A S D per muoverti · Maiusc per correre · M per la vista dall’alto';
    camera.fov = 72; camera.near = 0.05; camera.updateProjectionMatrix();
  } else {
    btn.textContent = 'Cammina';
    camera.fov = 60; camera.updateProjectionMatrix();
    walker.disable();
    $('hint').textContent = mode === 'pick'
      ? 'Tocca un punto della pianta per entrare e iniziare a camminare'
      : 'Trascina per ruotare · rotella o pizzico per zoomare · poi premi “Cammina”';
  }
}

function startWalking(x, z) {
  setMode('walk');
  const yaw = Math.atan2(-(orbit.target.x - x), -(orbit.target.z - z));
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
    row.className = 'layer-row';
    const left = document.createElement('div');
    const name = document.createElement('div');
    name.className = 'name'; name.textContent = layer.name; name.title = layer.name;
    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.textContent = `${layer.segs} linee${layer.closed ? ` · ${layer.closed} chiuse` : ''}`;
    left.append(name, meta);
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
$('btnPanel').addEventListener('click', () => { $('panel').hidden = !$('panel').hidden; });
$('btnClose').addEventListener('click', () => { $('panel').hidden = true; });

function showStatus(text, error = false) {
  const s = $('status');
  s.hidden = !text;
  s.textContent = text ?? '';
  s.classList.toggle('error', error);
}

function usePlan(plan, label, opts = {}) {
  state.plan = plan;
  state.label = opts.background ? null : label;
  if (opts.roles) for (const l of plan.layers) if (opts.roles[l.name]) l.role = opts.roles[l.name];
  if (opts.settings) applySavedSettings(opts.settings);
  else { state.settings.unitOverride = 'auto'; $('unit').value = 'auto'; }
  renderLayers();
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
  syncing = false;
}

function currentRoles() {
  return Object.fromEntries(state.plan.layers.map((l) => [l.name, l.role]));
}
function persistMeta() {
  if (!state.projectId || !state.plan) return;
  updateProject(state.projectId, { roles: currentRoles(), settings: { settings: { ...state.settings }, hour: state.hour } });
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
      roles: currentRoles(), settings: { settings: { ...state.settings }, hour: state.hour },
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

// ------------------------------------------------------------------ loop
const timer = new THREE.Timer();
function frame() {
  timer.update();
  const dt = timer.getDelta();
  if (state.mode === 'walk') walker.update(dt);
  else orbit.update();
  state.model?.update?.(dt, camera.position.x, camera.position.z, state.mode === 'walk');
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

window.__app = { state, setHome, refreshRecents, usePlan, samplePlan, startWalking, setMode, walker, camera, renderer, orbit };
