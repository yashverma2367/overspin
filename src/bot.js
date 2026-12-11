// Simple bot: hunt the nearest opponent, flank, dash when lined up, stay off the edge.
// Navigation: steer around walls/pillars (ray checks), get through the rim wall via a gap
// (or ram a new one), and back off when it keeps bumping into the same wall.
import { MAP_HALF } from './sim.js';
import { BOWL_R, GROUND_HALF } from './terrain.js';
import { moveDef, SPECIAL_COST, ULT_COST } from './moves.js';

const RING = BOWL_R + 1.5; // centre line of the brick rim wall (2 thick)
const OUT_LANE = RING + 9; // the corridor between the rim wall and the outer fence
const AVOID = [25, 50, 75, 100, 130].map((d) => (d * Math.PI) / 180);
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

export class Bot {
  constructor(top, skill = 0.7) {
    this.top = top;
    this.skill = skill;
    this.orbit = Math.random() < 0.5 ? 1 : -1;
    this.retarget = 0;
    this.avoidSide = 1; // which way we're currently detouring around an obstacle
    this.avoidAng = 0;
    this.avoidT = 0; // ray checks are throttled
    this.wallHits = []; // recent wall bumps (stuck detection)
    this.lastWallT = -1;
    this.unstick = 0;
    this.unstickDir = null;
    this.ram = 0; // >0: backing off for a run-up at the rim wall
  }

  // clash-lock dial: the bot's own strike each lap. 0 miss, 1 good, 2 perfect
  // (better bots hit more often; every lap is faster, so everyone misses more later on)
  lockStrike(lap) {
    const r = Math.random() + (lap - 1) * 0.05;
    const perfect = 0.08 + 0.3 * this.skill, good = perfect + 0.32 + 0.2 * this.skill;
    return r < perfect ? 2 : r < good ? 1 : 0;
  }

