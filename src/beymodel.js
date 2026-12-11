// OVERSPIN top models, rebuilt from scratch on the Burst design language:
//  - near-circular silhouette: a thick puck body with a vortex rim of many small swept teeth;
//    contact points protrude only slightly (~10-15% of radius)
//  - large sculpted face relief in the center inside a raised metal frame ring (notches, screws)
//  - clear colored shell over opaque parts, chrome weights, gold accents
//  - tall, chunky proportions (total height ~0.7 x diameter)
// All designs are original.
import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { Brush, Evaluator, SUBTRACTION } from 'three-bvh-csg';

import { BEYS, stackOf, sectorsOf, LAYER_SCALE, sinkAt } from './beydata.js';
export { BEYS };

// ============================================================ geometry helpers
export function samplePath(cmds, m = 1, seg = 16) {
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

const toShape = (pts) => new THREE.Shape(pts.map(([x, z]) => new THREE.Vector2(x, -z)));

function extrude(pts, y0, h, bevel = 0.01) {
  const b = Math.min(bevel, h * 0.4);
  const g = new THREE.ExtrudeGeometry(toShape(pts), {
    depth: Math.max(0.002, h - 2 * b), bevelEnabled: b > 0, bevelThickness: b, bevelSize: b * 0.8, bevelSegments: 3, curveSegments: 6,
  });
  g.rotateX(-Math.PI / 2);
  g.translate(0, y0 + b, 0);
  return g;
}

function lathe(profile, segs = 96) {
  const g = new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(Math.max(0, r), y)), segs);
  g.computeVertexNormals();
  return g;
}

function strip(pts, w) {
  const L = [], R = [];
  pts.forEach((p, i) => {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
    const dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz) || 1;
    const t = i === 0 || i === pts.length - 1 ? 0.4 : 1;
    L.push([p[0] - (dz / l) * (w / 2) * t, p[1] + (dx / l) * (w / 2) * t]);
    R.push([p[0] + (dz / l) * (w / 2) * t, p[1] - (dx / l) * (w / 2) * t]);
  });
  return [...L, ...R.reverse()];
}

// extra outline points (every ~0.03) so a sunk piece can bend along the layer's surface
function densify(pts, step = 0.03) {
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    const [x0, z0] = pts[i], [x1, z1] = pts[(i + 1) % pts.length];
    const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, z1 - z0) / step));
    for (let k = 0; k < n; k++) out.push([x0 + ((x1 - x0) * k) / n, z0 + ((z1 - z0) * k) / n]);
  }
  return out;
}
// split triangles until no edge is longer than `step` (flat caps are long slivers otherwise, and would
// cut straight through the bend instead of following it)
function tessellate(g, step = 0.03) {
  const src = (g.index ? g.toNonIndexed() : g).attributes.position.array;
  const out = [];
  const tri = (a, b, c, depth) => {
    const d = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
    const ab = d(a, b), bc = d(b, c), ca = d(c, a), m = Math.max(ab, bc, ca);
    if (m <= step || depth > 12) return out.push(...a, ...b, ...c);
    const mid = (p, q) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2];
    if (m === ab) { const x = mid(a, b); tri(a, x, c, depth + 1); tri(x, b, c, depth + 1); }
    else if (m === bc) { const x = mid(b, c); tri(a, b, x, depth + 1); tri(a, x, c, depth + 1); }
    else { const x = mid(c, a); tri(a, b, x, depth + 1); tri(x, b, c, depth + 1); }
  };
  for (let i = 0; i < src.length; i += 9) tri([src[i], src[i + 1], src[i + 2]], [src[i + 3], src[i + 4], src[i + 5]], [src[i + 6], src[i + 7], src[i + 8]], 0);
  const r = new THREE.BufferGeometry();
  r.setAttribute('position', new THREE.Float32BufferAttribute(out, 3));
  return r;
}
// press every vertex down by the layer's sink at its radius
function sink(g0, L) {
  const g = tessellate(g0);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) p.setY(i, p.getY(i) - sinkAt(L, Math.hypot(p.getX(i), p.getZ(i))));
  g.computeVertexNormals();
  return g;
}

// slope a tooth's top surface down toward the rim (wedge)
function wedge(g, y0, r0, r1, s1) {
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const r = Math.hypot(p.getX(i), p.getZ(i));
    const k = Math.min(1, Math.max(0, (r - r0) / (r1 - r0)));
    const y = p.getY(i);
    if (y > y0 + 0.005) p.setY(i, y0 + (y - y0) * (1 - (1 - s1) * k));
  }
  g.computeVertexNormals();
  return g;
}

