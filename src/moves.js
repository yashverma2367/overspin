// Special and ultimate moves.
// One shared meter per top (0..1): it fills from landing hits, taking hits, criticals, riding grind
// strips, perfect launches / lock presses, and a slow trickle. A special costs half, an ultimate the lot.
// A running move is a small state machine stepped by the sim every physics step; it overrides the
// top's velocity while it lasts. Contacts during a move are modified in Sim._topHit via moveHitMods().
//
// Razor Fang (Attack)
//   special  COMET FANG: a shooting star. A short wind-up (~0.15 s), then a super-speed dash (~95) that
//            homes in on the target (locked-on, else the nearest) for up to ~1.2 s: about an arena's
//            length. Connect: one massive hit (x2.5 burst twist + huge knock-back). Too far to reach:
//            it doubles as a movement skill, carrying you most of the way and keeping a good bit of the
//            speed. It punches through brick walls; solid pieces stop it.
//   ultimate CRIMSON GUILLOTINE: leap up above the target, hang ~0.5 s while tracking it slowly (it can
//            still dodge... only by dashing just as it drops), then spiral straight down onto it: a guaranteed critical, and the slam shoves
//            everything nearby away. It can't burst a fresh, undamaged top in one hit.
//
// Iron Warden (Defense)
//   special  IRON COUNTER: a 0.5 s parry stance (it brakes and plants). Anything that hits it in the
//            window (a Comet Fang included) is reflected: Iron Warden takes nothing, the attacker is
//            launched away and takes x2 burst twist. Not the guillotine (ultimates beat specials).
//            Whiff: it's stuck for a moment and can't dash for a second.
//   ultimate TITAN QUAKE: hop and slam the floor. A quake ring rolls out (~22 units); every top on the
//            ground it passes is popped into the air (underside exposed to criticals), loses its
//            controls for ~1 s, takes a critical (harder closer in), loses ~12% spin and is thrown outward.
//            Anything airborne as the ring passes is untouched.
//
// Lunar Sage (Stamina)
//   special  GALE VEIL: wind whirls around it for 5 s and sidesteps every attack about to land: a quick
//            slide off the attack's line (untouchable for that instant). Dodges charges, comets, latches
//            and the guillotine's dive; it lifts over quake rings. It can still attack while veiled.
//   ultimate STILL AIR: the wind dies across the arena. For 3 s every other top slows to a crawl (speed
//            pulled down to ~6, weak steering, no dash, can't start moves; moves already running are
//            frozen too) while Lunar Sage moves at full speed. It ends with a gust that knocks them back.
//
// Kingsbane (Attack, blade: only the sword point cuts, see Sim._blade)
//   special  SWORD DANCE: three quick slashes, each curving in at the target from alternating sides,
//            springing back out between them. A slash that connects is always a sword strike, at 0.6x a
//            normal strike's power (capped at 0.75 notch each, so all three ~ one comet). Kingsbane braces
//            for each crash. Counters, veils and the still all work on it like on any other charge.
//   ultimate AWAKENED BLADE: for 6 s the sword glows and grows (the point reaches ~0.3 further, a real
//            extra collider), every point hit is a CRITICAL sword strike, and bumps with the rest of the
//            layer aren't halved. You keep full control. On its own it can't burst a fresh, undamaged top
//            (at most 60% of the gauge over the whole ultimate, like the guillotine).
import { v3, add, scale, MAX_SPIN } from './top.js';
import { GROUP_TOP } from './terrain.js';

export const SPECIAL_COST = 0.5;
export const ULT_COST = 1;

export const MOVESETS = {
  razorFang: {
    special: { id: 'ripperCharge', name: 'Comet Fang' },
    ult: { id: 'crimsonGuillotine', name: 'Crimson Guillotine' },
  },
  ironWarden: {
    special: { id: 'ironCounter', name: 'Iron Counter' },
    ult: { id: 'titanQuake', name: 'Titan Quake' },
  },
  lunarSage: {
    special: { id: 'galeVeil', name: 'Gale Veil' },
    ult: { id: 'stillAir', name: 'Still Air' },
  },
  kingsbane: {
    special: { id: 'swordDance', name: 'Sword Dance' },
    ult: { id: 'awakenedBlade', name: 'Awakened Blade' },
  },
};
// a ghost collides with the floor and walls but not with tops
const GROUP_GHOST = (0x0010 << 16) | (0xffff & ~0x0001);
export const isGhost = (t) => !!t && !!t.ghosted; // mid-sidestep: nothing can touch it
// moves you keep steering through (the rest take over the top while they run)
export const steerableMove = (m) => !!m && (m.id === 'galeVeil' || m.id === 'stillAir' || m.id === 'awakenedBlade');
const FIRST_PHASE = { ripperCharge: 'windup', crimsonGuillotine: 'rise', ironCounter: 'stance', titanQuake: 'hop', galeVeil: 'veil', stillAir: 'still', swordDance: 'slash', awakenedBlade: 'awake' };
const SPIN_COST = { ripperCharge: 3, crimsonGuillotine: 10, ironCounter: 2, titanQuake: 8, galeVeil: 2, stillAir: 6, swordDance: 4, awakenedBlade: 6 };

