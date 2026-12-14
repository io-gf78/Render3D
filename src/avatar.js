import * as THREE from 'three';

// A simple human figure (about 1.70 m at scale 1) for the third-person view. It faces -Z.
export function createAvatar() {
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  const mat = (c, r = 0.7, m = 0) => new THREE.MeshStandardMaterial({ color: c, roughness: r, metalness: m });
  const skin = mat(0xd9a982, 0.6), shirt = mat(0x3b6ea5, 0.8), trousers = mat(0x2b2f3a, 0.85), shoes = mat(0x16171a, 0.5), hair = mat(0x3a2a20, 0.8);
  const mesh = (geo, m, x, y, z, parent = body) => {
    const o = new THREE.Mesh(geo, m);
    o.position.set(x, y, z);
    parent.add(o);
    return o;
  };
  const limb = (x, y, geo, m, cy, footOrHand) => {
    const p = new THREE.Group();
    p.position.set(x, y, 0);
    body.add(p);
    mesh(geo, m, 0, cy, 0, p);
    footOrHand?.(p);
    return p;
  };
  const legGeo = new THREE.CapsuleGeometry(0.066, 0.7, 4, 10);
  const armGeo = new THREE.CapsuleGeometry(0.04, 0.5, 4, 8);
  const shoe = (p) => mesh(new THREE.BoxGeometry(0.1, 0.07, 0.27), shoes, 0, -0.865, -0.05, p);
  const hand = (p) => mesh(new THREE.SphereGeometry(0.045, 10, 8), skin, 0, -0.6, 0, p);
  const legL = limb(-0.09, 0.9, legGeo, trousers, -0.43, shoe);
  const legR = limb(0.09, 0.9, legGeo, trousers, -0.43, shoe);
  const torso = mesh(new THREE.CapsuleGeometry(0.14, 0.32, 4, 12), shirt, 0, 1.2, 0);
  torso.scale.set(1.3, 1, 0.78);
  mesh(new THREE.CylinderGeometry(0.045, 0.05, 0.1, 10), skin, 0, 1.5, 0);
  mesh(new THREE.SphereGeometry(0.105, 18, 14), skin, 0, 1.62, 0);
  const cap = mesh(new THREE.SphereGeometry(0.11, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.55), hair, 0, 1.64, 0.012);
  cap.rotation.x = 0.12;
  const armL = limb(-0.215, 1.46, armGeo, shirt, -0.27, hand);
  const armR = limb(0.215, 1.46, armGeo, shirt, -0.27, hand);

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

  root.traverse((o) => { if (o.isMesh && o !== blob) { o.castShadow = false; o.receiveShadow = false; } });
  root.visible = false;
  const UNIT = 1.73;
  let heading = 0;

  return {
    root,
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
      const swing = Math.sin(w.bob) * 0.7 * k;
      legL.rotation.x = swing; legR.rotation.x = -swing;
      armL.rotation.x = -swing * 0.8; armR.rotation.x = swing * 0.8;
      body.position.y = Math.abs(Math.cos(w.bob)) * 0.02 * k;
    },
    setHeading(y) { heading = y; },
  };
}
