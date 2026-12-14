import * as THREE from 'three';

// First-person walking: WASD / arrows + mouse (PC), virtual joystick + drag-to-look (phone / tablet).
export class Walker {
  constructor(camera, dom, ui) {
    this.camera = camera;
    this.dom = dom;
    this.ui = ui; // { joyZone, joyBase, joyKnob }
    this.enabled = false;
    this.height = 1.7;       // person height in metres (settable)
    this.view = 'first';     // 'first' | 'third'
    this.ceilY = 2.7;
    this.camD = 0;           // distance of the third-person camera from the head
    this.vel = new THREE.Vector2(0, 0);
    this.speedNow = 0;
    this.colliders = [];
    this.pos = new THREE.Vector2(0, 0); // x, z (three-space)
    this.yaw = 0;
    this.pitch = 0;
    this.keys = new Set();
    this.joy = { x: 0, y: 0 };
    this.bob = 0;
    this.lookTouch = null;
    this.joyTouch = null;
    this.dragging = false;
    this.camera.rotation.order = 'YXZ';

    this._onKeyDown = (e) => {
      if (!this.enabled) return;
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      this.keys.add(e.code);
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
    };
    this._onKeyUp = (e) => this.keys.delete(e.code);
    this._onMouseMove = (e) => {
      if (!this.enabled) return;
      if (document.pointerLockElement === this.dom) this._look(e.movementX, e.movementY, 0.0022);
      else if (this.dragging && e.pointerType === 'mouse') this._look(e.movementX, e.movementY, 0.004);
    };
    this._onPointerDown = (e) => {
      if (!this.enabled) return;
      if (e.pointerType === 'mouse') {
        this.dragging = true;
        if (this.dom.requestPointerLock && e.button === 0 && !this.ui.noLock) {
          try { const p = this.dom.requestPointerLock(); if (p?.catch) p.catch(() => {}); } catch { /* ignore */ }
        }
        return;
      }
      // touch: left 40% of the screen = joystick, rest = look
      const rect = this.dom.getBoundingClientRect();
      const left = e.clientX - rect.left < rect.width * 0.4;
      if (left && this.joyTouch == null) {
        this.joyTouch = { id: e.pointerId, ox: e.clientX, oy: e.clientY };
        this._showJoy(e.clientX, e.clientY);
      } else if (!left && this.lookTouch == null) {
        this.lookTouch = { id: e.pointerId, x: e.clientX, y: e.clientY };
      }
      this.dom.setPointerCapture?.(e.pointerId);
    };
    this._onPointerMove = (e) => {
      if (!this.enabled || e.pointerType === 'mouse') return;
      if (this.joyTouch && e.pointerId === this.joyTouch.id) {
        const max = 56;
        let dx = e.clientX - this.joyTouch.ox, dy = e.clientY - this.joyTouch.oy;
        const l = Math.hypot(dx, dy);
        if (l > max) { dx = (dx / l) * max; dy = (dy / l) * max; }
        this.joy.x = dx / max; this.joy.y = dy / max;
        this.ui.joyKnob.style.transform = `translate(${dx}px, ${dy}px)`;
      } else if (this.lookTouch && e.pointerId === this.lookTouch.id) {
        this._look(e.clientX - this.lookTouch.x, e.clientY - this.lookTouch.y, 0.0045);
        this.lookTouch.x = e.clientX; this.lookTouch.y = e.clientY;
      }
    };
    this._onPointerUp = (e) => {
      if (e.pointerType === 'mouse') { this.dragging = false; return; }
      if (this.joyTouch && e.pointerId === this.joyTouch.id) {
        this.joyTouch = null; this.joy.x = this.joy.y = 0; this._hideJoy();
      }
      if (this.lookTouch && e.pointerId === this.lookTouch.id) this.lookTouch = null;
    };
    this._onContextMenu = (e) => e.preventDefault();
  }

  get eye() { return this.height * 0.94; }
  get radius() { return 0.15 * this.height; }
  set radius(_) { /* derived from the height */ }

  _look(dx, dy, k) {
    this.yaw -= dx * k;
    this.pitch = Math.max(-1.35, Math.min(1.35, this.pitch - dy * k));
  }
  _showJoy(x, y) {
    const z = this.ui.joyZone.getBoundingClientRect();
    this.ui.joyBase.style.display = 'block';
    this.ui.joyBase.style.left = `${x - z.left}px`;
    this.ui.joyBase.style.top = `${y - z.top}px`;
    this.ui.joyKnob.style.transform = 'translate(0,0)';
  }
  _hideJoy() { this.ui.joyBase.style.display = 'none'; }

  setColliders(list) {
    // plan (x, y) -> three (x, z = -y)
    this.colliders = list.map((c) => ({ x1: c.x1, z1: -c.y1, x2: c.x2, z2: -c.y2, r: c.r }));
  }

  enable(x, z, yaw = 0) {
    this.pos.set(x, z);
    this.yaw = yaw;
    this.pitch = 0;
    this.enabled = true;
    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('keyup', this._onKeyUp);
    window.addEventListener('mousemove', this._onMouseMove);
    this.dom.addEventListener('pointerdown', this._onPointerDown);
    window.addEventListener('pointermove', this._onPointerMove);
    window.addEventListener('pointerup', this._onPointerUp);
    window.addEventListener('pointercancel', this._onPointerUp);
    this.dom.addEventListener('contextmenu', this._onContextMenu);
    this.ui.joyZone.style.display = 'block';
    this._apply(0);
  }

