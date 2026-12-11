// Fixed-step simulation: world, map, tops, collisions, smash amplifier, round scoring.
// No rendering here, so the same code runs in the browser and headless in Node.
import { Top, v3, sub, norm, scale, len, add, cross } from './top.js';
import { Terrain, GROUND_HALF, GROUP_TOP, BOWL_R, bowlHeight } from './terrain.js';
import { BEYS, stackOf } from './beydata.js';
import { STRIPS, KICKERS, TOWERS, POSTS, ARCS } from './stadium.js';
import { tryMove, updateMoves, moveHitMods, gainMeter, endMove, stillFor, steerableMove, awakenedCap } from './moves.js';

export const STEP = 1 / 180; // 180 Hz: stable for the spin model, 25% less physics work than 240
export const MAP_HALF = 100; // 200x200 walled arena-free map
const WALL_H = 4; // perimeter wall half-height (8 tall)
const LAUNCH_K = 0.85;
// clash lock minigame: a fast head-on clash involving the player can lock both tops together
const LOCK_MIN_CLOSING = 24; // both charging in, combined speed above this
const LOCK_MIN_EACH = 7; // ...and each one actually driving into the other
const LOCK_CHANCE = 0.45;
const LOCK_COOLDOWN = 8; // seconds between locks
const LOCK_TIME = 24; // safety cap only; the timing minigame ends the lock itself
const LOCK_DMG = 1; // the loser's burst ring clicks one full notch
export { LOCK_TIME };
const POP_MIN = 12; // launch speed above which a clash can throw a top into the air // how hard incoming speed converts into launching the victim (the "over the top" dial)
const PAIR_COOLDOWN = 0.09;
// destruction thresholds (u/s)
const HARD_LANDING_VY = 11;
const CRIT_DEPTH = 0.12; // the attacker's layer top must be at least this far below the target's underside (a real scoop)
const CRIT_MIN_IMPULSE = 0.5; // landing harder than this jars the top (ground itself doesn't break)
export { GROUND_HALF, BOWL_R };

export const POINTS = { burst: 2, spinout: 1 };

export class Sim {
  constructor(R) {
    this.R = R;
    this.world = new R.World(v3(0, -28, 0)); // heavy gravity = snappy, arcade feel
    this.world.timestep = STEP;
    this.world.numSolverIterations = 4;
    this.clashLock = null; // active clash-lock minigame
    this.lockAt = -99;
    this.queue = new R.EventQueue(true);
    this.tops = [];
    this.events = []; // consumed by the renderer: {type, ...}
    this.pairCooldown = new Map();
    this.grindAt = new Map(); // pair -> last grind event time
    this.scrapeAt = new Map(); // top -> last wall-scrape event time
    this.time = 0;
    this.staticHandles = new Set();
    this._buildMap();
  }

  _fixed(desc, collider) {
    const b = this.world.createRigidBody(desc);
    const c = this.world.createCollider(collider, b);
    this.staticHandles.add(c.handle);
    return c;
  }

  _buildMap() {
    const R = this.R;
    this.mapObjects = []; // non-destructible pieces for the renderer (ramps, outer fence)
    this.terrain = new Terrain(R, this.world);
    const T = this.terrain;

    // circular brick wall on the stadium rim: smash through it and you're outside the bowl
    this.ring = T.addBrickRing(BOWL_R + 1.5, 2, 8, { kind: 'wall', strength: 22, bw: 2.6, bh: 2 });
    this.rampHandles = new Set();

    // indestructible fence at the very edge of the world
    const F = GROUND_HALF - 1, FY = bowlHeight(F, 0) + 3;
    for (const [hx, hz, x, z] of [
      [F, 0.5, 0, F],
      [F, 0.5, 0, -F],
      [0.5, F, F, 0],
      [0.5, F, -F, 0],
    ]) {
      this._fixed(R.RigidBodyDesc.fixed().setTranslation(x, FY, z), R.ColliderDesc.cuboid(hx, 3, hz).setFriction(0.1).setRestitution(0.8));
      this.mapObjects.push({ kind: 'fence', half: [hx, 3, hz], pos: [x, FY, z], rot: [0, 0, 0, 1] });
    }

    // ---- the stadium pieces (layout in stadium.js)
    const yawTilt = (yaw, tilt) => {
      const cy = Math.cos(yaw / 2), sy = Math.sin(yaw / 2), cx = Math.cos(tilt / 2), sx = Math.sin(tilt / 2);
      return { x: cy * sx, y: sy * cx, z: -sy * sx, w: cy * cx };
    };
    // jump kickers: tilted plates aimed at the middle that throw you into the fight
    for (const k of KICKERS) {
      const y = bowlHeight(k.x, k.z) + 0.1, rot = yawTilt(k.yaw, k.tilt);
      const rc = this._fixed(R.RigidBodyDesc.fixed().setTranslation(k.x, y, k.z).setRotation(rot), R.ColliderDesc.cuboid(...k.half).setFriction(0.2).setRestitution(0.3));
      this.rampHandles.add(rc.handle);
      this.mapObjects.push({ kind: 'ramp', half: k.half, pos: [k.x, y, k.z], rot: [rot.x, rot.y, rot.z, rot.w] });
    }
    // crumbling brick towers
    for (const tw of TOWERS) T.addBrickWall(tw.x, tw.z, tw.hx, tw.hy, tw.hz, { kind: 'pillar', strength: 14, bw: 1.6, bh: 1.4 });
    for (const po of POSTS) T.addBrickWall(po.x, po.z, po.hx, po.hy, po.hz, { kind: 'pillar', strength: 12, bw: 1.1, bh: 1.1 });
    for (const ar of ARCS) T.addBrickArc(ar.r, ar.a, ar.span, ar.thick, ar.h, { kind: 'prop', strength: 14 });
  }

