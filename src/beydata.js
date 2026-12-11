// OVERSPIN top designs + gameplay stats (all original). Plain data: no three.js, so the
// headless physics sim and the renderer share exactly the same shapes.
// Units: game units; the layer is ~1.5 across. Paths are plan view (x, z) for ONE element
// pointing along +x; +z is the spin-leading side. Profiles are [r, y].
const SKULL = [[0, -0.31], [0.05, -0.26], [0.1, -0.17], [0.15, -0.1], [0.24, -0.04], [0.31, 0.05], [0.2, 0.04], [0.17, 0.12], [0.11, 0.2], [0.05, 0.24], [0, 0.26]];

// crescent moon polygon (outer arc minus offset inner arc), plan view
function crescent(cx, cz, r, off, n = 18) {
  const out = [];
  for (let i = 0; i <= n; i++) {
    const a = -Math.PI * 0.85 + (i / n) * Math.PI * 1.7;
    out.push([cx + Math.cos(a) * r, cz + Math.sin(a) * r]);
  }
  for (let i = n; i >= 0; i--) {
    const a = -Math.PI * 0.62 + (i / n) * Math.PI * 1.24;
    out.push([cx + off + Math.cos(a) * r * 0.8, cz + Math.sin(a) * r * 0.8]);
  }
  return out;
}

function ballTip(r, n = 12) {
  const pts = [[0, 0]];
  for (let i = 1; i <= n; i++) {
    const a = -Math.PI / 2 + (i / n) * Math.PI * 0.6;
    pts.push([+(Math.cos(a) * r).toFixed(4), +(r + Math.sin(a) * r).toFixed(4)]);
  }
  pts.push([r * 0.8, r * 1.05], [0, r * 1.05]);
  return pts;
}

