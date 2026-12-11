// Guest-side prediction of YOUR OWN top, so it answers your keys at once instead of a round trip later.
//
// The guest runs a private copy of the game's physics (same Sim, same map) holding your top plus a
// stand-in for every other top. Each step:
//   - the stand-ins are put where the other tops are drawn (so you bounce off what you see)
//   - your top is stepped with your current controls, exactly like the host steps it
//   - the step is recorded: which input it used, and your top's full state afterwards
// Every step has a tick number; the host runs exactly one of our ticks per step (from a small buffer
// that soaks up network jitter) and each snapshot says which tick it had just run. We look up our own
// state after that same tick. If it matches, nothing happens. If not (usually a collision the
// host saw differently), we rewind to that point with the host's state and replay every input since.
// The jump between the old and new prediction is carried as a visual offset that fades out in ~100 ms
// (quicker for big ones), so corrections glide instead of snapping. A stand-in that touches your top is
// left to the copy's own physics for a moment, so it gets knocked back like the real one instead of
// acting like a wall that can't move.
// The host still decides everything that matters (hits, lock damage, bursts, scores): this copy's
// damage is switched off and its events are ignored, apart from your dash (played at once).
import { Sim, STEP } from '../sim.js';

const SKIP = new Set(['R', 'world', 'sim', 'body', 'pieces', 'meta', 'colliderHandles', 'pieceBodies', 'colliderRole', 'pointHandles', 'ledger', 'episode', 'collisionGroups', 'roster', 'hitBy', 'lastClash', 'lastWall', 'move', 'lock', 'state', 'name', 'bey', 'spinDir', 'id', 'isBot']);
const MAX_HIST = 240; // ~1.3 s of steps
const NO_BURST = -1e6; // the copy never bursts anyone: damage is the host's call
const CONTACT_FREE = 0.3; // after touching another top, its stand-in moves on its own physics this long

