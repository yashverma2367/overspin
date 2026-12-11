// Rendering for tops and the map. Top models come from beymodel.js, built from the same design
// data as the colliders (parts.js), split into the same burst pieces.
import * as THREE from 'three';
import { MAX_SPIN } from './top.js';
import { buildBey } from './beymodel.js';
import { BEYS, stackOf, LAYER_SCALE } from './beydata.js';
import { RibbonTrail } from './trail.js';
import { bowlHeight } from './terrain.js';

// building a top runs CSG, so build each (design, spin) once and clone (geometry/materials shared)
const modelCache = new Map();
function beyModel(key, spinDir) {
  const id = key + spinDir;
  if (!modelCache.has(id)) modelCache.set(id, buildBey(key, spinDir));
  return modelCache.get(id);
}
export function prewarmModels(keys) {
  for (const k of keys) for (const s of [1, -1]) beyModel(k, s);
}

// ---- anime-style spin rendering ----
// The layer is drawn at its TRUE spin angle, plus a few translucent "ghost" copies spread across
// the angle it sweeps during one frame (a camera shutter). At full spin that smears the blades
// into arcs of colour while the top still reads as itself; in slow-mo the shutter closes and it
// goes crisp, exactly like the show's slow-motion frames.
const SPIN_GHOSTS = 3;
const AFTERIMAGES = 2; // whole-top afterimages at high speed
const ghostMats = new Map();
function ghostMaterial(m, k) {
  const key = m.uuid + ':' + k;
  if (!ghostMats.has(key)) {
    // flat translucent colour is all a smear needs; cloning the physical/transmission material
    // would cost an extra render pass per ghost
    const c = m.color ? m.color.clone() : new THREE.Color(0xffffff);
    if (m.metalness > 0.5) c.lerp(new THREE.Color(0xffffff), 0.35); // metal reads as bright streak
    const g = new THREE.MeshBasicMaterial({ color: c, transparent: true, depthWrite: false, opacity: k });
    ghostMats.set(key, g);
  }
  return ghostMats.get(key);
}
function ghostClone(group, opacity) {
  const c = group.clone();
  c.traverse((o) => {
    if (o.isMesh) {
      o.material = ghostMaterial(o.material, opacity);
      o.castShadow = false;
      o.renderOrder = 2;
    }
  });
  return c;
}
let _glowTex = null;
function glowTex() {
  if (_glowTex) return _glowTex;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.3, 'rgba(255,255,255,0.45)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 128, 128);
  _glowTex = new THREE.CanvasTexture(c);
  return _glowTex;
}

const _q = new THREE.Quaternion();
const _leanQ = new THREE.Quaternion();
const _leanAxis = new THREE.Vector3();
const _twist = new THREE.Quaternion();
const _swing = new THREE.Quaternion();

