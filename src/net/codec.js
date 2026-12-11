// Wire formats.
//  Snapshot (host -> guests, unreliable, ~47 bytes per top): everything a guest needs to draw the
//  tops at one instant of host sim time, plus the clash lock and the cosmetic events since the last one.
//  Events: sim events with Top references swapped for roster slots, sent reliably unless cosmetic.
import { MOVESETS } from '../moves.js';

export const MSG_SNAP = 1;
const STATES = ['idle', 'spinning', 'burst', 'out', 'spunout'];
const MOVE_IDS = ['', ...Object.values(MOVESETS).flatMap((m) => [m.special.id, m.ult.id])];
const PHASES = ['', 'windup', 'go', 'rise', 'hang', 'dive', 'stance', 'hop', 'veil', 'still', 'slash', 'strike', 'recoil', 'awake', 'whiff', 'done', 'beats'];
const NONE = 255;

// high-rate, purely visual: losing one costs a spark, so they ride the unreliable snapshots
export const COSMETIC = new Set(['grind', 'scrape', 'rail', 'moveTrail', 'bladeGlow', 'veilWind']);

const enc = new TextEncoder();
const dec = new TextDecoder();
const i16 = (v, k) => Math.max(-32767, Math.min(32767, Math.round(v * k)));

// tops: array indexed by slot (game.tops). lock: sim.clashLock or null. cosmetic: packed events
// ackOf(top) -> [input seq the host last applied for that top's driver, steps it has run it for]
export function encodeSnapshot(round, simTime, tops, lock, cosmetic, ackOf = () => [0, 0]) {
  const ev = cosmetic.length ? enc.encode(JSON.stringify(cosmetic)) : null;
  const size = 1 + 1 + 8 + 1 + 1 + (lock ? 2 + 24 : 0) + tops.length * 47 + 2 + (ev ? ev.length : 0);
  const buf = new ArrayBuffer(size);
  const d = new DataView(buf);
  let o = 0;
  d.setUint8(o++, MSG_SNAP);
  d.setUint8(o++, round & 255);
  d.setFloat64(o, simTime, true), (o += 8);
  d.setUint8(o++, tops.length);
  d.setUint8(o++, lock ? 1 : 0);
  const slot = (t) => tops.indexOf(t);
  if (lock) {
    d.setUint8(o++, slot(lock.a));
    d.setUint8(o++, slot(lock.b));
    for (const v of [lock.mid.x, lock.mid.y, lock.mid.z, lock.dir.x, lock.dir.z, lock.meter]) d.setFloat32(o, v, true), (o += 4);
  }
  tops.forEach((t, i) => {
    const b = t.body;
    d.setUint8(o++, i);
    d.setUint8(o++, Math.max(0, STATES.indexOf(t.state)));
    d.setUint8(o++, (b ? 1 : 0) | (simTime < (t.stunUntil ?? -1) ? 2 : 0));
    if (b) {
      const p = b.translation(), q = b.rotation(), v = b.linvel(), w = b.angvel();
      d.setFloat32(o, p.x, true), d.setFloat32(o + 4, p.y, true), d.setFloat32(o + 8, p.z, true), (o += 12);
      for (const c of [q.x, q.y, q.z, q.w]) d.setInt16(o, i16(c, 32767), true), (o += 2);
      for (const c of [v.x, v.y, v.z, w.x, w.y, w.z]) d.setInt16(o, i16(c, 100), true), (o += 2);
    } else o += 12 + 8 + 12;
    d.setUint16(o, Math.min(65535, Math.round((t.lock || 0) * 1000)), true), (o += 2);
    d.setUint8(o++, Math.round(Math.max(0, Math.min(1, t.meter || 0)) * 255));
    d.setUint8(o++, t.railing == null ? NONE : t.railing);
    const m = t.move;
    d.setUint8(o++, m ? Math.max(0, MOVE_IDS.indexOf(m.id)) : 0);
    d.setUint8(o++, m ? Math.max(0, PHASES.indexOf(m.phase)) : 0);
    d.setInt8(o++, m?.dir ? Math.round(Math.max(-1, Math.min(1, m.dir.x)) * 127) : 0);
    d.setInt8(o++, m?.dir ? Math.round(Math.max(-1, Math.min(1, m.dir.z)) * 127) : 0);
    const tg = m?.target ? slot(m.target) : -1;
    d.setUint8(o++, tg < 0 ? NONE : tg);
    const [seq, steps] = ackOf(t);
    d.setUint16(o, seq & 0xffff, true), (o += 2);
    d.setUint8(o++, Math.min(255, steps));
  });
  d.setUint16(o, ev ? ev.length : 0, true), (o += 2);
  if (ev) new Uint8Array(buf, o, ev.length).set(ev);
  return buf;
}