const CH = { windup: 0.15, go: 1.2, speed: 95, turn: 5, commit: 16, lead: 1.0, keep: 38, twist: 2.0, spin: 3, brace: 0.35, braceDmg: 0.3, braceCap: 0.3, spinShield: 0.8 };
// Sword Dance: slashes, speed, how hard each curves in (rad, from far out), longest a slash runs before it
// counts as a miss (the first gets longer: `reach`), the spring-back between slashes, strike power (x a normal
// sword strike), cap per slash, and how fast the target may drift away between slashes
const SD = { slashes: 3, speed: 58, bend: 0.75, slashMax: 0.7, reach: 1.0, strike: 0.08, back: 22, side: 14, recoil: 0.2, k: 0.6, cap: 0.75, hold: 12 };
// Awakened Blade: duration, extra reach of the point at the tip
const AB = { dur: 6, reach: 0.3 }; // (the 60% fresh-top cap is the shared ultimate cap in Top)
const GV = { dur: 5, react: 0.2, minClosing: 8, step: 28, stepTime: 0.28, cooldown: 0.3 };
const SA = { dur: 3, crawl: 6, steer: 0.3, gust: 22, gustR: 45 };
const CT = { window: 0.5, whiff: 0.35, knock: 38, twist: 2 };
const QK = { hop: 9, maxR: 22, speed: 34, band: 2.2, pop: 12, stun: 1.0, hit: 26, hitNear: 60, spin: 0.12, push: 10, pushNear: 16 };
const UG = { rise: 0.45, hang: 0.45, height: 9, track: 70, dive: 50, spin: 10, slamR: 9, slamPush: 22 };

export function gainMeter(t, amt) {
  if (t && t.state === 'spinning') t.meter = Math.min(1, (t.meter || 0) + amt);
}

const alive = (t) => t && t.state === 'spinning' && t.body;

function nearestEnemy(sim, me, maxD) {
  const p = me.body.translation();
  let best = null, bd = maxD;
  for (const t of sim.tops) {
    if (t === me || !alive(t)) continue;
    const q = t.body.translation();
    const d = Math.hypot(q.x - p.x, q.z - p.z);
    if (d < bd) (bd = d), (best = t);
  }
  return best;
}

// where a charge goes: the stick if held, else the target, else the way it's already moving
function aimDir(t, inp, target) {
  let x = 0, z = 0;
  if (inp && (inp.x || inp.z)) (x = inp.x), (z = inp.z);
  else if (alive(target)) {
    const p = t.body.translation(), q = target.body.translation();
    (x = q.x - p.x), (z = q.z - p.z);
  } else {
    const v = t.body.linvel();
    (x = v.x), (z = v.z);
  }
  const l = Math.hypot(x, z);
  return l > 1e-3 ? { x: x / l, z: z / l } : null;
}

function spendSpin(t, amount) {
  const s = t.spin();
  const take = Math.max(0, Math.min(amount, s - 2));
  if (take > 0) t.body.setAngvel(add(t.body.angvel(), scale(t.up(), t.spinDir * take)), true);
}

export function moveDef(t, slot) {
  const set = MOVESETS[t.bey];
  return set ? set[slot] : null;
}

// start a move if the meter allows it. slot: 'special' | 'ult'
export function tryMove(sim, t, slot, inp) {
  const def = moveDef(t, slot);
  if (!def || !alive(t) || t.move) return false;
  const L = sim.clashLock;
  if (L && (t === L.a || t === L.b)) return false;
  const cost = slot === 'ult' ? ULT_COST : SPECIAL_COST;
  if ((t.meter || 0) < cost - 1e-6) return false;
  let target = alive(inp?.target) && inp.target !== t ? inp.target : null;
  if (!target) target = nearestEnemy(sim, t, slot === 'ult' ? 70 : 400);
  if (def.id === 'crimsonGuillotine' && !target) return false; // nothing to drop onto
  if (def.id === 'stillAir' && sim.stillAir) return false; // one still at a time
  t.meter -= cost;
  const p = t.body.translation();
  t.move = { id: def.id, name: def.name, slot, t: 0, phase: FIRST_PHASE[def.id], target, dir: aimDir(t, inp, target) || { x: 1, z: 0 }, start: { x: p.x, y: p.y, z: p.z } };
  if (t.railing != null) {
    t.railing = null;
    t.stripOffUntil = sim.time + 0.8;
  }
  spendSpin(t, SPIN_COST[def.id] ?? 3);
  if (def.id === 'crimsonGuillotine' || def.id === 'titanQuake') t.launchGraceUntil = sim.time + 2.2; // its own drop/landing isn't damage
  if (def.id === 'stillAir') sim.stillAir = { owner: t, until: sim.time + SA.dur };
  if (def.id === 'awakenedBlade') t.setBladeExt(AB.reach);
  sim.events.push({ type: 'moveStart', top: t, id: def.id, name: def.name, slot, target, pos: { x: p.x, y: p.y, z: p.z } });
  return true;
}