export class TopView {
  constructor(top, scene) {
    this.top = top;
    this.scene = scene;
    this.root = new THREE.Group(); // swing (tilt) + drawn twist
    this.layerGroup = new THREE.Group(); // rotates against the disk as lock notches click
    this.root.add(this.layerGroup);
    this.meshes = new Map();
    const model = beyModel(top.bey, top.spinDir);
    for (const p of top.pieces) {
      const g = model.groups[p.id].clone();
      this.meshes.set(p.id, g);
      (p.role === 'layer' ? this.layerGroup : this.root).add(g);
    }
    const L = top.meta.layer;
    const h = top.meta.height;
    // spin-blur ghosts of the layer (rotate with the top's tilt, offset in angle)
    this.spinGhosts = [];
    for (let i = 0; i < SPIN_GHOSTS; i++) {
      const gg = new THREE.Group();
      for (const p of top.pieces) if (p.role === 'layer') gg.add(ghostClone(model.groups[p.id], 0.22 * (1 - i / SPIN_GHOSTS)));
      this.root.add(gg);
      this.spinGhosts.push(gg);
    }
    // whole-top afterimages left behind at high speed
    this.afterimages = [];
    for (let i = 0; i < AFTERIMAGES; i++) {
      const gg = new THREE.Group();
      for (const p of top.pieces) gg.add(ghostClone(model.groups[p.id], [0.14, 0.09, 0.05][i] ?? 0.04));
      gg.visible = false;
      scene.add(gg);
      this.afterimages.push(gg);
    }
    this.history = []; // recent poses for afterimages
    // white-hot rim outline + energy glowing from inside the top
    this.rimGlow = new THREE.Mesh(
      new THREE.RingGeometry(top.meta.radius * 0.93, top.meta.radius * 1.04, 64),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }),
    );
    this.rimGlow.rotation.x = -Math.PI / 2;
    this.rimGlow.position.y = h * 0.62;
    this.rimGlow.renderOrder = 3;
    this.root.add(this.rimGlow);
    this.innerGlow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex(), color: L.color, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending }));
    this.innerGlow.position.y = h * 0.8;
    this.innerGlow.renderOrder = 3;
    this.root.add(this.innerGlow);
    // energy shell: the layer re-drawn as a translucent additive shell of its own colour,
    // slightly larger than the model; the clash system fades it up while tops are in contact
    this.shellMat = new THREE.MeshBasicMaterial({ color: L.color, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending });
    this.shell = new THREE.Group();
    for (const p of top.pieces) {
      if (p.role !== 'layer') continue;
      const c = model.groups[p.id].clone();
      c.traverse((o) => {
        if (o.isMesh) {
          o.material = this.shellMat;
          o.castShadow = false;
          o.renderOrder = 4;
        }
      });
      this.shell.add(c);
    }
    this.shell.scale.set(1.07, 1.12, 1.07);
    this.shell.visible = false;
    this.layerGroup.add(this.shell);
    this.shellLevel = 0;
    // Awakened Blade (blade beys): a glowing longer sword over the point, shown while the ultimate runs.
    // It rides the layer (so it turns with it) and grows out from the guard as it powers up.
    if (BEYS[top.bey]?.stats.blade) {
      const st = stackOf(BEYS[top.bey]);
      const s = new THREE.Shape();
      // the outer half of the sword (where it's pressed down to the rim), lying just on top of it
      s.moveTo(0.7, -0.11);
      s.lineTo(0.95, -0.095);
      s.lineTo(1.18, -0.04);
      s.lineTo(1.3, 0);
      s.lineTo(1.18, 0.04);
      s.lineTo(0.95, 0.095);
      s.lineTo(0.7, 0.11);
      s.closePath();
      const g = new THREE.ExtrudeGeometry(s, { depth: 0.05, bevelEnabled: false }).rotateX(-Math.PI / 2);
      g.translate(0, st.layerY + 0.075 * LAYER_SCALE, 0);
      this.awakeMat = new THREE.MeshBasicMaterial({ color: 0xbff6ff, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending });
      this.awakeBlade = new THREE.Mesh(g, this.awakeMat);
      this.awakeBlade.renderOrder = 4;
      this.awakeBlade.visible = false;
      this.layerGroup.add(this.awakeBlade);
      this.awakeLevel = 0;
    }
    this.visLean = { x: 0, z: 0 }; // visual-only lean (strip banking, launch lean)
    // spin blur disc + rim glow
    this.blur = new THREE.Mesh(
      new THREE.CircleGeometry(top.meta.radius * 1.02, 48),
      new THREE.MeshBasicMaterial({ color: L.color, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }),
    );
    this.blur.renderOrder = 2;
    this.blur.rotation.x = -Math.PI / 2;
    this.blur.position.y = h - 0.05;
    this.root.add(this.blur);
    this.rim = new THREE.Mesh(
      new THREE.RingGeometry(top.meta.radius * 0.9, top.meta.radius * 1.08, 48),
      new THREE.MeshBasicMaterial({ color: L.accent, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }),
    );
    this.rim.rotation.x = -Math.PI / 2;
    this.rim.position.y = h - 0.08;
    this.root.add(this.rim);
    scene.add(this.root);

    // thin neon line drawn on the floor behind it (stacked a hair apart so trails don't z-fight)
    this.trail = new RibbonTrail(scene, { color: L.color, width: 0.55, life: 1.4, max: 96, neon: true, lift: 0.015 + (top.id % 8) * 0.002 });
    this.trail.groundAt = bowlHeight;
    this.pieceTrails = [];

    this.drawAngle = 0;
    this.burstDone = false;
    this.pieceGroups = [];
  }

  update(dt, now) {
    const top = this.top;
    if (top.body) {
      const t = top.body.translation();
      const r = top.body.rotation();
      _q.set(r.x, r.y, r.z, r.w);
      // swing-twist: keep the physical tilt, redraw the spin at a readable rate
      _twist.set(0, _q.y, 0, _q.w).normalize();
      _swing.copy(_q).multiply(_twist.clone().invert());
      const spin = top.spin();
      // true spin angle (no cap): the ghosts below turn the strobing into a smear
      this.drawAngle += -top.spinDir * spin * dt;
      _twist.setFromAxisAngle(new THREE.Vector3(0, 1, 0), this.drawAngle);
      this.root.position.set(t.x, t.y, t.z);
      this.root.quaternion.copy(_swing).multiply(_twist);
      // visual lean (the model only; physics stays upright so the tip doesn't drag and eat spin):
      //  - riding a grind strip: bank INTO the curve, harder the faster (centripetal v^2/r)
      //  - just launched: lean forward into the shot, easing back to upright
      {
        const v = top.body.linvel();
        const sp = Math.hypot(v.x, v.z);
        let wx = 0, wz = 0;
        if (top.railing != null && top.state === 'spinning') {
          const r = Math.hypot(t.x, t.z) || 1;
          const ac = (sp * sp) / r; // centripetal acceleration, pointing at the bowl's centre
          const ang = Math.min(0.42, Math.atan(ac / 28) * 0.55); // up to ~24 degrees
          wx += (-t.x / r) * ang;
          wz += (-t.z / r) * ang;
        }
        // Ripper Charge: rears back while winding up, then drives forward into the charge
        const mv = top.move;
        if (mv && mv.id === 'ripperCharge' && mv.dir) {
          const a = mv.phase === 'windup' ? -0.4 : 0.3;
          wx += mv.dir.x * a;
          wz += mv.dir.z * a;
        }
        const since = now - (top.launchedAt ?? -99);
        if (since >= 0 && since < 1.6 && sp > 4) {
          const k = since / 1.6;
          const ang = 0.38 * (1 - k * k) * Math.min(1, sp / 30); // up to ~22 degrees forward
          wx += (v.x / sp) * ang;
          wz += (v.z / sp) * ang;
        }
        const e = 1 - Math.exp(-dt * 8);
        this.visLean.x += (wx - this.visLean.x) * e;
        this.visLean.z += (wz - this.visLean.z) * e;
        const L = Math.hypot(this.visLean.x, this.visLean.z);
        if (L > 1e-3) {
          // tilt the axis toward the lean direction, pivoting on the tip (the model's origin)
          _leanAxis.set(this.visLean.z / L, 0, -this.visLean.x / L);
          _leanQ.setFromAxisAngle(_leanAxis, L);
          this.root.quaternion.premultiply(_leanQ);
        }
      }

      const f = Math.min(1, spin / MAX_SPIN);
      this.blur.material.opacity = 0;
      this.rim.material.opacity = 0;
      // lock notches: the layer visibly twists on the disk; jitters near burst
      const lockFrac = top.lock / top.notches;
      const jitter = lockFrac > 0.6 ? (Math.random() - 0.5) * 0.08 * lockFrac : 0;
      this.layerGroup.rotation.y = top.spinDir * top.lock * 0.16 + jitter;
      // shutter: the angle swept this frame (closes in slow-mo -> crisp)
      const shutter = Math.min(1.9, Math.abs(spin) * dt);
      this.spinGhosts.forEach((gg, i) => {
        gg.visible = shutter > 0.08;
        gg.rotation.y = this.layerGroup.rotation.y + top.spinDir * ((i + 1) / SPIN_GHOSTS) * shutter;
      });
      // rim + inner glow follow spin
      this.rimGlow.material.opacity = Math.max(0, f) * 0.22;
      this.rimGlow.material.color.setRGB(1, 1, 1).lerp(new THREE.Color(top.meta.layer.color), 0.35);
      const pulse = 0.85 + Math.sin(now * 23) * 0.15;
      this.innerGlow.material.opacity = Math.max(0, f - 0.35) * 0.5 * pulse;
      const gs = top.meta.radius * 1.2;
      this.innerGlow.scale.set(gs, gs, 1);
      // energy shell during contact (flickers like the anime's energy outline)
      this.shellLevel = Math.max(0, this.shellLevel - dt * 2.2);
      this.shell.visible = this.shellLevel > 0.01;
      this.shellMat.opacity = this.shellLevel * (0.45 + Math.random() * 0.2);
      if (this.awakeBlade) {
        const on = top.move?.id === 'awakenedBlade';
        this.awakeLevel = Math.max(0, Math.min(1, this.awakeLevel + (on ? dt * 4 : -dt * 3)));
        this.awakeBlade.visible = this.awakeLevel > 0.01;
        this.awakeMat.opacity = this.awakeLevel * (0.6 + 0.25 * Math.sin(performance.now() * 0.02));
        this.awakeBlade.scale.set(0.8 + 0.2 * this.awakeLevel, 1, 1); // grows out along the sword
      }

      // neon trail: brighter with speed, gaps while airborne
      const v = top.body.linvel();
      const speed = Math.hypot(v.x, v.z);
      this.speed = speed;
      this.trail.push(t, now, t.y - bowlHeight(t.x, t.z) < 0.35); // on the floor anywhere in the bowl, not just the flat middle
      this.trail.update(now, Math.min(1, 0.7 + speed / 40) * (0.7 + 0.3 * Math.max(0, f))); // clearly visible even when slow
      // afterimages: copies left at recent poses when moving fast
      this.history.unshift({ p: this.root.position.clone(), q: this.root.quaternion.clone(), t: now });
      if (this.history.length > 24) this.history.pop();
      const fast = Math.min(1, Math.max(0, (speed - 24) / 24));
      this.afterimages.forEach((gg, i) => {
        // pick the pose ~ (i+1)*18ms back in sim time
        const want = now - (i + 1) * 0.008;
        const hpose = this.history.find((h) => h.t <= want);
        // overlapping smear, never a detached copy (guards stale poses after launch/teleport)
        gg.visible = fast > 0.02 && !!hpose && hpose.p.distanceTo(this.root.position) < 1.2;
        if (gg.visible) {
          gg.position.copy(hpose.p);
          gg.quaternion.copy(hpose.q);
          gg.scale.setScalar(1 + (i + 1) * 0.015);
          gg.children.forEach((c) => (c.visible = Math.random() < 0.5 + fast * 0.5));
        }
      });
    } else if (top.state === 'burst' && !this.burstDone) {
      // hand every piece mesh to its own free body
      this.burstDone = true;
      this.scene.remove(this.root);
      this.afterimages.forEach((gg) => (gg.visible = false));
      for (const [id, body] of top.pieceBodies) {
        const g = new THREE.Group();
        const m = this.meshes.get(id);
        g.add(m);
        this.scene.add(g);
        // thin white speed-line streak behind each flying piece
        const tr = new RibbonTrail(this.scene, { color: id === 'disc' || id === 'driver' ? 0xffffff : this.top.meta.layer.color, width: 0.07, life: 0.28, ground: false, max: 24 });
        this.pieceGroups.push({ g, body, tr });
      }
    }
    if (!top.body) this.trail.update(now, 0.8); // let the floor trail fade out
    for (const { g, body, tr } of this.pieceGroups) {
      const t = body.translation();
      const r = body.rotation();
      g.position.set(t.x, t.y, t.z);
      g.quaternion.set(r.x, r.y, r.z, r.w);
      const c = body.worldCom();
      tr.push(c, now, true);
      tr.update(now, 0.7);
    }
  }

  dispose() {
    this.scene.remove(this.root);
    this.trail.dispose();
    this.afterimages.forEach((gg) => this.scene.remove(gg));
    this.rimGlow.geometry.dispose();
    this.rimGlow.material.dispose();
    this.shellMat.dispose();
    this.innerGlow.material.dispose();
    for (const { g, tr } of this.pieceGroups) {
      this.scene.remove(g);
      tr.dispose();
    }
    for (const o of [this.blur, this.rim]) {
      o.geometry.dispose();
      o.material.dispose();
    }
  }
}

