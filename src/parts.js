// Physics description of a top, derived from the SAME design data the 3D model is built from
// (src/beydata.js), so collisions follow the real silhouette:
//  - every rim blade is a convex hull of its actual outline (contact blades reach further out)
//  - the layer core, disc and driver are hulls/cylinders matching their turned profiles
// Pieces carry ids that match the model groups in beymodel.js, so a burst throws the same chunks.
import { BEYS, stackOf, sectorsOf, LAYER_SCALE, sinkAt } from './beydata.js';

export { BEYS };
export const BEY_KEYS = Object.keys(BEYS).filter((k) => !BEYS[k].draft); // drafts: showroom only

// sample a plan-view path (same commands as the renderer) into [x, z] points
function samplePath(cmds, m = 1, seg = 8) {
  const pts = [];
  let cur = [0, 0];
  for (const c of cmds) {
    const t = c[0];
    if (t === 'M' || t === 'L') {
      cur = [c[1], c[2]];
      pts.push(cur);
    } else if (t === 'Q') {
      const [cx, cz, x, z] = c.slice(1);
      for (let k = 1; k <= seg; k++) {
        const s = k / seg, u = 1 - s;
        pts.push([u * u * cur[0] + 2 * u * s * cx + s * s * x, u * u * cur[1] + 2 * u * s * cz + s * s * z]);
      }
      cur = [x, z];
    } else if (t === 'C') {
      const [ax, az, bx, bz, x, z] = c.slice(1);
      for (let k = 1; k <= seg; k++) {
        const s = k / seg, u = 1 - s;
        pts.push([u * u * u * cur[0] + 3 * u * u * s * ax + 3 * u * s * s * bx + s * s * s * x, u * u * u * cur[1] + 3 * u * u * s * az + 3 * u * s * s * bz + s * s * s * z]);
      }
      cur = [x, z];
    }
  }
  return pts.map(([x, z]) => [x, z * m]);
}

// revolve a [r, y] profile into a point cloud for a convex hull
function revolve(profile, y0 = 0, ys = 1, n = 16) {
  const out = [];
  for (const [r, y] of profile) {
    if (r <= 0.001) {
      out.push(0, y0 + y * ys, 0);
      continue;
    }
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      out.push(Math.cos(a) * r, y0 + y * ys, Math.sin(a) * r);
    }
  }
  return out;
}

export function buildTopPieces(key, spinDir = 1) {
  const d = BEYS[key];
  const S = d.stats;
  const m = spinDir > 0 ? -1 : 1;
  const st = stackOf(d);
  const L = d.layer;
  const R = L.rim;
  const { n: sectors, per } = sectorsOf(d);
  const pieces = [];

  // ---- driver: tip ball (ground contact) + body hull
  pieces.push({
    id: 'driver', role: 'tip', density: 2.0, friction: S.tip.friction, frictionRule: 'multiply',
    shapes: [
      { type: 'ball', radius: S.tip.radius, center: [0, S.tip.radius, 0] },
      { type: 'hull', points: revolve(d.driver.body.filter(([, y]) => y > 0.12), 0, 1, 12) },
    ],
  });

  // ---- disc: heavy, mostly hidden under the layer
  pieces.push({
    id: 'disc', role: 'disk', density: S.discDensity, friction: 0.3,
    shapes: [{ type: 'cylinder', radius: d.disc.radius, halfHeight: d.disc.height / 2, center: [0, st.discY + d.disc.height / 2, 0] }],
  });

  // ---- layer core: body + base ring + face, one hull
  const coreProfile = [...L.body, ...L.baseRing].filter(([r]) => r > 0);
  pieces.push({
    id: 'core', role: 'layer', density: S.layerDensity, friction: S.layerFriction,
    shapes: [{ type: 'hull', points: revolve([...coreProfile, [0.3, 0.22]], st.layerY, LAYER_SCALE, 20) }],
  });

  // ---- rim sectors: one convex hull per blade, from its real outline
  const [y0, y1] = R.y;
  const [wr0, wr1, ws] = R.wedge;
  for (let s = 0; s < sectors; s++) {
    const shapes = [];
    for (let k = s * per; k < (s + 1) * per; k++) {
      const a = (k / R.count) * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      const isContact = R.contactEvery > 0 && k % R.contactEvery === 0;
      const pts = [];
      for (const [x, z] of samplePath(isContact ? R.contact : R.blade, m)) {
        // same wedge as the model: the top slopes down toward the rim
        const t = Math.min(1, Math.max(0, (Math.hypot(x, z) - wr0) / (wr1 - wr0)));
        let top = y0 + (y1 - y0) * (1 - (1 - ws) * t);
        let bot = y0 + R.lift;
        if (isContact && R.contactY) {
          // e.g. a thin sword point, pressed down with the face pieces
          const dy = sinkAt(L, Math.hypot(x, z));
          (bot = R.contactY[0] - dy), (top = R.contactY[1] - dy);
        }
        // rotateY(a): x' = x cos a + z sin a, z' = -x sin a + z cos a
        const wx = x * ca + z * sa, wz = -x * sa + z * ca;
        pts.push(wx, st.layerY + bot * LAYER_SCALE, wz, wx, st.layerY + top * LAYER_SCALE, wz);
      }
      shapes.push({ type: 'hull', points: pts, contact: isContact });
    }
    pieces.push({ id: 's' + s, role: 'layer', density: S.layerDensity, friction: S.layerFriction, shapes });
  }

  const reach = Math.max(...[R.blade, R.contact].filter(Boolean).flatMap((p) => samplePath(p).map(([x, z]) => Math.hypot(x, z))));
  return {
    pieces,
    meta: {
      key,
      layer: { name: d.name, kind: d.type, color: d.colors.body, accent: d.colors.gold, notches: S.notches, smash: S.smash },
      disk: { name: `${d.name.split(' ')[0]} Disc` },
      tip: S.tip,
      height: st.layerTop,
      radius: reach,
    },
  };
}