export function endMove(sim, t, why) {
  const m = t.move;
  if (!m) return;
  t.move = null;
  if (t.body) t.body.setGravityScale(1, true);
  if (t.ghosted && t.body) sim._setGroups(t, GROUP_TOP);
  t.ghosted = false;
  if (m.id === 'awakenedBlade') {
    t.setBladeExt(0);
    sim.events.push({ type: 'bladeSleep', top: t });
  }
  if (m.id === 'stillAir' && sim.stillAir?.owner === t) {
    sim.stillAir = null;
    // the air comes back all at once: a gust knocks everyone else back
    if (t.body && why === 'done') {
      const p = t.body.translation();
      for (const o of sim.tops) {
        if (o === t || !alive(o)) continue;
        const q = o.body.translation();
        const dx = q.x - p.x, dz = q.z - p.z, d = Math.hypot(dx, dz) || 1;
        if (d > SA.gustR) continue;
        const k = 0.5 + 0.5 * (1 - d / SA.gustR);
        const ov = o.body.linvel();
        o.body.setLinvel(v3(ov.x + (dx / d) * SA.gust * k, Math.max(ov.y, 0) + 3, ov.z + (dz / d) * SA.gust * k), true);
        o.kickLean({ x: dx / d, z: dz / d }, 0.3 * k);
      }
    }
    sim.events.push({ type: 'stillEnd', top: t, why, pos: t.body ? { ...t.body.translation() } : null });
  }
  if (why === 'miss' && t.body) {
    // overshot: skids to a stop and can't dash for a moment (exposed)
    t.dashCooldown = Math.max(t.dashCooldown || 0, 1.4);
    const v = t.body.linvel();
    t.body.setLinvel(v3(v.x * 0.3, v.y, v.z * 0.3), true);
  }
}

