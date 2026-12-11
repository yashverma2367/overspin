// Guest-side snapshot buffer: draws the host's world a little in the past, between two real
// snapshots, so nothing is ever guessed (and so nothing ever has to snap back).
//  - position: cubic Hermite through both snapshots using their velocities, so fast curved orbits
//    stay round instead of turning into straight zig-zags
//  - rotation: shortest-path slerp; spin rate (angular velocity) is blended
//  - if the next snapshot is late, keep moving on the last velocity for up to 0.1 s; when real data
//    arrives the difference is blended away over a few frames (see Smoother), never snapped
const MAX_EXTRAP = 0.1;

export class SnapBuffer {
  constructor() {
    this.snaps = [];
    this.round = -1;
  }
  reset(round) {
    this.round = round & 255;
    this.snaps = [];
  }
  push(s) {
    if (s.round !== this.round) return false;
    const a = this.snaps;
    if (a.length && s.time <= a[a.length - 1].time) {
      // out of order (unreliable channel): slot it in, drop duplicates
      if (a.some((x) => x.time === s.time)) return false;
      a.push(s);
      a.sort((x, y) => x.time - y.time);
    } else a.push(s);
    const newest = a[a.length - 1].time;
    while (a.length > 2 && newest - a[0].time > 1.5) a.shift();
    return true;
  }
  // -> { a, b, k, T, extra } : draw at a + (b - a) * k; extra > 0 = seconds past the newest snapshot
  sample(t) {
    const a = this.snaps;
    if (!a.length) return null;
    if (t <= a[0].time) return { a: a[0], b: null, k: 0, T: 0, extra: 0 };
    for (let i = a.length - 1; i >= 0; i--) {
      if (a[i].time <= t) {
        const s0 = a[i], s1 = a[i + 1];
        if (!s1) return { a: s0, b: null, k: 0, T: 0, extra: Math.min(MAX_EXTRAP, t - s0.time) };
        const T = s1.time - s0.time;
        return { a: s0, b: s1, k: T > 0 ? (t - s0.time) / T : 1, T, extra: 0 };
      }
    }
    return null;
  }
}

const lerp = (a, b, k) => a + (b - a) * k;

export function hermite(p0, v0, p1, v1, T, k) {
  if (T > 0.12) {
    // a long gap (lost packets): the velocities no longer describe the path, go straight
    return { x: lerp(p0.x, p1.x, k), y: lerp(p0.y, p1.y, k), z: lerp(p0.z, p1.z, k) };
  }
  const k2 = k * k, k3 = k2 * k;
  const h00 = 2 * k3 - 3 * k2 + 1, h10 = k3 - 2 * k2 + k, h01 = -2 * k3 + 3 * k2, h11 = k3 - k2;
  return {
    x: h00 * p0.x + h10 * T * v0.x + h01 * p1.x + h11 * T * v1.x,
    y: h00 * p0.y + h10 * T * v0.y + h01 * p1.y + h11 * T * v1.y,
    z: h00 * p0.z + h10 * T * v0.z + h01 * p1.z + h11 * T * v1.z,
  };
}

export function slerp(a, b, k) {
  let { x: bx, y: by, z: bz, w: bw } = b;
  let cos = a.x * bx + a.y * by + a.z * bz + a.w * bw;
  if (cos < 0) (cos = -cos), (bx = -bx), (by = -by), (bz = -bz), (bw = -bw);
  let s0 = 1 - k, s1 = k;
  if (cos < 0.9995) {
    const th = Math.acos(cos), sn = Math.sin(th);
    s0 = Math.sin((1 - k) * th) / sn;
    s1 = Math.sin(k * th) / sn;
  }
  const q = { x: s0 * a.x + s1 * bx, y: s0 * a.y + s1 * by, z: s0 * a.z + s1 * bz, w: s0 * a.w + s1 * bw };
  const l = Math.hypot(q.x, q.y, q.z, q.w) || 1;
  return { x: q.x / l, y: q.y / l, z: q.z / l, w: q.w / l };
}

export const lerpV = (a, b, k) => ({ x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k), z: lerp(a.z, b.z, k) });

// per-top visual correction: when a late snapshot shows the brief prediction was off, the error is
// carried as an offset that fades out (~80 ms), so the top glides onto the true path
export class Smoother {
  constructor() {
    this.err = { x: 0, y: 0, z: 0 };
    this.shown = null;
    this.wasExtra = false;
  }
  apply(raw, extra, dt) {
    if (this.wasExtra && !extra && this.shown) {
      const e = { x: this.shown.x - raw.x, y: this.shown.y - raw.y, z: this.shown.z - raw.z };
      // a real teleport (respawn, fling through a wall) is taken at once
      if (Math.hypot(e.x, e.y, e.z) < 4) this.err = e;
    }
    const f = Math.exp(-dt * 12);
    this.err.x *= f;
    this.err.y *= f;
    this.err.z *= f;
    this.wasExtra = extra > 0;
    this.shown = { x: raw.x + this.err.x, y: raw.y + this.err.y, z: raw.z + this.err.z };
    return this.shown;
  }
}
