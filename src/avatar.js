import * as THREE from 'three';

// Articulated human figure (1.73 m at scale 1) for the third-person view. It faces -Z.
// Male and female bodies share one rig: hip → knee → ankle, shoulder → elbow → wrist, with a gentle walk cycle.
const UNIT = 1.73;

let weaveTex = null;
function weave() {
  if (weaveTex) return weaveTex;
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  g.fillStyle = '#808080'; g.fillRect(0, 0, 64, 64);
  for (let y = 0; y < 64; y += 2) for (let x = 0; x < 64; x += 2) {
    const v = ((x + y) / 2) % 2 ? 150 : 105;
    g.fillStyle = `rgb(${v},${v},${v})`; g.fillRect(x, y, 2, 2);
  }
  weaveTex = new THREE.CanvasTexture(c);
  weaveTex.wrapS = weaveTex.wrapT = THREE.RepeatWrapping;
  weaveTex.repeat.set(6, 6);
  weaveTex.colorSpace = THREE.NoColorSpace;
  return weaveTex;
}

const cloth = (color, rough = 0.85) => new THREE.MeshPhysicalMaterial({ color, roughness: rough, metalness: 0, bumpMap: weave(), bumpScale: 0.6, sheen: 0.6, sheenRoughness: 0.6, sheenColor: new THREE.Color(color).lerp(new THREE.Color(0xffffff), 0.3) });
const solid = (color, rough = 0.6, extra = {}) => new THREE.MeshPhysicalMaterial({ color, roughness: rough, metalness: 0, ...extra });

const STYLES = {
  male: {
    skin: 0xd8a47c, hair: 0x2f2119, top: 0x3d6a9c, bottom: 0x2c3342, shoe: 0xefefef,
    shoulder: 0.2, chest: 0.172, waist: 0.15, hip: 0.158, depthK: 0.62, hipY: 0.92, thigh: 0.078, arm: 0.04, neck: 0.052,
  },
  female: {
    skin: 0xe3b392, hair: 0x4a2a1c, top: 0xa8444f, bottom: 0x3b4660, shoe: 0xf2ece4,
    shoulder: 0.168, chest: 0.15, waist: 0.12, hip: 0.15, depthK: 0.6, hipY: 0.9, thigh: 0.078, arm: 0.034, neck: 0.04,
  },
};

