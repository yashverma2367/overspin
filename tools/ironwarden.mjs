// Iron Warden moves: node tools/ironwarden.mjs
import R from '@dimforge/rapier3d-compat';
await R.init();
const { Sim, STEP } = await import('../src/sim.js');
const pair = (dist) => {
  const s = new Sim(R);
  const rf = s.addTop({ bey: 'razorFang', name: 'RF' }), iw = s.addTop({ bey: 'ironWarden', name: 'IW' });
  rf.spawn({ x: 0, y: s.terrain.heightAt(0, -dist / 2) + 0.05, z: -dist / 2 }, 0); rf.launch({ x: 0, y: 0, z: 0 }, 1);
  iw.spawn({ x: 0, y: s.terrain.heightAt(0, dist / 2) + 0.05, z: dist / 2 }, 0); iw.launch({ x: 0, y: 0, z: 0 }, 1);
  for (let i = 0; i < 60; i++) { s.step(new Map()); s.events.length = 0; }
  rf.meter = 1; iw.meter = 1;
  return { s, rf, iw };
};
const runCounter = (label, rfAction, counterWhen, dist = 40) => {
  const { s, rf, iw } = pair(dist);
  rfRef = rf;
  const ev = []; let countered = false;
  for (let i = 0; i < Math.round(2.5 / STEP); i++) {
    const pr = rf.body?.translation(), pi = iw.body?.translation();
    const gap = pr && pi ? Math.hypot(pr.x - pi.x, pr.z - pi.z) : 99;
    const inIW = !countered && counterWhen(gap, i) ? ((countered = true), { move: 'special', target: rf }) : null;
    s.step(new Map([[rf, rfAction(i, iw)], [iw, inIW]]));
    for (const e of s.events) if (['moveStart', 'moveHit', 'counter', 'counterWhiff', 'burst', 'clash'].includes(e.type)) ev.push(`${e.type}${e.top ? ':' + e.top.name : ''}`);
    s.events.length = 0;
  }
  console.log(`${label.padEnd(44)} RF lock ${rf.lock.toFixed(2)}/${rf.notches} | IW lock ${iw.lock.toFixed(2)}/${iw.notches} | ${ev.join(' ')}`);
};
const comet = (i, tg) => (i === 0 ? { move: 'special', target: tg } : null);
const ult = (i, tg) => (i === 0 ? { move: 'ult', target: tg } : null);
const ram = (i, tg) => (i > 0 ? { x: 0, z: 1 } : null); // just drive at it (dash near the end)
let rfRef = null;
const ramDash = (i, tg) => { // steer at the Warden, dash when close
  const p = rfRef.body.translation(), q = tg.body.translation();
  const dx = q.x - p.x, dz = q.z - p.z, d = Math.hypot(dx, dz) || 1;
  return { x: dx / d, z: dz / d, dash: d < 9, dashDir: { x: dx, z: dz } };
};
runCounter('comet into a timed counter (at 20 away)', comet, (gap) => gap < 20);
runCounter('comet into a too-early counter (at 60 away)', comet, (gap, i) => i === 25, 80);
runCounter('comet, no counter (baseline)', comet, () => false);
runCounter('driving + dash into a timed counter', ramDash, (gap) => gap < 7, 30);
runCounter('driving + dash, no counter (baseline)', ramDash, () => false, 30);
runCounter('guillotine onto a countering Warden', ult, (gap, i) => i === Math.round(1.25 / STEP), 14);

// quake: Warden in the middle, targets at different distances, one jumping
const s = new Sim(R);
const iw = s.addTop({ bey: 'ironWarden', name: 'IW' });
iw.spawn({ x: 0, y: s.terrain.heightAt(0, 0) + 0.05, z: 0 }, 0); iw.launch({ x: 0, y: 0, z: 0 }, 1);
const tgt = [8, 15, 21, 30].map((r, k) => {
  const t = s.addTop({ bey: 'lunarSage', name: `r${r}` });
  const a = k * 1.6 + 0.4;
  t.spawn({ x: Math.cos(a) * r, y: s.terrain.heightAt(Math.cos(a) * r, Math.sin(a) * r) + 0.05, z: Math.sin(a) * r }, 0); t.launch({ x: 0, y: 0, z: 0 }, 1);
  return t;
});
const jumper = s.addTop({ bey: 'lunarSage', name: 'jumper' });
jumper.spawn({ x: -12, y: s.terrain.heightAt(-12, 0) + 0.05, z: 0 }, 0); jumper.launch({ x: 0, y: 0, z: 0 }, 1);
for (let i = 0; i < 60; i++) { s.step(new Map()); s.events.length = 0; }
iw.meter = 1;
const pops = [];
for (let i = 0; i < Math.round(2 / STEP); i++) {
  // the jumper hops just as the ring would reach it
  if (i === Math.round(0.62 / STEP)) { const v = jumper.body.linvel(); jumper.body.setLinvel({ x: v.x, y: 9, z: v.z }, true); }
  s.step(new Map([[iw, i === 0 ? { move: 'ult' } : null]]));
  for (const e of s.events) { if (e.type === 'quake') pops.push(`quake@${s.time.toFixed(2)}`); if (e.type === 'quakePop') pops.push(`${e.top.name}@${s.time.toFixed(2)}`); }
  s.events.length = 0;
}
console.log(`quake: ${pops.join(' ')} | stunned: ${[...tgt, jumper].map((t) => `${t.name}:${t.stunUntil ? 'yes' : 'no'}`).join(' ')}`);
console.log(`   burst gauge: ${[...tgt, jumper].map((t) => `${t.name} ${t.lock.toFixed(2)}/${t.notches}`).join(' | ')}`);
console.log(`   spin: ${[...tgt, jumper].map((t) => `${t.name} ${t.spin().toFixed(0)}`).join(' | ')}`);
