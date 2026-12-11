// Lunar Sage moves: node tools/lunarsage.mjs
import R from '@dimforge/rapier3d-compat';
await R.init();
const { Sim, STEP } = await import('../src/sim.js');
const pair = (other, dist) => {
  const s = new Sim(R);
  const ls = s.addTop({ bey: 'lunarSage', name: 'LS' }), o = s.addTop({ bey: other, name: 'O' });
  ls.spawn({ x: 0, y: s.terrain.heightAt(0, dist / 2) + 0.05, z: dist / 2 }, 0); ls.launch({ x: 0, y: 0, z: 0 }, 1);
  o.spawn({ x: 0, y: s.terrain.heightAt(0, -dist / 2) + 0.05, z: -dist / 2 }, 0); o.launch({ x: 0, y: 0, z: 0 }, 1);
  for (let i = 0; i < 60; i++) { s.step(new Map()); s.events.length = 0; }
  ls.meter = 1; o.meter = 1;
  return { s, ls, o };
};
const gap = (a, b) => { const p = a.body.translation(), q = b.body.translation(); return Math.hypot(p.x - q.x, p.z - q.z); };
const KEEP = ['moveStart', 'moveHit', 'moveMiss', 'counter', 'tidalBind', 'tidalEnd', 'quakePop', 'clash', 'burst'];
const report = (label, s, ls, o, ev, extra = '') => console.log(`${label.padEnd(42)} LS lock ${ls.lock.toFixed(2)} spin ${ls.spin().toFixed(0)} | O lock ${o.lock.toFixed(2)} spin ${o.spin().toFixed(0)} ${extra}\n    ${ev.join(' ')}`);

// Gale Veil: Lunar Sage raises the veil, then each attack is thrown at it (vs no veil as a baseline)
const veil = (label, other, dist, attack, veilOn, extraIn = null) => {
  const { s, ls, o } = pair(other, dist); const ev = []; const l0 = ls.lock, sp0 = ls.spin();
  for (let i = 0; i < Math.round(3 / STEP); i++) {
    const inLS = veilOn && i === 0 ? { move: 'special' } : null;
    s.step(new Map([[o, attack(i, ls, o)], [ls, inLS]]));
    for (const e of s.events) if ([...KEEP, 'veilEvade'].includes(e.type)) ev.push(`${e.type}${e.top ? ':' + e.top.name : ''}`);
    s.events.length = 0;
  }
  report(`${label} ${veilOn ? '[VEIL]' : '[none]'}`, s, ls, o, ev);
};
let oRef = null;
const comet = (i, ls) => (i === 10 ? { move: 'special', target: ls } : null);
const ult = (i, ls) => (i === 10 ? { move: 'ult', target: ls } : null);
const ram = (i, ls, o) => { const p = o.body.translation(), q = ls.body.translation(); const dx = q.x - p.x, dz = q.z - p.z, d = Math.hypot(dx, dz) || 1; return { x: dx / d, z: dz / d, dash: d < 9, dashDir: { x: dx, z: dz } }; };
for (const on of [false, true]) veil('comet', 'razorFang', 40, comet, on);
for (const on of [false, true]) veil('driving + dash', 'razorFang', 30, ram, on);
for (const on of [false, true]) veil('guillotine', 'razorFang', 14, ult, on);
for (const on of [false, true]) veil('quake', 'ironWarden', 12, ult, on);
// 4) Tidal Lock variants
const tidal = (label, other, dist, breakAt = null) => {
  const { s, ls, o } = pair(other, dist); const ev = []; const o0 = o.spin(), l0 = ls.spin();
  let bindT = null;
  for (let i = 0; i < Math.round(4.5 / STEP); i++) {
    if (ls.move?.phase === 'bind' && bindT === null) bindT = s.time;
    const inO = breakAt !== null && bindT !== null && breakAt.some((b) => Math.abs(s.time - bindT - b) < STEP / 2) ? { x: 1, z: 0, dash: true } : null;
    s.step(new Map([[ls, i === 0 ? { move: 'ult', target: o } : null], [o, inO]]));
    for (const e of s.events) if (KEEP.includes(e.type)) ev.push(`${e.type}${e.top ? ':' + e.top.name : ''}${e.why ? '(' + e.why + ')' : ''}@${s.time.toFixed(2)}`);
    s.events.length = 0;
  }
  report(label, s, ls, o, ev, `| spin moved: O ${o0.toFixed(0)}->${o.spin().toFixed(0)}, LS ${l0.toFixed(0)}->${ls.spin().toFixed(0)} | meter ${ls.meter.toFixed(2)}`);
};
tidal('tidal lock on Iron Warden (15 away)', 'ironWarden', 15);
tidal('tidal lock, target dashes at 0.4 s (too soon)', 'razorFang', 15, [0.4]);
tidal('tidal lock, target dashes at 0.4 and 1.0 s', 'razorFang', 15, [0.4, 1.0]);
tidal('tidal lock out of range (50)', 'ironWarden', 50);
