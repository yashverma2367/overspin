// How long fights last and how they end: node tools/burstrate.mjs [runs]
// Bot vs bot for every pairing (bots use specials/ultimates; clash locks need a human, so they're not in here).
import R from '@dimforge/rapier3d-compat';
await R.init();
const { Sim, STEP } = await import('../src/sim.js');
const { Bot } = await import('../src/bot.js');
const RUNS = Number(process.argv[2] || 6);
const BEYS = ['razorFang', 'ironWarden', 'lunarSage'];
const pairs = [];
for (let i = 0; i < BEYS.length; i++) for (let j = i; j < BEYS.length; j++) pairs.push([BEYS[i], BEYS[j]]);
const all = [];
for (const [x, y] of pairs) {
  const res = [];
  for (let r = 0; r < RUNS; r++) {
    const sim = new Sim(R);
    const a = sim.addTop({ bey: x, spinDir: 1, name: 'A', isBot: true }), b = sim.addTop({ bey: y, spinDir: Math.random() < 0.25 ? -1 : 1, name: 'B', isBot: true });
    const ang = Math.random() * Math.PI * 2;
    a.spawn({ x: Math.cos(ang) * 30, y: 3, z: Math.sin(ang) * 30 }); b.spawn({ x: -Math.cos(ang) * 30, y: 3, z: -Math.sin(ang) * 30 });
    a.launch({ x: -Math.cos(ang) * 30, y: 0, z: -Math.sin(ang) * 30 }, 0.9); b.launch({ x: Math.cos(ang) * 30, y: 0, z: Math.sin(ang) * 30 }, 0.9);
    const bots = [new Bot(a, 0.7), new Bot(b, 0.7)];
    let end = null, t = 0, bursts = 0;
    for (; t < 120 && !end; t += STEP) {
      const inputs = new Map();
      for (const bot of bots) inputs.set(bot.top, bot.think(STEP, sim.tops));
      sim.step(inputs);
      for (const e of sim.events) {
        if (e.type === 'burst') end = 'burst';
        else if (e.type === 'spinout' && !end) end = 'spin';
      }
      sim.events.length = 0;
      if (!end && (a.state === 'burst' || b.state === 'burst')) end = 'burst';
    }
    res.push({ end: end || 'timeout', t });
  }
  const avg = res.reduce((s, r) => s + r.t, 0) / res.length;
  const nb = res.filter((r) => r.end === 'burst').length, ns = res.filter((r) => r.end === 'spin').length;
  all.push(...res);
  console.log(`${(x + ' v ' + y).padEnd(24)} avg ${avg.toFixed(1)}s | burst ${nb} spin ${ns} timeout ${res.length - nb - ns} | times ${res.map((r) => r.t.toFixed(0)).join(' ')}`);
}
const avg = all.reduce((s, r) => s + r.t, 0) / all.length;
console.log(`ALL avg ${avg.toFixed(1)}s | burst ${all.filter((r) => r.end === 'burst').length}/${all.length}`);
