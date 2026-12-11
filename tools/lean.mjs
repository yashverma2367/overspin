import R from '@dimforge/rapier3d-compat';
import { Sim, STEP } from '../src/sim.js';
await R.init();
const sim = new Sim(R);
const a = sim.addTop({ bey: 'razorFang', spinDir: 1 });
a.spawn({ x: 0, y: 0.6, z: 0 }); a.launch({ x: 0, y: 0, z: 0 }, 1);
for (let i = 0; i < 240 * 4; i++) {
  const steer = i > 240 && i < 240 * 2.5;
  sim.step(new Map([[a, steer ? { x: 1, z: 0 } : null]]));
  if (i % 60 === 0) { const u = a.up(), v = a.body.linvel(); console.log(`t=${(i*STEP).toFixed(2)} steer=${steer} tilt=${(Math.acos(Math.min(1,u.y))*57.3).toFixed(1)}deg leanDir=(${u.x.toFixed(2)},${u.z.toFixed(2)}) v=(${v.x.toFixed(1)},${v.z.toFixed(1)}) spin=${a.spin().toFixed(1)}`); }
}