  // ---------------------------------------------------------------- the grind strip
  // A flat ring on the floor. Running along it (fast enough, mostly along it) you grind: sparks fly and
  // you pick up speed toward ~1.4x cruise while it costs a little spin. Steer off it and you leave with
  // the speed you built: a rail-rush into whoever you're aiming at.
  _stadiumForces(inputs) {
    for (const t of this.tops) {
      if (t.state !== 'spinning' || !t.body || (this.clashLock && (t === this.clashLock.a || t === this.clashLock.b))) continue;
      const p = t.body.translation(), v = t.body.linvel();
      const r = Math.hypot(p.x, p.z);
      // which strip (if any) is under it: the one it's already riding keeps a little extra hold
      let si = -1;
      for (let i = 0; i < STRIPS.length; i++) if (Math.abs(r - STRIPS[i].r) <= STRIPS[i].catch + (t.railing === i ? 0.6 : 0)) si = i;
      const on = si >= 0 && t.railing === si;
      if (si < 0 || p.y - this.terrain.heightAt(p.x, p.z) > 0.5 || this.time < (t.stripOffUntil ?? -1)) {
        t.railing = null;
        continue;
      }
      const STRIP = STRIPS[si];
      const a = Math.atan2(p.z, p.x);
      const tx = -Math.sin(a), tz = Math.cos(a), rx = Math.cos(a), rz = Math.sin(a);
      const vt = v.x * tx + v.z * tz, vr = v.x * rx + v.z * rz, sp = Math.hypot(v.x, v.z);
      let ride = Math.abs(vt) >= (on ? 7 : 10) && Math.abs(vt) >= (on ? 0.55 : 0.7) * sp;
      // steering clearly off the strip lets go
      const inp = inputs.get(t);
      if (ride && on && inp && (inp.x || inp.z)) {
        const il = Math.hypot(inp.x, inp.z);
        if (Math.abs((inp.x * rx + inp.z * rz) / il) > 0.75) {
          ride = false;
          t.stripOffUntil = this.time + 0.7; // you peeled off: don't grab you straight back
        }
      }
      if (!ride) {
        t.railing = null;
        continue;
      }
      const cruise = t.meta.tip.steer / t.meta.tip.grip;
      const top = Math.max(55, cruise * 2.2); // strips are FAST
      const nvt = Math.sign(vt) * Math.max(Math.abs(vt), Math.min(sp + 45 * STEP, top));
      const nvr = vr * 0.3 + Math.max(-4, Math.min(4, (STRIP.r - r) * 3)); // gently held on the strip
      t.body.setLinvel({ x: tx * nvt + rx * nvr, y: v.y, z: tz * nvt + rz * nvr }, true);
      // grinding costs a little spin
      t.body.setAngvel(add(t.body.angvel(), scale(t.up(), t.spinDir * 0.4 * STEP)), true);
      t.railing = si;
      gainMeter(t, 0.035 * STEP); // grinding builds the meter
      if (this.time - (t.railFx ?? -9) > 0.06) {
        t.railFx = this.time;
        this.events.push({ type: 'rail', top: t, pos: v3(p.x, p.y + 0.1, p.z), dir: v3(tx * Math.sign(vt), 0, tz * Math.sign(vt)), speed: Math.abs(nvt), start: !on });
      }
    }
  }

  // ---------------------------------------------------------------- bot navigation queries
  // distance along (dx,dz) from p to the first wall/brick/pillar at tip height (ground, ramps, tops ignored)
  rayBlock(p, dx, dz, maxDist) {
    if (!this._ray) this._ray = new this.R.Ray({ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 });
    const ray = this._ray;
    ray.origin.x = p.x; ray.origin.y = p.y + 0.35; ray.origin.z = p.z;
    ray.dir.x = dx; ray.dir.y = 0; ray.dir.z = dz;
    const hit = this.world.castRay(ray, maxDist, true, undefined, undefined, undefined, undefined,
      (c) => !this.isGround(c.handle) && !this.rampHandles.has(c.handle) && this.isSolid(c.handle));
    return hit ? hit.timeOfImpact : Infinity;
  }
  // angles of rim-wall columns knocked open at ground level (cached per step)
  ringGaps() {
    if (this._gapsAt === this.time) return this._gaps;
    const g = this.ring, out = [];
    for (const [k, col] of g.columns) {
      if (col.some((b) => b.row === 0 && !b.alive)) out.push((Number(k) / g.n) * Math.PI * 2);
    }
    this._gapsAt = this.time;
    return (this._gaps = out);
  }

