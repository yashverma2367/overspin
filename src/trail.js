// Ribbon trail: a flat band that follows a point (the top on the floor, or a flying burst piece).
// Translucent top-coloured body, bright edges, scrolling speed-line streaks, fades toward the
// tail, length grows with speed (fixed lifetime), and breaks cleanly when the point leaves
// the ground (gaps instead of a ribbon stretched through the air).
import * as THREE from 'three';

const vert = /* glsl */ `
  attribute float aAge;   // 0 head .. 1 tail
  attribute float aSide;  // -1 .. 1 across the ribbon
  attribute float aDist;  // distance along the path (for scrolling streaks)
  attribute float aOn;    // 0 = gap
  varying float vAge; varying float vSide; varying float vDist; varying float vOn;
  void main() {
    vAge = aAge; vSide = aSide; vDist = aDist; vOn = aOn;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }`;

const frag = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;
  uniform float uTime;
  uniform float uNeon;
  varying float vAge; varying float vSide; varying float vDist; varying float vOn;
  void main() {
    if (vOn < 0.5) discard;
    if (uNeon > 0.5) {
      // anime neon line: hot white core, coloured glow falling off to the sides
      float fadeN = pow(clamp(1.0 - vAge, 0.0, 1.0), 1.3);
      float x = abs(vSide);
      float core = exp(-pow(x * 4.5, 2.0));
      float glow = exp(-x * 3.0) * 0.55;
      float aN = (core + glow) * fadeN * uOpacity;
      vec3 cN = mix(uColor, vec3(1.0), core * 0.75);
      gl_FragColor = vec4(cN * aN, aN);
      return;
    }
    float fade = pow(clamp(1.0 - vAge, 0.0, 1.0), 1.6);
    float a = abs(vSide);
    float edge = smoothstep(0.62, 0.95, a) * (1.0 - smoothstep(0.95, 1.0, a));
    // a few thin speed lines running along the ribbon, broken into dashes that stream backwards
    float lane = abs(fract(vSide * 2.2 + 0.5) - 0.5);
    float lines = smoothstep(0.06, 0.0, lane) * step(0.35, fract(vDist * 0.9 + uTime * 2.5));
    float body = 0.22 * (1.0 - a * 0.5);
    float alpha = (body + edge * 0.9 + lines * 0.55) * fade * uOpacity;
    vec3 col = mix(uColor, vec3(1.0), clamp(edge * 0.55 + lines * 0.6, 0.0, 1.0));
    gl_FragColor = vec4(col * alpha, alpha);
  }`;

export class RibbonTrail {
  constructor(scene, { color = 0xffffff, width = 1.2, life = 0.7, max = 64, ground = true, lift = 0.02, neon = false } = {}) {
    this.scene = scene;
    this.width = width;
    this.life = life;
    this.max = max;
    this.ground = ground;
    this.lift = lift;
    this.pts = []; // { x, y, z, t, on }
    this.dist = 0;
    const g = new THREE.BufferGeometry();
    const n = max * 2;
    this.pos = new Float32Array(n * 3);
    this.age = new Float32Array(n);
    this.side = new Float32Array(n);
    this.dists = new Float32Array(n);
    this.on = new Float32Array(n);
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aAge', new THREE.BufferAttribute(this.age, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aSide', new THREE.BufferAttribute(this.side, 1));
    g.setAttribute('aDist', new THREE.BufferAttribute(this.dists, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aOn', new THREE.BufferAttribute(this.on, 1).setUsage(THREE.DynamicDrawUsage));
    const idx = [];
    for (let i = 0; i < max - 1; i++) {
      const a = i * 2, b = a + 1, c = a + 2, d = a + 3;
      idx.push(a, c, b, b, c, d);
    }
    g.setIndex(idx);
    for (let i = 0; i < max; i++) {
      this.side[i * 2] = -1;
      this.side[i * 2 + 1] = 1;
    }
    this.geo = g;
    this.mat = new THREE.ShaderMaterial({
      vertexShader: vert,
      fragmentShader: frag,
      uniforms: { uColor: { value: new THREE.Color(color) }, uOpacity: { value: 1 }, uTime: { value: 0 }, uNeon: { value: neon ? 1 : 0 } },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    this.mesh = new THREE.Mesh(g, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    scene.add(this.mesh);
  }

  // p: {x,y,z}; onGround: whether to draw the newest segment
  push(p, now, onGround = true) {
    const last = this.pts[this.pts.length - 1];
    const y = this.ground ? (this.groundAt ? this.groundAt(p.x, p.z) : 0) + this.lift : p.y;
    if (last) {
      const d = Math.hypot(p.x - last.x, p.z - last.z, this.ground ? 0 : p.y - last.y);
      if (d < 0.1 && now - last.t < 0.05) {
        // move the live head point instead of adding one
        last.x = p.x; last.y = y; last.z = p.z;
        last.on = last.on && onGround;
        return;
      }
      this.dist += d;
    }
    this.pts.push({ x: p.x, y, z: p.z, t: now, on: onGround, d: this.dist });
    if (this.pts.length > this.max) this.pts.shift();
  }

  update(now, opacity = 1) {
    while (this.pts.length && now - this.pts[0].t > this.life) this.pts.shift();
    const P = this.pts;
    const n = P.length;
    const hw = this.width / 2;
    for (let i = 0; i < this.max; i++) {
      const v = i * 2;
      if (i >= n) {
        this.on[v] = this.on[v + 1] = 0;
        continue;
      }
      // index 0 = newest (head)
      const p = P[n - 1 - i];
      const prev = P[Math.min(n - 1, n - i)] || p;
      const next = P[Math.max(0, n - 2 - i)] || p;
      let tx = prev.x - next.x, tz = prev.z - next.z;
      const l = Math.hypot(tx, tz) || 1;
      tx /= l;
      tz /= l;
      // taper: narrow at the very tail
      const age = Math.min(1, (now - p.t) / this.life);
      const w = hw * (1 - age * (this.mat.uniforms.uNeon.value ? 0.2 : 0.55));
      const nx = -tz * w, nz = tx * w;
      this.pos.set([p.x + nx, p.y, p.z + nz], v * 3);
      this.pos.set([p.x - nx, p.y, p.z - nz], (v + 1) * 3);
      this.age[v] = this.age[v + 1] = age;
      this.dists[v] = this.dists[v + 1] = p.d;
      // a segment is drawn only if both ends were on the ground
      const on = p.on && (i === n - 1 || P[n - 2 - i].on) ? 1 : 0;
      this.on[v] = this.on[v + 1] = on;
    }
    const a = this.geo.attributes;
    a.position.needsUpdate = a.aAge.needsUpdate = a.aDist.needsUpdate = a.aOn.needsUpdate = true;
    this.mat.uniforms.uTime.value = now;
    this.mat.uniforms.uOpacity.value = opacity;
  }

  clear() {
    this.pts.length = 0;
  }

  dispose() {
    this.scene.remove(this.mesh);
    this.geo.dispose();
    this.mat.dispose();
  }
}
