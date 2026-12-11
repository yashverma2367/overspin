// can a bot in the bowl reach a target parked on the outer tier (via a ramp), and vice versa?
import R from '@dimforge/rapier3d-compat';
await R.init();
const { Sim, STEP } = await import('../src/sim.js');
const { Bot } = await import('../src/bot.js');
for (const [label, from, to] of [['bowl -> outer tier', [10, 5], [0, 75]], ['bowl -> outer tier (far side)', [-20, -20], [70, 10]], ['outer tier -> bowl (drop)', [0, 80], [0, 10]]]) {
  for (const bey of ['razorFang', 'lunarSage']) {
    const sim = new Sim(R); const b = sim.addTop({ bey, name: 'bot', isBot: true }), t = sim.addTop({ bey: 'ironWarden', name: 't', spinDir: -1 });
    const h = (x, z) => sim.terrain.heightAt(x, z) + 0.6;
    b.spawn({ x: from[0], y: h(...from), z: from[1] }); b.launch({ x: 0, y: 0, z: 0 }, 1);
    t.spawn({ x: to[0], y: h(...to), z: to[1] }); t.launch({ x: 0, y: 0, z: 0 }, 1);
    const bot = new Bot(b, 0.8); let reached = null, curbHits = 0;
    for (let i = 0; i < Math.round(20 / STEP); i++) {
      sim.step(new Map([[b, bot.think(STEP, sim.tops)]]));
      for (const e of sim.events) if (e.type === 'wall' && e.top === b) curbHits++;
      sim.events.length = 0;
      const p = t.body.translation(); t.body.setTranslation({ x: to[0], y: p.y, z: to[1] }, true); t.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      const q = b.body.translation();
      if (Math.hypot(q.x - to[0], q.z - to[1]) < 3) { reached = sim.time; break; }
    }
    console.log(`${label.padEnd(30)} ${bey.padEnd(10)} ${reached ? `reached in ${reached.toFixed(1)} s` : 'NOT reached in 20 s'} | wall/curb bumps ${curbHits} | spin ${b.spin().toFixed(0)}`);
  }
}