  isGround(handle) {
    return this.terrain.isGround(handle);
  }
  isSolid(handle) {
    return this.staticHandles.has(handle) || this.terrain.brickByHandle.has(handle);
  }

  addTop(opts) {
    const top = new Top(this.R, this.world, opts);
    top.collisionGroups = GROUP_TOP;
    top.sim = this; // bots read the map through this (ray checks, ring gaps)
    this.tops.push(top);
    return top;
  }

  clearTops() {
    this.clashLock = null;
    this.stillAir = null; // a round can end mid-move: nothing carries into the next one
    this.quakes = [];
    for (const t of this.tops) t.remove();
    this.tops = [];
  }

  topForCollider(h) {
    for (const t of this.tops) if (t.colliderHandles.has(h)) return t;
    return null;
  }

  // inputs: Map(top -> {x,z,dash})
  step(inputs) {
    this.time += STEP;
    const L = this.clashLock;
    for (const t of this.tops) {
      let inp = L && (t === L.a || t === L.b) ? null : inputs.get(t);
      if (inp && this.time < (t.stunUntil ?? -1)) inp = null; // knocked off its feet by a quake: no controls
      if (inp && stillFor(this, t)) inp = { x: inp.x * 0.3, z: inp.z * 0.3 }; // Still Air: crawling, no dash or moves
      if (inp?.move) tryMove(this, t, inp.move, inp);
      if (t.move && !steerableMove(t.move)) inp = null; // a running move drives the top (veil / still air: you keep control)
      if (t.state === 'spinning') gainMeter(t, 0.006 * STEP); // slow trickle
      // riding a grind strip: the strip carries the top; the stick doesn't steer or bank it (that lean
      // fought the strip and ground the spin away). Dash still works: it fires you off the strip.
      if (inp && t.railing != null) inp = { x: 0, z: 0, dash: inp.dash, dashDir: inp.dashDir };
      t.preStep(STEP, inp);
      // air steering during a rim-launch flight: the stick nudges the arc, so you set your line before landing
      if (inp && (inp.x || inp.z) && t.body && t.state === 'spinning' && this.time - (t.launchedAt ?? -9) < 1.6 && !t.grounded()) {
        const l = Math.hypot(inp.x, inp.z), v = t.body.linvel();
        t.body.setLinvel({ x: v.x + (inp.x / l) * 22 * STEP, y: v.y, z: v.z + (inp.z / l) * 22 * STEP }, true);
      }
      if (t.dashed) {
        t.dashed = false;
        if (t.railing != null) {
          // dash off the strip: a rail rush carrying all the speed built up
          t.railing = null;
          t.stripOffUntil = this.time + 0.7;
        }
        this.events.push({ type: 'dash', top: t });
      }
    }

    this._stadiumForces(inputs);
    updateMoves(this, inputs, STEP);
    if (L) this._holdLock(L);
    // pinned rims grind against each other every step; without this the contact friction
    // strips ~all spin during a lock (normal clashes refund it in postStep, locks skip that)
    const held = L ? [L.a, L.b].filter((t) => t.body).map((t) => [t, t.spin()]) : null;
    this.world.step(this.queue);
    if (held && this.clashLock) {
      for (const [t, s] of held) {
        const lost = s - t.spin();
        if (lost > 0) t.body.setAngvel(add(t.body.angvel(), scale(t.up(), -t.spinDir * lost)), true);
      }
    }
    if (this.clashLock) this._holdLock(this.clashLock);

    this.queue.drainContactForceEvents((e) => {
      const h1 = e.collider1();
      const h2 = e.collider2();
      const a = this.topForCollider(h1);
      const b = this.topForCollider(h2);
      const impulse = e.totalForceMagnitude() * STEP;
      if (a && b && a !== b) this._topHit(a, b, impulse, h1, h2, e);
      else if (a && this.isSolid(h2)) this._wallHit(a, impulse, h2, e);
      else if (b && this.isSolid(h1)) this._wallHit(b, impulse, h1, e);
      // (heightfield ground contacts: only used for landing detection below)
    });

    // hard landings dent the ground
    for (const t of this.tops) {
      if (t.state !== 'spinning' || !t.body) continue;
      const v = t.body.linvel();
      const grounded = t.grounded();
      if (!grounded) {
        t._air = true;
        t._vyMin = Math.min(t._vyMin ?? 0, v.y);
      } else if (t._air) {
        // first touchdown after a rim launch: the tip grabs the floor so the top is controllable at once
        // (it arrives at ~2x cruise speed; above cruise, turning is weak and speed bleeds off slowly)
        if (t.launchSettle) {
          const cruise = t.meta.tip.steer / t.meta.tip.grip;
          const sp = Math.hypot(v.x, v.z), cap = cruise * t.launchSettle;
          if (sp > cap) t.body.setLinvel({ x: (v.x * cap) / sp, y: Math.min(0, v.y), z: (v.z * cap) / sp }, true);
          // land upright: a tilted spinning tip "runs" sideways on its own and fights the stick
          const spin = Math.max(0, t.spin());
          t.body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
          t.body.setAngvel({ x: 0, y: -t.spinDir * spin, z: 0 }, true);
          t.lean = { x: 0, y: 0, z: 0 };
          t.launchSettle = 0;
        }
        const vy = -(t._vyMin ?? 0);
        if (vy > HARD_LANDING_VY && this.time - (t._landAt ?? -9) > 0.7) {
          t._landAt = this.time;
          const p = t.body.translation();
          const k = Math.min(1, (vy - HARD_LANDING_VY) / 25);
          this.events.push({ type: 'land', top: t, pos: { x: p.x, y: p.y, z: p.z }, k });
          t.addHit(vy * t.body.mass() * 0.15, null);
        }
        t._air = false;
        t._vyMin = 0;
      }
    }
    this.terrain.update(this.time);

    const bursting = [];
    for (const t of this.tops) {
      const ev = t.postStep(STEP);
      if (ev === 'burst') bursting.push(t);
      else if (ev) this.events.push({ type: ev, top: t, by: t.hitBy, pos: t.body && t.body.translation() });
    }
    if (bursting.length) this._resolveBursts(bursting);
    // un-ghost pierce attackers after they've passed through the pieces
    this.ghosts = (this.ghosts || []).filter((g) => {
      if (this.time < g.until) return true;
      this._setGroups(g.attacker, GROUP_TOP);
      for (const pb of g.pieces) this._setBodyGroups(pb, 0xffffffff);
      return false;
    });
  }

