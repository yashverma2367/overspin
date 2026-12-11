import R from '@dimforge/rapier3d-compat';
await R.init();
const world = new R.World({ x: 0, y: -9.8, z: 0 });
// nrows = ncols = 4 cells -> 5x5 samples; put a bump at sample (row 1, col 3)
const n = 4, size = 8; // 8x8 units, 2-unit cells
const h = new Float32Array((n + 1) * (n + 1));
const idx = (r, c) => r + c * (n + 1); // column-major
h[idx(1, 3)] = 3;
const body = world.createRigidBody(R.RigidBodyDesc.fixed());
world.createCollider(R.ColliderDesc.heightfield(n, n, h, { x: size, y: 1, z: size }), body);
world.step();
let best = null;
for (let x = -4; x <= 4; x += 2) for (let z = -4; z <= 4; z += 2) {
  const hit = world.castRay(new R.Ray({ x, y: 10, z }, { x: 0, y: -1, z: 0 }), 20, true);
  const y = hit ? 10 - hit.timeOfImpact : null;
  if (y > 1) best = { x, z, y };
}
console.log('bump at sample(row=1,col=3) found at', best);
