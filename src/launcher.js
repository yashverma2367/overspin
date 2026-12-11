// Rim railguns: each fighter's top waits at the breech of an electromagnetic launcher set into the
// rim. Twin conductor rails run down the barrel through four accelerator coils. Each beep of the
// launch minigame charges one capacitor cell (rails and coils come alive, lightning crawls across
// the rails); after the third beep it discharges: the coils fire back-to-front, chasing the top down
// the barrel, the rails flash, a lightning storm, muzzle flash + shock ring, recoil.
// No post-processing: every glow here is an emissive material or an additive sprite/strip.
import * as THREE from 'three';
import { bowlHeight } from './terrain.js';

export const LAUNCH_R = 93; // where the launchers sit (just inside the rim wall)
const NOTCHES = 3;
const LANE_LEN = 5.4;
const RAIL_X = 1.12; // conductor rails, either side of the lane
const RAIL_Z0 = -0.5, RAIL_Z1 = 4.6; // rails run from the breech to the muzzle
const COIL_Z = [1.35, 2.35, 3.35, 4.35]; // accelerator coils along the barrel
const COIL_R = 1.42, COIL_Y = 0.62;
export const TOP_Z = 0.55; // where the top waits (local z): at the breech
const MUZZLE_Z = RAIL_Z1 + 0.1;
const ARC_PTS = 10; // points along one lightning arc
const ARC_W = [-1, -0.4, 0, 0.4, 1]; // across one arc strip: soft edge, colour, white core, colour, edge

const M = {
  metal: new THREE.MeshPhysicalMaterial({ color: 0x232a36, metalness: 0.6, roughness: 0.35, clearcoat: 0.5, clearcoatRoughness: 0.3 }),
  dark: new THREE.MeshStandardMaterial({ color: 0x12151b, metalness: 0.4, roughness: 0.55 }),
  chrome: new THREE.MeshStandardMaterial({ color: 0xd9dde5, metalness: 1, roughness: 0.18 }),
  rubber: new THREE.MeshStandardMaterial({ color: 0x15171c, roughness: 0.85 }),
};

let GLOW_TEX = null;
function glowTex() {
  if (GLOW_TEX) return GLOW_TEX;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, 'rgba(255,255,255,1)');
  gr.addColorStop(0.2, 'rgba(255,255,255,0.7)');
  gr.addColorStop(0.5, 'rgba(255,255,255,0.18)');
  gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr;
  g.fillRect(0, 0, 128, 128);
  GLOW_TEX = new THREE.CanvasTexture(c);
  return GLOW_TEX;
}