function buildFigure(kind) {
  const S = STYLES[kind];
  const female = kind === 'female';
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);

  const skin = solid(S.skin, 0.55, { sheen: 0.3, sheenColor: new THREE.Color(0xffc9a8), sheenRoughness: 0.5 });
  const top = cloth(S.top), bottom = cloth(S.bottom, 0.8);
  const hairM = solid(S.hair, 0.45, { sheen: 0.5, sheenColor: new THREE.Color(0x8a6a50), sheenRoughness: 0.4 });
  const sole = solid(0xf4f4f4, 0.7), upper = solid(S.shoe, 0.55), dark = solid(0x16110f, 0.4), white = solid(0xfafafa, 0.25), lip = solid(female ? 0xb4534f : 0xa86458, 0.5);

  const add = (parent, geo, m, x = 0, y = 0, z = 0) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); parent.add(o); return o; };
  const taper = (parent, rt, rb, len, m, y0 = 0) => { // tapered limb segment hanging down from the joint
    const o = add(parent, new THREE.CylinderGeometry(rt, rb, len, 14, 1), m, 0, y0 - len / 2, 0);
    return o;
  };

  // ---- torso (lathe profile, elliptical cross-section) ----
  const prof = female
    ? [[0.125, 0], [0.145, 0.07], [0.15, 0.14], [0.12, 0.26], [0.108, 0.32], [0.14, 0.4], [0.152, 0.45], [0.147, 0.5], [0.12, 0.53], [0.07, 0.55]]
    : [[0.145, 0], [0.158, 0.08], [0.152, 0.2], [0.148, 0.3], [0.165, 0.4], [0.176, 0.46], [0.18, 0.5], [0.13, 0.54], [0.07, 0.55]];
  const torsoGeo = new THREE.LatheGeometry(prof.map(([r, y]) => new THREE.Vector2(r, y)), 28);
  const torso = add(body, torsoGeo, top, 0, S.hipY, 0);
  torso.scale.set(female ? 1.0 : 1.12, 1, S.depthK * 1.2);
  // trousers waistband / hips
  const pelvis = add(body, new THREE.SphereGeometry(S.hip * 0.92, 20, 14), bottom, 0, S.hipY - 0.025, 0);
  pelvis.scale.set(1.08, 0.8, S.depthK * 1.15);
  if (female) { // bust
    for (const sx of [-1, 1]) { const b = add(body, new THREE.SphereGeometry(0.062, 14, 10), top, sx * 0.07, S.hipY + 0.4, -0.082); b.scale.set(1, 0.95, 0.85); }
  }
  // neck, head
  add(body, new THREE.CylinderGeometry(S.neck, S.neck * 1.12, 0.1, 14), skin, 0, 1.49, 0);
  const head = new THREE.Group();
  head.position.set(0, 1.6, 0);
  body.add(head);
  const skull = add(head, new THREE.SphereGeometry(0.1, 28, 20), skin);
  skull.scale.set(0.93, 1.13, 1.0);
  const jaw = add(head, new THREE.SphereGeometry(0.075, 20, 14), skin, 0, -0.045, -0.012);
  jaw.scale.set(0.95, 0.95, 0.95);
  for (const sx of [-1, 1]) {
    add(head, new THREE.SphereGeometry(0.019, 10, 8), skin, sx * 0.092, -0.005, 0.003).scale.set(0.5, 1.1, 0.8);
    const eyeW = add(head, new THREE.SphereGeometry(0.0145, 14, 10), white, sx * 0.036, 0.012, -0.088);
    eyeW.scale.set(1.15, 0.8, 0.6);
    add(head, new THREE.SphereGeometry(0.0085, 12, 8), solid(female ? 0x4a3b2a : 0x2b2118, 0.2), sx * 0.036, 0.012, -0.0945);
    const brow = add(head, new THREE.BoxGeometry(0.036, 0.007, 0.008), hairM, sx * 0.037, 0.04, -0.09);
    brow.rotation.z = -sx * 0.12;
  }
  add(head, new THREE.ConeGeometry(0.014, 0.036, 10), skin, 0, -0.012, -0.098).rotation.x = -Math.PI / 2 + 0.55;
  const mouth = add(head, new THREE.BoxGeometry(0.04, 0.007, 0.008), lip, 0, -0.058, -0.088);
  mouth.rotation.x = 0.1;
  // hair
  const cap = add(head, new THREE.SphereGeometry(0.108, 28, 18, 0, Math.PI * 2, 0, Math.PI * (female ? 0.62 : 0.5)), hairM, 0, 0.012, 0.012);
  cap.scale.set(0.95, 1.12, 1.04);
  cap.rotation.x = -0.08;
  if (female) {
    const back = add(head, new THREE.CapsuleGeometry(0.095, 0.2, 6, 16), hairM, 0, -0.1, 0.045);
    back.scale.set(1.0, 1, 0.78);
    for (const sx of [-1, 1]) add(head, new THREE.CapsuleGeometry(0.03, 0.18, 4, 10), hairM, sx * 0.09, -0.07, 0.0);
  } else {
    add(head, new THREE.BoxGeometry(0.17, 0.03, 0.05), hairM, 0, 0.082, -0.07).rotation.x = 0.3;
  }

  // ---- arms ----
  const arms = [];
  for (const sx of [-1, 1]) {
    const shoulder = new THREE.Group();
    shoulder.position.set(sx * (S.shoulder + 0.012), S.hipY + 0.5, 0);
    body.add(shoulder);
    add(shoulder, new THREE.SphereGeometry(S.arm * 1.45, 14, 10), top);
    taper(shoulder, S.arm * 1.4, S.arm * 1.15, 0.29, top);        // sleeve covers the upper arm
    const elbow = new THREE.Group();
    elbow.position.y = -0.29;
    shoulder.add(elbow);
    add(elbow, new THREE.SphereGeometry(S.arm * 1.12, 12, 8), top);
    taper(elbow, S.arm * 1.1, S.arm * 0.8, 0.07, top);
    taper(elbow, S.arm * 0.95, S.arm * 0.7, 0.2, skin, -0.07);       // bare forearm
    const wrist = new THREE.Group();
    wrist.position.y = -0.27;
    elbow.add(wrist);
    const hand = add(wrist, new THREE.SphereGeometry(S.arm * 1.2, 12, 10), skin, 0, -0.04, 0);
    hand.scale.set(0.8, 1.3, 0.55);
    arms.push({ shoulder, elbow, sx });
  }

  // ---- legs ----
  const legs = [];
  for (const sx of [-1, 1]) {
    const hipJ = new THREE.Group();
    hipJ.position.set(sx * 0.085, S.hipY - 0.01, 0);
    body.add(hipJ);
    taper(hipJ, S.thigh, S.thigh * 0.72, 0.42, bottom);
    const knee = new THREE.Group();
    knee.position.y = -0.42;
    hipJ.add(knee);
    add(knee, new THREE.SphereGeometry(S.thigh * 0.72, 12, 10), bottom);
    taper(knee, S.thigh * 0.7, S.thigh * 0.5, 0.38, bottom);
    const ankle = new THREE.Group();
    ankle.position.y = -0.38;
    knee.add(ankle);
    // sneaker
    const toe = add(ankle, new THREE.CapsuleGeometry(0.04, 0.13, 6, 12), upper, 0, -0.03, -0.065);
    toe.rotation.x = Math.PI / 2; toe.scale.set(1.15, 1, 0.8);
    add(ankle, new THREE.BoxGeometry(0.082, 0.038, 0.27), sole, 0, -0.065, -0.06);
    add(ankle, new THREE.SphereGeometry(0.045, 10, 8), upper, 0, -0.02, 0.01);
    legs.push({ hipJ, knee, ankle, sx });
  }
  void dark;
  body.position.y = -(S.hipY - 0.01 - 0.8 - 0.084); // sneaker soles at the floor
  return { root, body, arms, legs, head };
}

