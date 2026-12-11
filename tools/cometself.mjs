// What a landed Comet Fang costs the ATTACKER: node tools/cometself.mjs [runs]
// Razor Fang comets each bey from several distances/angles; prints Razor's own lock damage, spin
// before/after (incl. the 2 s after the hit, when it may tumble into walls), and whether it spun out.
import R from '@dimforge/rapier3d-compat';
await R.init();
const { Sim, STEP } = await import('../src/sim.js');
const RUNS = Number(process.argv[2] || 4);
const rows = [];
for (const victim of ['razorFang', 'ironWarden', 'lunarSage', 'kingsbane']) {
  for (const dist of [14, 30, 50]) {
    for (let r = 0; r < RUNS; r++) {
      const s = new Sim(R);
      const a = s.addTop({ bey: 'razorFang', name: 'A' }), b = s.addTop({ bey: victim, name: 'B' });
      const ang = (r / RUNS) * Math.PI * 2 + 0.3;
      const ax = Math.cos(ang) * dist / 2, az = Math.sin(ang) * dist / 2;
      a.spawn({ x: -ax, y: s.terrain.heightAt(-ax, -az) + 0.05, z: -az }, 0); a.launch({ x: 0, y: 0, z: 0 }, 1);
      b.spawn({ x: ax, y: s.terrain.heightAt(ax, az) + 0.05, z: az }, 0); b.launch({ x: 0, y: 0, z: 0 }, 1);
      for (let i = 0; i < 60; i++) { s.step(new Map()); s.events.length = 0; }
      a.meter = 1;
      const spin0 = a.spin(), lockA0 = a.lock, lockB0 = b.lock;
      let hitAt = -1, minSpin = spin0, out = '';
      for (let i = 0; i < Math.round(4 / STEP); i++) {
        s.step(new Map([[a, i === 0 ? { x: 0, z: 0, move: 'special', target: b } : null], [b, null]]));
        for (const e of s.events) {
          if (e.type === 'moveHit' && hitAt < 0) hitAt = s.time;
          if ((e.type === 'spinout' || e.type === 'burst') && e.top === a) out = e.type;
        }
        s.events.length = 0;
        if (a.state === 'spinning') minSpin = Math.min(minSpin, a.spin());
        if (hitAt > 0 && s.time > hitAt + 2) break;
      }
      if (hitAt < 0) continue;
      rows.push({ victim, dist, selfDmg: a.lock - lockA0, dealt: b.lock - lockB0, spin0, spin1: a.state === 'spinning' ? a.spin() : 0, minSpin, out });
    }
  }
}
for (const r of rows) console.log(`${r.victim.padEnd(11)} d${String(r.dist).padEnd(3)} dealt ${r.dealt.toFixed(2)} | SELF dmg ${r.selfDmg.toFixed(2)} | spin ${r.spin0.toFixed(0)} -> ${r.spin1.toFixed(0)} (min ${r.minSpin.toFixed(0)}) ${r.out}`);
const avg = (k) => (rows.reduce((s, r) => s + r[k], 0) / rows.length).toFixed(2);
console.log(`\n${rows.length} hits | avg dealt ${avg('dealt')} | avg self dmg ${avg('selfDmg')} | max self ${Math.max(...rows.map((r) => r.selfDmg)).toFixed(2)} | avg spin lost ${(rows.reduce((s, r) => s + r.spin0 - r.spin1, 0) / rows.length).toFixed(1)} | self spinouts/bursts ${rows.filter((r) => r.out).length}`);
