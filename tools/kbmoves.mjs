// Kingsbane moves check: node tools/kbmoves.mjs [runs]
// SWORD DANCE vs each bey (standing / running): slashes landed, damage dealt, Kingsbane's own damage + spin.
// AWAKENED BLADE: a Kingsbane bot hunting with it for 6 s: strikes, damage, fresh-top cap, reach collider.
import R from '@dimforge/rapier3d-compat';
await R.init();
const { Sim, STEP } = await import('../src/sim.js');
const { Bot } = await import('../src/bot.js');
const RUNS = Number(process.argv[2] || 3);

function setup(victim, dist, ang) {
  const s = new Sim(R);
  const a = s.addTop({ bey: 'kingsbane', name: 'K' }), b = s.addTop({ bey: victim, name: 'V' });
  const ax = Math.cos(ang) * dist / 2, az = Math.sin(ang) * dist / 2;
  a.spawn({ x: -ax, y: s.terrain.heightAt(-ax, -az) + 0.05, z: -az }, 0); a.launch({ x: 0, y: 0, z: 0 }, 1);
  b.spawn({ x: ax, y: s.terrain.heightAt(ax, az) + 0.05, z: az }, 0); b.launch({ x: 0, y: 0, z: 0 }, 1);
  for (let i = 0; i < 60; i++) { s.step(new Map()); s.events.length = 0; }
  return { s, a, b };
}

console.log('SWORD DANCE');
for (const victim of ['razorFang', 'ironWarden', 'lunarSage']) {
  for (const run of [false, true]) {
    const rows = [];
    for (let r = 0; r < RUNS; r++) {
      const { s, a, b } = setup(victim, 16, (r / RUNS) * 6.28 + 0.4);
      a.meter = 0.5;
      const lockA = a.lock, lockB = b.lock, spin0 = a.spin();
      let slashes = 0, strikes = 0;
      for (let i = 0; i < Math.round(2.5 / STEP); i++) {
        // the victim either stands, or runs in a circle (no moves; we're testing the dance itself)
        const inB = run ? { x: Math.cos(i * STEP * 2), z: Math.sin(i * STEP * 2) } : null;
        s.step(new Map([[a, i === 0 ? { x: 0, z: 0, move: 'special', target: b } : null], [b, inB]]));
        for (const e of s.events) {
          if (e.type === 'danceSlash') slashes++;
          if (e.type === 'bladeStrike' && e.top === a) strikes++;
        }
        s.events.length = 0;
      }
      rows.push(`hits ${slashes}/3 strikes ${strikes} dealt ${(b.lock - lockB).toFixed(2)} self ${(a.lock - lockA).toFixed(2)} spin ${spin0.toFixed(0)}->${a.spin().toFixed(0)}`);
    }
    console.log(`  ${victim.padEnd(11)} ${run ? 'running ' : 'standing'} ${rows.join(' | ')}`);
  }
}

console.log('AWAKENED BLADE (Kingsbane bot hunting for 6 s; victim bot fights back without moves)');
for (const victim of ['razorFang', 'ironWarden', 'lunarSage']) {
  for (const pre of [0, 2]) {
    const rows = [];
    for (let r = 0; r < RUNS; r++) {
      const { s, a, b } = setup(victim, 20, (r / RUNS) * 6.28 + 0.4);
      a.meter = 1;
      b.lock = pre;
      b.meter = 0;
      const lockB = b.lock, kb = new Bot(a, 0.9), vb = new Bot(b, 0.7);
      let strikes = 0, extDuring = false, burst = false;
      for (let i = 0; i < Math.round(7 / STEP); i++) {
        const inA = kb.think(STEP, s.tops) || {};
        if (i === 0) Object.assign(inA, { move: 'ult', target: b });
        else delete inA.move;
        const inB = vb.think(STEP, s.tops) || {};
        delete inB.move;
        b.meter = 0;
        s.step(new Map([[a, inA], [b, inB]]));
        if (a.bladeExt != null) extDuring = true;
        for (const e of s.events) {
          if (e.type === 'bladeStrike' && e.top === a) strikes++;
          if (e.type === 'burst') burst = true;
        }
        s.events.length = 0;
        if (burst) break;
      }
      rows.push(`strikes ${strikes} lock ${lockB.toFixed(1)}->${burst ? 'BURST' : b.lock.toFixed(2)}/${b.notches}${extDuring ? '' : ' NO-EXT'}${a.bladeExt != null && !burst ? ' EXT-LEFT' : ''}`);
    }
    console.log(`  ${victim.padEnd(11)} pre-lock ${pre} ${rows.join(' | ')}`);
  }
}