// called every physics step, after the tops' own movement and the strips
function updateMovesInner(sim, inputs, dt) {
  // countered attackers get thrown (applied a step after the contact, so the clash push can't undo it)
  for (const t of sim.tops) {
    const k = t.counterKnock;
    if (!k || !alive(t)) continue;
    t.counterKnock = null;
    t.body.setLinvel(v3(k.x, k.y ?? 5, k.z), true);
    if (k.x || k.z) t.kickLean(k, 0.45);
  }
  for (const t of sim.tops) {
    if (t.pendingSpinLoss && alive(t)) spendSpin(t, t.spin() * t.pendingSpinLoss);
    t.pendingSpinLoss = 0;
  }
  updateQuakes(sim, dt);
  for (const t of sim.tops) {
    const m = t.move;
    if (!m) continue;
    if (!alive(t)) {
      endMove(sim, t, 'cancel');
      continue;
    }
    m.t += dt;
    const v = t.body.linvel(), p = t.body.translation();
    if (m.id === 'ripperCharge') {
      if (m.phase === 'windup') {
        const d = aimDir(t, inputs.get(t), m.target);
        if (d) m.dir = d;
        const k = Math.exp(-12 * dt);
        t.body.setLinvel(v3(v.x * k, v.y, v.z * k), true);
        if (m.t >= CH.windup) {
          m.phase = 'go';
          m.t = 0;
          sim.events.push({ type: 'moveRelease', top: t, id: m.id, dir: m.dir, pos: { x: p.x, y: p.y, z: p.z } });
        }
      } else if (m.phase === 'go') {
        // home in: turn the heading toward the target's current position, at a limited rate
        if (alive(m.target) && !m.committed) {
          const q = m.target.body.translation(), qv = m.target.body.linvel();
          const d0 = Math.hypot(q.x - p.x, q.z - p.z), eta = (d0 / CH.speed) * CH.lead; // aim ahead of a moving target
          const dx = q.x + qv.x * eta - p.x, dz = q.z + qv.z * eta - p.z, dl = d0;
          // in the last stretch it commits to its line: a well-timed sidestep beats it, an early one doesn't
          if (dl < CH.commit) m.committed = true;
          else if (dl > 0.5) {
            const want = Math.atan2(dz / dl, dx / dl), cur = Math.atan2(m.dir.z, m.dir.x);
            let da = Math.atan2(Math.sin(want - cur), Math.cos(want - cur));
            da = Math.max(-CH.turn * dt, Math.min(CH.turn * dt, da));
            const a = cur + da;
            m.dir = { x: Math.cos(a), z: Math.sin(a) };
          }
        }
        t.body.setLinvel(v3(m.dir.x * CH.speed, Math.min(v.y, 2), m.dir.z * CH.speed), true);
        // about to touch someone: let go of the controls a moment before contact, so the physics
        // resolves a real full-speed impact (overriding the velocity every step would ghost through)
        let struck = null;
        for (const o of sim.tops) {
          if (o === t || !alive(o) || isGhost(o)) continue;
          const q = o.body.translation();
          if (Math.hypot(q.x - p.x, q.z - p.z) < t.meta.radius + o.meta.radius + 0.6 && Math.abs(q.y - p.y) < 2) {
            struck = o;
            break;
          }
        }
        if (struck) {
          t.cometStrike = { vic: struck, until: sim.time + 0.15 };
          endMove(sim, t, 'strike');
          continue;
        }
        if (m.t % 0.05 < dt) sim.events.push({ type: 'moveTrail', top: t, id: m.id, dir: m.dir, pos: { x: p.x, y: p.y, z: p.z } });
        if (m.t >= CH.go) {
          // didn't reach anyone: a movement skill. Keep a good chunk of the speed and carry on.
          t.body.setLinvel(v3(m.dir.x * CH.keep, v.y, m.dir.z * CH.keep), true);
          sim.events.push({ type: 'moveMiss', top: t, id: m.id, pos: { x: p.x, y: p.y, z: p.z } });
          endMove(sim, t, 'done');
        }
      }
    } else if (m.id === 'swordDance') {
      const tg = alive(m.target) ? m.target : null;
      if (!tg) {
        endMove(sim, t, 'done');
        continue;
      }
      m.n = m.n || 0;
      const q = tg.body.translation();
      const dx = q.x - p.x, dz = q.z - p.z, d = Math.hypot(dx, dz) || 1;
      const next = () => {
        m.n++;
        if (m.n >= SD.slashes) return endMove(sim, t, 'done'), true;
        m.phase = 'slash';
        m.t = 0;
        return false;
      };
      if (m.phase === 'slash') {
        // curve in from alternating sides: the heading is bent off the line to the target, less as it closes
        const side = m.n % 2 ? -1 : 1;
        const a = Math.atan2(dz, dx) + SD.bend * Math.min(1, d / 10) * side;
        m.dir = { x: Math.cos(a), z: Math.sin(a) };
        t.body.setLinvel(v3(m.dir.x * SD.speed, Math.min(v.y, 2), m.dir.z * SD.speed), true);
        if (m.t % 0.04 < dt) sim.events.push({ type: 'moveTrail', top: t, id: m.id, dir: m.dir, pos: { x: p.x, y: p.y, z: p.z } });
        if (d < t.meta.radius + tg.meta.radius + 0.6 && Math.abs(q.y - p.y) < 2) {
          // contact next: let go so the physics resolves a real hit; this one lands with the sword
          t.bladeForce = { vic: tg, until: sim.time + 0.15, k: SD.k, cap: SD.cap };
          t.braceUntil = sim.time + 0.3;
          t.braceK = 0.4;
          t.braceCap = 0.25;
          t.spinShieldUntil = sim.time + 0.4;
          m.phase = 'strike';
          m.t = 0;
          sim.events.push({ type: 'danceSlash', top: t, target: tg, n: m.n, dir: m.dir, pos: { x: (p.x + q.x) / 2, y: p.y + t.meta.height * 0.6, z: (p.z + q.z) / 2 } });
        } else if (m.t > (m.n === 0 ? SD.reach : SD.slashMax)) next(); // this pass missed (the first one can close a gap)
      } else if (m.phase === 'strike') {
        if (m.t > SD.strike) {
          // the slash cuts, it doesn't bat them away: the target stays close for the next pass
          const qv = tg.body.linvel(), sp = Math.hypot(qv.x, qv.z);
          if (sp > SD.hold) tg.body.setLinvel(v3((qv.x * SD.hold) / sp, qv.y, (qv.z * SD.hold) / sp), true);
          m.phase = 'recoil';
          m.t = 0;
        }
      } else if (m.phase === 'recoil') {
        // spring back out (and a little to the side) to line up the next pass
        const side = m.n % 2 ? 1 : -1;
        const bx = -dx / d, bz = -dz / d;
        t.body.setLinvel(v3(bx * SD.back - bz * SD.side * side, Math.min(v.y, 2), bz * SD.back + bx * SD.side * side), true);
        if (m.t > SD.recoil) next();
      }
    } else if (m.id === 'awakenedBlade') {
      // full control (steerable); it just runs out
      if (m.t % 0.1 < dt) sim.events.push({ type: 'bladeGlow', top: t });
      if (m.t >= AB.dur) endMove(sim, t, 'done');
    } else if (m.id === 'ironCounter') {
      // planted: brakes hard while the window is open (and while it recovers from a whiff)
      const k = Math.exp(-14 * dt);
      t.body.setLinvel(v3(v.x * k, v.y, v.z * k), true);
      if (m.phase === 'stance' && m.t >= CT.window) {
        m.phase = 'whiff';
        m.t = 0;
        sim.events.push({ type: 'counterWhiff', top: t, pos: { x: p.x, y: p.y, z: p.z } });
      } else if (m.phase === 'whiff' && m.t >= CT.whiff) {
        t.dashCooldown = Math.max(t.dashCooldown || 0, 1.0);
        endMove(sim, t, 'done');
      }
    } else if (m.id === 'galeVeil') {
      if (m.t % 0.2 < dt) sim.events.push({ type: 'veilWind', top: t });
      if (m.evT > 0) {
        // mid-sidestep: untouchable for an instant, then solid again
        m.evT -= dt;
        if (m.evT <= 0 && t.ghosted) {
          // still overlapping someone? stay untouchable and ease apart first (solidifying inside another
          // top makes the physics shove them apart violently and shreds spin)
          let inside = null;
          for (const o of sim.tops) {
            if (o === t || !alive(o)) continue;
            const q = o.body.translation();
            if (Math.hypot(q.x - p.x, q.z - p.z) < t.meta.radius + o.meta.radius + 0.1 && Math.abs(q.y - p.y) < 1.5) inside = o;
          }
          if (inside && m.t < GV.dur + 1) {
            m.evT = dt;
            const q = inside.body.translation(), dx = p.x - q.x, dz = p.z - q.z, d = Math.hypot(dx, dz) || 1;
            t.body.setLinvel(v3(v.x + (dx / d) * 40 * dt, v.y, v.z + (dz / d) * 40 * dt), true);
          } else {
            sim._setGroups(t, GROUP_TOP);
            t.ghosted = false;
          }
        }
      }
      m.cd = Math.max(0, (m.cd || 0) - dt);
      if (m.t >= GV.dur && !(m.evT > 0)) {
        endMove(sim, t, 'done');
        continue;
      }
      if (m.cd > 0 || m.evT > 0) continue;
      // anything about to land on it?
      let from = null;
      for (const o of sim.tops) {
        if (o === t || !alive(o)) continue;
        const q = o.body.translation(), qv = o.body.linvel();
        const rx = p.x - q.x, rz = p.z - q.z, d = Math.hypot(rx, rz) || 1;
        if (o.move?.id === 'crimsonGuillotine' && o.move.target === t && o.move.phase === 'dive') {
          from = { x: rx, z: rz, vx: 0, vz: 0, d };
          break;
        }
        if (d > 25) continue;
        const closing = ((qv.x - v.x) * rx + (qv.z - v.z) * rz) / d;
        const gap = d - t.meta.radius - o.meta.radius;
        if (closing > GV.minClosing && gap / closing < GV.react) {
          from = { x: rx, z: rz, vx: qv.x, vz: qv.z, d };
          break;
        }
      }
      if (from) {
        // slide off the attack's line: perpendicular to how it's coming in, away from that line
        let ax = from.vx, az = from.vz;
        if (Math.hypot(ax, az) < 1) (ax = -from.x), (az = -from.z);
        const al = Math.hypot(ax, az) || 1;
        let px = -az / al, pz = ax / al;
        const side = px * from.x + pz * from.z;
        if (side < 0 || (Math.abs(side) < 0.05 && Math.random() < 0.5)) (px = -px), (pz = -pz);
        t.body.setLinvel(v3(v.x * 0.3 + px * GV.step, v.y, v.z * 0.3 + pz * GV.step), true);
        sim._setGroups(t, GROUP_GHOST);
        t.ghosted = true;
        m.evT = GV.stepTime;
        m.cd = GV.cooldown;
        sim.events.push({ type: 'veilEvade', top: t, dir: { x: px, z: pz }, pos: { x: p.x, y: p.y, z: p.z } });
        continue;
      }
      // a quake ring about to pass: the wind lifts it over
      for (const Q of sim.quakes || []) {
        if (Q.owner === t) continue;
        const dq = Math.hypot(p.x - Q.x, p.z - Q.z) - Q.r;
        if (dq > 0 && dq < 3 && p.y - sim.terrain.heightAt(p.x, p.z) < 0.4) {
          t.body.setLinvel(v3(v.x, 10, v.z), true);
          m.cd = GV.cooldown;
          sim.events.push({ type: 'veilEvade', top: t, dir: { x: 0, z: 0 }, pos: { x: p.x, y: p.y, z: p.z } });
          break;
        }
      }
    } else if (m.id === 'stillAir') {
      // Lunar Sage moves freely; the crawl itself is applied to everyone else at the end of this pass
      if (m.t >= SA.dur) endMove(sim, t, 'done');
    } else if (m.id === 'titanQuake') {
      if (m.phase === 'hop') {
        // a short heavy hop straight up, then down hard
        if (m.t <= dt * 1.5) t.body.setLinvel(v3(v.x * 0.2, QK.hop, v.z * 0.2), true);
        else if (v.y < 0) t.body.setLinvel(v3(v.x * 0.9, Math.min(v.y, -22), v.z * 0.9), true);
        const hgt = p.y - sim.terrain.heightAt(p.x, p.z);
        if ((m.t > 0.2 && hgt < 0.3) || m.t > 1.2) {
          t.body.setLinvel(v3(0, 0, 0), true);
          (sim.quakes ||= []).push({ owner: t, x: p.x, z: p.z, r: 0.5, hit: new Set([t]) });
          sim.events.push({ type: 'quake', top: t, pos: { x: p.x, y: p.y, z: p.z }, maxR: QK.maxR, dur: QK.maxR / QK.speed });
          endMove(sim, t, 'done');
        }
      }
    } else if (m.id === 'crimsonGuillotine') {
      const tg = alive(m.target) ? m.target : null;
      if (tg) {
        const q = tg.body.translation(), qv = tg.body.linvel();
        m.aim = { x: q.x + qv.x * 0.08, z: q.z + qv.z * 0.08 }; // a little ahead of where it's going
        m.tvel = { x: qv.x, z: qv.z };
      }
      const aim = m.aim || { x: p.x, z: p.z };
      const gy = sim.terrain.heightAt(aim.x, aim.z);
      t.body.setGravityScale(0, true);
      if (m.phase === 'rise') {
        // arc up to a point above the target, arriving as the rise ends
        const rem = Math.max(0.12, UG.rise - m.t);
        let hx = (aim.x - p.x) / rem, hz = (aim.z - p.z) / rem;
        const hl = Math.hypot(hx, hz);
        if (hl > 80) (hx *= 80 / hl), (hz *= 80 / hl);
        const vy = Math.max(-10, Math.min(40, (gy + UG.height - p.y) / rem));
        t.body.setLinvel(v3(hx, vy, hz), true);
        if (m.t >= UG.rise) {
          m.phase = 'hang';
          m.t = 0;
          sim.events.push({ type: 'ultHang', top: t, id: m.id, name: m.name, pos: { x: p.x, y: p.y, z: p.z } });
        }
      } else if (m.phase === 'hang') {
        // stays locked above the target (just moving doesn't get you out from under it)
        let hx = (aim.x - p.x) * 10, hz = (aim.z - p.z) * 10;
        const hl = Math.hypot(hx, hz);
        if (hl > UG.track) (hx *= UG.track / hl), (hz *= UG.track / hl);
        t.body.setLinvel(v3(hx, (gy + UG.height - p.y) * 8, hz), true);
        if (m.t >= UG.hang) {
          m.phase = 'dive';
          m.t = 0;
          // committed: drops onto where the target will be when it lands. A dash right as the dive
          // starts gets out from under it; anything earlier is tracked.
          const fall = (p.y - gy) / UG.dive;
          const tv = m.tvel || { x: 0, z: 0 };
          m.diveAt = { x: aim.x + tv.x * fall * 0.5, z: aim.z + tv.z * fall * 0.5 };
        }
      } else if (m.phase === 'dive') {
        const ax = m.diveAt.x, az = m.diveAt.z;
        const hgt = p.y - sim.terrain.heightAt(p.x, p.z);
        const tt = Math.max(0.04, hgt / UG.dive);
        let hx = (ax - p.x) / tt, hz = (az - p.z) / tt;
        const hl = Math.hypot(hx, hz);
        if (hl > 40) (hx *= 40 / hl), (hz *= 40 / hl);
        t.body.setLinvel(v3(hx, -UG.dive, hz), true);
        // landing right beside it still counts: the blade comes down on its edge (a body width of reach)
        if (!m.hitTarget && tg && !isGhost(tg)) {
          const q = tg.body.translation();
          const reach = t.meta.radius + tg.meta.radius + 0.4;
          if (hgt < 1.2 && Math.hypot(q.x - p.x, q.z - p.z) < reach && p.y - q.y < tg.meta.height + 1.2) landingStrike(sim, t, tg, m);
        }
        if (t.move && (hgt < 0.15 || m.t > 1)) slam(sim, t, m); // reached the floor: it missed (a hit slams on contact)
      }
    }
  }
}