  // ---------------------------------------------------------------- burst styles
  // pierce  : a fast attacker punches straight through the victim, pieces scatter to the sides
  // double  : both tops burst on the same clash
  // counter : the attacker bursts itself on the hit, pieces thrown back the way it came
  // wall    : a wall slam bursts it, pieces rebound off the wall
  // blowout : the victim bursts and its pieces are blasted away from the attacker
  _resolveBursts(list) {
    const done = new Set();
    const RECENT = 0.45;
    for (const top of list) {
      if (done.has(top) || top.state !== 'spinning') continue;
      const c = top.lastClash && this.time - top.lastClash.t < 0.6 ? top.lastClash : null;
      const w = top.lastWall && this.time - top.lastWall.t < RECENT ? top.lastWall : null;
      let ev;
      // a wall gets the credit only if no clash set this up (a hit that launched it into the
      // wall is still a clash burst)
      const recentClash = top.lastClash && this.time - top.lastClash.t < 0.6;
      if (w && !recentClash) {
        const back = v3(-w.normal.x, 0, -w.normal.z);
        ev = this._burst(top, { style: 'wall', dir: back, push: 9 + Math.min(12, w.impulse * 0.5), lift: 11 });
        ev.wallNormal = w.normal;
      } else if (c && c.other.state === 'spinning' && (list.includes(c.other) || (c.other.lock >= c.other.notches * 0.92 && Math.random() < 0.5))) {
        // both go: each one's pieces fly away from the other
        const o = c.other;
        const away = v3(-c.dir.x, 0, -c.dir.z);
        const e1 = this._burst(top, { style: 'double', dir: away, push: 13, lift: 13 });
        const e2 = this._burst(o, { style: 'double', dir: c.dir, push: 13, lift: 13 });
        e1.partner = o;
        e2.partner = top;
        e2.secondary = true;
        done.add(o);
      } else if (c && this.time - (top.lastCritAt ?? -9) < 0.6 && c.other.state === 'spinning') {
        // critical burst: the finishing hit came from underneath, so the pieces go up
        const away = v3(c.dir.x, 0, c.dir.z);
        ev = this._burst(top, { style: 'critical', dir: away, push: 10, lift: 18 });
        ev.by = c.other;
      } else if (c && c.attacker === top) {
        const back = v3(-c.dir.x, 0, -c.dir.z);
        ev = this._burst(top, { style: 'counter', dir: back, push: 12, lift: 12 });
        ev.by = c.other;
      } else if (c && c.attackerSpeed > 16 && c.other.body) {
        // pierce: attacker keeps its pre-hit velocity and ghosts through the pieces
        const a = c.other;
        const side = Math.random() < 0.5 ? 1 : -1;
        const perp = v3(-c.dir.z * side, 0, c.dir.x * side);
        ev = this._burst(top, { style: 'pierce', dir: perp, push: 12, lift: 10 });
        ev.by = a;
        ev.attackerVel = c.attackerVel;
        const v = a.body.linvel();
        a.body.setLinvel({ x: c.attackerVel.x * 0.9, y: v.y, z: c.attackerVel.z * 0.9 }, true);
        this._setGroups(a, (0x0004 << 16) | 0xffff);
        const pieces = [...top.pieceBodies.values()];
        for (const pb of pieces) this._setBodyGroups(pb, (0x0002 << 16) | (0xffff & ~0x0004));
        (this.ghosts ||= []).push({ until: this.time + 0.6, attacker: a, pieces });
      } else if (c) {
        const away = v3(-c.dir.x, 0, -c.dir.z);
        ev = this._burst(top, { style: 'blowout', dir: away, push: 18 + Math.min(24, c.attackerSpeed * 0.7), lift: 17 });
        ev.by = c.other;
      } else {
        ev = this._burst(top, { style: 'blowout', dir: norm(v3(Math.random() - 0.5, 0, Math.random() - 0.5)), push: 6, lift: 6 });
      }
      done.add(top);
    }
  }

