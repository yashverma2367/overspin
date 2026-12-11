// clash lock damage check: lock two tops, hold for 4 s, end it; only the loser should take LOCK_DMG
import R from '@dimforge/rapier3d-compat';
await R.init();
const { Sim, STEP } = await import('../src/sim.js');
for (const winnerIsA of [true, false, null]) {
  const sim = new Sim(R);
  const a = sim.addTop({ bey: 'razorFang', name: 'A' }), b = sim.addTop({ bey: 'ironWarden', name: 'B', spinDir: -1, isBot: true });
  a.spawn({ x: -3, y: 0.6, z: 0 }); a.launch({ x: 0, y: 0, z: 0 }, 1);
  b.spawn({ x: 3, y: 0.6, z: 0 }); b.launch({ x: 0, y: 0, z: 0 }, 1);
  for (let i = 0; i < 120; i++) sim.step(new Map());
  const pa = a.body.worldCom();
  sim._startLock(a, b, { x: 1, y: 0, z: 0 }, { x: pa.x + 0.8, y: 0.3, z: 0 }, 40);
  const before = [a.lock, b.lock];
  for (let i = 0; i < Math.round(4 / STEP); i++) { sim.step(new Map()); sim.updateLock(STEP); }
  const during = [a.lock - before[0], b.lock - before[1]];
  if (winnerIsA !== null) sim.clashLock.meter = winnerIsA ? 0.5 : -0.5;
  sim.endLock();
  for (let i = 0; i < Math.round(2 / STEP); i++) sim.step(new Map());
  const states = [a.state, b.state];
  console.log(`${winnerIsA === null ? 'dead heat' : winnerIsA ? 'A wins  ' : 'B wins  '} | dmg while locked A ${during[0].toFixed(2)} B ${during[1].toFixed(2)} | total after A ${(a.lock - before[0]).toFixed(2)} B ${(b.lock - before[1]).toFixed(2)} | states ${states}`);
}