export function updateMoves(sim, inputs, dt) {
  updateMovesInner(sim, inputs, dt);
  applyStill(sim, dt);
}

// Still Air: everyone but the owner crawls (applied after every other velocity change this step)
function applyStill(sim, dt) {
  const S = sim.stillAir;
  if (!S) return;
  if (!alive(S.owner)) {
    sim.stillAir = null;
    sim.events.push({ type: 'stillEnd', top: S.owner, why: 'cancel', pos: null });
    return;
  }
  for (const o of sim.tops) {
    if (o === S.owner || !alive(o)) continue;
    const v = o.body.linvel(), sp = Math.hypot(v.x, v.z);
    if (sp > SA.crawl) {
      const ns = SA.crawl + (sp - SA.crawl) * Math.exp(-10 * dt);
      o.body.setLinvel(v3((v.x / sp) * ns, Math.min(v.y, 2), (v.z / sp) * ns), true);
    }
  }
}
export const stillFor = (sim, t) => !!sim.stillAir && sim.stillAir.owner !== t && alive(sim.stillAir.owner);

// Titan Quake rings rolling out across the floor
function updateQuakes(sim, dt) {
  if (!sim.quakes?.length) return;
  sim.quakes = sim.quakes.filter((Q) => {
    Q.r += QK.speed * dt;
    for (const o of sim.tops) {
      if (Q.hit.has(o) || !alive(o) || isGhost(o)) continue;
      const q = o.body.translation();
      const d = Math.hypot(q.x - Q.x, q.z - Q.z);
      if (d > Q.r || d < Q.r - QK.band) continue;
      Q.hit.add(o);
      if (q.y - sim.terrain.heightAt(q.x, q.z) > 0.6) continue; // airborne as it passes: untouched
      const ux = d > 0.01 ? (q.x - Q.x) / d : 1, uz = d > 0.01 ? (q.z - Q.z) / d : 0;
      const near = 1 - d / QK.maxR; // 1 at the slam, 0 at the edge of the ring
      const ov = o.body.linvel();
      const push = QK.push + QK.pushNear * near; // thrown outward: into walls / towers
      o.body.setLinvel(v3(ov.x * 0.3 + ux * push, QK.pop, ov.z * 0.3 + uz * push), true);
      o.kickLean({ x: -ux, z: -uz }, 0.5); // tips it back: the underside shows
      o.stunUntil = sim.time + QK.stun;
      // the shock goes up through the tip into the layer: a critical, harder the closer it was
      o.ultCapUntil = sim.time + 1.0;
      o.ultCapLock = o.lock; // a fresh top can't be burst by this alone
      o.addHit((QK.hit + QK.hitNear * near) * o.body.mass(), Q.owner, 1, true);
      o.pendingSpinLoss = QK.spin; // and rattles spin out of it (applied next step: hits refund same-step spin loss)
      sim.events.push({ type: 'quakePop', top: o, by: Q.owner, pos: { x: q.x, y: q.y, z: q.z } });
    }
    return Q.r < QK.maxR;
  });
}