  disable() {
    this.enabled = false;
    this.keys.clear();
    this.joy.x = this.joy.y = 0;
    this.joyTouch = this.lookTouch = null;
    this.dragging = false;
    if (document.pointerLockElement === this.dom) document.exitPointerLock();
    window.removeEventListener('keydown', this._onKeyDown);
    window.removeEventListener('keyup', this._onKeyUp);
    window.removeEventListener('mousemove', this._onMouseMove);
    this.dom.removeEventListener('pointerdown', this._onPointerDown);
    window.removeEventListener('pointermove', this._onPointerMove);
    window.removeEventListener('pointerup', this._onPointerUp);
    window.removeEventListener('pointercancel', this._onPointerUp);
    this.dom.removeEventListener('contextmenu', this._onContextMenu);
    this.ui.joyZone.style.display = 'none';
    this._hideJoy();
  }

  _collide() {
    // push the circle out of every wall capsule; a few passes let it slide along corners
    for (let pass = 0; pass < 3; pass++) {
      let moved = false;
      for (const c of this.colliders) {
        const dx = c.x2 - c.x1, dz = c.z2 - c.z1;
        const l2 = dx * dx + dz * dz;
        let t = l2 > 0 ? ((this.pos.x - c.x1) * dx + (this.pos.y - c.z1) * dz) / l2 : 0;
        t = Math.max(0, Math.min(1, t));
        const px = c.x1 + dx * t, pz = c.z1 + dz * t;
        let ox = this.pos.x - px, oz = this.pos.y - pz;
        const d = Math.hypot(ox, oz);
        const min = this.radius + c.r;
        if (d < min) {
          if (d < 1e-6) { ox = -dz; oz = dx; const n = Math.hypot(ox, oz) || 1; ox /= n; oz /= n; }
          else { ox /= d; oz /= d; }
          this.pos.x = px + ox * min;
          this.pos.y = pz + oz * min;
          moved = true;
        }
      }
      if (!moved) break;
    }
  }

  update(dt) {
    if (!this.enabled) return;
    dt = Math.min(dt, 0.05);
    let f = 0, s = 0;
    const k = this.keys;
    if (k.has('KeyW') || k.has('ArrowUp')) f += 1;
    if (k.has('KeyS') || k.has('ArrowDown')) f -= 1;
    if (k.has('KeyD')) s += 1;
    if (k.has('KeyA')) s -= 1;
    if (k.has('ArrowLeft')) this.yaw += 1.8 * dt;
    if (k.has('ArrowRight')) this.yaw -= 1.8 * dt;
    f += -this.joy.y; s += this.joy.x;
    const mag = Math.min(1, Math.hypot(f, s));
    const sc = this.height / 1.7;
    let speed = 1.5 * sc;
    if (k.has('ShiftLeft') || k.has('ShiftRight') || mag > 0.95 && this.joyTouch) speed = 3.2 * sc;
    if (mag > 0) {
      const nf = f / (Math.hypot(f, s) || 1), ns = s / (Math.hypot(f, s) || 1);
      const sin = Math.sin(this.yaw), cos = Math.cos(this.yaw);
      // forward = (-sin, -cos), right = (cos, -sin)
      const vx = -sin * nf + cos * ns, vz = -cos * nf - sin * ns;
      const px = this.pos.x, pz = this.pos.y;
      this.pos.x += vx * speed * mag * dt;
      this.pos.y += vz * speed * mag * dt;
      this._collide();
      this.vel.set(vx, vz);
      this.speedNow = Math.hypot(this.pos.x - px, this.pos.y - pz) / Math.max(dt, 1e-4);
      this.bob += dt * (speed / sc) * 3.2 * mag;
    } else this.speedNow = 0;
    this._apply(mag);
  }

  _blocked(x, z, margin) {
    for (const c of this.colliders) {
      const dx = c.x2 - c.x1, dz = c.z2 - c.z1;
      const l2 = dx * dx + dz * dz;
      let t = l2 > 0 ? ((x - c.x1) * dx + (z - c.z1) * dz) / l2 : 0;
      t = Math.max(0, Math.min(1, t));
      if (Math.hypot(x - (c.x1 + dx * t), z - (c.z1 + dz * t)) < c.r + margin) return true;
    }
    return false;
  }

  _apply(mag) {
    if (this.view === 'third') {
      // camera behind and slightly above the head, pulled in when a wall is in the way
      const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
      const dx = -Math.sin(this.yaw) * cp, dy = sp, dz = -Math.cos(this.yaw) * cp;
      const tx = this.pos.x, tz = this.pos.y, ty = this.height * 0.9;
      let D = this.height * 1.6;
      for (; D > 0.25; D -= 0.1) {
        const py = ty - dy * D;
        if (py > 0.2 && py < this.ceilY - 0.1 && !this._blocked(tx - dx * D, tz - dz * D, 0.12)) break;
      }
      this.camD = D;
      this.camera.position.set(tx - dx * D, Math.min(this.ceilY - 0.1, Math.max(0.2, ty - dy * D)), tz - dz * D);
      this.camera.rotation.set(this.pitch, this.yaw, 0);
      return;
    }
    this.camD = 0;
    const bobY = Math.sin(this.bob) * 0.012 * this.height / 1.7 * Math.min(1, mag * 2);
    this.camera.position.set(this.pos.x, this.eye + bobY, this.pos.y);
    this.camera.rotation.set(this.pitch, this.yaw, 0);
  }
}
