// grind strip + kickers check: node tools/striptest.mjs
import R from '@dimforge/rapier3d-compat';
await R.init();
const { Sim, STEP } = await import('../src/sim.js');
const { STRIP, KICKERS } = await import('../src/stadium.js');
for (const [label, v0, steer] of [['along the strip at 20', 20, null], ['along the strip at 8 (too slow)', 8, null], ['ride then steer off inward', 20, 'off']]) {
  for (const bey of ['razorFang', 'lunarSage']) {
    const s = new Sim(R); const t = s.addTop({ bey, name: 'X' });
    const a0 = 0.3, x = Math.cos(a0) * STRIP.r, z = Math.sin(a0) * STRIP.r;
    t.spawn({ x, y: s.terrain.heightAt(x, z) + 0.05, z }, 0); t.launch({ x: -Math.sin(a0) * v0, y: 0, z: Math.cos(a0) * v0 }, 1);
    let rode = 0, maxV = 0, exitV = null, was = false;
    for (let i = 0; i < Math.round(3 / STEP); i++) {
      const p = t.body.translation();
      const inp = steer && rode > 1.2 ? { x: -p.x, z: -p.z } : null; // after 1.2 s on it, steer at the centre
      s.step(new Map([[t, inp]])); s.events.length = 0;
      const on = t.railing === 0; if (on) rode += STEP;
      const v = t.body.linvel(), sp = Math.hypot(v.x, v.z); maxV = Math.max(maxV, sp);
      if (was && !on && exitV === null) exitV = sp;
      was = on;
    }
    console.log(`${label.padEnd(32)} ${bey.padEnd(10)} rode ${rode.toFixed(2)} s | top speed ${maxV.toFixed(1)} | left the strip at ${exitV === null ? (rode ? 'still on' : '-') : exitV.toFixed(1)} | spin ${t.spin().toFixed(0)}`);
  }
}
// kickers: come down the slope into one
for (const k of KICKERS) {
  const s = new Sim(R); const t = s.addTop({ bey: 'razorFang', name: 'K' });
  const dx = Math.sin(k.yaw), dz = Math.cos(k.yaw); // launch direction
  const sx = k.x - dx * 12, sz = k.z - dz * 12;
  t.spawn({ x: sx, y: s.terrain.heightAt(sx, sz) + 0.05, z: sz }, 0); t.launch({ x: dx * 26, y: 0, z: dz * 26 }, 1);
  let maxAir = 0;
  for (let i = 0; i < Math.round(2.5 / STEP); i++) { s.step(new Map()); s.events.length = 0; const p = t.body.translation(); maxAir = Math.max(maxAir, p.y - s.terrain.heightAt(p.x, p.z)); }
  const p = t.body.translation();
  console.log(`kicker at ${(Math.atan2(k.z, k.x) * 57.3).toFixed(0)}°: max air ${maxAir.toFixed(1)} | ended at r ${Math.hypot(p.x, p.z).toFixed(0)} (started r ${Math.hypot(sx, sz).toFixed(0)}) | lock ${t.lock.toFixed(2)} spin ${t.spin().toFixed(0)}`);
}
