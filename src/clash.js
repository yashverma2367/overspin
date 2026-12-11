// Collision effects, rebuilt from scratch after frame-by-frame study of the Burst anime's clashes.
//
// What a clash is in the show (and so here): not a one-frame pop but a CONTACT that lives while
// the tops grind together, then flares on the big hits:
//   1. contact core  : a white-hot point of light locked between the two tops, bloom around it
//   2. shard crown   : a dense spray of tiny, short sparkle shards bursting out in every direction,
//                      tinted with both tops' colours (red + blue reads violet/pink)
//   3. light dust    : hundreds of tiny dots of light drifting around the clash like snow
//   4. energy shells : each top glows as a translucent shell of its own colour (driven via TopView)
//   5. focus lines   : on big impacts, speed lines rush in from the screen edges (centre clear)
//   6. glow          : the contact light lights both tops
// Contacts are tracked per pair, follow the tops every frame, sustain while grinding, and fade.
import * as THREE from 'three';

const MAX_SHARDS = 2400;
const MAX_DUST = 1600;
const _c = new THREE.Color();
const _a = new THREE.Color();
const _b = new THREE.Color();

export class ClashFX {
  constructor(scene, { onFocusLines, flashLight } = {}) {
    this.scene = scene;
    this.onFocusLines = onFocusLines || (() => {});
    this.flashLight = flashLight || (() => {});
    this.contacts = new Map(); // key -> contact
    this.views = new Map(); // top -> TopView (for energy shells)

    // ---- shard crown: short thin lines, head bright, tail fading
    this.sh = {
      pos: new Float32Array(MAX_SHARDS * 3), vel: new Float32Array(MAX_SHARDS * 3), col: new Float32Array(MAX_SHARDS * 3),
      life: new Float32Array(MAX_SHARDS), max: new Float32Array(MAX_SHARDS), len: new Float32Array(MAX_SHARDS),
    };
    this.shCursor = 0;
    this.shLine = new Float32Array(MAX_SHARDS * 6);
    this.shLineCol = new Float32Array(MAX_SHARDS * 6);
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.BufferAttribute(this.shLine, 3).setUsage(THREE.DynamicDrawUsage));
    sg.setAttribute('color', new THREE.BufferAttribute(this.shLineCol, 3).setUsage(THREE.DynamicDrawUsage));
    this.shards = new THREE.LineSegments(sg, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    this.shards.frustumCulled = false;
    this.shards.renderOrder = 6;
    scene.add(this.shards);
    for (let i = 0; i < MAX_SHARDS; i++) this.shLine[i * 6 + 1] = this.shLine[i * 6 + 4] = -99;

    // ---- light dust: tiny drifting points
    this.du = {
      pos: new Float32Array(MAX_DUST * 3), vel: new Float32Array(MAX_DUST * 3), col: new Float32Array(MAX_DUST * 3), base: new Float32Array(MAX_DUST * 3),
      life: new Float32Array(MAX_DUST), max: new Float32Array(MAX_DUST),
    };
    this.duCursor = 0;
    const dg = new THREE.BufferGeometry();
    dg.setAttribute('position', new THREE.BufferAttribute(this.du.pos, 3).setUsage(THREE.DynamicDrawUsage));
    dg.setAttribute('color', new THREE.BufferAttribute(this.du.col, 3).setUsage(THREE.DynamicDrawUsage));
    this.dust = new THREE.Points(dg, new THREE.PointsMaterial({ size: 0.07, map: dotTexture(), vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    this.dust.frustumCulled = false;
    this.dust.renderOrder = 6;
    scene.add(this.dust);
    for (let i = 0; i < MAX_DUST; i++) this.du.pos[i * 3 + 1] = -99;

    this.coreTex = coreTexture();
    this.haloTex = haloTexture();
  }

  attachView(top, view) {
    this.views.set(top, view);
  }
  detachAll() {
    this.views.clear();
    for (const c of this.contacts.values()) this._dispose(c);
    this.contacts.clear();
  }

  // ---------------------------------------------------------------- events from the sim
  // big hit between two tops: k = 0..1 strength
  impact(a, b, pos, k) {
    const c = this._contact(a, b, pos);
    c.intensity = Math.max(c.intensity, 0.45 + k * 0.55);
    c.flash = Math.max(c.flash, 0.5 + k * 0.5);
    c.last = this.now;
    // the hit itself: a dense burst of shards + a cloud of light dust
    this._shards(c, Math.round(50 + k * 170), 9 + k * 12);
    this._dust(c, Math.round(30 + k * 150), 0.5 + k * 1.4);
    this._shells(a, b, 0.6 + k * 0.4);
    this.flashLight(c.p, _c.copy(c.mix).lerp(new THREE.Color(0xffffff), 0.6).getHex(), 30 + k * 150, 0.18 + k * 0.15);
    if (k > 0.45) this.onFocusLines(c.p, 0.25 + k * 0.25);
  }

  // tops pressed together / rubbing: keeps the contact alive
  sustain(a, b, pos, amount = 0.35) {
    const c = this._contact(a, b, pos);
    c.intensity = Math.max(c.intensity, Math.min(0.75, amount));
    c.last = this.now;
    this._shells(a, b, Math.min(0.5, amount));
  }

  // a top against a wall / prop: same language, cool white-blue, single shell
  wall(top, pos, k) {
    const c = this._contact(top, null, pos);
    c.intensity = Math.max(c.intensity, 0.35 + k * 0.55);
    c.flash = Math.max(c.flash, 0.3 + k * 0.6);
    c.last = this.now;
    this._shards(c, Math.round(30 + k * 120), 8 + k * 10);
    this._dust(c, Math.round(20 + k * 80), 0.4 + k);
    this._shells(top, null, 0.4 + k * 0.5);
    this.flashLight(c.p, 0xdff4ff, 20 + k * 90, 0.15 + k * 0.1);
    if (k > 0.6) this.onFocusLines(c.p, 0.3);
  }

  scrape(top, pos) {
    const c = this._contact(top, null, pos);
    c.intensity = Math.max(c.intensity, 0.3);
    c.last = this.now;
  }

  // ---------------------------------------------------------------- internals
  _contact(a, b, pos) {
    const key = b ? (a.id < b.id ? `${a.id}:${b.id}` : `${b.id}:${a.id}`) : `w${a.id}`;
    let c = this.contacts.get(key);
    if (!c) {
      const ca = new THREE.Color(a.meta.layer.color);
      const cb = b ? new THREE.Color(b.meta.layer.color) : new THREE.Color(0xbfe6ff);
      const mix = ca.clone().lerp(cb, 0.5).lerp(new THREE.Color(0xffffff), 0.25);
      const core = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.coreTex, color: 0xffffff, transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending }));
      const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.haloTex, color: mix, transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending }));
      core.renderOrder = 8;
      halo.renderOrder = 7;
      this.scene.add(halo, core);
      c = { key, a, b, p: new THREE.Vector3(pos.x, pos.y, pos.z), ca, cb, mix, core, halo, intensity: 0, flash: 0, last: this.now, spawnS: 0, spawnD: 0 };
      this.contacts.set(key, c);
    }
    if (pos) c.p.set(pos.x, pos.y, pos.z);
    return c;
  }

  _dispose(c) {
    this.scene.remove(c.core, c.halo);
    c.core.material.dispose();
    c.halo.material.dispose();
  }

  // contact point between two tops' rims, recomputed from where they are right now
  _track(c) {
    const A = c.a.body, B = c.b && c.b.body;
    if (!A) return;
    const pa = A.worldCom();
    if (!B) return; // wall contact: stays where it happened
    const pb = B.worldCom();
    const ra = c.a.meta.radius, rb = c.b.meta.radius;
    const dx = pb.x - pa.x, dz = pb.z - pa.z;
    const d = Math.hypot(dx, dz) || 1;
    if (d > (ra + rb) * 1.6) return; // separated: let it fade in place
    const t = ra / (ra + rb);
    const y = (A.translation().y + c.a.meta.height * 0.85 + B.translation().y + c.b.meta.height * 0.85) / 2;
    c.p.set(pa.x + dx * t, y, pa.z + dz * t);
  }

  _shells(a, b, level) {
    for (const t of [a, b]) {
      if (!t) continue;
      const v = this.views.get(t);
      if (v) v.shellLevel = Math.max(v.shellLevel || 0, level);
    }
  }

  _shards(c, n, speed) {
    const S = this.sh;
    for (let k = 0; k < n; k++) {
      const i = this.shCursor;
      this.shCursor = (this.shCursor + 1) % MAX_SHARDS;
      // every direction, flattened a little toward the arena plane (the show's crown is wide)
      let x = Math.random() * 2 - 1, y = (Math.random() * 2 - 1) * 0.7, z = Math.random() * 2 - 1;
      const l = Math.hypot(x, y, z) || 1;
      const sp = speed * (0.45 + Math.random() * 0.9);
      x = (x / l) * sp;
      y = (y / l) * sp;
      z = (z / l) * sp;
      S.pos.set([c.p.x, c.p.y, c.p.z], i * 3);
      S.vel.set([x, y, z], i * 3);
      // white-hot mostly, tinted by one top or the other
      const r = Math.random();
      if (r < 0.5) _c.setRGB(1, 1, 1);
      else _c.copy(r < 0.75 ? c.ca : c.cb).lerp(new THREE.Color(0xffffff), 0.45);
      S.col.set([_c.r, _c.g, _c.b], i * 3);
      S.max[i] = S.life[i] = 0.1 + Math.random() * 0.18;
      this.shTTL = 0.35;
      S.len[i] = 0.012 + Math.random() * 0.02;
    }
  }

  _dust(c, n, spread) {
    const D = this.du;
    for (let k = 0; k < n; k++) {
      const i = this.duCursor;
      this.duCursor = (this.duCursor + 1) % MAX_DUST;
      const a = Math.random() * Math.PI * 2;
      const r = Math.pow(Math.random(), 0.6) * spread;
      D.pos.set([c.p.x + Math.cos(a) * r, Math.max(0.03, c.p.y + (Math.random() - 0.4) * spread * 0.8), c.p.z + Math.sin(a) * r], i * 3);
      // drift slowly outward and up, like motes caught in the blast
      D.vel.set([Math.cos(a) * (0.4 + Math.random() * 1.6), 0.2 + Math.random() * 0.9, Math.sin(a) * (0.4 + Math.random() * 1.6)], i * 3);
      const r2 = Math.random();
      if (r2 < 0.6) _c.setRGB(1, 1, 1);
      else _c.copy(r2 < 0.8 ? c.ca : c.cb).lerp(new THREE.Color(0xffffff), 0.6);
      D.base.set([_c.r, _c.g, _c.b], i * 3);
      D.max[i] = D.life[i] = 0.5 + Math.random() * 1.1;
      this.duTTL = Math.max(this.duTTL || 0, D.max[i] + 0.05);
    }
  }

  // ---------------------------------------------------------------- per frame
  // dt: physics-time step for this frame (slows with slow-mo), now: sim time
  update(dt, now) {
    this.now = now;
    // contacts: follow the tops, sustain, fade
    for (const [key, c] of this.contacts) {
      this._track(c);
      const idle = now - c.last;
      if (idle > 0.06) c.intensity = Math.max(0, c.intensity - dt * 3.2);
      c.flash = Math.max(0, c.flash - dt * 5.5);
      // continuous crown + dust while the contact lives
      c.spawnS += c.intensity * 260 * dt;
      c.spawnD += c.intensity * 70 * dt;
      if (c.spawnS >= 1) {
        const n = Math.floor(c.spawnS);
        c.spawnS -= n;
        this._shards(c, n, 6 + c.intensity * 8);
      }
      if (c.spawnD >= 1) {
        const n = Math.floor(c.spawnD);
        c.spawnD -= n;
        this._dust(c, n, 0.4 + c.intensity * 0.6);
      }
      // core: white-hot point that swells on the flash and flickers while grinding
      const flick = 0.85 + Math.random() * 0.3;
      const cs = (0.55 + c.intensity * 1.25 + c.flash * 2.6) * flick;
      c.core.position.copy(c.p);
      c.core.scale.set(cs, cs, 1);
      c.core.material.opacity = Math.min(1, 0.25 + c.intensity * 1.6 + c.flash);
      const hs = (1.2 + c.intensity * 2.0 + c.flash * 3.6) * (0.95 + Math.random() * 0.1);
      c.halo.position.copy(c.p);
      c.halo.scale.set(hs, hs, 1);
      c.halo.material.opacity = Math.min(0.95, c.intensity * 0.85 + c.flash * 0.6);
      if (c.intensity <= 0 && c.flash <= 0) {
        this._dispose(c);
        this.contacts.delete(key);
      }
    }

    // shards: fast, short-lived, decelerating hard (they burst then hang)
    const S = this.sh;
    if ((this.shTTL || 0) > 0) {
    this.shTTL -= dt;
    for (let i = 0; i < MAX_SHARDS; i++) {
      const o = i * 6;
      if (S.life[i] <= 0) {
        if (this.shLine[o + 1] !== -99) this.shLine[o + 1] = this.shLine[o + 4] = -99;
        continue;
      }
      S.life[i] -= dt;
      const k = Math.max(0, S.life[i] / S.max[i]);
      const j = i * 3;
      const drag = Math.max(0, 1 - 7 * dt);
      S.vel[j] *= drag;
      S.vel[j + 1] = S.vel[j + 1] * drag - 4 * dt;
      S.vel[j + 2] *= drag;
      S.pos[j] += S.vel[j] * dt;
      S.pos[j + 1] += S.vel[j + 1] * dt;
      S.pos[j + 2] += S.vel[j + 2] * dt;
      const L = S.len[i];
      this.shLine[o] = S.pos[j];
      this.shLine[o + 1] = S.pos[j + 1];
      this.shLine[o + 2] = S.pos[j + 2];
      this.shLine[o + 3] = S.pos[j] - S.vel[j] * L;
      this.shLine[o + 4] = S.pos[j + 1] - S.vel[j + 1] * L;
      this.shLine[o + 5] = S.pos[j + 2] - S.vel[j + 2] * L;
      const h = Math.min(1, k * 1.8);
      this.shLineCol[o] = S.col[j] * h;
      this.shLineCol[o + 1] = S.col[j + 1] * h;
      this.shLineCol[o + 2] = S.col[j + 2] * h;
      this.shLineCol[o + 3] = S.col[j] * h * 0.15;
      this.shLineCol[o + 4] = S.col[j + 1] * h * 0.15;
      this.shLineCol[o + 5] = S.col[j + 2] * h * 0.15;
    }
    this.shards.geometry.attributes.position.needsUpdate = true;
    this.shards.geometry.attributes.color.needsUpdate = true;
    }

    // light dust: drift, slow down, twinkle out
    const D = this.du;
    if ((this.duTTL || 0) > 0) {
    this.duTTL -= dt;
    for (let i = 0; i < MAX_DUST; i++) {
      if (D.life[i] <= 0) {
        if (D.pos[i * 3 + 1] !== -99) D.pos[i * 3 + 1] = -99;
        continue;
      }
      D.life[i] -= dt;
      const k = Math.max(0, D.life[i] / D.max[i]);
      const j = i * 3;
      const drag = Math.max(0, 1 - 1.6 * dt);
      D.vel[j] *= drag;
      D.vel[j + 1] *= drag;
      D.vel[j + 2] *= drag;
      D.pos[j] += D.vel[j] * dt;
      D.pos[j + 1] += D.vel[j + 1] * dt;
      D.pos[j + 2] += D.vel[j + 2] * dt;
      const tw = 0.6 + Math.random() * 0.4;
      const a = Math.min(1, k * 2) * tw;
      D.col[j] = D.base[j] * a;
      D.col[j + 1] = D.base[j + 1] * a;
      D.col[j + 2] = D.base[j + 2] * a;
    }
    this.dust.geometry.attributes.position.needsUpdate = true;
    this.dust.geometry.attributes.color.needsUpdate = true;
    }
  }
}