export function decodeSnapshot(buf) {
  const d = new DataView(buf);
  let o = 1;
  const round = d.getUint8(o++);
  const time = d.getFloat64(o, true);
  o += 8;
  const n = d.getUint8(o++);
  const hasLock = d.getUint8(o++);
  let lock = null;
  if (hasLock) {
    const a = d.getUint8(o++), b = d.getUint8(o++);
    const f = [];
    for (let k = 0; k < 6; k++) f.push(d.getFloat32(o, true)), (o += 4);
    lock = { a, b, mid: { x: f[0], y: f[1], z: f[2] }, dir: { x: f[3], y: 0, z: f[4] }, meter: f[5] };
  }
  const tops = [];
  for (let k = 0; k < n; k++) {
    const s = { slot: d.getUint8(o++), state: STATES[d.getUint8(o++)] || 'idle' };
    const fl = d.getUint8(o++);
    s.body = !!(fl & 1);
    s.stunned = !!(fl & 2);
    s.p = { x: d.getFloat32(o, true), y: d.getFloat32(o + 4, true), z: d.getFloat32(o + 8, true) };
    o += 12;
    const q = [];
    for (let c = 0; c < 4; c++) q.push(d.getInt16(o, true) / 32767), (o += 2);
    const len = Math.hypot(...q) || 1;
    s.q = { x: q[0] / len, y: q[1] / len, z: q[2] / len, w: q[3] / len };
    const vw = [];
    for (let c = 0; c < 6; c++) vw.push(d.getInt16(o, true) / 100), (o += 2);
    s.v = { x: vw[0], y: vw[1], z: vw[2] };
    s.w = { x: vw[3], y: vw[4], z: vw[5] };
    s.lock = d.getUint16(o, true) / 1000;
    o += 2;
    s.meter = d.getUint8(o++) / 255;
    const rail = d.getUint8(o++);
    s.railing = rail === NONE ? null : rail;
    const mid = d.getUint8(o++), ph = d.getUint8(o++);
    const dx = d.getInt8(o++) / 127, dz = d.getInt8(o++) / 127;
    const tg = d.getUint8(o++);
    s.move = mid ? { id: MOVE_IDS[mid], phase: PHASES[ph] || '', dir: { x: dx, z: dz }, target: tg === NONE ? -1 : tg } : null;
    s.ack = d.getUint16(o, true);
    s.ackSteps = d.getUint8(o + 2);
    o += 3;
    tops.push(s);
  }
  const evLen = d.getUint16(o, true);
  o += 2;
  const cosmetic = evLen ? JSON.parse(dec.decode(new Uint8Array(buf, o, evLen))) : [];
  return { round, time, tops, lock, cosmetic };
}

// ---------------------------------------------------------------- events
const isTop = (v) => v && typeof v === 'object' && v.meta && v.pieces && 'spinDir' in v;
function pack(v, slotOf, depth) {
  if (v == null || typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') return v;
  if (isTop(v)) return { $t: slotOf(v) };
  if (depth > 3 || typeof v !== 'object') return undefined;
  if (Array.isArray(v)) return v.map((x) => pack(x, slotOf, depth + 1));
  if (typeof v.x === 'number' && typeof v.z === 'number' && Object.keys(v).length <= 4) return { x: v.x, y: v.y ?? 0, z: v.z };
  const out = {};
  for (const [k, x] of Object.entries(v)) {
    const p = pack(x, slotOf, depth + 1);
    if (p !== undefined) out[k] = p;
  }
  return out;
}
// e: a sim event. time: host sim time it happened at
export function packEvent(e, slotOf, time) {
  const out = { st: time };
  for (const [k, v] of Object.entries(e)) {
    if (k === 'broken') out.broken = v.map((b) => b.brick.id); // smashed bricks: ids, the guest smashes its own copies
    else {
      const p = pack(v, slotOf, 0);
      if (p !== undefined) out[k] = p;
    }
  }
  return out;
}
function unpack(v, tops) {
  if (v == null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map((x) => unpack(x, tops));
  if ('$t' in v) return tops[v.$t] || null;
  const out = {};
  for (const [k, x] of Object.entries(v)) out[k] = unpack(x, tops);
  return out;
}
export const unpackEvent = (e, tops) => unpack(e, tops);