// the guillotine lands: everything nearby is shoved away; the dropper lands clean
function slam(sim, t, m) {
  const p = t.body.translation();
  t.launchGraceUntil = sim.time + 0.5; // its own hard landing isn't damage
  t.moveImmuneUntil = sim.time + 0.5; // ...nor the target it landed on
  const hv = m.hitTarget?.body ? m.hitTarget.body.translation() : null;
  if (hv) {
    // bounce off the target's layer (don't sit on top of it grinding)
    const dx = p.x - hv.x, dz = p.z - hv.z, d = Math.hypot(dx, dz) || 1;
    const ux = d > 0.05 ? dx / d : Math.cos(sim.time * 7), uz = d > 0.05 ? dz / d : Math.sin(sim.time * 7);
    t.body.setLinvel(v3(ux * 12, 7, uz * 12), true);
  } else t.body.setLinvel(v3(0, 0, 0), true);
  for (const o of sim.tops) {
    if (o === t || !alive(o)) continue;
    const q = o.body.translation();
    const dx = q.x - p.x, dz = q.z - p.z, d = Math.hypot(dx, dz);
    if (d > UG.slamR) continue;
    const k = Math.sqrt(1 - d / UG.slamR);
    const ux = d > 0.01 ? dx / d : 1, uz = d > 0.01 ? dz / d : 0;
    const ov = o.body.linvel();
    o.body.setLinvel(v3(ov.x + ux * UG.slamPush * k, Math.max(ov.y, 0) + 4 + 4 * k, ov.z + uz * UG.slamPush * k), true);
    o.kickLean({ x: ux, z: uz }, 0.4 * k);
  }
  sim.events.push({ type: 'ultSlam', top: t, id: m.id, hit: !!m.hitTarget, target: m.hitTarget || null, pos: { x: p.x, y: p.y, z: p.z } });
  endMove(sim, t, 'done');
}