  _burst(top, opts) {
    top.burst(opts);
    const ev = { type: 'burst', style: opts.style, top, by: top.hitBy, pos: top.burstAt, dir: opts.dir, push: opts.push, lift: opts.lift };
    this.events.push(ev);
    return ev;
  }

  // debug / testing: burst a top in a given style
  forceBurst(top, style, other) {
    if (top.state !== 'spinning') return;
    const t = top.body.translation();
    const q = other?.body ? other.body.translation() : { x: t.x + 1, z: t.z };
    const dir = norm(v3(q.x - t.x, 0, q.z - t.z));
    const ov = other?.body ? other.body.linvel() : v3();
    top.lastClash = { t: this.time, other, attacker: style === 'counter' ? top : other, dir, attackerSpeed: style === 'pierce' ? 30 : 10, attackerVel: style === 'pierce' ? scale(dir, -30) : ov };
    top.lastWall = style === 'wall' ? { t: this.time + 0.001, normal: dir, impulse: 10 } : null;
    if (style === 'wall') top.lastClash = null; // a pure wall slam
    if (style === 'double' && other) other.lock = other.notches;
    this._resolveBursts(style === 'double' && other ? [top, other] : [top]);
  }

  _setGroups(top, g) {
    for (const h of top.colliderHandles) this.world.getCollider(h)?.setCollisionGroups(g);
  }
  _setBodyGroups(body, g) {
    for (let i = 0; i < body.numColliders(); i++) body.collider(i).setCollisionGroups(g);
  }

  // TWIST LOCK: how hard a contact from `att` twists `tgt`'s lock open.
  // Against the target's spin (the attacker moving opposite to the target's rim surface at the contact)
  // opens it up to x1.5; riding along with the spin, down to x0.4. Same-spin pairs grind harder.
  // CRITICAL: the contact got UNDER the target's layer (hit its disc, or pushed its layer upward).
  _twistOf(tgt, att, hTgt, ev) {
    const pT = tgt.body.worldCom(), pA = att.body.worldCom();
    const d = norm(v3(pA.x - pT.x, 0, pA.z - pT.z)); // target -> attacker
    const r = v3(d.x * tgt.meta.radius, 0, d.z * tgt.meta.radius);
    const rim = cross(tgt.body.angvel(), r); // target's rim surface velocity at the contact
    const rl = Math.hypot(rim.x, rim.z);
    const vr = v3((att.vPre?.x ?? 0) - (tgt.vPre?.x ?? 0), 0, (att.vPre?.z ?? 0) - (tgt.vPre?.z ?? 0));
    const vl = Math.hypot(vr.x, vr.z);
    let k = 0;
    if (rl > 1e-3 && vl > 0.5) k = -(vr.x * rim.x + vr.z * rim.z) / (rl * vl); // +1 = straight against the spin
    let twist = k >= 0 ? 1 + 0.5 * k : 1 + 0.6 * k;
    twist *= att.spinDir === tgt.spinDir ? 1.15 : 0.9;
    // CRITICAL: the attacker's layer strikes BELOW the target's layer edge on this side, i.e. into the
    // gap between the target's tip and its layer. Happens when the attacker comes from lower ground,
    // the target is airborne, or the target leans away (banked into a turn) and exposes its underside.
    const st = (t) => t._stack || (t._stack = stackOf(BEYS[t.bey]));
    const edgeY = (t, toward, localY) => {
      // world height of the layer at the rim point facing `toward`, at local height localY
      const up = t.up(), p = t.body.translation();
      const lean = up.x * toward.x + up.z * toward.z; // >0: leaning toward that side (edge drops)
      return p.y + localY * up.y - t.meta.radius * lean;
    };
    const tgtBottom = edgeY(tgt, d, st(tgt).layerY); // target's layer underside on the attacker's side
    const away = v3(-d.x, 0, -d.z);
    const attTop = edgeY(att, away, st(att).layerTop); // attacker's layer, top edge on the target's side
    const under = tgtBottom - attTop; // >0: the attacker's whole layer is below the target's underside
    const crit = under > CRIT_DEPTH;
    return { twist, crit, under };
  }

  // BLADE beys (Kingsbane): only the sword point is a weapon. A solid hit landed WITH THE POINT is a sword
  // strike (x2.5 damage, special per-hit cap); a hit with any other part of the layer does half damage.
  // Dashing doesn't guarantee anything: the point has to be what actually connects.
  //  - Sword Dance: a slash that connects always lands with the sword (x0.6 power, capped per slash)
  //  - Awakened Blade: every point hit is a CRITICAL strike, and the rest of the layer isn't halved
  _blade(att, hAtt, vic, tv, impulse) {
    if (!BEYS[att.bey].stats.blade) return;
    const bf = att.bladeForce;
    const forced = bf && bf.vic === vic && this.time < bf.until;
    const awake = att.move?.id === 'awakenedBlade';
    if (!forced && !att.pointHandles?.has(hAtt)) {
      if (!awake) tv.twist *= 0.5;
      return;
    }
    if (impulse < CRIT_MIN_IMPULSE) return; // a graze with the point: normal damage
    tv.twist *= 2.5 * (forced ? bf.k : 1);
    if (forced) {
      vic.hitCap = bf.cap;
      vic.hitCapUntil = this.time + 0.3;
    } else vic.moveHitAt = this.time; // scored with the special cap
    if (awake) {
      tv.crit = true;
      awakenedCap(this, att, vic);
    }
    if (this.time - (att.bladeEvtAt ?? -9) > 0.2) {
      att.bladeEvtAt = this.time;
      gainMeter(att, att.move ? 0 : 0.04);
      const p = vic.body.translation();
      this.events.push({ type: 'bladeStrike', top: att, target: vic, pos: v3(p.x, p.y + vic.meta.height * 0.5, p.z) });
    }
  }

