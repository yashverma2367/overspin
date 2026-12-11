// Renders the destructible world from sim.terrain:
//  - ground tiles (displaced to match the physics heightfield; re-meshed when a crater lands),
//    with a crack/scratch canvas blended into the ground shader so marks follow the craters
//  - brick walls/pillars as InstancedMeshes (glowing brick edges); smashed bricks vanish and
//    their debris bodies are drawn as tumbling chunks that shrink away at the end of life
//  - solid ramps + the indestructible outer fence
import * as THREE from 'three';
import { GROUND_HALF, CELLS, bowlHeight, DEBRIS_LIFE } from './terrain.js';
import { STRIPS } from './stadium.js';

const SCR = 1024; // wear-mark canvas over the whole ground (cheap to re-upload)

export class World {
  constructor(scene, sim) {
    this.scene = scene;
    this.sim = sim;
    this.T = sim.terrain;
    this.group = new THREE.Group();
    scene.add(this.group);

    // ---- crack / scratch canvas, sampled by the ground shader with the ground's own UVs
    this.scratchCanvas = document.createElement('canvas');
    this.scratchCanvas.width = this.scratchCanvas.height = SCR;
    this.scratchCtx = this.scratchCanvas.getContext('2d');
    this.scratchTex = new THREE.CanvasTexture(this.scratchCanvas);
    this.scratchTex.colorSpace = THREE.SRGBColorSpace;
    this.scratchDirty = 0;

    // ---- ground
    const tex = groundTexture();
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set((GROUND_HALF * 2) / 4, (GROUND_HALF * 2) / 4);
    tex.anisotropy = 8;
    this.groundMat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.85, metalness: 0.1 });
    const scratchTex = this.scratchTex;
    this.groundMat.onBeforeCompile = (sh) => {
      sh.uniforms.scratchMap = { value: scratchTex };
      sh.vertexShader = 'varying vec2 vGUv;\n' + sh.vertexShader.replace('#include <uv_vertex>', '#include <uv_vertex>\n  vGUv = uv;');
      sh.fragmentShader = 'uniform sampler2D scratchMap;\nvarying vec2 vGUv;\n' + sh.fragmentShader
        .replace('#include <map_fragment>', '#include <map_fragment>\n  vec4 scr = texture2D(scratchMap, vGUv);\n  diffuseColor.rgb = mix(diffuseColor.rgb, scr.rgb, scr.a);')
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n  totalEmissiveRadiance += max(scr.rgb - vec3(0.3), 0.0) * scr.a * 2.2;');
    };
    // one seamless bowl mesh, sampled exactly like the physics heightfield
    {
      const g = new THREE.PlaneGeometry(GROUND_HALF * 2, GROUND_HALF * 2, CELLS, CELLS);
      g.rotateX(-Math.PI / 2);
      const pos = g.attributes.position, uv = g.attributes.uv;
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i), z = pos.getZ(i);
        pos.setY(i, bowlHeight(x, z));
        uv.setXY(i, (x + GROUND_HALF) / (GROUND_HALF * 2), 1 - (z + GROUND_HALF) / (GROUND_HALF * 2));
      }
      g.computeVertexNormals();
      const m = new THREE.Mesh(g, this.groundMat);
      m.receiveShadow = true;
      this.group.add(m);
    }
    // glowing rim line where the bowl meets the wall
    {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(100, 0.12, 6, 256), new THREE.MeshBasicMaterial({ color: 0xff2a6d }));
      ring.rotation.x = Math.PI / 2;
      ring.position.y = bowlHeight(100, 0) + 0.05;
      this.group.add(ring);
    }
    // the grind strips: thin glowing lines on the floor (brighter while someone rides one)
    {
      this.stripMat = new THREE.MeshBasicMaterial({ color: 0x00e5ff, transparent: true, opacity: 0.35, depthWrite: false, blending: THREE.AdditiveBlending });
      const edgeMat = new THREE.MeshBasicMaterial({ color: 0x9ff4ff });
      for (const S of STRIPS) {
        const inner = S.r - S.w, outer = S.r + S.w;
        const g = new THREE.RingGeometry(inner, outer, 512, 1);
        g.rotateX(-Math.PI / 2);
        const pos = g.attributes.position;
        for (let i = 0; i < pos.count; i++) pos.setY(i, bowlHeight(pos.getX(i), pos.getZ(i)) + 0.03);
        this.group.add(new THREE.Mesh(g, this.stripMat));
        // bright thin edges, like the painted grind lines
        for (const rr of [inner, outer]) {
          const e = new THREE.Mesh(new THREE.TorusGeometry(rr, 0.045, 4, 512), edgeMat);
          e.rotation.x = Math.PI / 2;
          e.position.y = bowlHeight(rr, 0) + 0.04;
          this.group.add(e);
        }
      }
      this.stripGlow = 0;
    }

    // ---- bricks
    this.brickGeo = new THREE.BoxGeometry(1, 1, 1);
    const { map: bt, glow: bg } = brickTextures();
    this.brickMats = {
      wall: new THREE.MeshStandardMaterial({ color: 0x2a3550, roughness: 0.55, metalness: 0.35, map: bt, emissiveMap: bg, emissive: 0x00c8ff, emissiveIntensity: 1.1 }),
      pillar: new THREE.MeshStandardMaterial({ color: 0x3a4560, roughness: 0.6, metalness: 0.3, map: bt, emissiveMap: bg, emissive: 0x00e5ff, emissiveIntensity: 0.8 }),
      prop: new THREE.MeshStandardMaterial({ color: 0x343e55, roughness: 0.6, metalness: 0.3, map: bt, emissiveMap: bg, emissive: 0xff2a6d, emissiveIntensity: 0.8 }),
    };
    this.brickSlot = new Map(); // brick id -> { mesh, i }
    const byKind = {};
    for (const b of this.T.bricks) (byKind[b.kind] ||= []).push(b);
    const m4 = new THREE.Matrix4();
    for (const [kind, list] of Object.entries(byKind)) {
      const im = new THREE.InstancedMesh(this.brickGeo, this.brickMats[kind] || this.brickMats.prop, list.length);
      im.receiveShadow = true;
      list.forEach((b, i) => {
        m4.compose(new THREE.Vector3(b.x, b.y, b.z), new THREE.Quaternion(b.q.x, b.q.y, b.q.z, b.q.w), new THREE.Vector3(b.hx * 2, b.hy * 2, b.hz * 2));
        im.setMatrixAt(i, m4);
        this.brickSlot.set(b.id, { mesh: im, i });
      });
      im.instanceMatrix.needsUpdate = true;
      this.group.add(im);
    }
    this.debrisMeshes = new Map(); // debris record -> mesh

    // ---- solid pieces: ramps + outer fence
    for (const o of sim.mapObjects) {
      const [hx, hy, hz] = o.half;
      if (o.kind === 'fence') {
        const f = new THREE.Mesh(new THREE.BoxGeometry(hx * 2, hy * 2, hz * 2), new THREE.MeshBasicMaterial({ color: 0xff2a6d, transparent: true, opacity: 0.08, depthWrite: false }));
        f.position.set(...o.pos);
        const e = new THREE.LineSegments(new THREE.EdgesGeometry(f.geometry), new THREE.LineBasicMaterial({ color: 0xff2a6d, transparent: true, opacity: 0.5 }));
        f.add(e);
        this.group.add(f);
        continue;
      }
      const m = new THREE.Mesh(new THREE.BoxGeometry(hx * 2, hy * 2, hz * 2), new THREE.MeshStandardMaterial({ color: 0x3a4a5e, roughness: 0.6, metalness: 0.3 }));
      m.position.set(...o.pos);
      m.quaternion.set(...o.rot);
      m.castShadow = m.receiveShadow = true;
      m.add(new THREE.LineSegments(new THREE.EdgesGeometry(m.geometry), new THREE.LineBasicMaterial({ color: 0x00e5ff, transparent: true, opacity: 0.6 })));
      this.group.add(m);
    }
  }

  // the strip lights up while someone grinds it
  pulseStrip() {
    this.stripGlow = 1;
  }

  // ---------------------------------------------------------------- terrain changes
  // every brick back in place (after Terrain.reviveAll)
  showAllBricks() {
    const m4 = new THREE.Matrix4();
    const touched = new Set();
    for (const b of this.T.bricks) {
      const slot = this.brickSlot.get(b.id);
      if (!slot) continue;
      m4.compose(new THREE.Vector3(b.x, b.y, b.z), new THREE.Quaternion(b.q.x, b.q.y, b.q.z, b.q.w), new THREE.Vector3(b.hx * 2, b.hy * 2, b.hz * 2));
      slot.mesh.setMatrixAt(slot.i, m4);
      touched.add(slot.mesh);
    }
    for (const m of touched) m.instanceMatrix.needsUpdate = true;
  }

  hideBricks(broken) {
    const zero = new THREE.Matrix4().makeScale(0, 0, 0);
    const touched = new Set();
    for (const { brick, chunks } of broken) {
      const slot = this.brickSlot.get(brick.id);
      if (slot) {
        slot.mesh.setMatrixAt(slot.i, zero);
        touched.add(slot.mesh);
      }
      for (const d of chunks) {
        const mesh = new THREE.Mesh(this.brickGeo, this.brickMats[brick.kind] || this.brickMats.prop);
        mesh.scale.set(d.hx * 2, d.hy * 2, d.hz * 2);
        mesh.userData.base = mesh.scale.clone();
        this.group.add(mesh);
        this.debrisMeshes.set(d, mesh);
      }
    }
    for (const m of touched) m.instanceMatrix.needsUpdate = true;
  }

  // ---------------------------------------------------------------- canvas marks
  toCanvas(x, z) {
    return [((x + GROUND_HALF) / (GROUND_HALF * 2)) * SCR, ((z + GROUND_HALF) / (GROUND_HALF * 2)) * SCR];
  }

  // thin scratch (wear)
  scratch(x0, z0, x1, z1, { dark = 0.22, bright = 0.06, width = 1 } = {}) {
    const g = this.scratchCtx;
    const [a, b] = this.toCanvas(x0, z0), [c, d] = this.toCanvas(x1, z1);
    g.lineCap = 'round';
    g.strokeStyle = `rgba(0,0,0,${dark})`;
    g.lineWidth = width * 2;
    g.beginPath();
    g.moveTo(a, b);
    g.lineTo(c, d);
    g.stroke();
    g.strokeStyle = `rgba(170,230,255,${bright})`;
    g.lineWidth = width * 0.8;
    g.stroke();
    this.scratchDirty = 1;
  }

  clearMarks() {
    this.scratchCtx.clearRect(0, 0, SCR, SCR);
    this.scratchDirty = 1;
  }

  // ---------------------------------------------------------------- per frame
  update(dt, simTime) {
    if (this.stripMat) {
      this.stripGlow = Math.max(0, this.stripGlow - dt * 2.5);
      this.stripMat.opacity = 0.35 + this.stripGlow * 0.4;
    }
    for (const [d, mesh] of this.debrisMeshes) {
      if (d.removed) {
        this.group.remove(mesh);
        this.debrisMeshes.delete(d);
        continue;
      }
      const t = d.body.translation(), r = d.body.rotation();
      mesh.position.set(t.x, t.y, t.z);
      mesh.quaternion.set(r.x, r.y, r.z, r.w);
      const left = DEBRIS_LIFE - (simTime - d.born);
      if (left < 1) mesh.scale.copy(mesh.userData.base).multiplyScalar(Math.max(0.01, left));
    }
    if (this.scratchDirty && (this.scratchDirty += dt) > 0.4) {
      this.scratchDirty = 0;
      this.scratchTex.needsUpdate = true;
    }
  }

  dispose() {
    this.scene.remove(this.group);
  }
}

function groundTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#15171f';
  g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 900; i++) {
    g.fillStyle = `rgba(255,255,255,${Math.random() * 0.025})`;
    g.fillRect(Math.random() * 256, Math.random() * 256, 2, 2);
  }
  g.strokeStyle = 'rgba(0,229,255,0.18)';
  g.lineWidth = 2;
  g.strokeRect(0, 0, 256, 256);
  g.strokeStyle = 'rgba(0,229,255,0.07)';
  g.lineWidth = 1;
  g.beginPath();
  g.moveTo(128, 0);
  g.lineTo(128, 256);
  g.moveTo(0, 128);
  g.lineTo(256, 128);
  g.stroke();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function brickTextures() {
  // face: dark slab with a lighter bevel border; glow: only the thin border (edges light up)
  const mk = (face) => {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const g = c.getContext('2d');
    g.fillStyle = face ? '#8a8a8a' : '#000';
    g.fillRect(0, 0, 128, 128);
    if (face) {
      for (let i = 0; i < 300; i++) {
        g.fillStyle = `rgba(0,0,0,${Math.random() * 0.18})`;
        g.fillRect(Math.random() * 128, Math.random() * 128, 3, 3);
      }
      g.strokeStyle = '#d0d0d0';
      g.lineWidth = 8;
      g.strokeRect(4, 4, 120, 120);
    } else {
      g.strokeStyle = '#fff';
      g.lineWidth = 3;
      g.strokeRect(2, 2, 124, 124);
    }
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  return { map: mk(true), glow: mk(false) };
}
