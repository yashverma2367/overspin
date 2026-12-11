// momentum check: cruise speed, coasting, turn rate and bank at speed (props removed)
import R from '@dimforge/rapier3d-compat';
await R.init();
const { Sim, STEP } = await import('../src/sim.js');
for (const bey of ['razorFang', 'ironWarden', 'lunarSage']) {
  const sim = new Sim(R);
  for (const b of sim.terrain.bricks) if (b.collider) sim.world.removeCollider(b.collider, true), (b.collider = null);
  const a = sim.addTop({ bey, name: 'A' });
  a.spawn({ x: 0, y: 0.6, z: 0 });
  a.launch({ x: 0, y: 0, z: 0 }, 1);
  const run = (sec, inp, f) => { for (let i = 0; i < Math.round(sec / STEP); i++) { sim.step(new Map([[a, inp]])); f && f(); } };
  const sp = () => Math.hypot(a.body.linvel().x, a.body.linvel().z);
  const head = () => Math.atan2(a.body.linvel().x, a.body.linvel().z);
  run(1, {});
  // flat-ish run along the bottom: start at -30 so most of it is near the centre
  a.body.setTranslation({ x: 0, y: sim.terrain.heightAt(0, -30) + 0.05, z: -30 }, true);
  run(2.5, { x: 0, z: 1 });
  const held = sp();
  const c0 = sp(); run(0.5, {}); const coast = sp();
  // turn at speed
  a.body.setTranslation({ x: 0, y: sim.terrain.heightAt(0, -25) + 0.05, z: -25 }, true); a.body.setLinvel({ x: 0, y: 0, z: held }, true);
  run(0.05, { x: 0, z: 1 });
  const s1 = sp(), h1 = head(); let maxLean = 0;
  run(0.4, { x: 1, z: 0 }, () => (maxLean = Math.max(maxLean, Math.acos(Math.min(1, a.up().y)))));
  const rate = (Math.abs(h2fix(head() - h1)) / 0.4) * 180 / Math.PI;
  // slow turn for comparison
  a.body.setTranslation({ x: 0, y: 0.05, z: 0 }, true); a.body.setLinvel({ x: 0, y: 0, z: 6 }, true);
  const h3 = head(); run(0.4, { x: 1, z: 0 }); const slowRate = (Math.abs(h2fix(head() - h3)) / 0.4) * 180 / Math.PI;
  console.log(`${bey.padEnd(11)} cruise ${held.toFixed(1)} | coast 0.5s ${c0.toFixed(1)}->${coast.toFixed(1)} | turn @${s1.toFixed(0)}: ${rate.toFixed(0)} deg/s, max lean ${(maxLean * 57.3).toFixed(0)} deg | turn @6: ${slowRate.toFixed(0)} deg/s`);
}
function h2fix(a) { return Math.atan2(Math.sin(a), Math.cos(a)); }
