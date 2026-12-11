// Still Air: node tools/stillair.mjs
import R from '@dimforge/rapier3d-compat';
await R.init();
const { Sim, STEP } = await import('../src/sim.js');
const s = new Sim(R);
const ls = s.addTop({ bey: 'lunarSage', name: 'LS' });
const rf = s.addTop({ bey: 'razorFang', name: 'RF' }), iw = s.addTop({ bey: 'ironWarden', name: 'IW' });
for (const [t, x, z] of [[ls, 0, 20], [rf, 0, -20], [iw, 18, 0]]) { t.spawn({ x, y: s.terrain.heightAt(x, z) + 0.05, z }, 0); t.launch({ x: 0, y: 0, z: 0 }, 1); }
for (let i = 0; i < 60; i++) { s.step(new Map()); s.events.length = 0; }
ls.meter = 1; rf.meter = 1;
const speeds = { RF: 0, IW: 0, LS: 0 }; const log = [];
let cometTried = false;
for (let i = 0; i < Math.round(4.5 / STEP); i++) {
  const t = i * STEP;
  const toward = (a, b) => { const p = a.body.translation(), q = b.body.translation(); const dx = q.x - p.x, dz = q.z - p.z, d = Math.hypot(dx, dz) || 1; return { x: dx / d, z: dz / d }; };
  const inputs = new Map([
    [ls, i === 30 ? { move: 'ult' } : (t > 0.5 && t < 3.4 ? { ...toward(ls, rf), dash: t > 2 && t < 2.05 } : null)],
    [rf, { ...toward(rf, ls), dash: t > 1 && t < 1.05, move: t > 1.2 && !cometTried ? ((cometTried = true), 'special') : null, target: ls }],
    [iw, { x: -1, z: 0 }],
  ]);
  s.step(inputs);
  for (const e of s.events) if (['moveStart', 'stillEnd', 'clash', 'moveHit'].includes(e.type)) log.push(`${e.type}${e.top ? ':' + e.top.name : ''}${e.why ? '(' + e.why + ')' : ''}@${s.time.toFixed(2)}`);
  s.events.length = 0;
  if (Math.abs(t - 1.5) < STEP / 2 || Math.abs(t - 3.6) < STEP / 2) {
    const sp = (x) => Math.hypot(x.body.linvel().x, x.body.linvel().z).toFixed(1);
    log.push(`[t=${t.toFixed(1)} speeds RF ${sp(rf)} IW ${sp(iw)} LS ${sp(ls)} | still=${!!s.stillAir}]`);
  }
}
console.log(log.join('\n'));
console.log(`RF meter left ${rf.meter.toFixed(2)} (a comet during the still should be refused) | RF lock ${rf.lock.toFixed(2)} | IW lock ${iw.lock.toFixed(2)}`);
