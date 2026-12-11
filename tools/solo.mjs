import R from '@dimforge/rapier3d-compat';
import { Sim, STEP } from '../src/sim.js';
await R.init();
const [bey = 'razorFang'] = process.argv.slice(2);
const sim = new Sim(R);
const a = sim.addTop({ bey, spinDir: 1 });
a.spawn({ x: 0, y: 0.6, z: 0 });
a.launch({ x: 0, y: 0, z: 0 }, 1);
let hitsLog = 0;
const origAdd = a.addHit.bind(a);
a.addHit = (imp, o) => { if (imp > 0.05 && hitsLog++ < 8) console.log('  hit', imp.toFixed(3), o ? 'top' : 'static', 't=', a.time.toFixed(3)); origAdd(imp, o); };
for (let i = 0; i < 240 * 40; i++) {
  sim.step(new Map());
  for (const e of sim.events) console.log('EVENT', e.type, a.time.toFixed(2));
  if (sim.events.length) break;
  if (i % 240 === 0) { const t = a.body.translation(), v = a.body.linvel(); console.log(`t=${(i*STEP).toFixed(1)} spin=${a.spin().toFixed(1)} upY=${a.up().y.toFixed(3)} pos=(${t.x.toFixed(2)},${t.y.toFixed(2)},${t.z.toFixed(2)}) v=${Math.hypot(v.x,v.z).toFixed(2)} lock=${a.lock.toFixed(2)} mass=${a.body.mass().toFixed(2)}`); }
}