export function createAvatar() {
  const root = new THREE.Group();
  let fig = null;
  let kind = 'male';

  // soft blob under the feet (the sun shadow map is not redrawn every frame)
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(32, 32, 2, 32, 32, 30);
  grad.addColorStop(0, 'rgba(0,0,0,0.5)'); grad.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grad; g.fillRect(0, 0, 64, 64);
  const blob = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 0.9), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false }));
  blob.rotation.x = -Math.PI / 2;
  blob.position.y = 0.01;
  root.add(blob);
  root.visible = false;
  let heading = 0;
  let baseY = 0;

  const dispose = (o) => o.traverse((n) => { if (n.isMesh) { n.geometry.dispose(); const ms = Array.isArray(n.material) ? n.material : [n.material]; ms.forEach((m) => m.dispose()); } });
  const build = (k) => {
    if (fig) { root.remove(fig.root); dispose(fig.root); }
    kind = k;
    fig = buildFigure(k);
    baseY = fig.body.position.y;
    root.add(fig.root);
    fig.root.traverse((o) => { if (o.isMesh) { o.castShadow = false; o.receiveShadow = false; } });
  };
  build('male');

  return {
    root,
    get gender() { return kind; },
    setGender(k) { if (k !== kind && STYLES[k]) build(k); },
    // w: Walker. Called every frame while walking.
    sync(w, dt) {
      root.visible = w.enabled && w.view === 'third' && w.camD > w.height * 0.4;
      if (!root.visible) return;
      const s = w.height / UNIT;
      root.scale.setScalar(s);
      root.position.set(w.pos.x, 0, w.pos.y);
      if (w.speedNow > 0.05) {
        const target = Math.atan2(-w.vel.x, -w.vel.y);
        let d = target - heading;
        d = Math.atan2(Math.sin(d), Math.cos(d));
        heading += d * Math.min(1, dt * 10);
      }
      root.rotation.y = heading;
      const k = Math.min(1, w.speedNow / (1.5 * w.height / 1.7));
      const ph = w.bob;
      const swing = Math.sin(ph) * 0.62 * k;
      fig.legs.forEach((l, i) => {
        const p = i ? ph + Math.PI : ph;
        l.hipJ.rotation.x = i ? -swing : swing;
        l.knee.rotation.x = -Math.max(0, Math.cos(p)) * 0.85 * k;       // knee folds while the leg swings forward
        l.ankle.rotation.x = Math.max(0, -Math.cos(p)) * 0.18 * k;
      });
      fig.arms.forEach((a, i) => {
        a.shoulder.rotation.x = (i ? swing : -swing) * 0.8;
        a.shoulder.rotation.z = a.sx * 0.05;
        a.elbow.rotation.x = 0.18 + 0.35 * k * Math.max(0, i ? Math.sin(ph) : -Math.sin(ph));
      });
      fig.body.position.y = baseY + Math.abs(Math.cos(ph)) * 0.018 * k;
      fig.head.rotation.x = -Math.abs(Math.cos(ph)) * 0.02 * k;
    },
    setHeading(y) { heading = y; },
  };
}
