import R from '@dimforge/rapier3d-compat';
await R.init();
const { Sim, STEP } = await import('../src/sim.js');
const s = new Sim(R); const t = s.addTop({ bey: 'razorFang', name: 'X' });
let calls = 0; const orig = s._ledgeHit.bind(s); s._ledgeHit = (...a) => { calls++; return orig(...a); };
// drive straight out at the ledge from r 40 at speed 34
t.spawn({ x: 40, y: s.terrain.heightAt(40, 0) + 0.6, z: 0 }, 0); t.launch({ x: 34, y: 0, z: 0 }, 1);
for (let i = 0; i < Math.round(1.2 / STEP); i++) {
  s.step(new Map()); s.events.length = 0;
  const p = t.body.translation(), v = t.body.linvel(), w = t.body.angvel(), up = t.up();
  if (i % 9 === 0 && p.x > 47 && p.x < 58) console.log(`r ${p.x.toFixed(1)} floor ${s.terrain.heightAt(p.x, p.z).toFixed(2)} y ${p.y.toFixed(2)} vx ${v.x.toFixed(1)} vy ${v.y.toFixed(1)} spin(axis) ${t.spin().toFixed(0)} |angvel| ${Math.hypot(w.x, w.y, w.z).toFixed(0)} tilt ${(Math.acos(Math.min(1, up.y)) * 57.3).toFixed(0)}° ledgeHits ${calls}`);
}