const evaluator = new Evaluator();
evaluator.attributes = ['position', 'normal'];
evaluator.useGroups = false;
function prep(g) {
  const p = g.index ? g.toNonIndexed() : g.clone();
  for (const k of Object.keys(p.attributes)) if (k !== 'position' && k !== 'normal') p.deleteAttribute(k);
  p.clearGroups();
  return mergeVertices(p);
}
function subtract(base, cutters) {
  try {
    let brush = new Brush(prep(base));
    brush.updateMatrixWorld();
    for (const c of cutters) {
      const b = new Brush(prep(c));
      b.updateMatrixWorld();
      brush = evaluator.evaluate(brush, b, SUBTRACTION);
    }
    brush.geometry.computeVertexNormals();
    return brush.geometry;
  } catch (e) {
    console.warn('CSG failed', e);
    return base;
  }
}

// ============================================================ materials
const cache = new Map();
let ENV = null; // in-game: reflections on tops only, so the arena stays dark
export function setBeyEnvironment(tex) {
  ENV = tex;
  for (const m of cache.values()) m.envMap = tex;
}
function mat(kind, color) {
  const key = kind + color;
  if (cache.has(key)) return cache.get(key);
  let m;
  if (kind === 'plastic') m = new THREE.MeshPhysicalMaterial({ color, roughness: 0.38, clearcoat: 0.4, clearcoatRoughness: 0.2, envMapIntensity: 0.3 });
  // translucent tinted plastic WITHOUT transmission (transmission re-renders the scene every frame)
  else if (kind === 'clear') m = new THREE.MeshPhysicalMaterial({ color, transparent: true, opacity: 0.6, roughness: 0.1, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.05, envMapIntensity: 0.9 });
  else if (kind === 'metal') m = new THREE.MeshPhysicalMaterial({ color, metalness: 1, roughness: 0.25 });
  else if (kind === 'rubber') m = new THREE.MeshPhysicalMaterial({ color, roughness: 0.9 });
  else if (kind === 'glow') m = new THREE.MeshPhysicalMaterial({ color, emissive: color, emissiveIntensity: 2.2, roughness: 0.3 });
  if (ENV) m.envMap = ENV;
  cache.set(key, m);
  return m;
}

function meshesByMaterial(list) {
  // list: [{ m: Material, g: Geometry }] -> Group, one merged mesh per material
  const by = new Map();
  for (const { m, g } of list) {
    if (!by.has(m)) by.set(m, []);
    const n = g.index ? g.toNonIndexed() : g;
    for (const k of Object.keys(n.attributes)) if (k !== 'position' && k !== 'normal') n.deleteAttribute(k);
    by.get(m).push(n);
  }
  const grp = new THREE.Group();
  for (const [m, gs] of by) {
    const mesh = new THREE.Mesh(mergeGeometries(gs), m);
    mesh.castShadow = mesh.receiveShadow = true;
    grp.add(mesh);
  }
  return grp;
}

