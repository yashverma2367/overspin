// bot navigation check: can a bot reach a target through/around walls without killing itself on them?
import R from '@dimforge/rapier3d-compat';
await R.init();
const { Sim, STEP } = await import('../src/sim.js');
const { Bot } = await import('../src/bot.js');
const { BOWL_R } = await import('../src/terrain.js');
const RING = BOWL_R + 1.5;
const cases = [
  { name: 'outside, no gap', bot: [112, 0], tgt: [60, 0] },
  { name: 'outside, gap 90° away', bot: [112, 0], tgt: [0, 60], gapAt: Math.PI / 2 },
  { name: 'outside, gap behind (180°)', bot: [112, 0], tgt: [60, 0], gapAt: Math.PI },
  { name: 'inside, target outside, gap', bot: [40, 0], tgt: [0, -114], gapAt: -2.2 },
  { name: 'pillar in the way', bot: [-30, 0], tgt: [30, 0], pillar: true },
];
for (const c of cases) for (let trial = 0; trial < 2; trial++) {
  const sim = new Sim(R);
  if (c.pillar) {
    // a fat brick pillar right on the line between them
    sim.terrain.addBrickWall(0, 0, 3, 3, 3, { kind: 'pillar', strength: 999, bw: 1.6, bh: 1.4 });
  }
  if (c.gapAt !== undefined) {
    const g = c.gapAt, n = { x: Math.cos(g), y: 0, z: Math.sin(g) };
    sim.terrain.breakAt({ x: n.x * RING, y: sim.terrain.heightAt(n.x * RING, n.z * RING) + 1, z: n.z * RING }, n, 60, 0);
  }
  const b = sim.addTop({ bey: ['razorFang', 'ironWarden'][trial], name: 'bot', isBot: true });
  const t = sim.addTop({ bey: 'lunarSage', name: 'tgt', spinDir: -1 });
  const h = (x, z) => sim.terrain.heightAt(x, z) + 0.6;
  b.spawn({ x: c.bot[0], y: h(...c.bot), z: c.bot[1] }); b.launch({ x: 0, y: 0, z: 0 }, 1);
  t.spawn({ x: c.tgt[0], y: h(...c.tgt), z: c.tgt[1] }); t.launch({ x: 0, y: 0, z: 0 }, 1);
  const bot = new Bot(b, 0.8);
  let reached = null, wallBumps = 0, lastWall = null;
  for (let i = 0; i < Math.round(25 / STEP); i++) {
    const inp = new Map([[b, bot.think(STEP, sim.tops)]]);
    sim.step(inp);
    // keep the target parked
    if (t.body) { const p = t.body.translation(); t.body.setTranslation({ x: c.tgt[0], y: p.y, z: c.tgt[1] }, true); t.body.setLinvel({ x: 0, y: 0, z: 0 }, true); }
    if (b.lastWall && b.lastWall !== lastWall) { lastWall = b.lastWall; wallBumps++; }
    if (b.state !== 'spinning' || !b.body) break;
    const p = b.body.translation();
    if (reached === null && Math.hypot(p.x - c.tgt[0], p.z - c.tgt[1]) < 3) { reached = sim.time; break; }
  }
  sim.events.length = 0;
  console.log(`${c.name.padEnd(28)} ${b.bey.padEnd(10)} | ${reached !== null ? `reached in ${reached.toFixed(1)}s` : 'NOT reached in 25s'} | wall bumps ${wallBumps} | spin ${b.spin().toFixed(0)}/72 lock ${b.lock.toFixed(2)} | ${b.state}`);
}