  _topHit(a, b, impulse, h1, h2, ev) {
    // tops pinned together in a clash lock (or just released from one) don't score contact hits:
    // the minigame decides the outcome, not the thousands of contact frames while they're pressed
    const L = this.clashLock;
    if (L && (a === L.a || a === L.b) && (b === L.a || b === L.b)) return;
    const g = this.lockGrace;
    if (g && this.time < g.until && (a === g.a || a === g.b) && (b === g.a || b === g.b)) return;
    const ok = a.body && b.body && a.state === 'spinning' && b.state === 'spinning';
    const ta = ok ? this._twistOf(a, b, h1, ev) : { twist: 1, crit: false };
    const tb = ok ? this._twistOf(b, a, h2, ev) : { twist: 1, crit: false };
    // a critical needs a real hit, not light rubbing
    if (impulse < CRIT_MIN_IMPULSE) ta.crit = tb.crit = false;
    const inMove = !!(a.move || b.move || a.cometStrike || b.cometStrike);
    if (ok && inMove) moveHitMods(this, a, b, ta, tb); // special / ultimate hits
    if (ok) this._blade(a, h1, b, tb, impulse), this._blade(b, h2, a, ta, impulse);
    // just landed an ultimate: it doesn't take burst damage from what it hit for a moment
    if (this.time < (a.moveImmuneUntil ?? -1)) (ta.twist = 0), (ta.crit = false);
    if (this.time < (b.moveImmuneUntil ?? -1)) (tb.twist = 0), (tb.crit = false);
    // braced (just landed a comet): takes only a fraction of the burst damage, never a critical
    if (this.time < (a.braceUntil ?? -1)) (ta.twist *= a.braceK), (ta.crit = false);
    if (this.time < (b.braceUntil ?? -1)) (tb.twist *= b.braceK), (tb.crit = false);
    a.addHit(impulse, b, ta.twist, ta.crit);
    b.addHit(impulse, a, tb.twist, tb.crit);
    for (const [tgt, att, t] of [[a, b, ta], [b, a, tb]]) {
      if (t.crit && this.time - (tgt.critEvtAt ?? -9) > 0.35) {
        tgt.critEvtAt = this.time;
        gainMeter(att, 0.06);
        const p = tgt.body.translation();
        this.events.push({ type: 'critical', target: tgt, attacker: att, pos: v3(p.x, p.y + tgt.meta.height * 0.4, p.z) });
      }
    }
    const key = a.id < b.id ? `${a.id}:${b.id}` : `${b.id}:${a.id}`;
    if (a.state !== 'spinning' || b.state !== 'spinning' || !a.body || !b.body) return;

    // contact geometry for effects: point between the rims, and each blade's surface velocity
    // there (omega x r), which is the direction its sparks get thrown
    const pa = a.body.worldCom();
    const pb = b.body.worldCom();
    const dir = norm(v3(pb.x - pa.x, 0, pb.z - pa.z)); // a -> b
    const dist = Math.hypot(pb.x - pa.x, pb.z - pa.z);
    const ra = a.meta.radius, rb = b.meta.radius;
    const along = dist * (ra / (ra + rb));
    const ya = a.body.translation().y + a.meta.height * 0.85, yb = b.body.translation().y + b.meta.height * 0.85;
    const cp = v3(pa.x + dir.x * along, (ya + yb) / 2, pa.z + dir.z * along);
    const tanA = cross(a.body.angvel(), sub(cp, pa));
    const tanB = cross(b.body.angvel(), sub(cp, pb));

    const last = this.pairCooldown.get(key) ?? -1;
    if (this.time - last < PAIR_COOLDOWN || impulse < 0.4) {
      // sustained rubbing: throttled grind events (sparks + grit sound)
      const g = this.grindAt.get(key) ?? -1;
      if (impulse > 0.02 && this.time - g > 0.05) {
        this.grindAt.set(key, this.time);
        this.events.push({ type: 'grind', pos: cp, tanA, tanB, impulse, a, b });
      }
      return;
    }
    this.pairCooldown.set(key, this.time);
    // speed-driven launch: whoever comes in faster sends the other flying.
    const va = Math.max(0, a.vPre.x * dir.x + a.vPre.z * dir.z); // a's speed into b
    const vb = Math.max(0, -(b.vPre.x * dir.x + b.vPre.z * dir.z)); // b's speed into a
    const closing = va + vb;
    if (!this.clashLock && !inMove && closing > LOCK_MIN_CLOSING && va > LOCK_MIN_EACH && vb > LOCK_MIN_EACH && (!a.isBot || !b.isBot) && this.time - this.lockAt > LOCK_COOLDOWN && Math.random() < LOCK_CHANCE) {
      this._startLock(a, b, dir, cp, closing);
      return;
    }
    const massRatio = (x, y) => Math.min(1.6, Math.max(0.6, Math.sqrt(x.body.mass() / y.body.mass())));
    // each side gets launched by the other's incoming speed (+ a share of the closing speed), smash, spin and mass
    const launchB = (va + closing * 0.25) * LAUNCH_K * a.meta.layer.smash * (0.6 + 0.4 * a.spinFrac()) * massRatio(a, b);
    const launchA = (vb + closing * 0.25) * LAUNCH_K * b.meta.layer.smash * (0.6 + 0.4 * b.spinFrac()) * massRatio(b, a);
    const push = (top, d, speed) => {
      const v = top.body.linvel();
      const along = v.x * d.x + v.z * d.z;
      const add_ = Math.max(0, speed - along); // only top up to the launch speed, never double count
      // vertical pop: always a small hop; hard hits have a CHANCE to send the top flying up
      // (rising with impact speed), so big airborne moments happen sometimes, not every hit
      let pop = Math.min(2.5, speed * 0.06);
      if (speed > POP_MIN && Math.random() < Math.min(0.65, (speed - POP_MIN) / 28)) pop = 5 + Math.random() * Math.min(9, (speed - POP_MIN) * 0.35 + 2);
      top.body.setLinvel({ x: v.x + d.x * add_, y: Math.max(v.y, 0) + pop, z: v.z + d.z * add_ }, true);
    };
    if (closing > 1.5) {
      push(b, dir, launchB);
      push(a, scale(dir, -1), launchA);
      // visible jolt: each top's axis is knocked away from the hit, harder for the one launched
      b.kickLean(dir, Math.min(0.55, launchB * 0.013));
      a.kickLean(scale(dir, -1), Math.min(0.55, launchA * 0.013));
    }
    const kickA = launchA * a.body.mass();
    const kickB = launchB * b.body.mass();

    // the attacker is whoever dealt the bigger launch
    const attacker = launchB >= launchA ? a : b;
    // remembered for a short while so a burst can be staged by what caused it
    a.lastClash = { t: this.time, other: b, attacker, dir, attackerSpeed: attacker === a ? va : vb, attackerVel: attacker === a ? { ...a.vPre } : { ...b.vPre } };
    b.lastClash = { t: this.time, other: a, attacker, dir: scale(dir, -1), attackerSpeed: attacker === a ? va : vb, attackerVel: attacker === a ? { ...a.vPre } : { ...b.vPre } };
    this.events.push({ type: 'clash', pos: cp, normal: dir, tanA, tanB, impulse, strength: Math.max(launchA, launchB), a, b, attacker, kickA, kickB });
    // the meter: landing a hit fills it more than taking one (but the one getting hit still gains)
    const mk = Math.min(1, Math.max(launchA, launchB) / 40);
    gainMeter(attacker, 0.035 + 0.065 * mk);
    gainMeter(attacker === a ? b : a, 0.02 + 0.035 * mk);
  }