export const BEYS = {
  razorFang: {
    // gameplay: aggressive, fast, bursts easily
    stats: { notches: 4, smash: 1.9, layerFriction: 0.3, layerDensity: 1.1, discDensity: 7.0, tip: { name: 'Rush Flat', radius: 0.15, friction: 0.03, grip: 1.25, drain: 0.22, drive: 2.0, steer: 34 } },
    name: 'RAZOR FANG',
    type: 'Attack',
    colors: { body: 0xb5121b, clear: 0xff2a3a, dark: 0x16171c, gold: 0xe7b53c, chrome: 0xdfe3ea, eye: 0x29e6ff },
    layer: {
      // thick puck body (opaque), burst-lock teeth implied underneath
      body: [[0.2, 0], [0.42, 0], [0.44, 0.012], [0.455, 0.04], [0.455, 0.145], [0.45, 0.16], [0.44, 0.168], [0.42, 0.173], [0.39, 0.175], [0.36, 0.176], [0.2, 0.176], [0.2, 0]],
      baseRing: [[0.42, 0], [0.655, 0], [0.672, 0.008], [0.68, 0.025], [0.678, 0.045], [0.665, 0.058], [0.64, 0.065], [0.42, 0.075], [0.42, 0]],
      // turbine rim: thick, full-height, overlapping swept blades on a continuous base ring.
      // Alternating opaque / clear; every 4th is a gold-armored contact blade (~10% protrusion).
      rim: {
        count: 12, contactEvery: 4, y: [0.02, 0.17], lift: 0.03, bevel: 0.016, wedge: [0.42, 0.77, 0.5],
        mats: ['body', 'clear'], contactMat: 'body',
        blade: [['M', 0.42, -0.2], ['C', 0.56, -0.27, 0.67, -0.22, 0.712, -0.1], ['L', 0.722, 0.1], ['L', 0.68, 0.09], ['C', 0.62, 0.02, 0.53, -0.01, 0.42, 0.03]],
        contact: [['M', 0.42, -0.2], ['C', 0.57, -0.28, 0.7, -0.22, 0.745, -0.09], ['L', 0.772, 0.115], ['L', 0.712, 0.1], ['C', 0.64, 0.025, 0.54, -0.01, 0.42, 0.03]],
        armor: { path: [['M', 0.6, -0.15], ['C', 0.69, -0.13, 0.75, -0.07, 0.765, 0.0], ['L', 0.775, 0.09], ['L', 0.715, 0.08], ['C', 0.69, 0.03, 0.65, -0.03, 0.6, -0.06]], mat: 'gold' },
        ridge: { pts: [[0.47, -0.1], [0.57, -0.12], [0.665, -0.07]], w: 0.018, mat: 'dark', contactMat: 'gold' },
      },
      frame: {
        ring: [[0.34, 0.16], [0.4, 0.16], [0.41, 0.166], [0.415, 0.18], [0.412, 0.192], [0.403, 0.2], [0.39, 0.204], [0.375, 0.204], [0.36, 0.2], [0.35, 0.192], [0.343, 0.18], [0.34, 0.16]],
        notches: { count: 6, width: 0.045, phase: Math.PI / 3 },
        mat: 'gold',
      },
      weights: { count: 3, r: 0.43, phase: Math.PI / 3, path: [['M', -0.035, -0.022], ['L', 0.035, -0.022], ['Q', 0.045, 0, 0.035, 0.022], ['L', -0.035, 0.022], ['Q', -0.045, 0, -0.035, -0.022]], y: 0.158, h: 0.026 },
      screws: { count: 3, r: 0.378, y: 0.215, phase: 0 },
      faceBase: [[0, 0.17], [0.345, 0.17], [0.345, 0.182], [0.335, 0.192], [0.31, 0.198], [0, 0.198]],
      // original shark-skull relief: arrowhead skull, swept horns, gold brows + crest, glowing eyes
      face: [
        { k: 'mirror', mat: 'chrome', y: 0.196, h: 0.032, bevel: 0.012, half: SKULL },
        { k: 'mirror', mat: 'body', y: 0.222, h: 0.018, bevel: 0.006, half: SKULL, scale: [0.62, 0.7], dz: -0.02 },
        { k: 'pairStrip', mat: 'gold', y: 0.228, h: 0.025, bevel: 0.007, w: 0.04, pts: [[0.02, -0.05], [0.1, -0.1], [0.2, -0.05], [0.28, 0.03]] },
        { k: 'pairPoly', mat: 'eye', y: 0.224, h: 0.02, bevel: 0.005, pts: [[0.05, -0.045], [0.14, -0.085], [0.17, -0.035], [0.08, -0.005]] },
        { k: 'strip', mat: 'gold', y: 0.234, h: 0.018, bevel: 0.006, w: 0.035, pts: [[0, 0.0], [0, 0.12], [0, 0.24]] },
      ],
    },
    disc: {
      radius: 0.52, height: 0.1,
      lugs: { count: 3, depth: 0.03, width: 0.6, phase: 0.3 },
      teeth: { count: 30, depth: 0.012 },
      holes: { count: 6, r: 0.34, radius: 0.03, phase: Math.PI / 6 },
      hub: [[0.09, 0], [0.24, 0], [0.255, 0.01], [0.255, 0.09], [0.24, 0.1], [0.2, 0.1], [0.19, 0.11], [0.12, 0.11], [0.11, 0.1], [0.09, 0.1], [0.09, 0]],
    },
    driver: {
      // tall attack driver: chunky body, gear ring, wide flat rubber tip
      body: [[0, 0.07], [0.12, 0.07], [0.15, 0.085], [0.17, 0.12], [0.17, 0.2], [0.2, 0.22], [0.26, 0.24], [0.28, 0.26], [0.28, 0.3], [0.26, 0.32], [0.2, 0.33], [0, 0.33]],
      gear: { r: 0.21, y: 0.17, h: 0.05, teeth: 12, depth: 0.025 },
      tip: [[0, 0], [0.13, 0], [0.145, 0.006], [0.15, 0.02], [0.15, 0.05], [0.14, 0.065], [0.12, 0.075], [0.12, 0.09], [0, 0.09]],
      tipMat: 'rubber',
    },
  },

  // ================================================================ DEFENSE
  ironWarden: {
    // gameplay: heavy, grippy-enough, very hard to burst, low smash
    stats: { notches: 5, smash: 0.7, layerFriction: 0.18, layerDensity: 1.5, discDensity: 8.5, tip: { name: 'Bastion Ball', radius: 0.11, friction: 0.02, grip: 0.95, drain: 0.12, drive: 0.8, steer: 22 } },
    name: 'IRON WARDEN',
    type: 'Defense',
    colors: { body: 0x0f7a7f, clear: 0x1fe0d0, dark: 0x13181b, gold: 0xb8925a, chrome: 0xdfe3ea, eye: 0x7dff5a },
    layer: {
      body: [[0.2, 0], [0.44, 0], [0.46, 0.012], [0.475, 0.04], [0.475, 0.15], [0.47, 0.165], [0.46, 0.174], [0.44, 0.179], [0.41, 0.181], [0.38, 0.182], [0.2, 0.182], [0.2, 0]],
      baseRing: [[0.44, 0], [0.66, 0], [0.68, 0.01], [0.69, 0.03], [0.69, 0.06], [0.68, 0.075], [0.66, 0.085], [0.44, 0.09], [0.44, 0]],
      // smooth rounded bumpers (no leading edges) in clear plastic; two heavy chrome-capped bumpers
      rim: {
        count: 12, contactEvery: 6, y: [0.02, 0.18], lift: 0.03, bevel: 0.03, wedge: [0.44, 0.75, 0.78],
        mats: ['body', 'clear'], contactMat: 'body',
        blade: [['M', 0.44, -0.2], ['C', 0.6, -0.24, 0.69, -0.16, 0.7, -0.04], ['C', 0.71, 0.09, 0.64, 0.19, 0.5, 0.2], ['Q', 0.45, 0.19, 0.44, 0.15]],
        contact: [['M', 0.44, -0.2], ['C', 0.61, -0.25, 0.73, -0.17, 0.74, -0.04], ['C', 0.75, 0.1, 0.67, 0.2, 0.51, 0.21], ['Q', 0.45, 0.2, 0.44, 0.15]],
        armor: { path: [['M', 0.6, -0.15], ['C', 0.7, -0.12, 0.755, -0.05, 0.755, 0.02], ['C', 0.755, 0.09, 0.71, 0.15, 0.62, 0.175], ['L', 0.6, 0.13], ['C', 0.66, 0.1, 0.69, 0.05, 0.69, 0.0], ['C', 0.69, -0.05, 0.66, -0.09, 0.6, -0.11]], mat: 'chrome' },
        studs: { pts: [[0.6, 0.0]], r: 0.022, mat: 'chrome' },
      },
      frame: {
        ring: [[0.33, 0.165], [0.41, 0.165], [0.425, 0.172], [0.43, 0.19], [0.428, 0.205], [0.418, 0.214], [0.4, 0.219], [0.37, 0.219], [0.35, 0.214], [0.338, 0.205], [0.332, 0.19], [0.33, 0.165]],
        notches: { count: 8, width: 0.035, phase: 0 },
        mat: 'gold',
      },
      weights: { count: 4, r: 0.455, phase: Math.PI / 4, path: [['M', -0.04, -0.022], ['L', 0.04, -0.022], ['Q', 0.05, 0, 0.04, 0.022], ['L', -0.04, 0.022], ['Q', -0.05, 0, -0.04, -0.022]], y: 0.16, h: 0.028 },
      screws: { count: 4, r: 0.38, y: 0.23, phase: 0 },
      faceBase: [[0, 0.175], [0.34, 0.175], [0.34, 0.186], [0.33, 0.196], [0.3, 0.202], [0, 0.202]],
      // original guardian helm: domed chrome helmet, dark visor band with a glowing eye slit,
      // bronze center ridge, teal cheek guards, rivets
      face: [
        { k: 'mirror', mat: 'chrome', y: 0.2, h: 0.032, bevel: 0.014, half: [[0, -0.27], [0.1, -0.25], [0.19, -0.19], [0.25, -0.1], [0.28, 0.0], [0.27, 0.1], [0.22, 0.18], [0.13, 0.24], [0, 0.26]] },
        { k: 'strip', mat: 'dark', y: 0.228, h: 0.014, bevel: 0.005, w: 0.075, pts: [[-0.25, -0.03], [-0.13, -0.065], [0, -0.075], [0.13, -0.065], [0.25, -0.03]] },
        { k: 'strip', mat: 'eye', y: 0.238, h: 0.01, bevel: 0.004, w: 0.022, pts: [[-0.21, -0.04], [-0.09, -0.066], [0, -0.072], [0.09, -0.066], [0.21, -0.04]] },
        { k: 'strip', mat: 'gold', y: 0.228, h: 0.022, bevel: 0.007, w: 0.045, pts: [[0, -0.27], [0, -0.13]] },
        { k: 'strip', mat: 'gold', y: 0.228, h: 0.022, bevel: 0.007, w: 0.045, pts: [[0, -0.01], [0, 0.12], [0, 0.25]] },
        { k: 'pairPoly', mat: 'body', y: 0.228, h: 0.016, bevel: 0.005, pts: [[0.08, 0.02], [0.22, 0.01], [0.2, 0.14], [0.09, 0.17]] },
        { k: 'pairDisc', mat: 'chrome', y: 0.244, h: 0.012, x: 0.16, z: 0.19, r: 0.018 },
        { k: 'pairDisc', mat: 'chrome', y: 0.244, h: 0.012, x: 0.22, z: -0.15, r: 0.016 },
      ],
    },
    disc: {
      radius: 0.54, height: 0.12,
      lugs: { count: 4, depth: 0.02, width: 0.8, phase: 0 },
      teeth: { count: 16, depth: 0.008 },
      holes: { count: 8, r: 0.36, radius: 0.028, phase: Math.PI / 8 },
      hub: [[0.09, 0], [0.24, 0], [0.255, 0.01], [0.255, 0.11], [0.24, 0.12], [0.2, 0.12], [0.19, 0.13], [0.12, 0.13], [0.11, 0.12], [0.09, 0.12], [0.09, 0]],
    },
    driver: {
      // defense driver: wide protective skirt, hard ball tip
      body: [[0, 0.08], [0.11, 0.08], [0.14, 0.095], [0.16, 0.13], [0.3, 0.15], [0.33, 0.165], [0.33, 0.18], [0.3, 0.19], [0.2, 0.2], [0.2, 0.23], [0.26, 0.25], [0.28, 0.27], [0.28, 0.3], [0.26, 0.32], [0.2, 0.33], [0, 0.33]],
      gear: { r: 0.21, y: 0.205, h: 0.04, teeth: 16, depth: 0.02 },
      tip: ballTip(0.11),
      tipMat: 'chrome',
    },
  },

  // ================================================================ STAMINA
  lunarSage: {
    // gameplay: slick, slow drain, evasive
    stats: { notches: 5, smash: 1.0, layerFriction: 0.08, layerDensity: 1.0, discDensity: 9.0, tip: { name: 'Moon Needle', radius: 0.05, friction: 0.01, grip: 0.55, drain: 0.045, drive: 0.2, steer: 16 } },
    name: 'LUNAR SAGE',
    type: 'Stamina',
    colors: { body: 0x1b2a6b, clear: 0x8fd3ff, dark: 0x0f1424, gold: 0xe9c46a, chrome: 0xe3e7ee, eye: 0xffe066 },
    layer: {
      body: [[0.2, 0], [0.4, 0], [0.42, 0.01], [0.43, 0.03], [0.43, 0.13], [0.42, 0.148], [0.41, 0.156], [0.39, 0.16], [0.36, 0.162], [0.2, 0.162], [0.2, 0]],
      baseRing: [[0.4, 0], [0.7, 0.01], [0.72, 0.018], [0.73, 0.03], [0.725, 0.042], [0.71, 0.05], [0.68, 0.052], [0.4, 0.06], [0.4, 0]],
      // 20 fine swept feathers that taper to a thin, low rim (stamina keeps its mass low and round)
      rim: {
        count: 20, contactEvery: 0, y: [0.02, 0.15], lift: 0.02, bevel: 0.01, wedge: [0.4, 0.74, 0.3],
        mats: ['clear', 'body'],
        blade: [['M', 0.4, -0.09], ['C', 0.52, -0.13, 0.64, -0.11, 0.71, -0.04], ['L', 0.735, 0.05], ['L', 0.7, 0.045], ['C', 0.64, 0.0, 0.52, -0.02, 0.4, 0.0]],
        ridge: { pts: [[0.45, -0.05], [0.56, -0.065], [0.67, -0.025]], w: 0.01, mat: 'chrome' },
      },
      // two chrome bracket bars instead of a full ring
      frame: {
        brackets: { count: 2, phase: 0, y: 0.145, h: 0.035, mat: 'chrome', path: [['M', 0.345, -0.2], ['C', 0.385, -0.1, 0.385, 0.1, 0.345, 0.2], ['L', 0.375, 0.235], ['L', 0.405, 0.21], ['C', 0.435, 0.1, 0.435, -0.1, 0.405, -0.21], ['L', 0.375, -0.235]] },
        studs: { pts: [[0.375, 0.215], [0.375, -0.215]], r: 0.018, mat: 'gold', y: 0.178 },
      },
      faceBase: [[0, 0.16], [0.33, 0.16], [0.33, 0.17], [0.32, 0.18], [0.3, 0.185], [0, 0.185]],
      // original owl sage: silver head with ear tufts, gold eye rings with glowing eyes,
      // gold beak, feathered brows, crescent moon on the brow
      face: [
        { k: 'mirror', mat: 'chrome', y: 0.182, h: 0.03, bevel: 0.012, half: [[0, 0.22], [0.08, 0.2], [0.16, 0.16], [0.22, 0.1], [0.25, 0.0], [0.27, -0.12], [0.29, -0.23], [0.2, -0.18], [0.12, -0.16], [0.05, -0.19], [0, -0.2]] },
        { k: 'pairRing', mat: 'gold', y: 0.205, h: 0.022, x: 0.105, z: -0.01, r: 0.088, t: 0.022 },
        { k: 'pairDisc', mat: 'eye', y: 0.204, h: 0.016, x: 0.105, z: -0.01, r: 0.066 },
        { k: 'pairDisc', mat: 'dark', y: 0.218, h: 0.008, x: 0.11, z: -0.005, r: 0.026 },
        { k: 'poly', mat: 'gold', y: 0.208, h: 0.024, bevel: 0.006, pts: [[0, 0.17], [0.035, 0.09], [0, 0.055], [-0.035, 0.09]] },
        { k: 'pairStrip', mat: 'body', y: 0.208, h: 0.014, bevel: 0.004, w: 0.03, pts: [[0.03, -0.11], [0.13, -0.125], [0.24, -0.19]] },
        { k: 'poly', mat: 'gold', y: 0.208, h: 0.016, bevel: 0.004, pts: crescent(0, -0.155, 0.045, 0.018) },
      ],
    },
    disc: {
      radius: 0.6, height: 0.07,
      lugs: { count: 2, depth: 0, width: 0.5, phase: 0 },
      teeth: { count: 48, depth: 0.006 },
      holes: { count: 10, r: 0.42, radius: 0.025, phase: 0 },
      hub: [[0.09, 0], [0.22, 0], [0.235, 0.01], [0.235, 0.06], [0.22, 0.07], [0.18, 0.07], [0.17, 0.08], [0.12, 0.08], [0.11, 0.07], [0.09, 0.07], [0.09, 0]],
    },
    driver: {
      // stamina driver: slim body, tall sharp needle tip
      body: [[0, 0.1], [0.06, 0.1], [0.09, 0.13], [0.12, 0.17], [0.14, 0.2], [0.17, 0.22], [0.24, 0.25], [0.27, 0.27], [0.27, 0.3], [0.25, 0.32], [0.2, 0.33], [0, 0.33]],
      gear: { r: 0.18, y: 0.2, h: 0.035, teeth: 10, depth: 0.02 },
      tip: [[0, 0], [0.008, 0.006], [0.02, 0.025], [0.035, 0.045], [0.05, 0.065], [0.065, 0.08], [0.08, 0.095], [0.09, 0.1], [0, 0.1]],
      tipMat: 'chrome',
    },
  },
  // ================================================================ ATTACK (draft: preview only, not in the game yet)
  kingsbane: {
    // a broad ornate sword lies across the whole layer; only its point reaches past the rim (the one
    // contact point). gameplay idea: dashes / moves land with the point; everything else is weak.
    stats: { blade: true, notches: 4, smash: 1.6, layerFriction: 0.28, layerDensity: 1.15, discDensity: 7.2, tip: { name: 'Edge Flat', radius: 0.13, friction: 0.03, grip: 1.15, drain: 0.25, drive: 1.8, steer: 32 } },
    name: 'KINGSBANE',
    blurb: 'Only the sword point cuts: land it for 2.5x damage. Every other part hits at half strength.',
    type: 'Attack',
    colors: { body: 0x1d3f9e, clear: 0x8fd8ff, dark: 0x0b1224, gold: 0xf0c040, chrome: 0xe2e6ee, eye: 0x7ff3ff },
    layer: {
      body: [[0.2, 0], [0.42, 0], [0.44, 0.012], [0.452, 0.04], [0.452, 0.14], [0.446, 0.156], [0.436, 0.165], [0.416, 0.17], [0.388, 0.172], [0.2, 0.172], [0.2, 0]],
      baseRing: [[0.42, 0], [0.64, 0], [0.656, 0.008], [0.662, 0.024], [0.66, 0.042], [0.648, 0.054], [0.626, 0.06], [0.42, 0.07], [0.42, 0]],
      // 12 sharp swept flame blades (alternating ice-clear / sapphire); element 0 is the sword's point
      rim: {
        count: 12, contactEvery: 12, y: [0.02, 0.16], contactY: [0.15, 0.2], lift: 0.02, bevel: 0.012, wedge: [0.42, 0.74, 0.45],
        mats: ['clear', 'body'], contactMat: 'gold',
        blade: [['M', 0.42, -0.13], ['C', 0.55, -0.2, 0.67, -0.18, 0.725, -0.07], ['L', 0.79, 0.1], ['L', 0.72, 0.065], ['C', 0.64, 0.02, 0.53, 0.0, 0.42, 0.035]],
        contact: [['M', 0.42, -0.12], ['L', 0.62, -0.11], ['L', 0.8, -0.08], ['L', 0.92, -0.035], ['L', 0.98, 0.0], ['L', 0.92, 0.035], ['L', 0.8, 0.08], ['L', 0.62, 0.11], ['L', 0.42, 0.12]],
        ridge: { pts: [[0.48, -0.1], [0.6, -0.12], [0.71, -0.05]], w: 0.016, mat: 'dark' },
      },
      frame: {},
      screws: { count: 0, r: 0.5, y: 0.2, phase: Math.PI / 2 }, // none: the guard arms sit where they would
      faceBase: [[0, 0.17], [0.4, 0.17], [0.4, 0.18], [0.39, 0.19], [0.37, 0.196], [0, 0.196]],
      // the face pieces (and the point's collider) sink with the layer's surface: flush on the centre plate,
      // then down the slope of the rim blades, so the sword sits pressed into the layer edge
      faceSink: [[0.36, 0], [0.44, 0.035], [0.74, 0.11]],
      // the sword, lying across the layer along +x: point at +x (past the rim), pommel at -x
      face: [
        // blade: broad gold outline, dark fill, a gold spine and chevron ribs
        { k: 'poly', mat: 'gold', y: 0.15, h: 0.05, bevel: 0.02, pts: [[-0.1, -0.15], [0.5, -0.135], [0.78, -0.1], [0.93, -0.045], [1.0, 0.0], [0.93, 0.045], [0.78, 0.1], [0.5, 0.135], [-0.1, 0.15]] },
        { k: 'poly', mat: 'dark', y: 0.2, h: 0.008, bevel: 0.003, pts: [[-0.05, -0.1], [0.5, -0.09], [0.74, -0.06], [0.86, -0.02], [0.86, 0.02], [0.74, 0.06], [0.5, 0.09], [-0.05, 0.1]] },
        { k: 'strip', mat: 'gold', y: 0.2, h: 0.014, bevel: 0.004, w: 0.026, pts: [[-0.05, 0], [0.4, 0], [0.82, 0]] },
        { k: 'strip', mat: 'gold', y: 0.2, h: 0.012, bevel: 0.003, w: 0.018, pts: [[0.16, -0.085], [0.26, 0], [0.16, 0.085]] },
        { k: 'strip', mat: 'gold', y: 0.2, h: 0.012, bevel: 0.003, w: 0.018, pts: [[0.44, -0.08], [0.54, 0], [0.44, 0.08]] },
        { k: 'poly', mat: 'eye', y: 0.2, h: 0.012, bevel: 0.003, pts: [[0.6, 0], [0.7, -0.035], [0.78, 0], [0.7, 0.035]] },
        // crossguard: a wide bar with swept, angled ends reaching out over the blades
        { k: 'poly', mat: 'gold', y: 0.12, h: 0.09, bevel: 0.016, pts: [[-0.18, -0.06], [-0.08, -0.07], [0.0, -0.3], [0.1, -0.52], [0.02, -0.62], [-0.12, -0.42], [-0.22, -0.12], [-0.22, 0.12], [-0.12, 0.42], [0.02, 0.62], [0.1, 0.52], [0.0, 0.3], [-0.08, 0.07], [-0.18, 0.06]] },
        { k: 'poly', mat: 'dark', y: 0.21, h: 0.008, bevel: 0.003, pts: [[-0.16, -0.05], [-0.1, -0.06], [-0.04, -0.26], [-0.12, -0.3], [-0.19, -0.1], [-0.19, 0.1], [-0.12, 0.3], [-0.04, 0.26], [-0.1, 0.06], [-0.16, 0.05]] },
        // emblem at the heart of the guard: a sapphire four-point star in a gold diamond
        { k: 'poly', mat: 'gold', y: 0.21, h: 0.016, bevel: 0.006, pts: [[-0.17, -0.11], [-0.06, 0], [-0.17, 0.11], [-0.28, 0]] },
        { k: 'poly', mat: 'eye', y: 0.224, h: 0.01, bevel: 0.004, pts: [[-0.17, -0.085], [-0.15, -0.02], [-0.085, 0], [-0.15, 0.02], [-0.17, 0.085], [-0.19, 0.02], [-0.255, 0], [-0.19, -0.02]] },
        // grip: sapphire wrap with gold bands
        { k: 'strip', mat: 'body', y: 0.13, h: 0.075, bevel: 0.008, w: 0.1, pts: [[-0.28, 0], [-0.5, 0]] },
        { k: 'strip', mat: 'gold', y: 0.205, h: 0.01, bevel: 0.003, w: 0.024, pts: [[-0.34, -0.055], [-0.34, 0.055]] },
        { k: 'strip', mat: 'gold', y: 0.205, h: 0.01, bevel: 0.003, w: 0.024, pts: [[-0.44, -0.055], [-0.44, 0.055]] },
        // pommel: a pointed gold cap just past the rim, with a cut gem
        { k: 'poly', mat: 'gold', y: 0.12, h: 0.085, bevel: 0.01, pts: [[-0.5, -0.1], [-0.6, -0.12], [-0.7, -0.06], [-0.76, 0.0], [-0.7, 0.06], [-0.6, 0.12], [-0.5, 0.1]] },
        { k: 'poly', mat: 'eye', y: 0.205, h: 0.01, bevel: 0.004, pts: [[-0.56, 0], [-0.625, -0.045], [-0.69, 0], [-0.625, 0.045]] },
      ],
    },
    disc: {
      // one heavy lug lined up under the sword's point (weight toward the point)
      radius: 0.53, height: 0.1,
      lugs: { count: 1, depth: 0.05, width: 0.7, phase: 0 },
      teeth: { count: 32, depth: 0.012 },
      holes: { count: 4, r: 0.34, radius: 0.032, phase: Math.PI / 4 },
      hub: [[0.09, 0], [0.24, 0], [0.255, 0.01], [0.255, 0.09], [0.24, 0.1], [0.2, 0.1], [0.19, 0.11], [0.12, 0.11], [0.11, 0.1], [0.09, 0.1], [0.09, 0]],
    },
    driver: {
      body: [[0, 0.07], [0.12, 0.07], [0.15, 0.085], [0.17, 0.12], [0.17, 0.2], [0.2, 0.22], [0.26, 0.24], [0.28, 0.26], [0.28, 0.3], [0.26, 0.32], [0.2, 0.33], [0, 0.33]],
      gear: { r: 0.21, y: 0.17, h: 0.05, teeth: 8, depth: 0.03 },
      tip: [[0, 0], [0.11, 0], [0.125, 0.006], [0.13, 0.02], [0.13, 0.05], [0.12, 0.065], [0.105, 0.075], [0.105, 0.09], [0, 0.09]],
      tipMat: 'rubber',
    },
  },
};


