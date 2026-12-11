// A spinning top: one compound rigid body until it bursts, then one body per piece.
// Pure physics — no rendering. Works in the browser and in Node (headless tuning).
import { buildTopPieces } from './parts.js';

export const MAX_SPIN = 72; // rad/s at full launch power
const STABLE_SPIN = 24; // above this the top is fully gyro-stable
const K_STAB = 420; // upright restoring accel (rad/s^2 per unit tilt) at full stability
const K_DAMP = 30; // wobble damping at full stability
const AIR_DRAG = 0.004;
const DASH_SPEED = 19;
const DASH_COST = 0.5;
const DASH_COOLDOWN = 1.1;
const SPIN_KEEP = 0.92; // fraction of clash spin-loss that is refunded (recoil stays fully physical)
const LOCK_REGEN = 0.35;
// burst toughness: scales all burst damage; HIT_CAP: most notches one normal hit can click
// (criticals and specials/ultimates may go to HIT_CAP_BIG), so no single bump ends a fight
const BURST_DMG = 0.55;
const HIT_CAP = 1.0, HIT_CAP_BIG = 1.9;
export const CRIT_TWIST = 3; // an underside hit (between tip and layer) twists the lock this much harder
const TILT_BLEND = 14; // per second: how fast the axis settles onto the wanted lean (full spin)
const LEAN_MAX = 0.26; // rad (~15 deg) the top banks toward the direction you steer
const LEAN_DASH = 0.4; // extra kick of lean on a dash
const ROLL_DRAG = 0.1; // per second: coasting loses very little speed (momentum is kept)
const OVER_DRAG = 1.1; // per second, only on speed above the tip's cruise speed (knock-backs/dashes bleed off)
const THRUST = 0.9; // fraction of tip "steer" used as forward acceleration
const TURN = 1.6; // fraction of tip "steer" available for turning at low speed
const TURN_FALLOFF = 20; // turning authority halves at this speed: fast = hard to turn
const LEAN_TURN = 0.5; // extra bank into a turn at full speed (rad)
const LEAN_TOTAL = 0.62; // never lean past this from steering/turning alone
const LEAN_RATE = 10; // how fast the lean follows the stick // fractional-notch spring-back per second (full clicks stay)

