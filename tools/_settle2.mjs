import R from '@dimforge/rapier3d-compat';
await R.init();
const { Sim, STEP } = await import('../src/sim.js');
const { bowlHeight } = await import('../src/terrain.js');
const arc = (f, t, T, g = 28) => ({ x: (t.x - f.x) / T, y: (t.y - f.y + 0.5 * g * T * T) / T, z: (t.z - f.z) / T });
for (const T of [1.0, 1.3]) for (const bey of ['razorFang', 'ironWarden', 'lunarSage']) {
  const sim = new Sim(R); const t = sim.addTop({ bey, name: 'X' });
  const m = { x: 0, y: bowlHeight(0, 91) + 2.75, z: 91.25 }, L = { x: 0, z: 40, y: bowlHeight(0, 40) + 0.5 };
  const v0 = arc(m, L, T);
  t.spawn(m, 0); t.launch(v0, 1); t.launchSettle = 1.1; t.launchGraceUntil = 2.5;
  let landed = null, air = 0, n = 0, maxTilt = 0, hops = 0, wasAir = false, impactVy = 0;
  for (let i = 0; i < Math.round(4 / STEP); i++) {
    sim.step(new Map()); sim.events.length = 0;
    const g = t.grounded();
    if (landed === null) { if (g && sim.time > 0.4) { landed = sim.time; } else { impactVy = Math.min(impactVy, t.body.linvel().y); continue; } }
    if (sim.time > landed + 2) break;
    n++; if (!g) air++;
    if (!g && !wasAir) hops++;
    wasAir = !g;
    const up = t.up(); maxTilt = Math.max(maxTilt, Math.acos(Math.min(1, up.y)) * 180 / Math.PI);
  }
  console.log(`flight ${T}s ${bey.padEnd(10)} launch vy ${v0.y.toFixed(1)} impact vy ${impactVy.toFixed(1)} | first 2 s after touchdown: airborne ${(100 * air / n).toFixed(0)}% (${hops} hops), max tilt ${maxTilt.toFixed(0)}°`);
}
