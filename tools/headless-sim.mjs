// Headless bot-vs-bot tuning harness: node tools/headless-sim.mjs [rounds]
// Prints how rounds finish per matchup so burst/stamina/ring-out balance can be tuned.
import R from '@dimforge/rapier3d-compat';
import { Sim, STEP } from '../src/sim.js';
import { Bot } from '../src/bot.js';

await R.init();
const ROUNDS = Number(process.argv[2] || 6);
const MAX_T = 90;

const combos = [['razorFang'], ['ironWarden'], ['lunarSage']];

function round(c1, c2, seed) {
  const sim = new Sim(R);
  const a = sim.addTop({ bey: c1[0], spinDir: 1, name: 'A' });
  const b = sim.addTop({ bey: c2[0], spinDir: seed % 3 === 0 ? -1 : 1, name: 'B' });
  a.spawn({ x: -8, y: 0.6, z: 0 });
  b.spawn({ x: 8, y: 0.6, z: 0 });
  a.launch({ x: 6, y: 0, z: 2 }, 0.85 + Math.random() * 0.15);
  b.launch({ x: -6, y: 0, z: -2 }, 0.85 + Math.random() * 0.15);
  const bots = [new Bot(a, 0.8), new Bot(b, 0.8)];
  let maxLock = [0, 0];
  let clashes = 0;
  let maxSpeed = 0;
  for (let t = 0; t < MAX_T; t += STEP) {
    const inputs = new Map();
    for (const bot of bots) inputs.set(bot.top, bot.think(STEP, sim.tops));
    sim.step(inputs);
    sim.tops.forEach((tp, i) => {
      maxLock[i] = Math.max(maxLock[i], tp.lock);
      if (tp.body) {
        const v = tp.body.linvel();
        maxSpeed = Math.max(maxSpeed, Math.hypot(v.x, v.z));
      }
    });
    for (const e of sim.events) {
      if (e.type === 'clash') clashes++;
      if (e.type === 'burst' || e.type === 'ringout' || e.type === 'spinout') {
        return { finish: e.type, loser: e.top.name, ledger: sim.tops.map((tp) => Object.fromEntries(Object.entries(tp.ledger).map(([k, v]) => [k, Math.round(v)]))), t: t.toFixed(1), clashes, maxLock: maxLock.map((x) => x.toFixed(2)), maxSpeed: maxSpeed.toFixed(1) };
      }
    }
    sim.events.length = 0;
  }
  return { finish: 'timeout', clashes, maxLock: maxLock.map((x) => x.toFixed(2)), maxSpeed: maxSpeed.toFixed(1), spins: sim.tops.map((t) => t.spin().toFixed(1)) };
}

const tally = {};
const times = [];
for (let i = 0; i < combos.length; i++) {
  for (let j = i; j < combos.length; j++) {
    for (let r = 0; r < ROUNDS; r++) {
      const res = round(combos[i], combos[j], r);
      const key = `${combos[i][0]} vs ${combos[j][0]}`;
      console.log(key.padEnd(22), JSON.stringify(res));
      tally[res.finish] = (tally[res.finish] || 0) + 1;
      times.push(Number(res.t || 90));
    }
  }
}
console.log('\nfinish totals:', tally);
console.log('avg round seconds:', (times.reduce((a, b) => a + b, 0) / times.length).toFixed(1), 'median:', times.sort((a, b) => a - b)[times.length >> 1].toFixed(1));