export function buildMapView(scene, sim) {
  const group = new THREE.Group();
  for (const o of sim.mapObjects) {
    const [hx, hy, hz] = o.half;
    if (o.kind === 'ground') {
      const tex = groundTexture();
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      tex.repeat.set(hx / 4, hz / 4);
      tex.anisotropy = 8;
      const m = new THREE.Mesh(
        new THREE.BoxGeometry(hx * 2, hy * 2, hz * 2),
        new THREE.MeshStandardMaterial({ map: tex, roughness: 0.85, metalness: 0.1 }),
      );
      m.position.set(...o.pos);
      m.receiveShadow = true;
      group.add(m);
      // glowing edge so ring-outs read clearly
      const edge = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.BoxGeometry(hx * 2, 0.01, hz * 2)),
        new THREE.LineBasicMaterial({ color: 0xff2a6d }),
      );
      edge.position.y = 0.02;
      group.add(edge);
      continue;
    }
    if (o.kind === 'wall') {
      const w = new THREE.Mesh(new THREE.BoxGeometry(hx * 2, hy * 2, hz * 2), new THREE.MeshStandardMaterial({ color: 0x1b1f2b, roughness: 0.5, metalness: 0.4 }));
      w.position.set(...o.pos);
      w.receiveShadow = true;
      const strip = new THREE.Mesh(new THREE.BoxGeometry(hx * 2 + 0.1, 0.25, hz * 2 + 0.1), new THREE.MeshBasicMaterial({ color: 0xff2a6d }));
      strip.position.y = -hy + 0.6;
      w.add(strip);
      group.add(w);
      continue;
    }
    const m = new THREE.Mesh(
      new THREE.BoxGeometry(hx * 2, hy * 2, hz * 2),
      new THREE.MeshStandardMaterial({ color: o.kind === 'ramp' ? 0x3a4a5e : 0x4b5260, roughness: 0.6, metalness: 0.3 }),
    );
    m.position.set(...o.pos);
    m.quaternion.set(...o.rot);
    m.castShadow = m.receiveShadow = true;
    const e = new THREE.LineSegments(new THREE.EdgesGeometry(m.geometry), new THREE.LineBasicMaterial({ color: 0x00e5ff, transparent: true, opacity: 0.6 }));
    m.add(e);
    group.add(m);
  }
  scene.add(group);
  return group;
}

function groundTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#15171f';
  g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 900; i++) {
    g.fillStyle = `rgba(255,255,255,${Math.random() * 0.025})`;
    g.fillRect(Math.random() * 256, Math.random() * 256, 2, 2);
  }
  g.strokeStyle = 'rgba(0,229,255,0.18)';
  g.lineWidth = 2;
  g.strokeRect(0, 0, 256, 256);
  g.strokeStyle = 'rgba(0,229,255,0.07)';
  g.lineWidth = 1;
  g.beginPath();
  g.moveTo(128, 0);
  g.lineTo(128, 256);
  g.moveTo(0, 128);
  g.lineTo(256, 128);
  g.stroke();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
