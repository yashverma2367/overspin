// twist-lock + underside-critical stats over bot matches: node tools/twisttest.mjs [roundsPerPair]
import R from '@dimforge/rapier3d-compat';
await R.init();
const { Sim, STEP } = await import('../src/sim.js');
const { Bot } = await import('../src/bot.js');
const N = Number(process.argv[2] || 3), MAX_T = 90;
const OFF = process.argv[3] === 'off'; // baseline: old system (no twist, no criticals)
const pairs = [['razorFang', 'ironWarden'], ['razorFang', 'lunarSage'], ['ironWarden', 'lunarSage'], ['razorFang', 'razorFang']];
let unders = [], clashes = 0, crits = 0, critByRole = {}, twists = [], finishes = {}, styles = {}, times = [];
for (const [b1, b2] of pairs) for (let r = 0; r < N; r++) {
  const sim = new Sim(R);
  const orig = sim._twistOf.bind(sim);
  sim._twistOf = (tgt, att, h, ev) => { const o = OFF ? { twist: 1, crit: false, under: -1 } : orig(tgt, att, h, ev); twists.push(o.twist); if (ev && ev.totalForceMagnitude() * STEP >= 0.5) unders.push(o.under); if (o.crit) { const why = Math.abs(tgt.body.translation().y - att.body.translation().y) > 0.1 ? "height" : "lean"; critByRole[why] = (critByRole[why] || 0) + 1; } return o; };
  const a = sim.addTop({ bey: b1, spinDir: 1, name: 'A' }), b = sim.addTop({ bey: b2, spinDir: r % 2 ? -1 : 1, name: 'B' });
  a.spawn({ x: -8, y: sim.terrain.heightAt(-8, 0) + 0.6, z: 0 }); b.spawn({ x: 8, y: sim.terrain.heightAt(8, 0) + 0.6, z: 0 });
  a.launch({ x: 6, y: 0, z: 2 }, 0.9 + Math.random() * 0.1); b.launch({ x: -6, y: 0, z: -2 }, 0.9 + Math.random() * 0.1);
  const bots = [new Bot(a, 0.8), new Bot(b, 0.8)];
  let done = false;
  for (let t = 0; t < MAX_T && !done; t += STEP) {
    const inputs = new Map(); for (const bot of bots) inputs.set(bot.top, bot.think(STEP, sim.tops));
    sim.step(inputs);
    for (const e of sim.events) {
      if (e.type === 'clash') clashes++;
      if (e.type === 'critical') crits++;
      if (e.type === 'burst' || e.type === 'spinout') { finishes[e.type] = (finishes[e.type] || 0) + 1; if (e.style) styles[e.style] = (styles[e.style] || 0) + 1; times.push(t); done = true; }
    }
    sim.events.length = 0;
  }
  if (!done) { finishes.timeout = (finishes.timeout || 0) + 1; times.push(MAX_T); }
}
twists.sort((x, y) => x - y);
unders.sort((x, y) => x - y);
const uq = (p) => unders[Math.floor(p * (unders.length - 1))].toFixed(3);
console.log(`how far under (per real hit, n=${unders.length}): 50% ${uq(0.5)} 70% ${uq(0.7)} 80% ${uq(0.8)} 85% ${uq(0.85)} 90% ${uq(0.9)} 95% ${uq(0.95)} max ${uq(1)}`);
const q = (p) => twists[Math.floor(p * (twists.length - 1))].toFixed(2);
times.sort((x, y) => x - y);
console.log(`rounds ${pairs.length * N} | clashes ${clashes} | critical events ${crits} (${(100 * crits / Math.max(1, clashes)).toFixed(0)}% of clashes) by part ${JSON.stringify(critByRole)}`);
console.log(`twist factor per contact: min ${q(0)} 10% ${q(0.1)} median ${q(0.5)} 90% ${q(0.9)} max ${q(1)}`);
console.log(`finishes ${JSON.stringify(finishes)} burst styles ${JSON.stringify(styles)} | median round ${times[times.length >> 1].toFixed(1)} s`);