// how far a face piece is pressed down at radius r (layer.faceSink: [[r, drop], ...], linear, flat past the ends)
export function sinkAt(L, r) {
  const S = L.faceSink;
  if (!S) return 0;
  if (r <= S[0][0]) return S[0][1];
  for (let i = 1; i < S.length; i++) {
    if (r <= S[i][0]) {
      const [r0, d0] = S[i - 1], [r1, d1] = S[i];
      return d0 + ((d1 - d0) * (r - r0)) / (r1 - r0);
    }
  }
  return S[S.length - 1][1];
}

// vertical stack shared by the 3D builder and the physics colliders
export const LAYER_SCALE = 1.4; // chunky Burst-style layer thickness
export function stackOf(d) {
  const driverTop = Math.max(...d.driver.body.map(([, y]) => y));
  const discY = driverTop - 0.03;
  const layerY = discY + d.disc.height - 0.01;
  const bodyTop = Math.max(...d.layer.body.map(([, y]) => y));
  return { driverTop, discY, layerY, layerTop: layerY + bodyTop * LAYER_SCALE, top: layerY + 0.24 * LAYER_SCALE };
}

// rim blades are grouped into sectors so a burst throws a few chunks, not 20 slivers
export function sectorsOf(d) {
  const R = d.layer.rim;
  let n = R.contactEvery > 0 ? R.count / R.contactEvery : 4;
  if (n < 3) n = R.count % 3 === 0 ? 3 : 4;
  return { n, per: R.count / n };
}