// ============================================================ parts
function buildLayer(d, m) {
  const L = d.layer, C = d.colors;
  const M = {
    body: mat('plastic', C.body), dark: mat('plastic', C.dark), clear: mat('clear', C.clear),
    gold: mat('metal', C.gold), chrome: mat('metal', C.chrome), eye: mat('glow', C.eye), gunmetal: mat('metal', 0x7d838e),
  };
  // entries are tagged by burst piece: 'core' or a rim sector ('s0', 's1', ...)
  const lists = { core: [] };
  let cur = 'core';
  const push = (key, g) => (lists[cur] ||= []).push({ m: M[key], g });
  const { per } = sectorsOf(d);

  push('body', lathe(L.body, 128));
  push('dark', lathe(L.baseRing, 128));

  // ---- rim
  const R = L.rim;
  const [y0, y1] = R.y;
  const [wr0, wr1, ws] = R.wedge;
  const W = (g) => wedge(g, y0, wr0, wr1, ws);
  for (let k = 0; k < R.count; k++) {
    cur = 's' + Math.floor(k / per);
    const a = (k / R.count) * Math.PI * 2;
    const isContact = R.contactEvery > 0 && k % R.contactEvery === 0;
    const band = isContact && R.contactY; // contact element with its own height (e.g. a thin sword point)
    const g = band
      ? sink(extrude(densify(samplePath(R.contact, m)), band[0], band[1] - band[0], R.bevel), L).rotateY(a)
      : W(extrude(samplePath(isContact ? R.contact : R.blade, m), y0 + R.lift, y1 - y0 - R.lift, R.bevel)).rotateY(a);
    push(isContact ? R.contactMat : R.mats[k % R.mats.length], g);
    if (R.ridge && !band && (!R.ridge.contactOnly || isContact)) {
      const rg = W(extrude(strip(R.ridge.pts.map(([x, z]) => [x, z * m]), R.ridge.w), y0 + R.lift, y1 - y0 - R.lift + 0.016, 0.005)).rotateY(a);
      push(isContact ? R.ridge.contactMat || R.ridge.mat : R.ridge.mat, rg);
    }
    if (isContact && R.armor) push(R.armor.mat, W(extrude(samplePath(R.armor.path, m), y0 + 0.01, y1 - y0 + 0.006, 0.01)).rotateY(a));
    if (R.studs) {
      for (const [x, z] of R.studs.pts) {
        const top = y0 + (y1 - y0) * (1 - (1 - ws) * Math.min(1, Math.max(0, (Math.hypot(x, z) - wr0) / (wr1 - wr0))));
        push(R.studs.mat, stud(R.studs.r).translate(x, top - 0.004, z * m).rotateY(a));
      }
    }
  }

  cur = 'core';
  // ---- frame: full ring with notches, or bracket bars
  const F = L.frame;
  if (F.ring) {
    const cutters = [];
    for (let k = 0; k < F.notches.count; k++) {
      const b = new THREE.BoxGeometry(0.3, 0.2, F.notches.width);
      b.translate(0.4, 0.25, 0);
      b.rotateY(F.notches.phase + (k / F.notches.count) * Math.PI * 2);
      cutters.push(b);
    }
    push(F.mat, subtract(lathe(F.ring, 128), cutters));
  }
  if (F.brackets) {
    const B = F.brackets;
    for (let k = 0; k < B.count; k++) push(B.mat, extrude(samplePath(B.path), B.y, B.h, 0.012).rotateY(B.phase + (k / B.count) * Math.PI * 2));
  }
  if (F.studs) {
    const B = F.brackets || { count: 1, phase: 0 };
    for (let k = 0; k < B.count; k++)
      for (const [x, z] of F.studs.pts) push(F.studs.mat, stud(F.studs.r, 6).translate(x, F.studs.y, z).rotateY(B.phase + (k / B.count) * Math.PI * 2));
  }

  // ---- weights + screws
  if (L.weights) {
    const Wt = L.weights;
    for (let k = 0; k < Wt.count; k++) {
      const a = Wt.phase + (k / Wt.count) * Math.PI * 2;
      push('gunmetal', extrude(samplePath(Wt.path), Wt.y, Wt.h, 0.01).rotateY(Math.PI / 2).translate(Wt.r, 0, 0).rotateY(a));
    }
  }
  if (L.screws) {
    const S = L.screws;
    for (let k = 0; k < S.count; k++) {
      const a = S.phase + (k / S.count) * Math.PI * 2;
      push('chrome', lathe([[0, 0], [0.026, 0], [0.026, 0.01], [0.022, 0.016], [0.008, 0.018], [0, 0.012]], 6).translate(Math.cos(a) * S.r, S.y - 0.03, Math.sin(a) * S.r));
    }
  }

  // ---- face relief
  push('dark', lathe(L.faceBase, 96));
  for (const f of L.face) {
    const bev = f.bevel ?? 0.005;
    if (f.k === 'mirror') {
      const [sx, sz] = f.scale || [1, 1];
      const full = [...f.half, ...f.half.slice(1, -1).reverse().map(([x, z]) => [-x, z])].map(([x, z]) => [x * sx, z * sz + (f.dz || 0)]);
      push(f.mat, extrude(full, f.y, f.h, bev));
    } else if (f.k === 'poly' || f.k === 'strip') {
      let pts = f.k === 'poly' ? f.pts : strip(f.pts, f.w);
      if (L.faceSink) pts = densify(pts);
      const g = extrude(pts, f.y, f.h, bev);
      push(f.mat, L.faceSink ? sink(g, L) : g);
    }
    else if (f.k === 'pairPoly' || f.k === 'pairStrip') {
      for (const sgn of [1, -1]) {
        const pts = f.pts.map(([x, z]) => [x * sgn, z]);
        push(f.mat, extrude(f.k === 'pairStrip' ? strip(pts, f.w) : pts, f.y, f.h, bev));
      }
    } else if (f.k === 'pairDisc' || f.k === 'pairRing') {
      for (const sgn of [1, -1]) {
        const prof = f.k === 'pairDisc' ? discProfile(f.r, f.h) : ringProfile(f.r, f.t, f.h);
        push(f.mat, lathe(prof, 40).translate(f.x * sgn, f.y, f.z));
      }
    }
  }

  const out = {};
  for (const [id, list] of Object.entries(lists)) out[id] = meshesByMaterial(list);
  return out;
}

