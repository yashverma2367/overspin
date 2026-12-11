// Stadium layout: the original smooth concave bowl (radius 100), plus a few low-key pieces placed to
// start fights: one shared source for physics (sim/terrain), visuals (world) and bots.
//   - grind strip: a flat ring painted on the floor. Run along it and you grind (sparks) and build
//     speed; peel off it and you leave with that speed: a rail-rush into your target.
//   - jump kickers aimed into the middle: tops coming down the slope get thrown into the fight
//     (airborne tops are exposed to underside criticals).
//   - crumbling towers around the centre: cover to break through.
//   - short posts in the middle ring and curved cover walls high on the slope (all crumbly bricks).
//   - two thin grind lines (like the anime's): one mid-bowl, one around the upper ring.
export const BOWL_R = 100;
export const BOWL_DEPTH = 6;

// the original stadium profile: a smooth concave bowl, flat outside the rim
export function stadiumHeight(x, z) {
  const r = Math.hypot(x, z) / BOWL_R;
  if (r >= 1) return BOWL_DEPTH;
  return BOWL_DEPTH * Math.pow(r, 2.4);
}

// grind strips: thin glowing lines (half-width w), with a slightly wider catch zone so you can get on
export const STRIPS = [
  { r: 44, w: 0.4, catch: 1.0 },
  { r: 84, w: 0.4, catch: 1.0 }, // the upper ring, near the rim
];
export const STRIP = STRIPS[0]; // (kept for older callers)

// jump kickers on the slope, aimed at the centre (kept off the launch lines at 90/270 degrees)
export const KICKERS = [0, 135, 225].map((d) => {
  const a = (d * Math.PI) / 180, r = 62;
  return { x: Math.cos(a) * r, z: Math.sin(a) * r, yaw: Math.atan2(-Math.cos(a), -Math.sin(a)), tilt: -0.24, half: [3, 0.45, 4] };
});

// crumbling brick towers around the middle (cover you can smash through)
export const TOWERS = [45, 180, 315].map((d) => {
  const a = (d * Math.PI) / 180, r = 22;
  return { x: Math.cos(a) * r, z: Math.sin(a) * r, hx: 2.2, hy: 3.2, hz: 2.2 };
});

// short posts between the towers, just inside the inner strip: things to bank off and hide behind
export const POSTS = [30, 150, 240].map((d) => { // off the launch lines (0/90/180/270)
  const a = (d * Math.PI) / 180, r = 34;
  return { x: Math.cos(a) * r, z: Math.sin(a) * r, hx: 1.1, hy: 1.6, hz: 1.1 };
});

// curved cover walls high on the slope, on the diagonals (clear of every launch lane: 0/90/180/270)
export const ARCS = [45, 135, 225, 315].map((d) => ({ r: 73, a: (d * Math.PI) / 180, span: 0.17, thick: 1.2, h: 1.8 }));