// --- tiny vec helpers (plain objects, Rapier-compatible) ---
export const v3 = (x = 0, y = 0, z = 0) => ({ x, y, z });
export const add = (a, b) => v3(a.x + b.x, a.y + b.y, a.z + b.z);
export const sub = (a, b) => v3(a.x - b.x, a.y - b.y, a.z - b.z);
export const scale = (a, s) => v3(a.x * s, a.y * s, a.z * s);
export const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
export const cross = (a, b) => v3(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
export const len = (a) => Math.hypot(a.x, a.y, a.z);
export const norm = (a) => {
  const l = len(a) || 1;
  return scale(a, 1 / l);
};
export function rotate(q, v) {
  // v' = q v q*
  const { x, y, z, w } = q;
  const ix = w * v.x + y * v.z - z * v.y;
  const iy = w * v.y + z * v.x - x * v.z;
  const iz = w * v.z + x * v.y - y * v.x;
  const iw = -x * v.x - y * v.y - z * v.z;
  return v3(
    ix * w + iw * -x + iy * -z - iz * -y,
    iy * w + iw * -y + iz * -x - ix * -z,
    iz * w + iw * -z + ix * -y - iy * -x,
  );
}
const UP = v3(0, 1, 0);

let nextId = 1;

export class Top {
  constructor(R, world, { bey = 'razorFang', spinDir = 1, name = 'Top', isBot = false }) {
    this.R = R;
    this.world = world;
    this.id = nextId++;
    this.name = name;
    this.isBot = isBot;
    this.spinDir = spinDir; // +1 right (clockwise from above), -1 left
    this.bey = bey;
    const { pieces, meta } = buildTopPieces(bey, spinDir);
    this.pieces = pieces;
    this.meta = meta;
    this.state = 'idle'; // idle | spinning | burst | out | spunout
    this.body = null;
    this.colliderHandles = new Set();
    this.pieceBodies = new Map(); // after burst: piece id -> body
    this.lock = 0; // notch progress; burst at >= meta.layer.notches
    this.lastHitAt = -99;
    this.dashCooldown = 0;
    this.spinBefore = 0;
    this.episode = null;
    this.lean = v3(0, 0, 0); // smoothed horizontal lean vector (direction * angle)
    this.ledger = { drain: 0, dash: 0, clash: 0, wall: 0, other: 0 };
    this.hitImpulse = 0; // accumulated this step
    this.hitBy = null;
    this.hitTwist = 0; // impulse-weighted twist factor this step (see Sim._twistOf)
    this.hitCrit = false; // an underside hit (between tip and layer) landed this step
    this.colliderRole = new Map(); // collider handle -> 'layer' | 'disk' | 'tip'
    this.lastCritAt = -9;
    this.time = 0;
  }

  get notches() {
    return this.meta.layer.notches;
  }

  // ---------- creation ----------
  _colliderDesc(piece, shape) {
    const R = this.R;
    let d;
    if (shape.type === 'ball') d = R.ColliderDesc.ball(shape.radius);
    else if (shape.type === 'cylinder') d = R.ColliderDesc.cylinder(shape.halfHeight, shape.radius);
    else d = R.ColliderDesc.convexHull(new Float32Array(shape.points));
    if (!d) throw new Error(`hull failed for ${piece.id}`);
    if (shape.center) d.setTranslation(...shape.center);
    d.setDensity(piece.density).setFriction(piece.friction).setRestitution(piece.role === 'layer' ? 0.35 : 0.1);
    if (piece.frictionRule === 'multiply') d.setFrictionCombineRule(R.CoefficientCombineRule.Multiply);
    return d;
  }

  spawn(pos, rotY = 0) {
    const R = this.R;
    const half = rotY / 2;
    const desc = R.RigidBodyDesc.dynamic()
      .setTranslation(pos.x, pos.y, pos.z)
      .setRotation({ x: 0, y: Math.sin(half), z: 0, w: Math.cos(half) })
      .setCcdEnabled(true)
      .setLinearDamping(0.08)
      .setAngularDamping(0);
    this.body = this.world.createRigidBody(desc);
    for (const piece of this.pieces) {
      for (const shape of piece.shapes) {
        const d = this._colliderDesc(piece, shape);
        if (piece.role === 'layer' || piece.role === 'disk') {
          d.setActiveEvents(R.ActiveEvents.CONTACT_FORCE_EVENTS).setContactForceEventThreshold(1);
        }
        if (this.collisionGroups) d.setCollisionGroups(this.collisionGroups);
        const c = this.world.createCollider(d, this.body);
        this.colliderHandles.add(c.handle);
        this.colliderRole.set(c.handle, piece.role);
        if (shape.contact) (this.pointHandles || (this.pointHandles = new Set())).add(c.handle);
      }
    }
    this.state = 'idle';
  }

  launch(vel, power) {
    const spin = MAX_SPIN * Math.max(0.3, Math.min(1, power));
    this.body.setLinvel(vel, true);
    this.body.setAngvel(v3(0, -this.spinDir * spin, 0), true);
    this.state = 'spinning';
    this.launchPower = power;
  }

  // ---------- per-step physics ----------
  pose() {
    return { q: this.body.rotation(), t: this.body.translation() };
  }
  up() {
    return rotate(this.body.rotation(), UP);
  }
  // spin magnitude in the top's intended direction (>0 while spinning correctly)
  spin() {
    if (!this.body) return 0;
    return dot(this.body.angvel(), this.up()) * -this.spinDir;
  }
  spinFrac() {
    return Math.max(0, this.spin() / MAX_SPIN);
  }

  grounded() {
    const t = this.body.translation();
    const ray = new this.R.Ray(v3(t.x, t.y + 0.4, t.z), v3(0, -1, 0));
    const hit = this.world.castRay(ray, 0.75, true, undefined, undefined, undefined, this.body);
    return !!hit;
  }

  preStep(dt, input) {
    this.time += dt;
    this.hitImpulse = 0;
    this.hitBy = null;
    this.hitTwist = 0;
    this.hitCrit = false;
    if (this.state !== 'spinning') return;
    const T = this.meta.tip;
    const body = this.body;
    const up = this.up();
    const w = body.angvel();
    let spinMag = Math.min(dot(w, up) * -this.spinDir, MAX_SPIN); // rolling up steep slopes can't overspin it
    const spinIn = spinMag;

    // stamina drain
    const steering = input && (input.x || input.z);
    spinMag -= (T.drain + (steering ? 0.04 : 0)) * dt + AIR_DRAG * spinMag * spinMag * dt * 0.02;
    if (spinMag < 0) spinMag = 0;
    this.ledger.drain += spinIn - spinMag;

    // gyro stand-in: restoring torque that fades as spin dies -> wobble then fall
    const s = smooth(spinMag / STABLE_SPIN);
    const spinComp = dot(w, up);
    let perp = sub(w, scale(up, spinComp));

    // steering lean: the top banks toward where it's being pushed (like a real top on its tip).
    // The stabilizer restores toward this leaned axis instead of straight up.
    // split the stick into "along my motion" and "turning" parts (momentum model)
    const v0 = body.linvel();
    const speed0 = Math.hypot(v0.x, v0.z);
    const cruise = T.steer / T.grip; // the speed a held W settles at
    let along = 0, turnDir = null, turnAmt = 0, turnAcc = 0;
    if (steering) {
      const d = norm(v3(input.x, 0, input.z));
      if (speed0 > 2) {
        const u = v3(v0.x / speed0, 0, v0.z / speed0);
        along = dot(d, u);
        const perp = sub(d, scale(u, along));
        turnAmt = len(perp);
        if (turnAmt > 1e-3) {
          turnDir = scale(perp, 1 / turnAmt);
          turnAcc = T.steer * TURN * (0.35 + 0.65 * s) * turnAmt / (1 + speed0 / TURN_FALLOFF);
        }
      }
    }
    let leanWant = v3(0, 0, 0);
    if (steering) leanWant = scale(norm(v3(input.x, 0, input.z)), LEAN_MAX * (0.4 + 0.6 * s));
    if (turnDir) {
      // bank into the turn like a bike: harder the faster you're going and the harder you turn
      const bank = LEAN_TURN * Math.min(1, speed0 / cruise) * Math.min(1, Math.atan(turnAcc * speed0 / 280) * 1.6) * (0.4 + 0.6 * s);
      leanWant = add(leanWant, scale(turnDir, bank));
      const l = len(leanWant);
      if (l > LEAN_TOTAL) leanWant = scale(leanWant, LEAN_TOTAL / l);
    }
    this.lean = add(this.lean, scale(sub(leanWant, this.lean), 1 - Math.exp(-LEAN_RATE * dt)));
    const leanUp = norm(add(UP, this.lean)); // tan(angle) ~ angle for small leans
    const tiltAxis = cross(up, leanUp); // |.| = sin(tilt away from the wanted axis)
    // Orientation servo: rotate the axis a fraction of the way toward leanUp every step.
    // (Torque or tilt-rate control comes out sideways because the integrator's gyroscopic
    // term precesses it.) Strength fades with spin, so a dying top still wobbles and falls.
    const sinErr = len(tiltAxis);
    if (sinErr > 1e-5) {
      const err = Math.asin(Math.min(1, sinErr));
      const step = err * Math.min(1, TILT_BLEND * s * dt);
      const ax = scale(tiltAxis, 1 / sinErr);
      const h = step / 2, sh = Math.sin(h);
      const dq = { x: ax.x * sh, y: ax.y * sh, z: ax.z * sh, w: Math.cos(h) };
      body.setRotation(qmul(dq, body.rotation()), true);
    }
    // hits still knock the axis around (perp angular velocity); it settles at full spin
    perp = scale(perp, Math.max(0, 1 - K_DAMP * 0.5 * s * s * dt));
    body.setAngvel(add(perp, scale(up, -this.spinDir * spinMag)), true);

    // movement
    if (this.dashCooldown > 0) this.dashCooldown -= dt;
    if (this.grounded()) {
      const v = body.linvel();
      // momentum: coasting barely slows you; only speed above the cruise speed bleeds off quickly
      const sp = Math.hypot(v.x, v.z);
      let k = Math.max(0, 1 - ROLL_DRAG * dt);
      if (sp > cruise) k *= (cruise + (sp - cruise) * Math.max(0, 1 - OVER_DRAG * dt)) / sp;
      let nv = v3(v.x * k, v.y, v.z * k);
      // tilted spinning tips "run" sideways (stronger on grippy tips). Only unintended tilt
      // (from hits/wobble) runs; the deliberate steering lean doesn't fight your input.
      const lean = v3(up.x - leanUp.x, 0, up.z - leanUp.z);
      const run = scale(cross(UP, lean), this.spinDir * T.drive * (spinMag / MAX_SPIN) * 60 * dt);
      nv = add(nv, run);
      if (steering) {
        const d = norm(v3(input.x, 0, input.z));
        const A = T.steer * THRUST * (0.35 + 0.65 * s);
        const spn = Math.hypot(nv.x, nv.z);
        if (spn <= 2 || !turnDir && along === 0) {
          nv = add(nv, scale(d, A * dt)); // from (nearly) standstill: push straight where you point
        } else {
          const u = v3(nv.x / spn, 0, nv.z / spn);
          // along the motion: accelerate up to cruise, or brake when pulling back
          let dv = 0;
          if (along > 0) dv = spn < cruise ? A * along * dt : 0;
          else dv = A * 1.2 * along * dt; // braking (along < 0)
          let ns = Math.max(0, spn + dv);
          // turning: rotate the velocity (keeps the speed) by a rate that falls off with speed
          let ux = u.x, uz = u.z;
          if (turnDir && ns > 0.5) {
            const ang = (turnAcc / Math.max(ns, 3)) * dt;
            const sgn = Math.sign(u.x * turnDir.z - u.z * turnDir.x) || 1; // which way to rotate
            const c = Math.cos(ang), sn = Math.sin(ang) * sgn;
            [ux, uz] = [ux * c - uz * sn, ux * sn + uz * c];
          }
          nv = v3(ux * ns, nv.y, uz * ns);
        }
      }
      if (input && input.dash && this.dashCooldown <= 0 && spinMag > 8) {
        // dash direction: explicit (e.g. at the locked-on target), else the stick, else momentum
        const d = input.dashDir ? norm(v3(input.dashDir.x, 0, input.dashDir.z)) : steering ? norm(v3(input.x, 0, input.z)) : norm(v3(v.x, 0, v.z));
        nv = add(nv, scale(d, DASH_SPEED));
        spinMag -= DASH_COST;
        this.ledger.dash += DASH_COST;
        this.dashCooldown = DASH_COOLDOWN;
        this.dashed = true;
        this.lean = add(this.lean, scale(d, LEAN_DASH)); // dash throws it into a hard bank
        body.setAngvel(add(perp, scale(up, -this.spinDir * spinMag)), true);
      }
      body.setLinvel(nv, true);
    }
    this.spinBefore = spinMag;
    const lv = body.linvel();
    this.vPre = { x: lv.x, y: lv.y, z: lv.z }; // velocity going into this step's collisions
  }

  // jolt the axis away from a hit (the stabilizer then pulls it back: a visible wobble)
  kickLean(dir, amount) {
    if (this.state !== 'spinning') return;
    this.lean = add(this.lean, scale(norm(v3(dir.x, 0, dir.z)), amount));
  }

  // twist: how hard this contact twists the lock open (1 = neutral). crit: it came from underneath.
  addHit(impulse, other, twist = 1, crit = false) {
    this.hitImpulse += impulse;
    this.hitTwist += impulse * twist;
    if (crit) this.hitCrit = true;
    if (other && (!this.hitBy || impulse > 0)) this.hitBy = other;
  }

  // returns an event string if this top's round state changed
  postStep(dt) {
    if (this.state !== 'spinning') return null;
    const t = this.body.translation();
    if (t.y < -4) {
      // walled map: anything that escapes is dropped back in, no ring-outs
      this.body.setTranslation({ x: 0, y: 3, z: 0 }, true);
      this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    }
    let spin = this.spin();

    const shield = this.time < (this.spinShieldUntil ?? -1); // e.g. just landed a comet: crashes cost no spin
    if ((this.hitImpulse > 0 || shield) && spin < this.spinBefore) {
      const refund = (this.spinBefore - spin) * (shield ? 1 : this.hitBy ? SPIN_KEEP : 0.97);
      this.body.setAngvel(add(this.body.angvel(), scale(this.up(), -this.spinDir * refund)), true);
      spin += refund;
    }

    // group consecutive contact substeps into one impact "episode", score it once at the end
    const ep = this.episode;
    {
      const loss = this.spinBefore - spin;
      const cat = this.hitBy ? 'clash' : this.wallTouch ? 'wall' : 'other';
      this.ledger[cat] += loss;
      this.wallTouch = false;
    }
    if (this.hitImpulse > 0) {
      const e = ep || (this.episode = { dv: 0, tw: 0, crit: false, spinLoss: 0, by: null, age: 0, gap: 0 });
      e.tw += this.hitTwist / this.body.mass();
      if (this.hitCrit) e.crit = true;
      e.dv += this.hitImpulse / this.body.mass();
      e.spinLoss += this.hitBy ? Math.max(0, this.spinBefore - spin) : 0;
      if (this.hitBy) e.by = this.hitBy;
      e.gap = 0;
      e.age += dt;
      if (e.age > 0.15) this._scoreEpisode(spin);
    } else if (ep) {
      ep.gap += dt;
      ep.age += dt;
      if (ep.gap > 0.025) this._scoreEpisode(spin);
    } else if (this.time - this.lastHitAt > 1.0) {
      // partial clicks spring back; full clicks stay
      const base = Math.floor(this.lock);
      const regen = LOCK_REGEN * (this.meta.layer.kind === 'Stamina' ? 1.8 : 1); // stamina tops re-seat their lock faster
      this.lock = Math.max(base, this.lock - regen * dt);
    }
    if (this.lock >= this.notches) {
      // the sim decides HOW it bursts (pierce / double / counter / wall / blowout) and calls burst()
      return 'burst';
    }

    const up = this.up();
    if (spin < 0.8 || (spin < 4 && up.y < 0.6)) {
      this.state = 'spunout';
      return 'spinout';
    }
    return null;
  }

  _scoreEpisode(spin) {
    const e = this.episode;
    this.episode = null;
    const smash = e.by ? e.by.meta.layer.smash : 0.7;
    const weak = 1.6 - Math.min(1, spin / MAX_SPIN); // slower tops lock looser
    // sub-linear in impact: one monster hit ~1 notch on a fresh top, ~2 on a tired one
    let dmg = (0.055 * Math.pow(Math.max(0, e.dv - 3), 0.85) + 0.01 * e.spinLoss) * smash * weak;
    // TWIST LOCK: hits against this top's spin twist the lock open harder, hits riding with it barely
    // move it (impulse-weighted over the impact). CRITICAL: a hit that got underneath the layer.
    const twist = e.dv > 1e-6 ? e.tw / e.dv : 1;
    dmg *= twist;
    if (e.crit && e.by) {
      dmg *= CRIT_TWIST;
      this.lastCritAt = this.time;
    }
    // flying in from the rim launcher: landing and smashing props on the way is the entrance, not damage
    // (hits from another TOP still count)
    if (!e.by && this.time < (this.launchGraceUntil ?? -1)) dmg = 0;
    dmg *= BURST_DMG;
    const big = e.crit || (e.by && e.by.move) || this.time < (this.ultCapUntil ?? -1) || this.time - (this.moveHitAt ?? -9) < 0.3;
    dmg = Math.min(dmg, big ? HIT_CAP_BIG : HIT_CAP);
    // braced (just landed a comet): the crash itself is huge, so cap what the striker takes from it
    if (this.time < (this.braceUntil ?? -1)) dmg = Math.min(dmg, this.braceCap ?? 0.3);
    // a per-hit cap set by the attack itself (e.g. one Sword Dance slash)
    if (this.time < (this.hitCapUntil ?? -1)) dmg = Math.min(dmg, this.hitCap);
    if (globalThis.OVERSPIN_DEBUG && dmg > 0.05) console.log(`  [${this.name}] dv=${e.dv.toFixed(1)} spinLoss=${e.spinLoss.toFixed(1)} spin=${spin.toFixed(0)} dmg=${dmg.toFixed(2)} lock=${(this.lock + dmg).toFixed(2)} by=${e.by ? 'top' : 'wall'}`);
    if (dmg > 0.002) {
      this.lock += dmg;
      // an ultimate can't burst a fresh (less than one notch clicked) top on its own
      // (on a fresh top it adds at most 60% of the burst gauge)
      if (this.time < (this.ultCapUntil ?? -1) && (this.ultCapLock ?? 0) < 1) this.lock = Math.min(this.lock, (this.ultCapLock ?? 0) + this.notches * 0.6);
      this.lastHitAt = this.time;
      this.lastDmg = dmg;
    }
  }

  // Awakened Blade: an extra collider that stretches the sword point outward by `reach` at the tip
  // (0 removes it). Massless, so the spin and balance don't change; it counts as the point.
  setBladeExt(reach) {
    const R = this.R;
    if (this.bladeExt != null) {
      const c = this.world.getCollider(this.bladeExt);
      if (c) this.world.removeCollider(c, true);
      this.colliderHandles.delete(this.bladeExt);
      this.colliderRole.delete(this.bladeExt);
      this.pointHandles?.delete(this.bladeExt);
      this.bladeExt = null;
    }
    if (!reach || !this.body || this.state !== 'spinning') return;
    for (const piece of this.pieces) {
      for (const shape of piece.shapes) {
        if (!shape.contact) continue;
        const P = shape.points;
        let r0 = Infinity, r1 = 0;
        for (let i = 0; i < P.length; i += 3) {
          const r = Math.hypot(P[i], P[i + 2]);
          r0 = Math.min(r0, r);
          r1 = Math.max(r1, r);
        }
        const out = new Float32Array(P.length);
        for (let i = 0; i < P.length; i += 3) {
          const r = Math.hypot(P[i], P[i + 2]) || 1;
          const f = (r + (reach * (r - r0)) / Math.max(1e-3, r1 - r0)) / r; // inner end stays, tip moves out by reach
          out[i] = P[i] * f;
          out[i + 1] = P[i + 1];
          out[i + 2] = P[i + 2] * f;
        }
        const d = R.ColliderDesc.convexHull(out);
        if (!d) return;
        d.setDensity(0).setFriction(piece.friction).setRestitution(0.35);
        d.setActiveEvents(R.ActiveEvents.CONTACT_FORCE_EVENTS).setContactForceEventThreshold(1);
        const first = this.world.getCollider(this.colliderHandles.values().next().value);
        if (first) d.setCollisionGroups(first.collisionGroups());
        const c = this.world.createCollider(d, this.body);
        this.bladeExt = c.handle;
        this.colliderHandles.add(c.handle);
        this.colliderRole.set(c.handle, 'layer');
        (this.pointHandles || (this.pointHandles = new Set())).add(c.handle);
        return;
      }
    }
  }

  // ---------- BURST: split compound body into free pieces ----------
  // style: { style, dir: unit xz vector the pieces are thrown along, push: extra speed, lift }
  burst({ style = 'blowout', dir = null, push = 0, lift = 0 } = {}) {
    const R = this.R;
    this.burstStyle = style;
    const body = this.body;
    const q = body.rotation();
    const t = body.translation();
    const v = body.linvel();
    const w = body.angvel();
    const com = body.worldCom();
    const up = this.up();
    if (this.bladeExt != null) this.setBladeExt(0);
    this.burstAt = { x: com.x, y: com.y, z: com.z };
    this.world.removeRigidBody(body);
    this.body = null;
    this.colliderHandles.clear();
    this.state = 'burst';

    for (const piece of this.pieces) {
      const pb = this.world.createRigidBody(
        R.RigidBodyDesc.dynamic()
          .setTranslation(t.x, t.y, t.z)
          .setRotation(q)
          .setCcdEnabled(true)
          .setLinearDamping(0.15)
          .setAngularDamping(0.3),
      );
      let cx = 0,
        cy = 0,
        cz = 0,
        n = 0;
      for (const shape of piece.shapes) {
        this.world.createCollider(this._colliderDesc(piece, shape), pb);
        const pts = shape.points || [...(shape.center || [0, 0, 0])];
        for (let i = 0; i < pts.length; i += 3) {
          cx += pts[i];
          cy += pts[i + 1];
          cz += pts[i + 2];
          n++;
        }
      }
      const localC = v3(cx / n, cy / n, cz / n);
      const worldC = add(t, rotate(q, localC));
      const r = sub(worldC, com);
      // inherit rigid motion (incl. spin tangential velocity) + explosive kick
      let pv = add(v, cross(w, r));
      const out = norm(v3(r.x, 0, r.z));
      const kick = piece.role === 'layer' ? 9 : piece.role === 'disk' ? 3 : 5;
      pv = add(pv, scale(out, kick));
      pv = add(pv, scale(up, 4 + Math.random() * 5));
      // the layer springs up off the disc first, like a real burst (the disc stays low)
      if (piece.id === 'core') pv = add(pv, scale(up, 7));
      else if (piece.role === 'layer') pv = add(pv, scale(up, 3));
      // style-directed throw: each piece gets a share of the push along `dir`, with scatter
      if (dir && push) {
        const k = push * (0.6 + Math.random() * 0.8);
        const side = rnd(0.45);
        pv = add(pv, v3((dir.x - dir.z * side) * k, lift * (0.6 + Math.random() * 0.8), (dir.z + dir.x * side) * k));
      }
      pb.setLinvel(pv, true);
      pb.setAngvel(add(scale(w, 0.5), v3(rnd(25), rnd(25), rnd(25))), true);
      this.pieceBodies.set(piece.id, pb);
    }
  }

  remove() {
    if (this.body) this.world.removeRigidBody(this.body);
    for (const pb of this.pieceBodies.values()) this.world.removeRigidBody(pb);
    this.body = null;
    this.pieceBodies.clear();
    this.colliderHandles.clear();
  }
}

function qmul(a, b) {
  return {
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
  };
}

function smooth(x) {
  x = Math.max(0, Math.min(1, x));
  return x * x * (3 - 2 * x);
}
function rnd(a) {
  return (Math.random() * 2 - 1) * a;
}