// small domed stud / rivet (lathe, 12+ profile points)
function stud(r, segs = 24) {
  const pts = [[0, 0], [r, 0], [r, r * 0.2]];
  for (let i = 1; i <= 9; i++) {
    const a = (i / 9) * (Math.PI / 2);
    pts.push([Math.cos(a) * r * 0.95, r * 0.2 + Math.sin(a) * r * 0.6]);
  }
  pts.push([0, r * 0.8]);
  return lathe(pts, segs);
}
// flat-topped disc with a rounded edge
function discProfile(r, h) {
  const pts = [[0, 0], [r * 0.95, 0]];
  for (let i = 0; i <= 8; i++) {
    const a = -Math.PI / 2 + (i / 8) * Math.PI;
    pts.push([r * 0.95 + Math.cos(a) * h * 0.5 * 0.5, h * 0.5 + Math.sin(a) * h * 0.5]);
  }
  pts.push([0, h]);
  return pts;
}
// rounded annulus
function ringProfile(r, t, h) {
  const pts = [];
  for (let i = 0; i <= 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    pts.push([r + Math.cos(a) * t * 0.5, h * 0.5 + Math.sin(a) * h * 0.5]);
  }
  return pts;
}

function buildDisc(d, m) {
  const D = d.disc;
  const out = [];
  for (let i = 0; i < 720; i++) {
    const a = (i / 720) * Math.PI * 2;
    let r = D.radius;
    for (let k = 0; k < D.lugs.count; k++) {
      const c = D.lugs.phase + (k / D.lugs.count) * Math.PI * 2;
      const t = Math.abs(Math.atan2(Math.sin(a - c), Math.cos(a - c))) / (D.lugs.width / 2);
      if (t < 1) r += D.lugs.depth * Math.cos((t * Math.PI) / 2);
    }
    r += D.teeth.depth * (0.5 + 0.5 * Math.tanh(4 * Math.sin(a * D.teeth.count)));
    out.push([Math.cos(a) * r, Math.sin(a) * r * m]);
  }
  const shape = toShape(out);
  const hole = new THREE.Path();
  hole.absarc(0, 0, 0.09, 0, Math.PI * 2, true);
  shape.holes.push(hole);
  let g = new THREE.ExtrudeGeometry(shape, { depth: D.height - 0.024, bevelEnabled: true, bevelThickness: 0.012, bevelSize: 0.01, bevelSegments: 2, curveSegments: 24 });
  g.rotateX(-Math.PI / 2).translate(0, 0.012, 0);
  const cutters = [];
  for (let k = 0; k < D.holes.count; k++) {
    const a = D.holes.phase + (k / D.holes.count) * Math.PI * 2;
    const c = new THREE.CylinderGeometry(D.holes.radius, D.holes.radius, 0.4, 24); // cutter only
    c.translate(Math.cos(a) * D.holes.r, 0.05, Math.sin(a) * D.holes.r);
    cutters.push(c);
  }
  g = subtract(g, cutters);
  return meshesByMaterial([
    { m: mat('metal', d.colors.chrome), g },
    { m: mat('metal', 0x5d636e), g: lathe(D.hub, 64) },
  ]);
}

function buildDriver(d) {
  const R = d.driver, C = d.colors;
  const gearPts = [];
  for (let i = 0; i < 240; i++) {
    const a = (i / 240) * Math.PI * 2;
    const r = R.gear.r + R.gear.depth * (0.5 + 0.5 * Math.tanh(5 * Math.sin(a * R.gear.teeth)));
    gearPts.push([Math.cos(a) * r, Math.sin(a) * r]);
  }
  return meshesByMaterial([
    { m: mat('plastic', C.body), g: lathe(R.body, 64) },
    { m: mat('plastic', C.dark), g: extrude(gearPts, R.gear.y, R.gear.h, 0.008) },
    { m: R.tipMat === 'rubber' ? mat('rubber', 0x151515) : mat('metal', C.chrome), g: lathe(R.tip, 48) },
  ]);
}

// ============================================================ public
// Returns the whole top plus one Group per burst piece (ids match the physics pieces in parts.js):
// 'driver', 'disc', 'core' (layer body/frame/face), 's0'..'sN' (rim sectors).
export function buildBey(key, spinDir = 1) {
  const d = BEYS[key];
  const m = spinDir > 0 ? -1 : 1;
  const st = stackOf(d);
  const groups = { driver: buildDriver(d) };
  groups.disc = buildDisc(d, m);
  groups.disc.position.y = st.discY;
  const layer = buildLayer(d, m);
  for (const [id, g] of Object.entries(layer)) {
    g.position.y = st.layerY;
    g.scale.y = LAYER_SCALE;
    groups[id] = g;
  }
  const root = new THREE.Group();
  for (const g of Object.values(groups)) root.add(g);
  return { root, groups, design: d, height: st.top };
}

export function disposeBey(root) {
  root.traverse((o) => {
    if (o.isMesh) o.geometry.dispose(); // materials are shared/cached
  });
}