// the top's own per-step state (numbers, flags, small vectors, the running move)
function saveFields(t) {
  const f = {};
  for (const k of Object.keys(t)) {
    if (SKIP.has(k)) continue;
    const v = t[k];
    if (v == null || typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string') f[k] = v;
    else if (typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype && typeof v.x === 'number') f[k] = { ...v };
  }
  if (t.move) {
    const m = {};
    for (const [k, v] of Object.entries(t.move)) m[k] = v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype ? { ...v } : v;
    f.move = m;
  } else f.move = null;
  return f;
}
function loadFields(t, f) {
  for (const [k, v] of Object.entries(f)) {
    if (k === 'move') continue;
    t[k] = v && typeof v === 'object' ? { ...v } : v;
  }
  if (f.move) {
    const m = {};
    for (const [k, v] of Object.entries(f.move)) m[k] = v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype ? { ...v } : v;
    t.move = m;
  } else t.move = null;
}
const pose = (b) => {
  const p = b.translation(), q = b.rotation(), v = b.linvel(), w = b.angvel();
  return { p: { x: p.x, y: p.y, z: p.z }, q: { x: q.x, y: q.y, z: q.z, w: q.w }, v: { x: v.x, y: v.y, z: v.z }, w: { x: w.x, y: w.y, z: w.z } };
};
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

export class Predictor {
  constructor(R) {
    this.sim = new Sim(R);
    this.on = false;
    this.me = null;
    this.mySlot = -1;
    this.hist = [];
    this.acc = 0;
    this.err = { x: 0, y: 0, z: 0 };
    this.lastSnap = -1;
    this.freeUntil = []; // slot -> sim time: stand-in in contact with us, left to its own physics
    this.stats = { steps: 0, checks: 0, corrections: 0, replayed: 0, maxErr: 0 };
  }

  // a new round: same roster as the real game; everyone else is a stand-in (no gravity, placed each step)
  setRound(roster, mySlot) {
    const S = this.sim;
    S.clearTops();
    S.stillAir = null;
    roster.forEach((r, i) => {
      const t = S.addTop({ bey: r.bey, spinDir: r.spinDir, name: r.name, isBot: true }); // bots never start clash locks
      t.spawn({ x: 0, y: -500 - i * 10, z: 0 });
      if (i !== mySlot) t.body.setGravityScale(0, true);
    });
    this.me = S.tops[mySlot];
    this.mySlot = mySlot;
    this.stop();
  }
  // a fresh arena (match start) / bricks the host smashed
  reviveAll() {
    this.sim.terrain.reviveAll();
  }
  smash(ids, dir, speed) {
    const T = this.sim.terrain;
    T.smashIds(ids, dir, speed, this.sim.time);
    for (const d of T.debris) T._removeDebris(d); // rubble is only drawn by the real game
    T.debris = [];
  }

  stop() {
    this.on = false;
    this.hist = [];
    this.acc = 0;
    this.freeUntil = [];
  }

  // take over from the drawn (interpolated) top: start at the host's latest state, keep the drawn
  // position as an offset so the switch is invisible
  start(s, shownP, meter) {
    const b = this.me.body;
    b.setTranslation(s.p, true);
    b.setRotation(s.q, true);
    b.setLinvel(s.v, true);
    b.setAngvel(s.w, true);
    b.setGravityScale(1, true);
    this.me.state = 'spinning';
    this.me.move = null;
    this.me.railing = s.railing;
    this.me.meter = meter;
    this.me.dashCooldown = 0;
    this.err = shownP ? { x: shownP.x - s.p.x, y: shownP.y - s.p.y, z: shownP.z - s.p.z } : { x: 0, y: 0, z: 0 };
    if (Math.hypot(this.err.x, this.err.y, this.err.z) > 20) this.err = { x: 0, y: 0, z: 0 };
    this.hist = [];
    this.acc = 0;
    this.on = true;
  }

  // puppets: [{ p, q, v, w } | null] by slot (null = not in play)
  _place(puppets, stillOwner, stunned) {
    const S = this.sim;
    S.tops.forEach((t, i) => {
      t.lock = NO_BURST;
      if (i === this.mySlot) return;
      if ((this.freeUntil[i] ?? -1) > S.time && t.state === 'spinning') return; // in contact: let it be knocked about
      const st = puppets[i];
      if (!st) {
        t.state = 'idle';
        t.body.setTranslation({ x: 0, y: -500 - i * 10, z: 0 }, true);
        t.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        return;
      }
      t.state = 'spinning';
      t.move = null;
      t.body.setTranslation(st.p, true);
      t.body.setRotation(st.q, true);
      t.body.setLinvel(st.v, true);
      t.body.setAngvel(st.w, true);
    });
    // another top's Still Air slows us here too
    S.stillAir = stillOwner >= 0 && stillOwner !== this.mySlot && puppets[stillOwner] ? { owner: S.tops[stillOwner], until: Infinity } : this.me.move?.id === 'stillAir' ? S.stillAir : null;
    if (stunned) this.me.stunUntil = S.time + STEP * 2;
  }

  _step(input, seq, puppets, still, stunned, live) {
    const S = this.sim;
    this._place(puppets, still, stunned);
    const inp = input ? { ...input, target: input.target >= 0 ? S.tops[input.target] : null } : null;
    S.step(new Map(inp ? [[this.me, inp]] : []));
    let dashed = false;
    for (const e of S.events) {
      if (e.type === 'dash' && e.top === this.me) dashed = true;
      if ((e.type === 'clash' || e.type === 'grind') && (e.a === this.me || e.b === this.me)) {
        const o = e.a === this.me ? e.b : e.a;
        const i = S.tops.indexOf(o);
        if (i >= 0) this.freeUntil[i] = S.time + CONTACT_FREE;
      }
    }
    S.events.length = 0;
    this.stats.steps++;
    if (live) this.hist.push({ seq, input, puppets, still, stunned, simTime: S.time, f: saveFields(this.me), ...pose(this.me.body), ...this._others() });
    if (this.hist.length > MAX_HIST) this.hist.shift();
    return dashed;
  }

  // the stand-ins in contact (moving on their own) and their state, so a replay can start from it
  _others() {
    const S = this.sim, free = [...this.freeUntil], pp = [];
    S.tops.forEach((t, i) => {
      if (i !== this.mySlot && (free[i] ?? -1) > S.time) pp[i] = pose(t.body);
    });
    return { free, pp };
  }

  // one fixed step with the controls for input tick `tick`; returns true if you dashed
  stepTick(input, tick, puppets, still, stunned) {
    if (!this.on) return false;
    return this._step(input, tick, puppets, still, stunned, true);
  }
  // the correction offset fades out (~100 ms)
  // (a big one, like a knock we didn't see coming, glides in quicker so it reads as the knock)
  decay(dt) {
    const f = Math.exp(-dt * (10 + 4 * Math.min(5, Math.hypot(this.err.x, this.err.y, this.err.z))));
    this.err.x *= f;
    this.err.y *= f;
    this.err.z *= f;
  }

  // a snapshot arrived: s = our top in it; s.ack = the last of our input ticks the host had run
  reconcile(s, meter) {
    if (!this.on || !this.hist.length) return;
    const H = this.hist;
    const first = H.findIndex((h) => h.seq === s.ack);
    if (first < 0) {
      // the host hasn't caught up to our first recorded input yet (normal for a round trip after we
      // start): wait. Only if we've filled the whole history without a match (a long stall) start over.
      const behind = (H[0].seq - s.ack) & 0xffff;
      if (behind > 0 && behind < 32768 && H.length < MAX_HIST) return;
      this.start(s, this.shown(), meter);
      return;
    }
    const idx = first + Math.max(1, s.ackSteps) - 1;
    if (idx >= H.length) return; // the host is ahead of what we've simulated (can't compare yet)
    const h = H[idx];
    this.stats.checks++;
    const e = dist(h.p, s.p), ev = dist(h.v, s.v);
    if (e < 0.06 && ev < 0.6) {
      H.splice(0, idx); // agreed: h is now the base for the next check
      return;
    }
    // a rewind replays every step since: at most one every 50 ms (the next snapshot checks again)
    const now = performance.now();
    if (now - (this.lastFix || 0) < 50) return;
    this.lastFix = now;
    H.splice(0, idx);
    this.stats.corrections++;
    this.stats.maxErr = Math.max(this.stats.maxErr, e);
    (this.stats.log ||= []).push({ e: +e.toFixed(3), ev: +ev.toFixed(2), dy: +(h.p.y - s.p.y).toFixed(3), hv: +Math.hypot(h.v.x, h.v.z).toFixed(1), sv: +Math.hypot(s.v.x, s.v.z).toFixed(1), steps: s.ackSteps, n: H.length, dashed: H.some((r) => r.input?.dash) });
    if (this.stats.log.length > 40) this.stats.log.shift();
    const before = this.me.body.translation();
    const b0 = { x: before.x, y: before.y, z: before.z };
    // rewind to that step with the host's word for it, then replay our inputs since
    const S = this.sim;
    loadFields(this.me, h.f);
    this.me.state = 'spinning';
    this.me.meter = meter;
    this.me.railing = s.railing;
    const b = this.me.body;
    b.setTranslation(s.p, true);
    b.setRotation(s.q, true);
    b.setLinvel(s.v, true);
    b.setAngvel(s.w, true);
    S.time = h.simTime;
    this.freeUntil = [...(h.free || [])];
    (h.pp || []).forEach((st, i) => {
      if (!st) return;
      const o = S.tops[i].body;
      o.setTranslation(st.p, true);
      o.setRotation(st.q, true);
      o.setLinvel(st.v, true);
      o.setAngvel(st.w, true);
    });
    Object.assign(H[0], { f: saveFields(this.me), ...pose(b) });
    for (let i = 1; i < H.length; i++) {
      const r = H[i];
      this._step(r.input, r.seq, r.puppets, r.still, r.stunned, false);
      Object.assign(r, { simTime: S.time, f: saveFields(this.me), ...pose(b), ...this._others() });
      this.stats.replayed++;
    }
    const after = b.translation();
    this.err.x += b0.x - after.x;
    this.err.y += b0.y - after.y;
    this.err.z += b0.z - after.z;
    if (Math.hypot(this.err.x, this.err.y, this.err.z) > 20) this.err = { x: 0, y: 0, z: 0 }; // a real teleport: take it
  }

  // where to draw our top this frame
  shown() {
    if (!this.on) return null;
    const p = this.me.body.translation();
    return { x: p.x + this.err.x, y: p.y + this.err.y, z: p.z + this.err.z };
  }
}
