// When can a guillotine be dodged? The target dashes sideways at a chosen moment: node tools/ultdodge.mjs
import R from '@dimforge/rapier3d-compat';
await R.init();
const { Sim, STEP } = await import('../src/sim.js');
const run = (label, when) => {
  const s = new Sim(R);
  const a = s.addTop({ bey: 'razorFang', name: 'A' }), b = s.addTop({ bey: 'ironWarden', name: 'B' });
  a.spawn({ x: 0, y: s.terrain.heightAt(0, -7) + 0.05, z: -7 }, 0); a.launch({ x: 0, y: 0, z: 0 }, 1);
  b.spawn({ x: 0, y: s.terrain.heightAt(0, 7) + 0.05, z: 7 }, 0); b.launch({ x: 0, y: 0, z: 0 }, 1);
  for (let i = 0; i < 60; i++) { s.step(new Map()); s.events.length = 0; }
  a.meter = 1;
  let hit = false, dashed = false;
  for (let i = 0; i < Math.round(2.2 / STEP); i++) {
    const m = a.move;
    let inB = dashed ? { x: 1, z: 0 } : null;
    if (!dashed && m && when(m)) { dashed = true; inB = { x: 1, z: 0, dash: true, dashDir: { x: 1, z: 0 } }; }
    s.step(new Map([[a, i === 0 ? { move: 'ult', target: b } : null], [b, inB]]));
    for (const e of s.events) if (e.type === 'moveHit') hit = true;
    s.events.length = 0;
  }
  console.log(`${label.padEnd(40)} ${hit ? 'HIT' : 'dodged'}`);
};
run('dash early in the hang', (m) => m.phase === 'hang' && m.t > 0.1);
run('dash late in the hang (0.1 s before dive)', (m) => m.phase === 'hang' && m.t > 0.35);
run('dash right as the dive starts', (m) => m.phase === 'dive');
run('dash 0.05 s into the dive', (m) => m.phase === 'dive' && m.t > 0.05);
run('dash 0.1 s into the dive', (m) => m.phase === 'dive' && m.t > 0.1);
