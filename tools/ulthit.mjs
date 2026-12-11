// How often does Crimson Guillotine land on a real, moving bot? node tools/ulthit.mjs [tries]
import R from '@dimforge/rapier3d-compat';
await R.init();
const { Sim, STEP } = await import('../src/sim.js');
const { Bot } = await import('../src/bot.js');
const N = Number(process.argv[2] || 20);
for (const dodge of [true, false]) {
  let hits = 0, why = { dodged: 0, other: 0 };
  for (let k = 0; k < N; k++) {
    const sim = new Sim(R);
    const a = sim.addTop({ bey: 'razorFang', name: 'A' }), b = sim.addTop({ bey: ['ironWarden', 'lunarSage', 'razorFang'][k % 3], name: 'B', isBot: true });
    const ang = Math.random() * 6.28;
    a.spawn({ x: Math.cos(ang) * 20, y: 1, z: Math.sin(ang) * 20 }); b.spawn({ x: -Math.cos(ang) * 20, y: 1, z: -Math.sin(ang) * 20 });
    a.launch({ x: 0, y: 0, z: 0 }, 1); b.launch({ x: Math.cos(ang) * 10, y: 0, z: Math.sin(ang) * 10 }, 1);
    const bot = new Bot(b, 0.7);
    if (!dodge) bot.dodgeFor = 'never', Object.defineProperty(bot, 'dodgeGo', { get: () => false, set: () => {} });
    // let the bot get moving for a while, then fire the ultimate from wherever A is
    let fired = false, hit = false, done = false;
    for (let i = 0; i < Math.round(6 / STEP) && !done; i++) {
      const tm = i * STEP;
      const inA = !fired && tm > 2.5 ? { move: 'ult', target: b } : null;
      if (inA) { a.meter = 1; fired = true; }
      sim.step(new Map([[a, inA], [b, bot.think(STEP, sim.tops)]]));
      for (const e of sim.events) { if (e.type === 'moveHit' && e.top === a) hit = true; if (e.type === 'ultSlam') done = true; }
      sim.events.length = 0;
    }
    if (hit) hits++;
  }
  console.log(`bot dodging ${dodge ? 'ON ' : 'OFF'}: guillotine landed ${hits}/${N}`);
}