  // ---------------------------------------------------------------- clash lock
  _startLock(a, b, dir, cp, closing) {
    this.lockAt = this.time;
    const sep = a.meta.radius + b.meta.radius - 0.02;
    this.clashLock = { a, b, dir, mid: v3(cp.x, cp.y, cp.z), sep, t: 0, meter: 0, closing };
    for (const t of [a, b]) t.body.setLinvel(v3(0, 0, 0), true);
    this.events.push({ type: 'lockStart', a, b, pos: cp, dir });
  }

  // both tops pinned rim-to-rim at the contact; the one winning the push edges forward
  _holdLock(L) {
    if (L.a.state !== 'spinning' || L.b.state !== 'spinning' || !L.a.body || !L.b.body) return this._endLock(null);
    const shift = L.meter * 0.35; // contact point slides toward the loser
    const place = (t, sgn) => {
      const x = L.mid.x + L.dir.x * (shift - sgn * L.sep / 2), z = L.mid.z + L.dir.z * (shift - sgn * L.sep / 2);
      const p = t.body.translation();
      const gy = this.terrain.heightAt(x, z);
      t.body.setTranslation(v3(x + (Math.random() - 0.5) * 0.02, Math.max(gy, Math.min(p.y, gy + 0.05)), z + (Math.random() - 0.5) * 0.02), true);
      t.body.setLinvel(v3(0, Math.min(0, t.body.linvel().y), 0), true);
    };
    place(L.a, 1);
    place(L.b, -1);
  }

  // called once per sim step by the game while locked
  updateLock(dt) {
    const L = this.clashLock;
    if (!L) return;
    L.t += dt;
    // grinding costs both a little spin
    for (const t of [L.a, L.b]) {
      const w = t.body.angvel();
      t.body.setAngvel(scale(w, 1 - 0.02 * dt), true);
    }
    if (Math.abs(L.meter) >= 1) this._endLock(L.meter > 0 ? L.a : L.b);
    else if (L.t >= LOCK_TIME) this.endLock(); // safety net; the game normally ends it first
  }

