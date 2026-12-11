import R from '@dimforge/rapier3d-compat';
await R.init();
const { Sim, STEP } = await import('../src/sim.js');
for (const [label, r0, a0, side, v0] of [['inner ridge, outside', 34, Math.PI / 2, 1.3, 20], ['inner ridge, inside', 34, Math.PI / 2, -1.3, 20], ['outer ridge, outside', 80, 0.5, 1.3, 24], ['slow (should not grab)', 34, Math.PI / 2, 1.3, 7]]) {
  for (const bey of ['razorFang', 'lunarSage']) {
    const s = new Sim(R); const t = s.addTop({ bey, name: 'X' });
    const r = r0 + side, x = Math.cos(a0) * r, z = Math.sin(a0) * r;
    t.spawn({ x, y: s.terrain.heightAt(x, z) + 0.6, z }, 0); t.launch({ x: -Math.sin(a0) * v0, y: 0, z: Math.cos(a0) * v0 }, 1);
    let rails = 0, maxV = 0, rodeFor = 0, lastRail = -1, exitV = null, wasOn = false;
    for (let i = 0; i < Math.round(3 / STEP); i++) {
      s.step(new Map());
      for (const e of s.events) if (e.type === 'rail') rails++;
      s.events.length = 0;
      const on = t.railing !== null && t.railing !== undefined;
      if (on) rodeFor += STEP;
      if (wasOn && !on && exitV === null) { const vv = t.body.linvel(); exitV = Math.hypot(vv.x, vv.z); t._exitSpin = t.spin(); }
      wasOn = on;
      const v = t.body.linvel(); maxV = Math.max(maxV, Math.hypot(v.x, v.z));
    }
    const p = t.body.translation(), v = t.body.linvel();
    console.log(`${label.padEnd(24)} ${bey.padEnd(10)} rode ${rodeFor.toFixed(2)} s | top speed ${maxV.toFixed(1)} | speed leaving the ridge ${exitV === null ? (rodeFor ? 'still riding' : '-') : exitV.toFixed(1)} | spin at release ${t._exitSpin?.toFixed(0) ?? "-"}, after 3 s ${t.spin().toFixed(0)}`);
  }
}
