// World physics (no rendering; runs headless too).
//  - Ground: ONE seamless heightfield shaped as a concave circular stadium bowl (lowest at the
//    centre, rising to the rim), with internal-edge fixing so tops don't hop over triangle seams.
//    Outside the rim the ground runs flat at rim height. The ground is not destructible.
//  - A ring of brick wall on the rim plus brick pillars / low walls inside. A hard hit smashes the
//    bricks around the impact into SMALL chunks (each brick breaks into several pieces), and
//    anything stacked on a missing brick falls too. Tops are kept moving through the hole.
//  - Debris never collides with tops, only with the ground, walls and other debris.
// Collision groups: tops = membership 0x0001, debris = 0x0008.
import { stadiumHeight, BOWL_R as STADIUM_R } from './stadium.js';
export const GROUND_HALF = 130; // ground extends past the rim wall (you can break out)
export const BOWL_R = STADIUM_R; // stadium radius
export const BOWL_DEPTH = 6; // rim height above the centre
export const CELLS = 130; // heightfield cells per side (2-unit cells)
const MAX_DEBRIS = 110; // physics chunks alive at once (performance)
const DEBRIS_LIFE = 9;
export const GROUP_TOP = (0x0001 << 16) | 0xffff;
const GROUP_DEBRIS = (0x0008 << 16) | (0xffff & ~0x0001);

// the stadium profile: a smooth concave bowl, flat outside the rim (see stadium.js)
export function bowlHeight(x, z) {
  return stadiumHeight(x, z);
}

export class Terrain {
  constructor(R, world) {
    this.R = R;
    this.world = world;
    this.groundHandles = new Set();
    this.brickByHandle = new Map();
    this.bricks = [];
    this.debris = [];
    this._buildGround();
    this.brickBody = world.createRigidBody(R.RigidBodyDesc.fixed());
  }

  // ---------------------------------------------------------------- ground
  _buildGround() {
    const n = CELLS, size = GROUND_HALF * 2, cell = size / n;
    this.heights = new Float32Array((n + 1) * (n + 1));
    // sample (row r, col c): z = -half + r*cell, x = -half + c*cell; column-major storage
    for (let r = 0; r <= n; r++) for (let c = 0; c <= n; c++) this.heights[r + c * (n + 1)] = bowlHeight(-GROUND_HALF + c * cell, -GROUND_HALF + r * cell);
    const body = this.world.createRigidBody(this.R.RigidBodyDesc.fixed());
    const d = this.R.ColliderDesc.heightfield(n, n, this.heights, { x: size, y: 1, z: size }, this.R.HeightFieldFlags.FIX_INTERNAL_EDGES)
      .setFriction(1.0)
      .setRestitution(0)
      .setRestitutionCombineRule(this.R.CoefficientCombineRule.Min); // the floor never bounces
    const col = this.world.createCollider(d, body);
    this.groundHandles.add(col.handle);
  }

  isGround(handle) {
    return this.groundHandles.has(handle);
  }

  heightAt(x, z) {
    return bowlHeight(x, z);
  }

