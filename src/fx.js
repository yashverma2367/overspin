// Visual effects (all original), styled after the readable, punchy look of top-battler games:
//  - streak sparks: thin lines stretched along their velocity, white-hot head -> coloured tail,
//    thrown along each blade's surface velocity at the contact point
//  - star hit-flash: a sharp starburst sprite at the contact point
//  - swoosh arcs: white wind arcs whirling around a top on dashes / at high speed
//  - shockwave rings, pooled flash lights, camera shake
import * as THREE from 'three';
import { bowlHeight } from './terrain.js';

const MAX_SPARKS = 3000;
const _c = new THREE.Color();

export class Fx {
  constructor(scene) {
    this.scene = scene;

    // ---- streak sparks: one LineSegments, 2 verts per spark (head, tail)
    this.sp = {
      pos: new Float32Array(MAX_SPARKS * 3),
      vel: new Float32Array(MAX_SPARKS * 3),
      col: new Float32Array(MAX_SPARKS * 3),
      life: new Float32Array(MAX_SPARKS),
      max: new Float32Array(MAX_SPARKS),
      len: new Float32Array(MAX_SPARKS),
      grav: new Float32Array(MAX_SPARKS),
      drag: new Float32Array(MAX_SPARKS),
      hot: new Uint8Array(MAX_SPARKS), // 1: starts white-hot and cools to its colour (tip jet)
    };
    this.cursor = 0;
    this.linePos = new Float32Array(MAX_SPARKS * 6);
    this.lineCol = new Float32Array(MAX_SPARKS * 6);
    // Sparks are drawn as camera-facing glowing needles (WebGL lines are stuck at 1 px):
    // one instanced quad per spark stretched head->tail, white-hot core, coloured fringe, tapered tail.
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([0, -1, 0, 0, 1, 0, 1, -1, 0, 1, 1, 0], 3)); // x: head(0)->tail(1), y: side
    g.setIndex([0, 2, 1, 1, 2, 3]);
    const pb = new THREE.InstancedInterleavedBuffer(this.linePos, 6).setUsage(THREE.DynamicDrawUsage);
    const cb = new THREE.InstancedInterleavedBuffer(this.lineCol, 6).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('iHead', new THREE.InterleavedBufferAttribute(pb, 3, 0));
    g.setAttribute('iTail', new THREE.InterleavedBufferAttribute(pb, 3, 3));
    g.setAttribute('iColH', new THREE.InterleavedBufferAttribute(cb, 3, 0));
    g.setAttribute('iColT', new THREE.InterleavedBufferAttribute(cb, 3, 3));
    g.instanceCount = MAX_SPARKS;
    this.sparkBuffers = [pb, cb];
    const mat = new THREE.ShaderMaterial({
      uniforms: { uWidth: { value: 0.022 } },
      vertexShader: `
        attribute vec3 iHead; attribute vec3 iTail; attribute vec3 iColH; attribute vec3 iColT;
        uniform float uWidth;
        varying vec3 vCol; varying vec2 vUv;
        void main() {
          if (iColH.r + iColH.g + iColH.b < 0.003) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
          vec4 h = modelViewMatrix * vec4(iHead, 1.0);
          vec4 t = modelViewMatrix * vec4(iTail, 1.0);
          vec2 d = t.xy - h.xy;
          float dl = length(d);
          vec2 dir = dl > 1e-5 ? d / dl : vec2(1.0, 0.0);
          vec2 perp = vec2(-dir.y, dir.x);
          // keep needles at least ~1.5 px wide far away, taper toward the tail
          float w = uWidth * max(1.0, -h.z * 0.035) * (1.0 - 0.8 * position.x);
          vec4 p = mix(h, t, position.x);
          p.xy += perp * position.y * w - dir * w * (1.0 - position.x); // round-ish head cap
          vCol = mix(iColH, iColT, position.x);
          vUv = position.xy;
          gl_Position = projectionMatrix * p;
        }`,
      fragmentShader: `
        varying vec3 vCol; varying vec2 vUv;
        void main() {
          float a = abs(vUv.y);
          float glow = exp(-a * a * 3.0);
          float core = smoothstep(0.42, 0.0, a) * (1.0 - vUv.x * 0.85);
          vec3 c = vCol * glow * 1.4 + vec3(1.0, 0.97, 0.9) * core * length(vCol) * 0.9;
          gl_FragColor = vec4(c, 1.0);
        }`,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.lines = new THREE.Mesh(g, mat);
    this.lines.frustumCulled = false;
    this.lines.renderOrder = 3;
    scene.add(this.lines);

    // ---- star hit-flashes (pooled sprites)
    const starTex = starTexture();
    this.stars = Array.from({ length: 10 }, () => {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: starTex, transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending }));
      s.visible = false;
      s.renderOrder = 4;
      scene.add(s);
      return { s, t: 1, dur: 1, size: 1 };
    });
    this.starCursor = 0;

    // ---- shockwave rings
    this.rings = [];

    // ---- swoosh arcs that follow a top
    this.swooshMat = swooshMaterial();
    this.swooshes = [];

    // ---- flash lights: fixed pool (adding/removing lights recompiles every lit material)
    this.flashes = Array.from({ length: 4 }, () => {
      const l = new THREE.PointLight(0xffffff, 0, 25, 1.5);
      scene.add(l);
      return { l, t: 1, dur: 1, intensity: 0 };
    });
    this.flashCursor = 0;
    this.shake = 0;

    // ---- over-the-top burst kit
    this.camera = null; // set by main: light spikes face the camera
    this.spikes = []; // radiating white light spikes
    this.auras = []; // colour glow riding a top
    this.domes = []; // blast-wave shells
    this.glowTex = glowTexture();
    // tip contact flares: one hot glow per top, shown only while it's grinding at speed
    this.flares = new Map();
    this.flareBudget = new Map(); // fractional spark carry per top
    // stadium debris: instanced chunks of floor flung up by a burst (the arena breaks)
    this.MAX_DEBRIS = 260;
    this.debris = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.7, metalness: 0.2, emissive: 0x0a2a3a, emissiveIntensity: 0.6 }),
      this.MAX_DEBRIS,
    );
    this.debris.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.debris.castShadow = false;
    this.debris.frustumCulled = false;
    this.deb = Array.from({ length: this.MAX_DEBRIS }, () => ({ life: 0, p: new THREE.Vector3(), v: new THREE.Vector3(), r: new THREE.Euler(), w: new THREE.Vector3(), s: 0 }));
    this.debCursor = 0;
    const hide = new THREE.Matrix4().makeScale(0, 0, 0);
    for (let i = 0; i < this.MAX_DEBRIS; i++) {
      this.debris.setMatrixAt(i, hide);
      this.debris.setColorAt(i, new THREE.Color(0x1c2233));
    }
    scene.add(this.debris);
    // floor cracks left by bursts
    this.crackTex = crackTexture();
    this.cracks = [];

    // motes: twinkling glitter at impacts + embers drifting in the air (one Points pool)
    this.MAX_MOTES = 900;
    this.mo = {
      pos: new Float32Array(this.MAX_MOTES * 3), vel: new Float32Array(this.MAX_MOTES * 3), base: new Float32Array(this.MAX_MOTES * 3),
      col: new Float32Array(this.MAX_MOTES * 3), life: new Float32Array(this.MAX_MOTES), max: new Float32Array(this.MAX_MOTES), kind: new Uint8Array(this.MAX_MOTES),
    };
    this.moCursor = 0;
    const mg = new THREE.BufferGeometry();
    mg.setAttribute('position', new THREE.BufferAttribute(this.mo.pos, 3).setUsage(THREE.DynamicDrawUsage));
    mg.setAttribute('color', new THREE.BufferAttribute(this.mo.col, 3).setUsage(THREE.DynamicDrawUsage));
    this.motes = new THREE.Points(mg, new THREE.PointsMaterial({ size: 0.16, map: sparkleTexture(), vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    this.motes.frustumCulled = false;
    this.motes.renderOrder = 4;
    scene.add(this.motes);
    for (let i = 0; i < this.MAX_MOTES; i++) this.mo.pos[i * 3 + 1] = -99;

    // dust puffs
    this.puffTex = puffTexture();
    this.puffs = [];
  }

  // twinkling glitter that hangs in the air around a hit (kind 0)
  glitter(p, n = 30, color = 0xffffff, spread = 1.2) {
    this._motes(p, n, color, 0, spread);
  }
  // orange embers drifting up through the arena (kind 1)
  embers(p, n = 20, color = 0xff9a3c, spread = 2.5) {
    this._motes(p, n, color, 1, spread);
  }
  _motes(p, n, color, kind, spread) {
    _c.set(color);
    const M = this.mo;
    for (let k = 0; k < n; k++) {
      const i = this.moCursor;
      this.moCursor = (this.moCursor + 1) % this.MAX_MOTES;
      M.pos[i * 3] = p.x + (Math.random() - 0.5) * spread;
      M.pos[i * 3 + 1] = Math.max(0.05, p.y + (Math.random() - 0.3) * spread * 0.6);
      M.pos[i * 3 + 2] = p.z + (Math.random() - 0.5) * spread;
      const sp = kind === 0 ? 3 : 0.6;
      M.vel[i * 3] = (Math.random() - 0.5) * sp;
      M.vel[i * 3 + 1] = kind === 0 ? Math.random() * 2 : 0.6 + Math.random() * 1.4;
      M.vel[i * 3 + 2] = (Math.random() - 0.5) * sp;
      M.base[i * 3] = _c.r;
      M.base[i * 3 + 1] = _c.g;
      M.base[i * 3 + 2] = _c.b;
      M.max[i] = M.life[i] = kind === 0 ? 0.35 + Math.random() * 0.5 : 1.5 + Math.random() * 2.5;
      this.moteTTL = Math.max(this.moteTTL || 0, M.max[i] + 0.05);
      M.kind[i] = kind;
    }
  }

  // soft dust puffs kicked up at the floor by big impacts
  puff(p, n = 5, color = 0xcfd8e6, size = 1.4) {
    for (let k = 0; k < n; k++) {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.puffTex, color, transparent: true, depthWrite: false, opacity: 0.5 }));
      const a = Math.random() * Math.PI * 2;
      s.position.set(p.x + Math.cos(a) * 0.3, 0.15 + Math.random() * 0.3, p.z + Math.sin(a) * 0.3);
      s.material.rotation = Math.random() * Math.PI;
      this.scene.add(s);
      this.puffs.push({ s, v: new THREE.Vector3(Math.cos(a) * (1 + Math.random() * 3), 0.4 + Math.random(), Math.sin(a) * (1 + Math.random() * 3)), t: 0, dur: 0.6 + Math.random() * 0.5, size: size * (0.6 + Math.random() * 0.8) });
    }
  }

  // thick white light spikes spearing out of p (anime impact), mostly up and outward
  lightSpikes(p, n = 14, len = 6, color = 0xffffff) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 9), 3));
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 9), 3));
    const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }));
    m.frustumCulled = false;
    m.renderOrder = 5;
    this.scene.add(m);
    const dirs = [];
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const up = 0.15 + Math.random() * 0.85;
      const d = new THREE.Vector3(Math.cos(a) * (1 - up * 0.6), up, Math.sin(a) * (1 - up * 0.6)).normalize();
      dirs.push({ d, L: len * (0.4 + Math.random() * 0.9), w: 0.05 + Math.random() * 0.09 });
    }
    this.spikes.push({ m, geo, p: p.clone ? p.clone() : new THREE.Vector3(p.x, p.y, p.z), dirs, t: 0, dur: 0.55, col: new THREE.Color(color) });
  }

  // colour glow that rides a top (or any object with .body); used for aura clashes / the attacker
  aura(top, color, dur = 0.5, size = 3.2) {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glowTex, color, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    s.renderOrder = 4;
    this.scene.add(s);
    this.auras.push({ s, top, t: 0, dur, size });
  }

  // expanding blast-wave shell
  blastDome(p, color = 0xbfefff, maxR = 9, dur = 0.55) {
    const m = new THREE.Mesh(
      new THREE.SphereGeometry(1, 32, 16, 0, Math.PI * 2, 0, Math.PI / 2),
      new THREE.MeshBasicMaterial({ color, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, wireframe: false }),
    );
    m.position.set(p.x, 0, p.z);
    this.scene.add(m);
    this.domes.push({ m, t: 0, dur, maxR });
  }

  // chunks of the arena floor flung up around p
  breakFloor(p, n = 40, force = 1) {
    const c = new THREE.Color();
    for (let k = 0; k < n; k++) {
      const i = this.debCursor;
      this.debCursor = (this.debCursor + 1) % this.MAX_DEBRIS;
      const d = this.deb[i];
      const a = Math.random() * Math.PI * 2;
      const r = Math.random() * 1.2;
      d.p.set(p.x + Math.cos(a) * r, 0.05, p.z + Math.sin(a) * r);
      const sp = (4 + Math.random() * 10) * force;
      d.v.set(Math.cos(a) * sp * 0.6, (6 + Math.random() * 12) * force, Math.sin(a) * sp * 0.6);
      d.r.set(Math.random() * 6, Math.random() * 6, Math.random() * 6);
      d.w.set((Math.random() - 0.5) * 18, (Math.random() - 0.5) * 18, (Math.random() - 0.5) * 18);
      d.s = 0.08 + Math.random() * Math.random() * 0.45;
      d.life = 3.5 + Math.random() * 2;
      this.debTTL = Math.max(this.debTTL || 0, d.life + 0.05);
      // most chunks are floor slab, a few are glowing grid-line shards
      c.set(Math.random() < 0.22 ? 0x00e5ff : Math.random() < 0.5 ? 0x1c2233 : 0x2a3346);
      this.debris.setColorAt(i, c);
    }
    this.debris.instanceColor.needsUpdate = true;
    // a crack decal stays on the floor
    const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: this.crackTex, transparent: true, depthWrite: false, opacity: 1 }));
    m.rotation.x = -Math.PI / 2;
    m.rotation.z = Math.random() * Math.PI * 2;
    const sc = 4 + force * 3;
    m.scale.set(sc, sc, 1);
    m.position.set(p.x, 0.012, p.z);
    m.renderOrder = 1;
    this.scene.add(m);
    this.cracks.push({ m, t: 0, life: 9 });
    if (this.cracks.length > 8) {
      const old = this.cracks.shift();
      this.scene.remove(old.m);
      old.m.material.dispose();
      old.m.geometry.dispose();
    }
  }

  // Spray n streak sparks from p. dir: preferred direction (e.g. blade surface velocity), spread
  // in radians, speed in u/s. Colour fades from white-hot to `color`.
  streaks(p, dir, n, color, { speed = 16, spread = 0.6, life = 0.35, len = 0.035, up = 0.35, gravity = 22, drag = 3 } = {}) {
    _c.set(color);
    const S = this.sp;
    let dx = dir ? dir.x : 0, dz = dir ? dir.z : 0;
    const dl = Math.hypot(dx, dz);
    const hasDir = dl > 0.01;
    if (hasDir) {
      dx /= dl;
      dz /= dl;
    }
    for (let k = 0; k < n; k++) {
      const i = this.cursor;
      this.cursor = (this.cursor + 1) % MAX_SPARKS;
      let a = hasDir ? Math.atan2(dz, dx) + (Math.random() - 0.5) * 2 * spread : Math.random() * Math.PI * 2;
      const sp = speed * (0.35 + Math.random() * 0.9);
      S.pos[i * 3] = p.x;
      S.pos[i * 3 + 1] = p.y;
      S.pos[i * 3 + 2] = p.z;
      S.vel[i * 3] = Math.cos(a) * sp;
      S.vel[i * 3 + 1] = (Math.random() * 0.8 + 0.2) * sp * up;
      S.vel[i * 3 + 2] = Math.sin(a) * sp;
      const hot = Math.random() < 0.45;
      S.col[i * 3] = hot ? 1 : _c.r;
      S.col[i * 3 + 1] = hot ? 0.92 : _c.g;
      S.col[i * 3 + 2] = hot ? 0.7 : _c.b;
      S.max[i] = S.life[i] = life * (0.5 + Math.random());
      this.sparkTTL = Math.max(this.sparkTTL || 0, S.max[i] + 0.05);
      S.len[i] = len * (0.6 + Math.random() * 0.8);
      S.grav[i] = gravity;
      S.drag[i] = drag;
      S.hot[i] = 0;
    }
  }

  // Grinding sparks off the tip, like the show's dash: ONE tight, dense jet trailing straight
  // back along the path, hugging the floor. Long thin streaks, white-hot as they leave the tip,
  // cooling to orange-red further out.
  tipSparks(id, p, v, spinDir, speed, dt) {
    const k = Math.min(1, (speed - 16) / 40); // 0 at 16 u/s, 1 at 56 u/s
    const sp = Math.hypot(v.x, v.z) || 1;
    const bx = -v.x / sp, bz = -v.z / sp; // straight back along the path
    const px = -bz, pz = bx; // perpendicular (for the narrow spread)
    let carry = (this.flareBudget.get(id) || 0) + dt * (70 + 190 * k);
    const S = this.sp;
    while (carry >= 1) {
      carry -= 1;
      const i = this.cursor;
      this.cursor = (this.cursor + 1) % MAX_SPARKS;
      // narrow cone: most sparks near the centre line, a few strays (sum of randoms ~ bell curve)
      const off = ((Math.random() + Math.random() + Math.random()) / 3 - 0.5) * (0.75 - 0.2 * k) + spinDir * 0.04;
      let dx = bx + px * off, dz = bz + pz * off;
      const dl = Math.hypot(dx, dz);
      dx /= dl;
      dz /= dl;
      const vel = (14 + speed * 0.55) * (0.6 + Math.random() * 0.6);
      S.pos[i * 3] = p.x + (Math.random() - 0.5) * 0.05;
      S.pos[i * 3 + 1] = p.y;
      S.pos[i * 3 + 2] = p.z + (Math.random() - 0.5) * 0.05;
      S.vel[i * 3] = dx * vel;
      S.vel[i * 3 + 1] = Math.random() * 1.2 + 0.2; // skims just above the floor
      S.vel[i * 3 + 2] = dz * vel;
      // the colour it cools to: orange, some deep red-orange
      if (Math.random() < 0.7) { S.col[i * 3] = 1; S.col[i * 3 + 1] = 0.55; S.col[i * 3 + 2] = 0.15; }
      else { S.col[i * 3] = 1; S.col[i * 3 + 1] = 0.35; S.col[i * 3 + 2] = 0.08; }
      S.hot[i] = 1;
      S.max[i] = S.life[i] = 0.18 + Math.random() * 0.2 + k * 0.12;
      S.len[i] = 0.045 + Math.random() * 0.03; // long thin streaks
      S.grav[i] = 8; // low arc: they shoot out flat
      S.drag[i] = 1.4;
      this.sparkTTL = Math.max(this.sparkTTL || 0, S.max[i] + 0.05);
    }
    this.flareBudget.set(id, carry);

    // contact flare
    let f = this.flares.get(id);
    if (!f) {
      f = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glowTex, color: 0xffe2a0, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
      f.renderOrder = 5;
      this.scene.add(f);
      this.flares.set(id, f);
    }
    f.visible = true;
    f.userData.seen = 2;
    f.position.set(p.x - v.x * 0.004, p.y + 0.02, p.z - v.z * 0.004);
    const s = (0.35 + 0.55 * k) * (0.75 + Math.random() * 0.5); // flicker
    f.scale.set(s * 1.4, s, 1);
    f.material.opacity = 0.55 + 0.45 * k;
  }

  star(p, color, size = 1.2, dur = 0.14) {
    const st = this.stars[this.starCursor];
    this.starCursor = (this.starCursor + 1) % this.stars.length;
    st.s.position.set(p.x, p.y, p.z);
    st.s.material.color.set(color);
    st.s.material.rotation = Math.random() * Math.PI;
    st.s.visible = true;
    Object.assign(st, { t: 0, dur, size });
  }

  ring(p, color, maxR = 6, dur = 0.45, thick = 0.12) {
    const m = new THREE.Mesh(
      new THREE.RingGeometry(1 - thick, 1, 64),
      new THREE.MeshBasicMaterial({ color, transparent: true, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    m.rotation.x = -Math.PI / 2;
    m.position.set(p.x, bowlHeight(p.x, p.z) + 0.05, p.z);
    this.scene.add(m);
    this.rings.push({ m, t: 0, dur, maxR });
  }

  // thin white wind arcs whirling around a top like a small tornado (layered, offset, staggered)
  swoosh(top, dur = 0.45, strength = 1) {
    const grp = new THREE.Group();
    const r = top.meta.radius;
    const mat = this.swooshMat.clone(); // per-swoosh opacity uniform
    const arcs = 4;
    for (let i = 0; i < arcs; i++) {
      const rr = r * (1.1 + i * 0.22 + Math.random() * 0.1);
      const len = Math.PI * (0.7 + Math.random() * 0.6);
      const m = new THREE.Mesh(new THREE.RingGeometry(rr, rr + 0.035 + i * 0.01, 48, 1, 0, len), mat);
      m.rotation.x = -Math.PI / 2 + (Math.random() - 0.5) * 0.35; // slightly tilted rings
      m.rotation.z = Math.random() * Math.PI * 2;
      m.position.y = top.meta.height * (0.25 + i * 0.22);
      m.userData.spin = (1 + i * 0.35) * (Math.random() < 0.85 ? 1 : -0.6);
      grp.add(m);
    }
    this.scene.add(grp);
    this.swooshes.push({ grp, mat, top, t: 0, dur, strength, spin: -top.spinDir * 22 });
  }

  flash(p, color, intensity = 60, dur = 0.25) {
    const f = this.flashes[this.flashCursor];
    this.flashCursor = (this.flashCursor + 1) % this.flashes.length;
    f.l.color.set(color);
    f.l.position.set(p.x, p.y + 1, p.z);
    Object.assign(f, { t: 0, dur, intensity });
  }

  addShake(a) {
    this.shake = Math.min(1.6, this.shake + a);
  }

  update(dt) {
    // contact flares fade the frame after a top stops grinding
    for (const f of this.flares.values()) if (f.visible && --f.userData.seen <= 0) f.visible = false;
    // ---- sparks (skipped entirely when none are alive: no loop, no GPU upload)
    const S = this.sp;
    if ((this.sparkTTL || 0) > 0) {
    this.sparkTTL -= dt;
    for (let i = 0; i < MAX_SPARKS; i++) {
      const o = i * 6;
      if (S.life[i] <= 0) {
        if (this.linePos[o + 1] !== -99) {
          this.linePos[o + 1] = this.linePos[o + 4] = -99; // park off-screen
          this.lineCol[o] = this.lineCol[o + 1] = this.lineCol[o + 2] = 0; // and collapse the quad
        }
        continue;
      }
      S.life[i] -= dt;
      const k = Math.max(0, S.life[i] / S.max[i]);
      const j = i * 3;
      S.vel[j + 1] -= S.grav[i] * dt;
      const drag = Math.max(0, 1 - S.drag[i] * dt);
      S.vel[j] *= drag;
      S.vel[j + 2] *= drag;
      S.pos[j] += S.vel[j] * dt;
      S.pos[j + 1] += S.vel[j + 1] * dt;
      S.pos[j + 2] += S.vel[j + 2] * dt;
      const fy = bowlHeight(S.pos[j], S.pos[j + 2]) + 0.02;
      if (S.pos[j + 1] < fy) {
        // skitter along the floor
        S.pos[j + 1] = fy;
        S.vel[j + 1] = Math.abs(S.vel[j + 1]) * 0.3;
      }
      // head + tail stretched along velocity
      const L = S.len[i];
      this.linePos[o] = S.pos[j];
      this.linePos[o + 1] = S.pos[j + 1];
      this.linePos[o + 2] = S.pos[j + 2];
      this.linePos[o + 3] = S.pos[j] - S.vel[j] * L;
      this.linePos[o + 4] = S.pos[j + 1] - S.vel[j + 1] * L;
      this.linePos[o + 5] = S.pos[j + 2] - S.vel[j + 2] * L;
      const hk = Math.min(1, k * 1.6) * (S.hot[i] ? 0.75 : 1);
      if (S.hot[i]) {
        const w = Math.max(0, (k - 0.8) / 0.2); // only the first fifth of its life is white-hot
        this.lineCol[o] = (S.col[j] + (1 - S.col[j]) * w) * hk;
        this.lineCol[o + 1] = (S.col[j + 1] + (1 - S.col[j + 1]) * w) * hk;
        this.lineCol[o + 2] = (S.col[j + 2] + (0.9 - S.col[j + 2]) * w) * hk;
      } else {
        this.lineCol[o] = S.col[j] * hk;
        this.lineCol[o + 1] = S.col[j + 1] * hk;
        this.lineCol[o + 2] = S.col[j + 2] * hk;
      }
      this.lineCol[o + 3] = S.col[j] * k * 0.25;
      this.lineCol[o + 4] = S.col[j + 1] * k * 0.15;
      this.lineCol[o + 5] = S.col[j + 2] * k * 0.1;
    }
    this.sparkBuffers[0].needsUpdate = true;
    this.sparkBuffers[1].needsUpdate = true;
    }

    // ---- star flashes: pop in fast, shrink out
    for (const st of this.stars) {
      if (!st.s.visible) continue;
      st.t += dt;
      const k = st.t / st.dur;
      if (k >= 1) {
        st.s.visible = false;
        continue;
      }
      const sc = st.size * (k < 0.25 ? k / 0.25 : 1 - (k - 0.25) * 0.6);
      st.s.scale.set(sc, sc, 1);
      st.s.material.opacity = 1 - k * k;
    }

    // ---- rings
    this.rings = this.rings.filter((r) => {
      r.t += dt;
      const k = r.t / r.dur;
      const s = 0.3 + (1 - Math.pow(1 - k, 3)) * r.maxR;
      r.m.scale.set(s, s, s);
      r.m.material.opacity = (1 - k) * (1 - k) * 0.85;
      if (k >= 1) {
        this.scene.remove(r.m);
        r.m.geometry.dispose();
        r.m.material.dispose();
        return false;
      }
      return true;
    });

    // ---- swooshes follow their top and whirl
    this.swooshes = this.swooshes.filter((w) => {
      w.t += dt;
      const k = w.t / w.dur;
      const body = w.top.body;
      if (k >= 1 || !body) {
        this.scene.remove(w.grp);
        w.grp.children.forEach((m) => m.geometry.dispose());
        w.mat.dispose();
        return false;
      }
      const p = body.translation();
      w.grp.position.set(p.x, p.y, p.z);
      w.grp.children.forEach((m) => (m.rotation.z += w.spin * m.userData.spin * dt));
      const sc = 1 + k * 0.45;
      w.grp.scale.set(sc, 1, sc);
      w.mat.uniforms.opacity.value = 0.7 * w.strength * (1 - k);
      return true;
    });

    for (const f of this.flashes) {
      f.t += dt;
      f.l.intensity = f.intensity * Math.max(0, 1 - f.t / f.dur);
    }
    this.shake = Math.max(0, this.shake - dt * 2.8);
  }

  // real-time effects (run at wall-clock speed even during slow-mo, like anime impact frames)
  updateReal(dt) {
    const camPos = this.camera ? this.camera.position : new THREE.Vector3(0, 10, 10);
    this.spikes = this.spikes.filter((S) => {
      S.t += dt;
      const k = S.t / S.dur;
      if (k >= 1) {
        this.scene.remove(S.m);
        S.geo.dispose();
        S.m.material.dispose();
        return false;
      }
      const grow = Math.min(1, S.t / 0.07);
      const fade = 1 - k * k;
      const pos = S.geo.attributes.position.array, col = S.geo.attributes.color.array;
      const view = new THREE.Vector3().subVectors(camPos, S.p).normalize();
      S.dirs.forEach(({ d, L, w }, i) => {
        const side = new THREE.Vector3().crossVectors(d, view).normalize().multiplyScalar(w * (1 - k * 0.5));
        const tip = S.p.clone().addScaledVector(d, L * grow * (1 + k * 0.4));
        const o = i * 9;
        pos.set([S.p.x + side.x, S.p.y + side.y, S.p.z + side.z, S.p.x - side.x, S.p.y - side.y, S.p.z - side.z, tip.x, tip.y, tip.z], o);
        col.set([S.col.r * fade, S.col.g * fade, S.col.b * fade, S.col.r * fade, S.col.g * fade, S.col.b * fade, 0, 0, 0], o);
      });
      S.geo.attributes.position.needsUpdate = true;
      S.geo.attributes.color.needsUpdate = true;
      return true;
    });

    this.auras = this.auras.filter((A) => {
      A.t += dt;
      const k = A.t / A.dur;
      const body = A.top.body;
      if (k >= 1 || !body) {
        this.scene.remove(A.s);
        A.s.material.dispose();
        return false;
      }
      const p = body.translation();
      A.s.position.set(p.x, p.y + 0.45, p.z);
      const pulse = 1 + Math.sin(A.t * 40) * 0.08;
      const sc = A.size * pulse * (0.8 + 0.2 * Math.min(1, A.t * 8));
      A.s.scale.set(sc, sc, 1);
      A.s.material.opacity = Math.min(1, (1 - k) * 1.6);
      return true;
    });

    this.domes = this.domes.filter((D) => {
      D.t += dt;
      const k = D.t / D.dur;
      if (k >= 1) {
        this.scene.remove(D.m);
        D.m.geometry.dispose();
        D.m.material.dispose();
        return false;
      }
      const r = 0.5 + (1 - Math.pow(1 - k, 3)) * D.maxR;
      D.m.scale.set(r, r * 0.6, r);
      D.m.material.opacity = 0.35 * (1 - k);
      return true;
    });
  }

  // physical-time effects that follow slow-mo (debris, cracks, motes, puffs)
  updateDebris(dt) {
    const M = this.mo;
    if ((this.moteTTL || 0) > 0) {
    this.moteTTL -= dt;
    for (let i = 0; i < this.MAX_MOTES; i++) {
      if (M.life[i] <= 0) {
        if (M.pos[i * 3 + 1] !== -99) M.pos[i * 3 + 1] = -99;
        continue;
      }
      M.life[i] -= dt;
      const k = Math.max(0, M.life[i] / M.max[i]);
      if (M.kind[i] === 0) {
        // glitter: decelerate and twinkle
        M.vel[i * 3] *= 1 - 4 * dt;
        M.vel[i * 3 + 1] = M.vel[i * 3 + 1] * (1 - 4 * dt) - 1.5 * dt;
        M.vel[i * 3 + 2] *= 1 - 4 * dt;
      } else {
        // embers: drift up with a lazy sideways wander
        M.vel[i * 3] += (Math.random() - 0.5) * 3 * dt;
        M.vel[i * 3 + 2] += (Math.random() - 0.5) * 3 * dt;
      }
      M.pos[i * 3] += M.vel[i * 3] * dt;
      M.pos[i * 3 + 1] += M.vel[i * 3 + 1] * dt;
      M.pos[i * 3 + 2] += M.vel[i * 3 + 2] * dt;
      const tw = M.kind[i] === 0 ? (Math.random() < 0.35 ? 1.6 : 0.35) : 0.7 + Math.random() * 0.3;
      const a = Math.min(1, k * 1.5) * tw;
      M.col[i * 3] = M.base[i * 3] * a;
      M.col[i * 3 + 1] = M.base[i * 3 + 1] * a;
      M.col[i * 3 + 2] = M.base[i * 3 + 2] * a;
    }
    this.motes.geometry.attributes.position.needsUpdate = true;
    this.motes.geometry.attributes.color.needsUpdate = true;
    }

    this.puffs = this.puffs.filter((P) => {
      P.t += dt;
      const k = P.t / P.dur;
      if (k >= 1) {
        this.scene.remove(P.s);
        P.s.material.dispose();
        return false;
      }
      P.v.multiplyScalar(1 - 2.5 * dt);
      P.s.position.addScaledVector(P.v, dt);
      const sc = P.size * (0.5 + k * 1.2);
      P.s.scale.set(sc, sc, 1);
      P.s.material.opacity = 0.45 * (1 - k);
      return true;
    });

    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3();
    let any = false;
    if ((this.debTTL || 0) > 0) this.debTTL -= dt;
    for (let i = 0; i < (this.debTTL > 0 ? this.MAX_DEBRIS : 0); i++) {
      const d = this.deb[i];
      if (d.life <= 0) continue;
      any = true;
      d.life -= dt;
      d.v.y -= 28 * dt;
      d.p.addScaledVector(d.v, dt);
      if (d.p.y < d.s / 2) {
        d.p.y = d.s / 2;
        d.v.y *= -0.35;
        d.v.x *= 0.7;
        d.v.z *= 0.7;
        d.w.multiplyScalar(0.7);
      }
      d.r.x += d.w.x * dt;
      d.r.y += d.w.y * dt;
      d.r.z += d.w.z * dt;
      const shrink = d.life < 0.6 ? Math.max(0, d.life / 0.6) : 1;
      sc.set(d.s * 1.6, d.s * 0.6, d.s) .multiplyScalar(shrink);
      m.compose(d.p, q.setFromEuler(d.r), sc);
      this.debris.setMatrixAt(i, m);
    }
    if (any) this.debris.instanceMatrix.needsUpdate = true;
    this.cracks.forEach((c) => {
      c.t += dt;
      c.m.material.opacity = Math.min(1, Math.max(0, (c.life - c.t) / 2));
    });
  }
}

function starTexture() {
  // sharp 8-point anime hit star with a hot core
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  g.translate(128, 128);
  const glow = g.createRadialGradient(0, 0, 0, 0, 0, 128);
  glow.addColorStop(0, 'rgba(255,255,255,1)');
  glow.addColorStop(0.15, 'rgba(255,255,255,0.8)');
  glow.addColorStop(0.4, 'rgba(255,255,255,0.15)');
  glow.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = glow;
  g.fillRect(-128, -128, 256, 256);
  g.fillStyle = '#fff';
  for (let i = 0; i < 16; i++) {
    const len = i % 4 === 0 ? 126 : i % 2 ? 58 : 92;
    const w = i % 4 === 0 ? 9 : i % 2 ? 3.5 : 5.5;
    g.save();
    g.rotate((i / 16) * Math.PI * 2);
    g.beginPath();
    g.moveTo(0, -w);
    g.lineTo(len, 0);
    g.lineTo(0, w);
    g.closePath();
    g.fill();
    g.restore();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function swooshMaterial() {
  // white arc that fades from its leading end to its tail (angle-based alpha)
  return new THREE.ShaderMaterial({
    uniforms: { opacity: { value: 0.7 } },
    vertexShader: /* glsl */ `
      varying vec2 vP;
      void main() { vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      uniform float opacity;
      varying vec2 vP;
      void main() {
        float a = atan(vP.y, vP.x);           // 0 .. 1.3*pi along the arc
        float k = clamp(a / (3.14159 * 1.3), 0.0, 1.0);
        float alpha = pow(k, 1.8) * opacity;  // bright head, fading tail
        gl_FragColor = vec4(vec3(1.0) * alpha, alpha);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
}

function glowTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.25, 'rgba(255,255,255,0.55)');
  grd.addColorStop(0.6, 'rgba(255,255,255,0.12)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function crackTexture() {
  // jagged radial floor cracks: dark fissures with a faint cyan glow along them
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const g = c.getContext('2d');
  g.translate(256, 256);
  const lines = []; // [{pts, w}]
  const branch = (x, y, a, len, w, depth) => {
    const pts = [[x, y]];
    let cx = x, cy = y;
    for (let i = 0; i < 6; i++) {
      a += (Math.random() - 0.5) * 0.7;
      cx += Math.cos(a) * (len / 6);
      cy += Math.sin(a) * (len / 6);
      pts.push([cx, cy]);
    }
    lines.push({ pts, w });
    if (depth > 0) for (let k = 0; k < 2; k++) if (Math.random() < 0.7) branch(cx, cy, a + (Math.random() - 0.5) * 1.6, len * 0.55, w * 0.6, depth - 1);
  };
  for (let i = 0; i < 9; i++) branch(0, 0, (i / 9) * Math.PI * 2 + Math.random() * 0.4, 120 + Math.random() * 100, 7, 2);
  g.lineCap = g.lineJoin = 'round';
  for (const [style, extra] of [['rgba(0,229,255,0.35)', 6], ['rgba(4,6,10,0.95)', 0]]) {
    g.strokeStyle = style;
    for (const { pts, w } of lines) {
      g.beginPath();
      pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
      g.lineWidth = w + extra;
      g.stroke();
    }
  }
  const grd = g.createRadialGradient(0, 0, 0, 0, 0, 60);
  grd.addColorStop(0, 'rgba(0,0,0,0.85)');
  grd.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grd;
  g.fillRect(-60, -60, 120, 120);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function sparkleTexture() {
  // 4-point twinkle with a soft core
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  g.translate(32, 32);
  const grd = g.createRadialGradient(0, 0, 0, 0, 0, 14);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(-32, -32, 64, 64);
  g.fillStyle = '#fff';
  for (let i = 0; i < 4; i++) {
    g.save();
    g.rotate((i / 4) * Math.PI * 2);
    g.beginPath();
    g.moveTo(0, -2.5);
    g.lineTo(30, 0);
    g.lineTo(0, 2.5);
    g.fill();
    g.restore();
  }
  return new THREE.CanvasTexture(c);
}

function puffTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  for (let i = 0; i < 7; i++) {
    const x = 64 + (Math.random() - 0.5) * 50, y = 64 + (Math.random() - 0.5) * 50, r = 26 + Math.random() * 22;
    const grd = g.createRadialGradient(x, y, 0, x, y, r);
    grd.addColorStop(0, 'rgba(255,255,255,0.55)');
    grd.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grd;
    g.fillRect(0, 0, 128, 128);
  }
  return new THREE.CanvasTexture(c);
}
