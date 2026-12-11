import R from '@dimforge/rapier3d-compat';
import { Sim, STEP } from '../src/sim.js';
import { Bot } from '../src/bot.js';
globalThis.OVERSPIN_DEBUG = true;
await R.init();
const c1 = [process.argv[2] || 'razorFang'], c2 = [process.argv[3] || 'ironWarden'];
const sim = new Sim(R);
const a = sim.addTop({ bey: c1[0], spinDir: 1, name: 'A' });
const b = sim.addTop({ bey: c2[0], spinDir: 1, name: 'B' });
a.spawn({ x: -8, y: 0.6, z: 0 }); b.spawn({ x: 8, y: 0.6, z: 0 });
a.launch({ x: 6, y: 0, z: 2 }, 0.95); b.launch({ x: -6, y: 0, z: -2 }, 0.95);
const bots = [new Bot(a), new Bot(b)];
for (let t = 0; t < 90; t += STEP) {
  const inputs = new Map(); for (const bot of bots) inputs.set(bot.top, bot.think(STEP, sim.tops));
  sim.step(inputs);
  for (const e of sim.events) { if (e.type==='clash') console.log(`CLASH t=${t.toFixed(2)} impulse=${e.impulse.toFixed(2)} strength=${e.strength.toFixed(1)} massA=${a.body?.mass().toFixed(2)} massB=${b.body?.mass().toFixed(2)}`); else if (e.type!=='wall') { console.log('END', e.type, e.top.name, t.toFixed(2)); process.exit(); } }
  sim.events.length = 0;
}