  think(dt, tops) {
    const me = this.top;
    if (me.state !== 'spinning') return null;
    const p = me.body.translation();
    const v = me.body.linvel();
    const r = Math.hypot(p.x, p.z);
    const outside = r > RING;

    // stuck detection: several wall bumps in a short time -> peel away from that wall for a bit
    const lw = me.lastWall;
    if (lw && lw.t !== this.lastWallT) {
      this.lastWallT = lw.t;
      const now = lw.t;
      this.wallHits = this.wallHits.filter((t) => now - t < 2.5);
      this.wallHits.push(now);
      if (this.wallHits.length >= 3 && this.ram <= 0) {
        this.wallHits = [];
        this.unstick = 0.9;
        // away from the wall and along it
        this.unstickDir = { x: -lw.normal.x - lw.normal.z * this.orbit, z: -lw.normal.z + lw.normal.x * this.orbit };
        this.orbit *= -1;
      }
    }
    // an ultimate hanging over me: better bots dash out from under it (decided once per attempt)
    const threat = tops.find((t) => t !== me && t.move && t.move.id === 'crimsonGuillotine' && t.move.target === me && t.move.phase === 'dive');
    if (threat) {
      if (this.dodgeFor !== threat.move) {
        this.dodgeFor = threat.move;
        this.dodgeGo = Math.random() < this.skill * 0.35; // reacting to the drop is hard
        this.dodgeDir = Math.random() < 0.5 ? 1 : -1;
      }
      if (this.dodgeGo) {
        const q = threat.body.translation();
        const ax = -(q.z - p.z) * this.dodgeDir || 1, az = (q.x - p.x) * this.dodgeDir;
        return { x: ax, z: az, dash: true, dashDir: { x: ax, z: az } };
      }
    }
    if (this.unstick > 0) {
      this.unstick -= dt;
      return this._steer(this.unstickDir.x, this.unstickDir.z, v, 20, false, null);
    }

    let target = null;
    let best = Infinity;
    for (const t of tops) {
      if (t === me || t.state !== 'spinning') continue;
      const q = t.body.translation();
      const d = Math.hypot(q.x - p.x, q.z - p.z);
      if (d < best) {
        best = d;
        target = t;
      }
    }
    if (!target) return { x: -p.x * 0.2, z: -p.z * 0.2, dash: false };

    this.retarget -= dt;
    if (this.retarget <= 0) {
      this.retarget = 1.5 + Math.random() * 2;
      if (Math.random() < 0.3) this.orbit *= -1;
    }

    const q = target.body.translation();
    const fx = p.x + v.x * 0.7, fz = p.z + v.z * 0.7;
    if (outside && Math.max(Math.abs(fx), Math.abs(fz)) > GROUND_HALF - 8) {
      // too close to the outer fence: swing back into the corridor (along the ring, not into it)
      const a = Math.atan2(p.z, p.x);
      return this._steer(Math.cos(a) * OUT_LANE - p.x, Math.sin(a) * OUT_LANE - p.z, v, 20, false, null);
    }
    // target on the other side of the rim wall: go round to a gap (or make one)
    if (outside !== Math.hypot(q.x, q.z) > RING) return this._crossRing(dt, p, v, q, outside);
    this.ram = 0;
    // same side: don't run up into the rim wall
    if (!outside && Math.hypot(fx, fz) > MAP_HALF - 6) return { x: -fx, z: -fz, dash: false };

    const tv = target.body.linvel();
    // lead the target a little
    const lead = 0.25 * this.skill;
    const dx = q.x + tv.x * lead - p.x;
    const dz = q.z + tv.z * lead - p.z;
    const d = Math.hypot(dx, dz) || 1;
    let x = dx / d;
    let z = dz / d;
    // flank at mid range so hits land on the side, not head-on
    if (d > 4 && d < 12) {
      x += -dz / d * 0.6 * this.orbit;
      z += dx / d * 0.6 * this.orbit;
    }
    // low on spin? play keep-away (stamina type behaviour)
    if (me.spinFrac() < 0.25 && target.spinFrac() > me.spinFrac()) {
      x = -x;
      z = -z;
    }
    // detour if a wall/pillar is in the way (but not past the target itself)
    [x, z] = this._avoid(dt, p, v, x, z, d - 1);
    // dash at the target when close (dash homes in on them like the player's locked dash)
    const speedTowards = (v.x * dx + v.z * dz) / d;
    const dash = d < 9 && speedTowards > -4 && Math.random() < 0.02 * this.skill;
    const out = this._steer(x, z, v, 26, dash, dash ? { x: dx, z: dz } : null);
    // special / ultimate: ultimate when the meter is full and the target's in range; the special at
    // mid range (a straight charge needs some run-up). Called a few times a second, not every step.
    const mt = me.meter || 0;
    const quake = moveDef(me, 'ult')?.id === 'titanQuake';
    const ultId = moveDef(me, 'ult')?.id;
    // still air: someone close enough to punish; awakened blade: close enough to go hunting with it
    const ultRange = quake ? 19 : ultId === 'stillAir' ? 22 : ultId === 'awakenedBlade' ? 25 : 40;
    if (moveDef(me, 'ult') && mt >= ULT_COST && d < ultRange && Math.random() < (quake ? 0.015 : 0.006) * this.skill) {
      out.move = 'ult';
      out.target = target;
    } else if (moveDef(me, 'special')?.id === 'galeVeil') {
      // raise the veil when a fight is about to happen: an enemy close, or one winding up a move nearby
      if (mt >= SPECIAL_COST && !me.move) {
        const danger = tops.some((t) => {
          if (t === me || t.state !== 'spinning' || !t.body) return false;
          const q2 = t.body.translation(), dd = Math.hypot(p.x - q2.x, p.z - q2.z);
          return (t.move && dd < 40) || dd < 10;
        });
        if (danger && Math.random() < 0.02 * this.skill) out.move = 'special';
      }
    } else if (moveDef(me, 'special')?.id === 'ironCounter') {
      // a counter is a reaction: parry a comet coming at me, or a fast charge about to land
      if (mt >= SPECIAL_COST) {
        const incoming = tops.find((t) => {
          if (t === me || t.state !== 'spinning' || !t.body) return false;
          const q2 = t.body.translation(), v2 = t.body.linvel();
          const ddx = p.x - q2.x, ddz = p.z - q2.z, dd = Math.hypot(ddx, ddz) || 1;
          const toward = (v2.x * ddx + v2.z * ddz) / dd;
          if (t.move?.id === 'ripperCharge' && t.move.phase === 'go' && t.move.target === me) return dd < 22;
          return dd < 7 && toward > 16;
        });
        if (incoming && this.parryFor !== incoming) {
          this.parryFor = incoming; // decide once per approach
          if (Math.random() < 0.45 + this.skill * 0.4) {
            out.move = 'special';
            out.target = incoming;
          }
        } else if (!incoming) this.parryFor = null;
      }
    } else if (moveDef(me, 'special') && mt >= SPECIAL_COST && mt < 0.9 && d > 7 && d < (moveDef(me, 'special').id === 'swordDance' ? 28 : 90) && Math.random() < 0.006 * this.skill) {
      out.move = 'special';
      out.target = target;
      out.x = dx / d; // aim the charge at them
      out.z = dz / d;
    }
    return out;
  }

  // momentum-aware steering: push toward the velocity we WANT, not the direction we want.
  // (the stick turns/brakes the current motion, so steering on the velocity error makes the
  // bot carve in and brake for the turn instead of overshooting and orbiting forever)
  _steer(x, z, v, wantSpeed, dash, dashDir) {
    const xl = Math.hypot(x, z) || 1;
    const ex = (x / xl) * wantSpeed - v.x, ez = (z / xl) * wantSpeed - v.z;
    const el = Math.hypot(ex, ez);
    if (el > 0.5) {
      x = ex / el;
      z = ez / el;
    }
    return { x, z, dash, dashDir };
  }