  // amount > 0 from `top` pushes the meter its way
  lockPush(top, amount) {
    const L = this.clashLock;
    if (!L) return;
    L.meter += (top === L.a ? 1 : -1) * amount;
    L.meter = Math.max(-1.05, Math.min(1.05, L.meter));
  }

  // finish now: whoever is ahead on the meter wins (dead heat if it's even)
  endLock() {
    const L = this.clashLock;
    if (L) this._endLock(Math.abs(L.meter) < 0.1 ? null : L.meter > 0 ? L.a : L.b);
  }

  _endLock(winner) {
    const L = this.clashLock;
    if (!L) return;
    this.clashLock = null;
    this.lockGrace = { a: L.a, b: L.b, until: this.time + 0.35 }; // let them separate cleanly
    const key = L.a.id < L.b.id ? `${L.a.id}:${L.b.id}` : `${L.b.id}:${L.a.id}`;
    this.pairCooldown.set(key, this.time);
    const alive = (t) => t.state === 'spinning' && t.body;
    const fling = (t, d, speed, up) => {
      if (!alive(t)) return;
      t.body.setLinvel(v3(d.x * speed, up, d.z * speed), true);
      t.kickLean(d, 0.6);
    };
    for (const t of [L.a, L.b]) t.dashCooldown = Math.max(t.dashCooldown || 0, 0.9); // held mash key mustn't fire a dash
    const pos = { ...L.mid };
    if (!winner) {
      // dead heat: both blown apart
      fling(L.a, scale(L.dir, -1), 24, 5);
      fling(L.b, L.dir, 24, 5);
      this.events.push({ type: 'lockEnd', winner: null, loser: null, a: L.a, b: L.b, pos, dir: L.dir });
      return;
    }
    const loser = winner === L.a ? L.b : L.a;
    const away = winner === L.a ? L.dir : scale(L.dir, -1); // winner -> loser
    const smash = winner.meta.layer.smash;
    fling(loser, away, 34 + 8 * smash, 8 + Math.random() * 5);
    fling(winner, scale(away, -1), 5, 0);
    if (alive(loser)) {
      // losing a lock clicks the burst ring a full notch (full clicks don't spring back)
      loser.lock = Math.max(loser.lock + LOCK_DMG * 0.8, Math.floor(loser.lock + 1e-6) + LOCK_DMG);
      loser.lastHitAt = loser.time;
      const w = loser.body.angvel();
      loser.body.setAngvel(scale(w, 0.8), true); // the loser bleeds spin too
    }
    // stage a later burst as caused by the winner
    const lc = (t, o, d) => ({ t: this.time, other: o, attacker: winner, dir: d, attackerSpeed: 20, attackerVel: { x: away.x * 20, y: 0, z: away.z * 20 } });
    winner.lastClash = lc(winner, loser, scale(away, -1));
    loser.lastClash = lc(loser, winner, away);
    this.events.push({ type: 'lockEnd', winner, loser, a: L.a, b: L.b, pos, dir: away });
  }

  _wallHit(top, impulse, handle, e) {
    if (this.isGround(handle) || !top.body) return;
    // contact point: from the top's centre toward the wall (the side it was moving into)
    const t = top.body.translation();
    let n = e ? e.maxForceDirection() : v3(1, 0, 0);
    n = norm(v3(n.x, 0, n.z));
    const v = top.vPre || v3();
    if (n.x * v.x + n.z * v.z < 0) n = scale(n, -1);
    const pos = v3(t.x + n.x * top.meta.radius, t.y + top.meta.height * 0.8, t.z + n.z * top.meta.radius);
    // destructible brick hit hard enough: smash a hole and keep going through it
    const brick = this.terrain.brickByHandle.get(handle);
    const into = v.x * n.x + v.z * n.z;
    // a comet dash punches through bricks, but a solid piece stops it dead
    if (!brick && top.move?.id === 'ripperCharge' && top.move.phase === 'go') endMove(this, top, 'wall');
    if (brick && into > brick.strength) {
      const broken = this.terrain.breakAt(pos, n, into, this.time);
      top.body.setLinvel({ x: v.x * 0.8, y: Math.max(v.y, 0), z: v.z * 0.8 }, true);
      top.lastWall = { t: this.time, normal: n, impulse };
      this.events.push({ type: 'wallbreak', top, pos, normal: n, speed: into, broken, kind: brick.kind });
      top.addHit(impulse * 0.25, null);
      return;
    }
    top.addHit(impulse * 0.6, null, 0.8);
    top.wallTouch = true;
    const tan = cross(top.body.angvel(), sub(pos, top.body.worldCom()));
    if (impulse > 1.0) top.lastWall = { t: this.time, normal: n, impulse };
    if (impulse > 1.5) {
      this.events.push({ type: 'wall', pos, normal: n, tan, impulse, top });
    } else if (impulse > 0.05) {
      const last = this.scrapeAt.get(top) ?? -1;
      if (this.time - last > 0.06) {
        this.scrapeAt.set(top, this.time);
        this.events.push({ type: 'scrape', pos, normal: n, tan, impulse, top });
      }
    }
  }
}