// chevrons on the lane, in the team colour
function laneTexture(color) {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 512;
  const g = c.getContext('2d');
  g.fillStyle = '#10141b';
  g.fillRect(0, 0, 128, 512);
  g.strokeStyle = '#' + color.toString(16).padStart(6, '0');
  g.lineWidth = 10;
  for (let i = 0; i < 5; i++) {
    const y = 470 - i * 95;
    g.beginPath();
    g.moveTo(22, y);
    g.lineTo(64, y - 38);
    g.lineTo(106, y);
    g.stroke();
  }
  g.fillStyle = 'rgba(255,255,255,0.25)';
  g.fillRect(0, 0, 6, 512);
  g.fillRect(122, 0, 6, 512);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

export class Launcher {
  static camera = null; // set by the game: lightning strips turn to face it

  constructor(scene, angle, color = 0xff3048, spinDir = 1) {
    this.scene = scene;
    this.angle = angle;
    this.spinDir = spinDir;
    this.color = color;
    this.team = new THREE.Color(color);
    this.fx = null; // set by the game: sparks and puffs from the shared effects system
    this.base = new THREE.Vector3(Math.cos(angle) * LAUNCH_R, 0, Math.sin(angle) * LAUNCH_R);
    this.base.y = bowlHeight(this.base.x, this.base.z);
    this.centerYaw = Math.atan2(-this.base.x, -this.base.z); // facing the stadium centre
    this.yaw = this.centerYaw;
    this.aimOffset = 0;
    this.loaded = 0;
    this.charge = 0; // smoothed 0..1 (follows loaded)
    this.fireT = -1; // >= 0 after the shot
    this.recoil = 0;
    this.t = 0;
    this.geos = [];
    this.mats = [];
    const keep = (g) => (this.geos.push(g), g);
    const mat = (m) => (this.mats.push(m), m);
    const mesh = (geo, m) => {
      const o = new THREE.Mesh(keep(geo), m);
      o.castShadow = true;
      o.receiveShadow = true;
      return o;
    };
    const trim = mat(new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.6, roughness: 0.4 }));
    const add = { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending };

    const root = (this.group = new THREE.Group());
    root.position.copy(this.base);
    const bay = (this.bay = new THREE.Group()); // turns to aim, kicks back on recoil
    root.add(bay);

    // ---- lane: a low deck running down the barrel and out into the bowl
    const laneTex = (this.laneTex = laneTexture(color));
    const laneMat = mat(new THREE.MeshStandardMaterial({ map: laneTex, emissiveMap: laneTex, emissive: 0xffffff, emissiveIntensity: 0.3, roughness: 0.5 }));
    const lane = mesh(new THREE.BoxGeometry(2.0, 0.08, LANE_LEN), [M.metal, M.metal, laneMat, M.metal, M.metal, M.metal]);
    lane.position.set(0, 0.04, LANE_LEN / 2 - 0.6);
    bay.add(lane);

    // ---- twin conductor rails: dark beams with a copper conductor face on the inside
    this.railMat = mat(new THREE.MeshStandardMaterial({ color: 0xb87333, metalness: 0.9, roughness: 0.3, emissive: color, emissiveIntensity: 0.15 }));
    const railLen = RAIL_Z1 - RAIL_Z0;
    for (const s of [-1, 1]) {
      const beam = mesh(new THREE.BoxGeometry(0.26, 0.5, railLen), M.metal);
      beam.position.set(s * (RAIL_X + 0.15), 0.25, (RAIL_Z0 + RAIL_Z1) / 2);
      bay.add(beam);
      const cap = mesh(new THREE.BoxGeometry(0.3, 0.06, railLen), M.dark);
      cap.position.set(s * (RAIL_X + 0.15), 0.53, (RAIL_Z0 + RAIL_Z1) / 2);
      bay.add(cap);
      const cond = mesh(new THREE.BoxGeometry(0.05, 0.2, railLen), this.railMat);
      cond.position.set(s * RAIL_X, 0.26, (RAIL_Z0 + RAIL_Z1) / 2);
      bay.add(cond);
      // insulator studs along the outside
      for (let z = RAIL_Z0 + 0.4; z < RAIL_Z1; z += 0.8) {
        const stud = mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.08, 10), M.chrome);
        stud.rotation.z = Math.PI / 2;
        stud.position.set(s * (RAIL_X + 0.32), 0.3, z);
        bay.add(stud);
      }
    }

    // ---- accelerator coils: hoops the top passes through, each with a glowing inner winding
    this.coils = [];
    for (let i = 0; i < COIL_Z.length; i++) {
      const z = COIL_Z[i];
      const shell = mesh(new THREE.TorusGeometry(COIL_R, 0.13, 12, 56, Math.PI * 1.32), M.metal);
      shell.rotation.z = -Math.PI * 0.16; // open at the bottom, sitting on the rails
      shell.position.set(0, COIL_Y, z);
      bay.add(shell);
      const wm = mat(new THREE.MeshStandardMaterial({ color: 0x1a1f28, emissive: color, emissiveIntensity: 0.1, roughness: 0.4 }));
      const wind = mesh(new THREE.TorusGeometry(COIL_R - 0.12, 0.05, 8, 56, Math.PI * 1.32), wm);
      wind.rotation.z = -Math.PI * 0.16;
      wind.position.set(0, COIL_Y, z);
      bay.add(wind);
      // copper winding bands across the shell
      for (let k = 0; k < 7; k++) {
        const a = -Math.PI * 0.16 + (k + 0.5) * ((Math.PI * 1.32) / 7);
        const band = mesh(new THREE.BoxGeometry(0.06, 0.32, 0.3), this.railMat);
        band.position.set(Math.cos(a) * COIL_R, COIL_Y + Math.sin(a) * COIL_R, z);
        band.rotation.z = a;
        bay.add(band);
      }
      this.coils.push({ z, wm, flash: 0 });
    }

    // ---- breech: back block with three capacitor cells, cabled to the rails
    const block = mesh(new THREE.BoxGeometry(2.9, 0.7, 0.7), M.metal);
    block.position.set(0, 0.35, RAIL_Z0 - 0.3);
    bay.add(block);
    const plate = mesh(new THREE.BoxGeometry(2.0, 0.5, 0.08), M.dark);
    plate.position.set(0, 0.35, RAIL_Z0 + 0.06);
    bay.add(plate);
    this.cells = [];
    for (let i = 0; i < NOTCHES; i++) {
      const x = (i - 1) * 0.75;
      // short cells set back on the block, so they never hide the top from the launch camera
      const can = mesh(new THREE.CylinderGeometry(0.24, 0.24, 0.5, 20), M.dark);
      can.position.set(x, 0.95, RAIL_Z0 - 0.42);
      bay.add(can);
      const ring = mesh(new THREE.CylinderGeometry(0.255, 0.255, 0.05, 20), M.chrome);
      ring.position.set(x, 1.2, RAIL_Z0 - 0.42);
      bay.add(ring);
      const lm = mat(new THREE.MeshStandardMaterial({ color: 0x1b1f27, emissive: color, emissiveIntensity: 0 }));
      const band = mesh(new THREE.CylinderGeometry(0.25, 0.25, 0.26, 20, 1, true), lm);
      band.position.set(x, 0.93, RAIL_Z0 - 0.42);
      bay.add(band);
      this.cells.push(lm);
    }
    // cables from the outer cells down into each rail
    for (const s of [-1, 1]) {
      const pts = [
        new THREE.Vector3(s * 0.75, 1.05, RAIL_Z0 - 0.65),
        new THREE.Vector3(s * 1.15, 1.05, RAIL_Z0 - 0.8),
        new THREE.Vector3(s * 1.45, 0.75, RAIL_Z0 - 0.2),
        new THREE.Vector3(s * (RAIL_X + 0.2), 0.55, RAIL_Z0 + 0.35),
      ];
      const cable = mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 24, 0.06, 8, false), M.rubber);
      bay.add(cable);
    }
    // muzzle clamp: a heavy frame at the end of the rails
    for (const s of [-1, 1]) {
      const jaw = mesh(new THREE.BoxGeometry(0.4, 0.75, 0.32), M.metal);
      jaw.position.set(s * (RAIL_X + 0.15), 0.38, MUZZLE_Z - 0.15);
      bay.add(jaw);
      const tip = mesh(new THREE.BoxGeometry(0.42, 0.07, 0.34), trim);
      tip.position.set(s * (RAIL_X + 0.15), 0.78, MUZZLE_Z - 0.15);
      bay.add(tip);
    }

    // ---- effects (additive, pooled)
    // charge glow under the waiting top
    this.chargeGlow = new THREE.Sprite(mat(new THREE.SpriteMaterial({ map: glowTex(), color, opacity: 0, ...add })));
    this.chargeGlow.position.set(0, 0.35, TOP_Z);
    bay.add(this.chargeGlow);
    // muzzle flash: white core + team bloom + flat shock ring facing down the barrel
    this.flashCore = new THREE.Sprite(mat(new THREE.SpriteMaterial({ map: glowTex(), color: 0xffffff, opacity: 0, ...add })));
    this.flashTeam = new THREE.Sprite(mat(new THREE.SpriteMaterial({ map: glowTex(), color, opacity: 0, ...add })));
    this.flashCore.position.set(0, COIL_Y, MUZZLE_Z + 0.3);
    this.flashTeam.position.copy(this.flashCore.position);
    this.shock = new THREE.Mesh(keep(new THREE.RingGeometry(0.85, 1, 64)), mat(new THREE.MeshBasicMaterial({ color: 0xffffff, opacity: 0, side: THREE.DoubleSide, ...add })));
    this.shock.position.set(0, COIL_Y, MUZZLE_Z + 0.4);
    this.shock2 = new THREE.Mesh(keep(new THREE.RingGeometry(0.9, 1, 64)), mat(new THREE.MeshBasicMaterial({ color, opacity: 0, side: THREE.DoubleSide, ...add })));
    this.shock2.position.set(0, COIL_Y, MUZZLE_Z + 1.2);
    bay.add(this.flashCore, this.flashTeam, this.shock, this.shock2);
    // coil pulse rings: a hoop thrown off each coil as it fires
    this.pulses = COIL_Z.map((z) => {
      const p = new THREE.Mesh(keep(new THREE.TorusGeometry(COIL_R - 0.1, 0.06, 8, 56)), mat(new THREE.MeshBasicMaterial({ color, opacity: 0, ...add })));
      p.position.set(0, COIL_Y, z);
      p.visible = false;
      bay.add(p);
      return p;
    });
    // lightning: camera-facing strips, 5 vertices across (soft edge, colour, white core, colour, edge)
    this.arcs = [];
    const across = ARC_W.length;
    const idx = [];
    for (let i = 0; i < ARC_PTS - 1; i++)
      for (let k = 0; k < across - 1; k++) {
        const a = i * across + k, b = a + 1, c = a + across, d = c + 1;
        idx.push(a, c, b, b, c, d);
      }
    const arcMat = mat(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, ...add }));
    for (let i = 0; i < 14; i++) {
      const g = keep(new THREE.BufferGeometry());
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(ARC_PTS * across * 3), 3));
      g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(ARC_PTS * across * 3), 3));
      g.setIndex(idx);
      const m = new THREE.Mesh(g, arcMat);
      m.frustumCulled = false;
      m.visible = false;
      m.renderOrder = 5;
      bay.add(m);
      this.arcs.push({ m, life: 0, max: 1, pts: Array.from({ length: ARC_PTS }, () => new THREE.Vector3()), w: 0.05, k: 1 });
    }
    this.arcT = 0;
    this._cam = new THREE.Vector3();

    scene.add(root);
    this.update(0);
  }

  // aim: offset (radians) from facing the centre, clamped
  setAim(offset) {
    this.aimOffset = Math.max(-0.45, Math.min(0.45, offset));
    this.yaw = this.centerYaw + this.aimOffset;
  }
  dir() {
    return new THREE.Vector3(Math.sin(this.yaw), 0, Math.cos(this.yaw));
  }
  // where the top waits (world space): on the deck at the breech
  muzzle() {
    const d = this.dir();
    return new THREE.Vector3(this.base.x + d.x * TOP_Z, this.base.y + 0.1, this.base.z + d.z * TOP_Z);
  }
  // the end of the barrel in world space (where the shot leaves)
  mouth() {
    const d = this.dir();
    return new THREE.Vector3(this.base.x + d.x * MUZZLE_Z, this.base.y + COIL_Y, this.base.z + d.z * MUZZLE_Z);
  }
  // charge one capacitor cell
  notch() {
    this.loaded = Math.min(NOTCHES, this.loaded + 1);
    this._zap(2 + this.loaded, 0.9);
  }
  setLoaded(n) {
    const n2 = Math.max(0, Math.min(NOTCHES, n));
    if (n2 > this.loaded) this._zap(2 + n2, 0.9);
    this.loaded = n2;
  }
  // discharge
  fire() {
    this.fireT = 0;
    this.recoil = 0.35;
    this.coils.forEach((c) => (c.fired = false));
    this._zap(10, 1.6);
    if (this.fx) {
      const m = this.mouth(), d = this.dir();
      const side = new THREE.Vector3(-d.z, 0, d.x);
      for (const s of [-1, 1]) {
        const p = { x: m.x + side.x * s * RAIL_X, y: this.base.y + 0.5, z: m.z + side.z * s * RAIL_X };
        this.fx.streaks(p, { x: d.x + side.x * s * 0.35, z: d.z + side.z * s * 0.35 }, 26, 0xfff0c0, { speed: 22, spread: 0.35, life: 0.35, up: 0.4, gravity: 18, drag: 2.5 });
        this.fx.streaks(p, { x: d.x, z: d.z }, 14, this.color, { speed: 30, spread: 0.2, life: 0.3, up: 0.2, gravity: 10, drag: 2 });
      }
    }
  }

  // spawn n lightning arcs across / along the rails
  _zap(n, strength = 1) {
    let made = 0;
    for (const A of this.arcs) {
      if (made >= n) break;
      if (A.life > 0) continue;
      made++;
      const r = Math.random();
      let a, b;
      if (r < 0.65) {
        // across the barrel, rail to rail, bowing upward
        const z0 = RAIL_Z0 + 0.3 + Math.random() * (RAIL_Z1 - RAIL_Z0 - 0.6);
        a = new THREE.Vector3(-RAIL_X, 0.3, z0);
        b = new THREE.Vector3(RAIL_X, 0.3, z0 + (Math.random() - 0.5) * 0.9);
        A.bow = 0.25 + Math.random() * 0.35;
      } else {
        // crawling along one rail
        const s = Math.random() < 0.5 ? -1 : 1;
        const z0 = RAIL_Z0 + Math.random() * (RAIL_Z1 - RAIL_Z0 - 1.4);
        a = new THREE.Vector3(s * RAIL_X, 0.36, z0);
        b = new THREE.Vector3(s * RAIL_X, 0.36, z0 + 0.8 + Math.random() * 0.8);
        A.bow = 0.12;
      }
      A.a = a;
      A.b = b;
      A.max = A.life = 0.07 + Math.random() * 0.08;
      A.k = strength * (0.7 + Math.random() * 0.3);
      A.w = 0.035 + 0.03 * strength;
      A.regen = 0;
      A.m.visible = true;
    }
  }
  _shapeArc(A) {
    const L = A.a.distanceTo(A.b);
    for (let i = 0; i < ARC_PTS; i++) {
      const t = i / (ARC_PTS - 1), env = Math.sin(t * Math.PI);
      A.pts[i].lerpVectors(A.a, A.b, t);
      if (i > 0 && i < ARC_PTS - 1) {
        A.pts[i].x += (Math.random() - 0.5) * L * 0.12 * env;
        A.pts[i].y += A.bow * env + (Math.random() - 0.5) * L * 0.14 * env;
        A.pts[i].z += (Math.random() - 0.5) * L * 0.12 * env;
      }
    }
  }
  _drawArc(A, cam) {
    const pos = A.m.geometry.attributes.position, col = A.m.geometry.attributes.color;
    const f = Math.max(0, A.life / A.max) * A.k * (0.65 + Math.random() * 0.35); // flicker
    const tc = this.team;
    const across = ARC_W.length;
    const tan = new THREE.Vector3(), view = new THREE.Vector3(), side = new THREE.Vector3();
    for (let i = 0; i < ARC_PTS; i++) {
      const p = A.pts[i];
      tan.subVectors(A.pts[Math.min(ARC_PTS - 1, i + 1)], A.pts[Math.max(0, i - 1)]).normalize();
      view.subVectors(cam, p).normalize();
      side.crossVectors(tan, view).normalize();
      const taper = 0.45 + 0.55 * Math.sin((i / (ARC_PTS - 1)) * Math.PI);
      for (let k = 0; k < across; k++) {
        const o = i * across + k;
        const w = ARC_W[k] * A.w * 2.4 * taper;
        pos.setXYZ(o, p.x + side.x * w, p.y + side.y * w, p.z + side.z * w);
        const e = Math.abs(ARC_W[k]);
        if (e > 0.99) col.setXYZ(o, 0, 0, 0);
        else if (e > 0.1) col.setXYZ(o, tc.r * f, tc.g * f, tc.b * f);
        else col.setXYZ(o, 0.85 * f + tc.r * 0.15 * f, 0.92 * f + tc.g * 0.08 * f, f);
      }
    }
    pos.needsUpdate = true;
    col.needsUpdate = true;
  }

  update(dt) {
    this.t += dt;
    this.bay.rotation.y = this.yaw;
    this.charge += (this.loaded / NOTCHES - this.charge) * (1 - Math.exp(-dt * 10));
    const c = this.charge;
    const firing = this.fireT >= 0;
    if (firing) {
      this.fireT += dt;
      if (this.fireT > 1.4) {
        this.fireT = -1;
        this.loaded = 0;
      }
    }
    const ft = this.fireT;
    // recoil: kicks back, springs home
    this.recoil *= Math.exp(-dt * 7);
    const d = this.dir();
    this.bay.position.set(-d.x * this.recoil, 0, -d.z * this.recoil);

    // capacitor cells: one lights per notch (breathing), they drain on the shot
    const hum = 0.85 + 0.15 * Math.sin(this.t * 9);
    this.cells.forEach((m, i) => {
      const on = firing ? Math.max(0, 1 - ft * 3) : i < this.loaded ? 1 : 0;
      m.emissiveIntensity = on * 2.0 * hum;
    });
    // rails: warm up with the charge, flash white on the shot and cool back through the team colour
    const flick = 0.8 + 0.2 * Math.sin(this.t * 53) * Math.sin(this.t * 37);
    const railFlash = firing ? Math.max(0, 1 - ft / 0.45) : 0;
    this.railMat.emissive.copy(this.team).lerp(new THREE.Color(1, 1, 1), railFlash * 0.8);
    this.railMat.emissiveIntensity = firing ? 0.15 + railFlash * 2.2 : 0.15 + c * 1.1 * flick;
    // coils: glow with the charge; on the shot they fire back-to-front chasing the top
    this.coils.forEach((co, i) => {
      if (firing && !co.fired && ft >= i * 0.03) {
        co.fired = true;
        co.flash = 1;
        const p = this.pulses[i];
        p.visible = true;
        p.userData.t = 0;
      }
      co.flash = Math.max(0, co.flash - dt * 3.2);
      co.wm.emissive.copy(this.team).lerp(new THREE.Color(1, 1, 1), co.flash * 0.7);
      co.wm.emissiveIntensity = 0.1 + (firing ? 0 : c * (0.9 + 0.3 * Math.sin(this.t * 14 - i * 1.3))) + co.flash * 3;
    });
    this.pulses.forEach((p) => {
      if (!p.visible) return;
      p.userData.t += dt;
      const k = p.userData.t / 0.3;
      if (k >= 1) {
        p.visible = false;
        return;
      }
      p.scale.setScalar(1 + k * 0.7);
      p.material.opacity = (1 - k) * (1 - k);
    });
    // charge glow under the top
    const g = firing ? Math.max(0, 1 - ft * 8) : c;
    this.chargeGlow.material.opacity = g * 0.55 * hum;
    this.chargeGlow.scale.setScalar(1.8 + g * 1.4);
    // muzzle flash + shock rings (a few frames, then out)
    const fl = firing ? Math.max(0, 1 - ft / 0.16) : 0;
    this.flashCore.material.opacity = fl;
    this.flashCore.scale.setScalar(1.6 + (1 - fl) * 1.5);
    this.flashTeam.material.opacity = fl * 0.85;
    this.flashTeam.scale.setScalar(3.2 + (1 - fl) * 3.5);
    const sk = firing ? Math.min(1, ft / 0.32) : 1;
    this.shock.material.opacity = firing ? (1 - sk) * (1 - sk) : 0;
    this.shock.scale.setScalar(0.6 + sk * 2.6);
    const sk2 = firing ? Math.min(1, Math.max(0, ft - 0.04) / 0.36) : 1;
    this.shock2.material.opacity = firing ? (1 - sk2) * (1 - sk2) * 0.9 : 0;
    this.shock2.scale.setScalar(0.5 + sk2 * 3.4);
    // lightning: crawls more as it charges, a storm right after the shot
    this.arcT -= dt;
    if (this.arcT <= 0) {
      if (firing && ft < 0.25) {
        this.arcT = 0.03;
        this._zap(3, 1.4);
      } else if (!firing && this.loaded > 0) {
        this.arcT = 0.22 - c * 0.14;
        if (Math.random() < 0.4 + c * 0.6) this._zap(1 + Math.round(c * 1.5), 0.6 + c * 0.5);
      } else this.arcT = 0.1;
    }
    const cam = Launcher.camera;
    if (cam) this._cam.copy(cam.position);
    this.bay.updateMatrixWorld();
    const camL = this.bay.worldToLocal(this._cam.clone());
    for (const A of this.arcs) {
      if (A.life <= 0) continue;
      A.life -= dt;
      if (A.life <= 0) {
        A.m.visible = false;
        continue;
      }
      A.regen -= dt;
      if (A.regen <= 0) {
        A.regen = 0.035;
        this._shapeArc(A);
      }
      this._drawArc(A, camL);
    }
  }

  dispose() {
    this.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    for (const m of this.mats) m.dispose();
    this.laneTex.dispose();
  }
}

// projectile velocity from `from` to `to` in `T` seconds under gravity g (sim gravity is -28)
export function arcVelocity(from, to, T, g = 28) {
  return { x: (to.x - from.x) / T, y: (to.y - from.y + 0.5 * g * T * T) / T, z: (to.z - from.z) / T };
}