  // ---------------------------------------------------------------- bricks
  _brick(x, y, z, hx, hy, hz, yaw, group, colKey, row) {
    const q = { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) };
    const brick = { id: this.bricks.length, x, y, z, hx: hx * 0.995, hy: hy * 0.995, hz: hz * 0.995, yaw, q, kind: group.kind, strength: group.strength, alive: true, group, col: colKey, row, collider: null };
    const d = this.R.ColliderDesc.cuboid(brick.hx, brick.hy, brick.hz).setTranslation(x, y, z).setRotation(q).setFriction(0.15).setRestitution(0.35);
    brick.collider = this.world.createCollider(d, this.brickBody);
    this.brickByHandle.set(brick.collider.handle, brick);
    this.bricks.push(brick);
    if (!group.columns.has(colKey)) group.columns.set(colKey, []);
    group.columns.get(colKey).push(brick);
    return brick;
  }

  // ring wall around (0,0) at radius R, standing on the ground at the rim
  addBrickRing(R, thickness, height, { kind = 'wall', strength = 22, bw = 2.6, bh = 2 } = {}) {
    const n = Math.round((2 * Math.PI * R) / bw);
    const group = { kind, strength, columns: new Map(), n, R };
    const seg = (2 * Math.PI * R) / n;
    const rows = Math.max(1, Math.round(height / bh));
    const rowH = height / rows;
    const base = bowlHeight(R, 0);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      const x = Math.cos(a) * R, z = Math.sin(a) * R;
      // brick long axis along the tangent: local x -> tangent, so yaw = -(a + pi/2)
      const yaw = -(a + Math.PI / 2);
      for (let j = 0; j < rows; j++) this._brick(x, base + rowH * (j + 0.5), z, seg / 2 + 0.02, rowH / 2, thickness / 2, yaw, group, `${i}`, j);
    }
    return group;
  }

  // curved wall: an arc of the ring at radius R, centred on angle a, spanning +-span radians
  addBrickArc(R, a, span, thickness, height, { kind = 'prop', strength = 14, bw = 1.8, bh = 0.9 } = {}) {
    const group = { kind, strength, columns: new Map() };
    const len = R * span * 2;
    const n = Math.max(2, Math.round(len / bw));
    const seg = len / n;
    const rows = Math.max(1, Math.round(height / bh));
    const rowH = height / rows;
    for (let i = 0; i < n; i++) {
      const ai = a - span + ((i + 0.5) / n) * span * 2;
      const x = Math.cos(ai) * R, z = Math.sin(ai) * R;
      const base = bowlHeight(x, z) - 0.15;
      const yaw = -(ai + Math.PI / 2);
      for (let j = 0; j < rows; j++) this._brick(x, base + rowH * (j + 0.5), z, seg / 2 + 0.02, rowH / 2, thickness / 2, yaw, group, `${i}`, j);
    }
    return group;
  }

  // axis-aligned box (pillar / low wall) split into bricks of about bw x bh, standing on the ground
  addBrickWall(cx, cz, hx, hy, hz, { kind = 'prop', strength = 14, bw = 1.6, bh = 1.4 } = {}) {
    const group = { kind, strength, columns: new Map() };
    const base = bowlHeight(cx, cz) - 0.15; // sink slightly so it sits on the slope
    const alongX = hx >= hz;
    const len = (alongX ? hx : hz) * 2;
    const nAlong = Math.max(1, Math.round(len / bw));
    const nUp = Math.max(1, Math.round((hy * 2) / bh));
    const thin = alongX ? hz : hx;
    const nAcross = thin > 1.6 ? 2 : 1;
    const seg = len / nAlong, rowH = (hy * 2) / nUp, acrossW = (thin * 2) / nAcross;
    for (let i = 0; i < nAlong; i++) {
      for (let k = 0; k < nAcross; k++) {
        for (let j = 0; j < nUp; j++) {
          const a = -len / 2 + seg * (i + 0.5);
          const b = -thin + acrossW * (k + 0.5);
          const x = cx + (alongX ? a : b), z = cz + (alongX ? b : a);
          this._brick(x, base + rowH * (j + 0.5), z, (alongX ? seg : acrossW) / 2, rowH / 2, (alongX ? acrossW : seg) / 2, 0, group, `${i}:${k}`, j);
        }
      }
    }
    return group;
  }

  // smash bricks around `p`. dir: unit xz direction of the blow (into the wall), speed: impact speed
  breakAt(p, dir, speed, time) {
    const radius = Math.min(4, 1.4 + speed * 0.04);
    const broken = [];
    for (const b of this.bricks) {
      if (!b.alive) continue;
      const d = Math.hypot(b.x - p.x, (b.y - p.y) * 0.8, b.z - p.z) - Math.max(b.hx, b.hz) * 0.5;
      if (d > radius) continue;
      const fall = 1 - Math.max(0, d) / radius;
      broken.push(this._smash(b, dir, speed * (0.2 + 0.45 * fall), time));
    }
    // anything stacked on a missing brick comes down too
    for (const g of new Set(broken.map((d) => d.brick.group))) {
      for (const col of g.columns.values()) {
        let gap = false;
        for (const b of col.sort((m, n) => m.row - n.row)) {
          if (!b.alive) gap = true;
          else if (gap) broken.push(this._smash(b, dir, 1.2, time));
        }
      }
    }
    return broken;
  }

  // a fresh arena (online matches start from the same map on every screen)
  reviveAll() {
    for (const b of this.bricks) {
      if (b.alive) continue;
      const d = this.R.ColliderDesc.cuboid(b.hx, b.hy, b.hz).setTranslation(b.x, b.y, b.z).setRotation(b.q).setFriction(0.15).setRestitution(0.35);
      b.collider = this.world.createCollider(d, this.brickBody);
      this.brickByHandle.set(b.collider.handle, b);
      b.alive = true;
    }
    for (const d of this.debris) this._removeDebris(d);
    this.debris = [];
  }

  // online guests: smash exactly the bricks the host broke (ids), with local debris
  smashIds(ids, dir, speed, time) {
    const want = new Set(ids);
    const out = [];
    for (const b of this.bricks) if (b.alive && want.has(b.id)) out.push(this._smash(b, dir, speed * 0.4, time));
    return out;
  }

  // a brick breaks into several small chunks (split along its two longest axes)
  _smash(b, dir, speed, time) {
    const R = this.R;
    b.alive = false;
    this.brickByHandle.delete(b.collider.handle);
    this.world.removeCollider(b.collider, true);
    b.collider = null;
    const chunks = [];
    // split along the brick's two longest axes -> 4 small chunks
    const axes = [['x', b.hx], ['y', b.hy], ['z', b.hz]].sort((m, n) => n[1] - m[1]).slice(0, 2).map((a) => a[0]);
    const nx = axes.includes('x') ? 2 : 1, ny = axes.includes('y') ? 2 : 1, nz = axes.includes('z') ? 2 : 1;
    const cos = Math.cos(b.yaw), sin = Math.sin(b.yaw);
    for (let i = 0; i < nx; i++) {
      for (let j = 0; j < ny; j++) {
        for (let k = 0; k < nz; k++) {
          // irregular sizes so the rubble doesn't look like a perfect grid
          const hx = (b.hx / nx) * (0.6 + Math.random() * 0.35), hy = (b.hy / ny) * (0.6 + Math.random() * 0.35), hz = (b.hz / nz) * (0.6 + Math.random() * 0.35);
          const lx = -b.hx + (b.hx * 2 / nx) * (i + 0.5), ly = -b.hy + (b.hy * 2 / ny) * (j + 0.5), lz = -b.hz + (b.hz * 2 / nz) * (k + 0.5);
          const x = b.x + lx * cos + lz * sin, z = b.z - lx * sin + lz * cos, y = b.y + ly;
          const body = this.world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(x, y, z).setRotation(b.q).setLinearDamping(0.1).setAngularDamping(0.3));
          this.world.createCollider(R.ColliderDesc.cuboid(hx, hy, hz).setDensity(1.2).setFriction(0.8).setRestitution(0.2).setCollisionGroups(GROUP_DEBRIS), body);
          const jitter = () => (Math.random() - 0.5) * (2 + speed * 0.6);
          body.setLinvel({ x: dir.x * speed + jitter(), y: 1.5 + Math.random() * (2 + speed * 0.25), z: dir.z * speed + jitter() }, true);
          body.setAngvel({ x: (Math.random() - 0.5) * 16, y: (Math.random() - 0.5) * 16, z: (Math.random() - 0.5) * 16 }, true);
          const d = { body, brick: b, hx, hy, hz, born: time, removed: false };
          this.debris.push(d);
          chunks.push(d);
        }
      }
    }
    while (this.debris.length > MAX_DEBRIS) this._removeDebris(this.debris.shift());
    return { brick: b, chunks };
  }

  _removeDebris(d) {
    if (d.removed) return;
    d.removed = true;
    this.world.removeRigidBody(d.body);
  }

  update(time) {
    while (this.debris.length && time - this.debris[0].born > DEBRIS_LIFE) this._removeDebris(this.debris.shift());
  }
}

export { DEBRIS_LIFE };
