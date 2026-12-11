// Over-the-shoulder lock-on camera.
//  - sits behind the player's top, offset to one shoulder (Q = left, E = right, smooth slide)
//  - looks toward the locked target (nearest opponent; Tab cycles), so W always means "at them"
//  - close enough to read the top, far enough to see all of it
//  - follows the top rigidly (never loses it on a 100 u/s launch); only the yaw and shoulder ease
//  - pulls in front of walls/pillars that would block the view
//  - widens FOV with speed, shakes on impacts
import * as THREE from 'three';

const DIST = 3.0; // behind the top
const HEIGHT = 1.5; // above the ground contact
const SHOULDER = 0.8; // sideways offset
const LOOK_AHEAD = 3.2; // aim point ahead of the top
const BASE_FOV = 58;

const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

export class ShoulderCam {
  constructor(camera, sim) {
    this.camera = camera;
    this.sim = sim;
    this.side = 1; // +1 right shoulder (top sits left of center), -1 left
    this.sideSmooth = 1;
    this.yaw = Math.PI; // facing -z initially
    this.anchor = new THREE.Vector3();
    this.hasAnchor = false;
    this.fov = BASE_FOV;
    this.orbit = 0;
    this.shot = null; // cinematic override (burst cam)
    this.lastPose = { pos: new THREE.Vector3(), look: new THREE.Vector3(), fov: BASE_FOV, roll: 0 };
    this.t = 0;
    this.manualAt = -9; // last time the mouse turned the camera (free mode)
  }

  // free mode: mouse turns the camera
  addYaw(d) {
    this.yaw = wrap(this.yaw + d);
    this.manualAt = this.t;
  }

  // Play a cinematic shot. fn(t, dt) -> { pos, look, fov, roll } in real seconds.
  // Blends in from the current view, and back out to the shoulder view at the end.
  playShot(fn, dur) {
    this.shot = { fn, dur, t: 0, from: { pos: this.lastPose.pos.clone(), look: this.lastPose.look.clone(), fov: this.lastPose.fov, roll: this.lastPose.roll } };
  }
  get inShot() {
    return !!this.shot;
  }

  setSide(s) {
    this.side = s;
  }

  // unit vectors on the ground plane for the current yaw
  forward() {
    return new THREE.Vector3(Math.sin(this.yaw), 0, Math.cos(this.yaw));
  }
  right() {
    const f = this.forward();
    return new THREE.Vector3(-f.z, 0, f.x);
  }

  // camera-relative stick -> world direction (fwd: W/S, strafe: A/D)
  toWorld(fwd, strafe) {
    const f = this.forward(), r = this.right();
    return { x: f.x * fwd + r.x * strafe, z: f.z * fwd + r.z * strafe };
  }

  snap(player, target) {
    // instantly place behind the player facing the target (round start)
    if (player?.body && target?.body) {
      const p = player.body.translation(), q = target.body.translation();
      this.yaw = Math.atan2(q.x - p.x, q.z - p.z);
    }
    this.hasAnchor = false;
    this.hasPitch = false;
  }

