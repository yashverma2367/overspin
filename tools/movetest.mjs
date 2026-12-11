// special/ultimate check: node tools/movetest.mjs
import R from '@dimforge/rapier3d-compat';
await R.init();
const { Sim, STEP } = await import('../src/sim.js');
const scen = (label, slot, { dist = 14, preLock = 0, dodge = false, victim = 'ironWarden' } = {}) => {
  const s = new Sim(R);
  const a = s.addTop({ bey: 'razorFang', name: 'A' }), b = s.addTop({ bey: victim, name: 'B' });
  a.spawn({ x: 0, y: s.terrain.heightAt(0, -dist / 2) + 0.05, z: -dist / 2 }, 0); a.launch({ x: 0, y: 0, z: 0 }, 1);
  b.spawn({ x: 0, y: s.terrain.heightAt(0, dist / 2) + 0.05, z: dist / 2 }, 0); b.launch({ x: 0, y: 0, z: 0 }, 1);
  for (let i = 0; i < 60; i++) { s.step(new Map()); s.events.length = 0; } // settle
  a.meter = 1; b.lock = preLock;
  const ev = [], lock0 = b.lock, spin0 = a.spin();
  let maxH = 0;
  for (let i = 0; i < Math.round(2.5 / STEP); i++) {
    const inA = i === 0 ? { x: 0, z: 0, move: slot, target: b } : null;
    const tHang = Math.round(0.85 / STEP), tLate = Math.round(1.2 / STEP);
    const inB = dodge === 'dash' ? (i > tHang ? { x: 1, z: 0, dash: i === tHang + 1 } : null) : dodge === 'late' ? (i > tLate ? { x: 1, z: 0, dash: i === tLate + 1 } : null) : dodge && i > Math.round(0.5 / STEP) ? { x: dodge, z: 0 } : null; // run sideways during the hang
    s.step(new Map([[a, inA], [b, inB]]));
    for (const e of s.events) if (['moveStart', 'moveRelease', 'moveHit', 'moveMiss', 'ultHang', 'ultSlam', 'critical', 'burst'].includes(e.type)) ev.push(`${e.type}@${s.time.toFixed(2)}`);
    s.events.length = 0;
    if (a.body) maxH = Math.max(maxH, a.body.translation().y - s.terrain.heightAt(a.body.translation().x, a.body.translation().z));
  }
  const pb = b.body ? b.body.translation() : null;
  console.log(`${label.padEnd(34)} meter ${a.meter.toFixed(2)} | B lock ${lock0.toFixed(2)} -> ${b.lock.toFixed(2)} / ${b.notches} | B state ${b.state} | A spin ${spin0.toFixed(0)}->${a.spin().toFixed(0)} | A max height ${maxH.toFixed(1)}\n    ${ev.join(' ')}`);
};
scen('special: comet, 14 away', 'special');
scen('special: comet at Lunar Sage, 40 away', 'special', { dist: 40, victim: 'lunarSage' });
scen('special: comet, 70 away (target moving)', 'special', { dist: 70, dodge: 0.8 });
scen('special: comet, 150 away (movement)', 'special', { dist: 150 });
scen('ult: fresh target (no one-shot)', 'ult');
scen('ult: damaged target (lock 2.5)', 'ult', { preLock: 2.5, victim: 'lunarSage' });
scen('ult: target drives sideways (casual)', 'ult', { dodge: 0.6 });
scen('ult: target dodges at full speed', 'ult', { dodge: 1 });
scen('ult: target DASHES out during the hang', 'ult', { dodge: 'dash' });
scen('ult: target dashes too late (dive)', 'ult', { dodge: 'late' });