// ---------------------------------------------------------------- textures
function coreTexture() {
  // tight white-hot point with a short soft falloff
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.12, 'rgba(255,255,255,1)');
  grd.addColorStop(0.3, 'rgba(255,255,255,0.45)');
  grd.addColorStop(0.6, 'rgba(255,255,255,0.08)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}

function haloTexture() {
  // wide soft bloom tinted by the clash colour, with faint crown rays
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  g.translate(128, 128);
  const grd = g.createRadialGradient(0, 0, 0, 0, 0, 128);
  grd.addColorStop(0, 'rgba(255,255,255,0.7)');
  grd.addColorStop(0.25, 'rgba(255,255,255,0.28)');
  grd.addColorStop(0.6, 'rgba(255,255,255,0.06)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(-128, -128, 256, 256);
  for (let i = 0; i < 40; i++) {
    const a = Math.random() * Math.PI * 2, len = 40 + Math.random() * 80, w = 0.6 + Math.random() * 1.6;
    const lg = g.createLinearGradient(0, 0, Math.cos(a) * len, Math.sin(a) * len);
    lg.addColorStop(0, 'rgba(255,255,255,0.35)');
    lg.addColorStop(1, 'rgba(255,255,255,0)');
    g.strokeStyle = lg;
    g.lineWidth = w;
    g.beginPath();
    g.moveTo(0, 0);
    g.lineTo(Math.cos(a) * len, Math.sin(a) * len);
    g.stroke();
  }
  return new THREE.CanvasTexture(c);
}

function dotTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 32;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(16, 16, 0, 16, 16, 16);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.35, 'rgba(255,255,255,0.7)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 32, 32);
  return new THREE.CanvasTexture(c);
}