  update(dt, { player, target, shake = 0, spectate = null, ride = false }) {
    const cam = this.camera;
    this.t += dt;
    let p;
    if (player?.body) p = player.body.translation();
    else if (spectate) p = spectate;
    else p = this.anchor;

    // ---- yaw: face the target (or keep heading if none); orbit slowly when spectating
    let wantYaw = this.yaw;
    const rv = ride && player?.body ? player.body.linvel() : null;
    if (rv && Math.hypot(rv.x, rv.z) > 4) {
      // riding a grind strip: look along the strip (keys stay relative to the way you're going)
      wantYaw = Math.atan2(rv.x, rv.z);
    } else if (target?.body) {
      const q = target.body.translation();
      if (Math.hypot(q.x - p.x, q.z - p.z) > 0.5) wantYaw = Math.atan2(q.x - p.x, q.z - p.z);
    } else if (player?.body) {
      // free mode: the mouse owns the camera; once it's left alone, swing in behind our heading
      const v = player.body.linvel();
      if (this.t - this.manualAt > 1.2 && Math.hypot(v.x, v.z) > 8) this.yaw = wrap(this.yaw + wrap(Math.atan2(v.x, v.z) - this.yaw) * (1 - Math.exp(-dt * 1.2)));
    }
    if (!player?.body) {
      this.orbit += dt * 0.5;
      wantYaw = this.yaw + dt * 0.5;
    }
    this.yaw += wrap(wantYaw - this.yaw) * (1 - Math.exp(-dt * 5));
    this.sideSmooth += (this.side - this.sideSmooth) * (1 - Math.exp(-dt * 8));

    // ---- anchor: follow the top tightly (light smoothing only to kill physics jitter)
    const tp = new THREE.Vector3(p.x, Math.max(0, p.y), p.z);
    if (!this.hasAnchor) {
      this.anchor.copy(tp);
      this.hasAnchor = true;
    } else this.anchor.lerp(tp, 1 - Math.exp(-dt * 25));

    const f = this.forward(), r = this.right();
    const desired = this.anchor.clone()
      .addScaledVector(f, -DIST)
      .addScaledVector(r, SHOULDER * this.sideSmooth)
      .add(new THREE.Vector3(0, HEIGHT, 0));

    // ---- keep walls/pillars from blocking the top
    const from = this.anchor.clone().add(new THREE.Vector3(0, 0.6, 0));
    const toCam = desired.clone().sub(from);
    const len = toCam.length();
    if (len > 0.01) {
      const dir = toCam.clone().divideScalar(len);
      const R = this.sim.R;
      const hit = this.sim.world.castRay(
        new R.Ray({ x: from.x, y: from.y, z: from.z }, { x: dir.x, y: dir.y, z: dir.z }),
        len, true, undefined, undefined, undefined, undefined,
        (c) => this.sim.isSolid(c.handle),
      );
      if (hit) desired.copy(from).addScaledVector(dir, Math.max(0.6, hit.timeOfImpact - 0.25));
    }
    desired.y = Math.max(this.sim.terrain.heightAt(desired.x, desired.z) + 0.35, desired.y);

    // ---- aim: ahead of the top toward the target, nudged to the shoulder side
    // heights are relative to the top (the bowl slopes), tilted along the line toward the target
    let look = this.anchor.clone().addScaledVector(f, LOOK_AHEAD).addScaledVector(r, SHOULDER * 0.35 * this.sideSmooth);
    look.y = this.anchor.y + 0.25;
    let tq = null;
    if (target?.body) {
      tq = target.body.translation();
      const d = Math.hypot(tq.x - this.anchor.x, tq.z - this.anchor.z);
      if (d < LOOK_AHEAD) look = new THREE.Vector3((tq.x + this.anchor.x) / 2, (tq.y + this.anchor.y) / 2 + 0.35, (tq.z + this.anchor.z) / 2).addScaledVector(r, SHOULDER * 0.35 * this.sideSmooth);
      else look.y += (tq.y - this.anchor.y) * (LOOK_AHEAD / d);
    }

    // ---- pitch guard: tilt up/down so BOTH our top and the target stay inside the frame
    {
      const horiz = (v) => Math.max(0.3, Math.hypot(v.x - desired.x, v.z - desired.z));
      const pitchOf = (v) => Math.atan2(v.y - desired.y, horiz(v));
      const margin = THREE.MathUtils.degToRad(this.fov / 2) * 0.75;
      let pitch = pitchOf(look);
      const self = pitchOf(this.anchor);
      if (tq) {
        const tgt = pitchOf({ x: tq.x, y: tq.y + 0.3, z: tq.z });
        // keep the target in view (upper and lower edges)...
        pitch = Math.min(Math.max(pitch, tgt - margin), tgt + margin);
      }
      // ...but our own top always wins
      pitch = Math.min(Math.max(pitch, self - margin), self + margin);
      const want = desired.y + Math.tan(pitch) * horiz(look);
      if (this.lookY === undefined || !this.hasPitch) this.lookY = want;
      this.lookY += (want - this.lookY) * (1 - Math.exp(-dt * 10));
      this.hasPitch = true;
      look.y = this.lookY;
    }

    let speed = 0;
    if (player?.body) {
      const v = player.body.linvel();
      speed = Math.hypot(v.x, v.z);
    }
    const wantFov = BASE_FOV + Math.min(20, speed * 0.3);
    this.fov += (wantFov - this.fov) * (1 - Math.exp(-dt * 4));
    let pose = { pos: desired, look, fov: this.fov, roll: 0 };

    // ---- cinematic shot override with blend in / out
    if (this.shot) {
      const S = this.shot;
      S.t += dt;
      const sp = S.fn(S.t, dt);
      const ease = (x) => x * x * (3 - 2 * x);
      const bin = ease(Math.min(1, S.t / 0.18));
      const bout = ease(Math.min(1, Math.max(0, (S.t - (S.dur - 0.45)) / 0.45)));
      const mix = (a, b, k) => ({
        pos: a.pos.clone().lerp(b.pos, k),
        look: a.look.clone().lerp(b.look, k),
        fov: a.fov + (b.fov - a.fov) * k,
        roll: a.roll + (b.roll - a.roll) * k,
      });
      const shotPose = { pos: sp.pos, look: sp.look, fov: sp.fov ?? 50, roll: sp.roll ?? 0 };
      pose = mix(mix(S.from, shotPose, bin), pose, bout);
      if (S.t >= S.dur) this.shot = null;
    }

    // ---- apply (shake, roll, fov)
    const s = shake * 0.25;
    cam.position.set(pose.pos.x + (Math.random() - 0.5) * s, pose.pos.y + (Math.random() - 0.5) * s, pose.pos.z + (Math.random() - 0.5) * s);
    cam.lookAt(pose.look);
    if (pose.roll) cam.rotateZ(pose.roll);
    if (Math.abs(cam.fov - pose.fov) > 0.05) {
      cam.fov = pose.fov;
      cam.updateProjectionMatrix();
    }
    this.lastPose = { pos: pose.pos.clone(), look: pose.look.clone(), fov: pose.fov, roll: pose.roll };
    return this.anchor;
  }
}