// the guillotine comes down on (or right beside) its target: a critical strike, then the slam
function landingStrike(sim, att, vic, m) {
  m.hitTarget = vic;
  vic.ultCapUntil = sim.time + 1.0;
  vic.ultCapLock = vic.lock; // a fresh top can't be burst by this alone
  vic.addHit(30 * vic.body.mass(), att, 1.5, true);
  const q = vic.body.translation();
  sim.events.push({ type: 'moveHit', top: att, target: vic, id: m.id, pos: { x: q.x, y: q.y + vic.meta.height * 0.6, z: q.z } });
  sim.events.push({ type: 'critical', target: vic, attacker: att, pos: { x: q.x, y: q.y + vic.meta.height * 0.4, z: q.z } });
  slam(sim, att, m);
}

// contact between two tops while one is mid-move. ta / tb: the twist results applied to a / b.
// a LANDED comet shouldn't wreck the comet: the striker braces for the crash. For a moment it takes only
// a fraction of the burst damage from contacts, and it keeps its spin through the crash and the
// wall bounces that follow the knock-back.
function cometBrace(sim, att) {
  att.braceUntil = sim.time + CH.brace;
  att.braceK = CH.braceDmg;
  att.braceCap = CH.braceCap;
  att.spinShieldUntil = sim.time + CH.spinShield;
}

