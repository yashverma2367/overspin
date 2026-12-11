// Kingsbane checks: node tools/kingsbane.mjs [runs]
// 1) solo spin: does the lopsided (point-heavy) layer stay upright and centred?
// 2) bot fights vs every bey: results, how many blade strikes land, burst damage per strike.
import R from '@dimforge/rapier3d-compat';
await R.init();
const { Sim, STEP } = await import('../src/sim.js');
const { Bot } = await import('../src/bot.js');
const RUNS = Number(process.argv[2] || 3);

// ---- 1) solo
{
  const sim = new Sim(R);
  const k = sim.addTop({ bey: 'kingsbane', spinDir: 1, name: 'K', isBot: true });
  k.spawn({ x: 0, y: 3, z: 0 });
  k.launch({ x: 0, y: 0, z: 0 }, 0.9);
  let maxTilt = 0, t = 0, end = 'alive';
  const samples = [];
  for (; t < 40; t += STEP) {
    sim.step(new Map());
    for (const e of sim.events) if (e.type === 'spinout') end = 'spinout';
    sim.events.length = 0;
    if (end !== 'alive' || !k.body) break;
    const up = k.up();
    if (t > 1) maxTilt = Math.max(maxTilt, Math.acos(Math.min(1, up.y)) * 57.3);
    if (Math.abs(t % 5) < STEP) {
      const p = k.body.translation();
      samples.push(`t${t.toFixed(0)} spin ${k.spin().toFixed(0)} r ${Math.hypot(p.x, p.z).toFixed(1)} tilt ${(Math.acos(Math.min(1, up.y)) * 57.3).toFixed(1)}°`);
    }
  }
  console.log(`solo: ${end} at ${t.toFixed(1)}s, max tilt ${maxTilt.toFixed(1)}°`);
  console.log('  ' + samples.join(' | '));
}

// ---- 2) fights
for (const opp of ['razorFang', 'ironWarden', 'lunarSage', 'kingsbane']) {
  const out = [];
  for (let r = 0; r < RUNS; r++) {
    const sim = new Sim(R);
    const a = sim.addTop({ bey: 'kingsbane', spinDir: 1, name: 'K', isBot: true });
    const b = sim.addTop({ bey: opp, spinDir: 1, name: 'O', isBot: true });
    const ang = Math.random() * Math.PI * 2;
    a.spawn({ x: Math.cos(ang) * 30, y: 3, z: Math.sin(ang) * 30 });
    b.spawn({ x: -Math.cos(ang) * 30, y: 3, z: -Math.sin(ang) * 30 });
    a.launch({ x: -Math.cos(ang) * 30, y: 0, z: -Math.sin(ang) * 30 }, 0.9);
    b.launch({ x: Math.cos(ang) * 30, y: 0, z: Math.sin(ang) * 30 }, 0.9);
    const bots = [new Bot(a, 0.7), new Bot(b, 0.7)];
    let end = null, t = 0, strikes = 0, win = '-';
    let lockBefore = 0, strikeDmg = 0;
    for (; t < 120 && !end; t += STEP) {
      const inputs = new Map();
      for (const bot of bots) inputs.set(bot.top, bot.think(STEP, sim.tops));
      lockBefore = b.lock ?? 0;
      sim.step(inputs);
      for (const e of sim.events) {
        if (e.type === 'bladeStrike') strikes++;
        if (e.type === 'burst' && !end) (end = 'burst'), (win = e.top === b ? 'K' : 'O');
        else if (e.type === 'spinout' && !end) (end = 'spin'), (win = e.top === b ? 'K' : 'O');
      }
      sim.events.length = 0;
      if (!end && a.state === 'burst') (end = 'burst'), (win = 'O');
      if (!end && b.state === 'burst') (end = 'burst'), (win = 'K');
    }
    out.push(`${win} ${end || 'timeout'} ${t.toFixed(0)}s strikes ${strikes}`);
  }
  console.log(`K v ${opp.padEnd(11)} ${out.join(' | ')}`);
}
