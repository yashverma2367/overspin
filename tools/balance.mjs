// Move balance: one bey with its moves on vs off, against each bey (bots, skill 0.7): node tools/balance.mjs [runs] [bey]
import R from '@dimforge/rapier3d-compat';
await R.init();
const { Sim, STEP } = await import('../src/sim.js');
const { Bot } = await import('../src/bot.js');
const MV = await import('../src/moves.js');
const RUNS = Number(process.argv[2] || 8);
const ME = process.argv[3] || 'razorFang';
const saved = MV.MOVESETS[ME];
for (const opp of (process.argv[4] ? process.argv[4].split(',') : ['razorFang', 'ironWarden', 'lunarSage'])) {
  for (const on of [false, true]) {
    MV.MOVESETS[ME] = on ? saved : undefined;
    let wins = 0, losses = 0, draws = 0, specials = 0, specHits = 0, ults = 0, ultHits = 0, tHalf = [], len = 0;
    for (let r = 0; r < RUNS; r++) {
      const sim = new Sim(R);
      const a = sim.addTop({ bey: ME, name: 'A', isBot: true }), b = sim.addTop({ bey: opp, name: 'B', isBot: true });
      const ang = Math.random() * 6.28;
      a.spawn({ x: Math.cos(ang) * 30, y: 3, z: Math.sin(ang) * 30 }); b.spawn({ x: -Math.cos(ang) * 30, y: 3, z: -Math.sin(ang) * 30 });
      a.launch({ x: -Math.cos(ang) * 30, y: 0, z: -Math.sin(ang) * 30 }, 0.9); b.launch({ x: Math.cos(ang) * 30, y: 0, z: Math.sin(ang) * 30 }, 0.9);
      const bots = [new Bot(a, 0.7), new Bot(b, 0.7)];
      let t = 0, half = null;
      for (; t < (Number(process.env.CAP) || 90) && a.state === 'spinning' && b.state === 'spinning'; t += STEP) {
        const inp = new Map(); for (const bo of bots) inp.set(bo.top, bo.think(STEP, sim.tops));
        sim.step(inp);
        for (const e of sim.events) {
          if (e.type === 'moveStart' && e.top === a) e.slot === 'ult' ? ults++ : specials++;
          if ((e.type === 'moveHit' || e.type === 'counter' || e.type === 'tidalBind') && e.top === a) e.type === 'counter' || e.id === 'ripperCharge' ? specHits++ : ultHits++;
          if (e.type === 'tidalBind' && e.top === a) {} // counted above as an ult hit
          if (e.type === 'quakePop' && e.by === a) ultHits++;
        }
        sim.events.length = 0;
        if (half === null && (a.meter || 0) >= 0.5) half = t;
      }
      len += t;
      if (half !== null) tHalf.push(half);
      const aOk = a.state === 'spinning', bOk = b.state === 'spinning';
      if (aOk && !bOk) wins++; else if (bOk && !aOk) losses++; else draws++;
    }
    const avgHalf = tHalf.length ? (tHalf.reduce((x, y) => x + y, 0) / tHalf.length).toFixed(0) + 's' : '-';
    console.log(`${ME} vs ${opp.padEnd(10)} moves ${on ? 'ON ' : 'OFF'} | wins ${wins} loses ${losses} unfinished ${draws} | avg ${(len / RUNS).toFixed(0)}s | 1st half-meter ~${avgHalf} | comets ${specials} (hit ${specHits}) ults ${ults} (hit ${ultHits})`);
  }
}