// Awakened Blade: the whole ultimate can't take a fresh top past 60% of its gauge (the lock it had
// when the ultimate first touched it is remembered for the whole 6 s)
export function awakenedCap(sim, att, vic) {
  const m = att.move;
  if (!m || m.id !== 'awakenedBlade') return;
  m.capLock = m.capLock || new Map();
  if (!m.capLock.has(vic)) m.capLock.set(vic, vic.lock);
  vic.ultCapLock = m.capLock.get(vic);
  vic.ultCapUntil = sim.time + 0.5;
}

export function moveHitMods(sim, a, b, ta, tb) {
  // IRON COUNTER first: a top in its parry window reflects whatever hits it (except the guillotine)
  for (const [def, att, twDef, twAtt] of [[a, b, ta, tb], [b, a, tb, ta]]) {
    const m = def.move;
    if (!m || m.id !== 'ironCounter' || m.phase !== 'stance') continue;
    if (att.move?.id === 'crimsonGuillotine') continue; // ultimates beat specials
    const pd = def.body.translation(), pa = att.body.translation(), va = att.vPre || att.body.linvel();
    const dx = pa.x - pd.x, dz = pa.z - pd.z, dl = Math.hypot(dx, dz) || 1;
    const ux = dx / dl, uz = dz / dl;
    const closing = -(va.x * ux + va.z * uz); // attacker's speed toward the defender
    if (closing < 3 && !att.cometStrike) continue; // a gentle touch isn't an attack to parry
    twDef.twist = 0;
    twDef.crit = false;
    twAtt.twist *= CT.twist;
    // the counter strikes back: the faster they came in, the harder it bounces back on them
    att.addHit((18 + Math.max(0, closing) * 0.6) * att.body.mass(), def, CT.twist, false);
    att.moveHitAt = sim.time; // scored as a special
    att.cometStrike = null; // a comet that ran into a counter deals nothing
    if (att.move) endMove(sim, att, 'countered');
    const sp = CT.knock + Math.max(0, closing) * 0.4;
    att.counterKnock = { x: ux * sp, z: uz * sp };
    def.moveImmuneUntil = sim.time + 0.4;
    def.counterKnock = { x: 0, y: 0, z: 0 }; // the defender stays planted
    sim.events.push({ type: 'counter', top: def, target: att, pos: { x: (pd.x + pa.x) / 2, y: pd.y + def.meta.height * 0.7, z: (pd.z + pa.z) / 2 } });
    endMove(sim, def, 'done');
    return; // this contact is settled
  }
  for (const [att, vic, tw] of [[a, b, tb], [b, a, ta]]) {
    const m = att.move;
    const cs = att.cometStrike;
    if (cs && cs.vic === vic && sim.time < cs.until) {
      att.cometStrike = null;
      tw.twist *= CH.twist;
      vic.moveHitAt = sim.time;
      cometBrace(sim, att);
      const q = vic.body.translation();
      sim.events.push({ type: 'moveHit', top: att, target: vic, id: 'ripperCharge', pos: { x: q.x, y: q.y + vic.meta.height * 0.6, z: q.z } });
      continue;
    }
    if (!m) continue;
    if (m.id === 'ripperCharge' && m.phase === 'go') {
      tw.twist *= CH.twist;
      vic.moveHitAt = sim.time; // scored as a special (higher per-hit cap)
      cometBrace(sim, att);
      const q = vic.body.translation();
      sim.events.push({ type: 'moveHit', top: att, target: vic, id: m.id, pos: { x: q.x, y: q.y + vic.meta.height * 0.6, z: q.z } });
      endMove(sim, att, 'hit'); // the physics resolves the (huge) knock-back from the charge speed
    } else if (m.id === 'crimsonGuillotine' && m.phase === 'dive' && !m.hitTarget) {
      tw.crit = true; // came straight down past its layer edge: always a critical
      const own = att === a ? ta : tb; // the dropper takes nothing from this contact
      own.twist = 0;
      own.crit = false;
      m.hitTarget = vic;
      vic.ultCapUntil = sim.time + 1.0;
      vic.ultCapLock = vic.lock; // a fresh top can't be burst by this alone
      const q = vic.body.translation();
      sim.events.push({ type: 'moveHit', top: att, target: vic, id: m.id, pos: { x: q.x, y: q.y + vic.meta.height * 0.6, z: q.z } });
      slam(sim, att, m);
    }
  }
}