  // rotate (x,z) away from anything solid within the look-ahead
  _avoid(dt, p, v, x, z, maxDist = Infinity) {
    const sim = this.top.sim;
    if (!sim) return [x, z];
    this.avoidT -= dt;
    if (this.avoidT <= 0) {
      this.avoidT = 0.05;
      const l = Math.hypot(x, z) || 1;
      const ux = x / l, uz = z / l;
      const look = Math.max(1, Math.min(maxDist, 4 + Math.hypot(v.x, v.z) * 0.45));
      const w = this.top.meta.radius * 0.8;
      const clear = (a) => {
        const c = Math.cos(a), s = Math.sin(a);
        const dx = ux * c - uz * s, dz = ux * s + uz * c;
        // centre ray + one at each edge of the top
        for (const o of [0, -1, 1]) {
          const pp = { x: p.x - dz * w * o, y: p.y, z: p.z + dx * w * o };
          if (sim.rayBlock(pp, dx, dz, look) < look) return false;
        }
        return true;
      };
      if (clear(0)) this.avoidAng = 0;
      else {
        let found = null;
        for (const a of AVOID) {
          if (clear(a * this.avoidSide)) { found = a * this.avoidSide; break; }
          if (clear(-a * this.avoidSide)) { found = -a * this.avoidSide; this.avoidSide *= -1; break; }
        }
        this.avoidAng = found ?? Math.PI; // boxed in: turn around
      }
    }
    if (!this.avoidAng) return [x, z];
    const c = Math.cos(this.avoidAng), s = Math.sin(this.avoidAng);
    return [x * c - z * s, x * s + z * c];
  }

  // the target is on the other side of the rim wall
  _crossRing(dt, p, v, q, outside) {
    const sim = this.top.sim;
    const ap = Math.atan2(p.z, p.x), aq = Math.atan2(q.z, q.x);
    const r = Math.hypot(p.x, p.z) || 1;
    const gaps = sim ? sim.ringGaps() : [];
    const side = outside ? 1 : -1; // +1: we're outside
    // pick the gap that makes the shortest trip to the target
    let g = null, bestCost = Infinity;
    for (const a of gaps) {
      const cost = Math.abs(wrap(a - ap)) + 0.6 * Math.abs(wrap(aq - a));
      if (cost < bestCost) { bestCost = cost; g = a; }
    }
    // a gap far round the wall is slower than smashing a new hole (~2-3 s), unless we're right at it
    if (g !== null && Math.abs(wrap(g - ap)) * RING > 35 && this.ram === 0 && Math.abs(r - RING) > 3) g = null;
    if (g !== null) {
      this.ram = 0;
      const dA = wrap(g - ap);
      const at = (rad, a) => ({ x: Math.cos(a) * rad - p.x, z: Math.sin(a) * rad - p.z });
      let aim;
      if (Math.abs(dA) * RING < 4) {
        // lined up with the gap: go straight through it to the other side
        aim = at(RING - side * 9, g);
        return this._steer(aim.x, aim.z, v, 18, false, null);
      }
      if (outside) {
        // travel round the corridor in short hops so we never cut across the curved wall
        aim = at(OUT_LANE, ap + Math.sign(dA) * Math.min(Math.abs(dA), 0.2));
        // nearly there: line up radially in front of the gap
        if (Math.abs(dA) * RING < 12) aim = at(RING + 5, g);
      } else {
        aim = at(RING - 6, g); // inside the bowl a straight line to the gap is fine
      }
      let [x, z] = [aim.x, aim.z];
      [x, z] = this._avoid(dt, p, v, x, z);
      return this._steer(x, z, v, 24, false, null);
    }
    // no gap anywhere: make one. Back off for a run-up, then charge and dash into the wall.
    // From inside, first cross the bowl to the stretch of wall nearest the target and ram there
    // (from outside, ram right where we are: the target is somewhere inside the bowl anyway).
    if (!outside && this.ram === 0 && Math.abs(wrap(aq - ap)) * r > 10) {
      let x = Math.cos(aq) * (RING - 14) - p.x, z = Math.sin(aq) * (RING - 14) - p.z;
      [x, z] = this._avoid(dt, p, v, x, z);
      return this._steer(x, z, v, 26, false, null);
    }
    const toWall = { x: (-side * p.x) / r, z: (-side * p.z) / r }; // radial, toward the ring
    const gap = Math.abs(r - RING) - 1; // distance to the wall face
    const speedIn = v.x * toWall.x + v.z * toWall.z;
    if (this.ram <= 0 && gap < 5 && speedIn < 12) this.ram = 1; // too close/slow to break it: back off
    if (this.ram > 0) {
      if (gap > 11) this.ram = 0;
      else return this._steer(-toWall.x, -toWall.z, v, 20, false, null);
    }
    const dash = gap < 7 && speedIn > 10;
    return this._steer(toWall.x, toWall.z, v, 30, dash, dash ? toWall : null);
  }
}
