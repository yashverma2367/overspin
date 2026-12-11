// head-on clashes at several speeds: how often and how high do tops get thrown up?
import R from '@dimforge/rapier3d-compat';
await R.init();
const { Sim, STEP } = await import('../src/sim.js');
for (const speed of [12, 20, 30, 42]) {
  let air = 0, maxH = 0, n = 12;
  for (let k = 0; k < n; k++) {
    const sim = new Sim(R);
    for (const b of sim.terrain.bricks) if (b.collider) sim.world.removeCollider(b.collider, true), (b.collider = null);
    const a = sim.addTop({ bey: 'razorFang', name: 'A' }), b = sim.addTop({ bey: 'ironWarden', name: 'B', spinDir: -1 });
    a.spawn({ x: -3, y: 0.6, z: 0 }); a.launch({ x: 0, y: 0, z: 0 }, 1);
    b.spawn({ x: 3, y: 0.6, z: 0.2 }); b.launch({ x: 0, y: 0, z: 0 }, 1);
    for (let i = 0; i < 120; i++) sim.step(new Map());
    a.body.setTranslation({ x: -4, y: 0.05, z: 0 }, true); b.body.setTranslation({ x: 4, y: 0.05, z: 0.15 }, true);
    a.body.setLinvel({ x: speed, y: 0, z: 0 }, true); b.body.setLinvel({ x: -speed * 0.5, y: 0, z: 0 }, true);
    let h = 0;
    for (let i = 0; i < 180 * 1.5; i++) {
      sim.step(new Map());
      for (const t of [a, b]) if (t.body) { const p = t.body.translation(); h = Math.max(h, p.y - sim.terrain.heightAt(p.x, p.z)); }
    }
    if (h > 0.8) air++;
    maxH = Math.max(maxH, h);
  }
  console.log(`closing ~${(speed * 1.5).toFixed(0)} u/s: thrown up (>0.8) in ${air}/${n} clashes, highest ${maxH.toFixed(1)}`);
}
