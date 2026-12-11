// can a Comet Fang be dodged? target dashes sideways when the comet is `at` units away: node tools/cometdodge.mjs
import R from '@dimforge/rapier3d-compat';
await R.init();
const { Sim, STEP } = await import('../src/sim.js');
const run = (dist, at, side = 1) => {
  const s = new Sim(R);
  const a = s.addTop({ bey: 'razorFang', name: 'A' }), b = s.addTop({ bey: 'ironWarden', name: 'B' });
  a.spawn({ x: 0, y: s.terrain.heightAt(0, -dist / 2) + 0.05, z: -dist / 2 }, 0); a.launch({ x: 0, y: 0, z: 0 }, 1);
  b.spawn({ x: 0, y: s.terrain.heightAt(0, dist / 2) + 0.05, z: dist / 2 }, 0); b.launch({ x: 0, y: 0, z: 0 }, 1);
  for (let i = 0; i < 60; i++) { s.step(new Map()); s.events.length = 0; }
  a.meter = 1;
  let hit = false, dashed = false;
  for (let i = 0; i < Math.round(2 / STEP); i++) {
    const pa = a.body.translation(), pb = b.body.translation();
    const gap = Math.hypot(pa.x - pb.x, pa.z - pb.z);
    let inB = null;
    if (!dashed && a.move?.phase === 'go' && gap < at) { dashed = true; inB = { x: side, z: 0, dash: true, dashDir: { x: side, z: 0 } }; }
    else if (dashed) inB = { x: side, z: 0 };
    s.step(new Map([[a, i === 0 ? { move: 'special', target: b } : null], [b, inB]]));
    for (const e of s.events) if (e.type === 'moveHit') hit = true;
    s.events.length = 0;
  }
  return hit;
};
for (const dist of [20, 50]) {
  const row = [];
  for (const at of [3, 5, 8, 12, 16, 20, 30]) if (at < dist) row.push(`${at}: ${run(dist, at) ? 'HIT' : 'dodged'}`);
  console.log(`comet from ${dist}, target dashes sideways when it's ... away -> ${row.join(' | ')}`);
}
