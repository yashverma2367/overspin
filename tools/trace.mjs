import R from '@dimforge/rapier3d-compat';
import { Sim, STEP } from '../src/sim.js';
import { Bot } from '../src/bot.js';
await R.init();
const sim = new Sim(R);
const a = sim.addTop({ bey: 'razorFang', spinDir: 1, name: 'A' });
const b = sim.addTop({ bey: 'lunarSage', spinDir: 1, name: 'B' });
a.spawn({ x: -8, y: 0.6, z: 0 }); b.spawn({ x: 8, y: 0.6, z: 0 });
a.launch({ x: 6, y: 0, z: 2 }, 0.95); b.launch({ x: -6, y: 0, z: -2 }, 0.95);
const bots = [new Bot(a), new Bot(b)];
const hist = [];
for (let i = 0; i < 240*30; i++) {
  const inputs = new Map(); for (const bot of bots) inputs.set(bot.top, bot.think(STEP, sim.tops));
  sim.step(inputs);
  for (const t of sim.tops) if (t.body) { const w=t.body.angvel(), p=t.body.translation(), v=t.body.linvel(); hist.push(`${t.name} t=${(i*STEP).toFixed(3)} spin=${t.spin().toFixed(1)} upY=${t.up().y.toFixed(2)} |w|=${Math.hypot(w.x,w.y,w.z).toFixed(0)} y=${p.y.toFixed(2)} v=${Math.hypot(v.x,v.z).toFixed(1)} vy=${v.y.toFixed(1)} gr=${t.grounded()}`); }
  for (const e of sim.events) { if (e.type==="spinout") { console.log(hist.slice(-16).join('\n')); console.log('END', e.type, e.top.name, (i*STEP).toFixed(2)); process.exit(); } else if (e.impulse) console.log("EV",e.type,(i*STEP).toFixed(3), e.impulse.toFixed(2)); }
  sim.events.length = 0;
}
