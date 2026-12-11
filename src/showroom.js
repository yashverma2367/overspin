// Product-shot style views (white backdrop like the official photos) for comparing against references.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { buildBey } from './beymodel.js';

const key = new URLSearchParams(location.search).get('bey') || 'razorFang';
const spin = new URLSearchParams(location.search).has('spin');
const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(2, devicePixelRatio));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.NeutralToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.setScissorTest(true);
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0xf4f4f6);
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.03).texture;
const keyL = new THREE.DirectionalLight(0xffffff, 2.0);
keyL.position.set(2, 5, 3);
keyL.castShadow = true;
scene.add(keyL, new THREE.HemisphereLight(0xffffff, 0x888899, 0.6));

const ALL = key === 'all';
const beys = ALL ? ['razorFang', 'ironWarden', 'lunarSage'] : [key];
const built = beys.map((k, i) => {
  const b = buildBey(k, 1);
  if (ALL) b.root.position.x = (i - 1) * 40; // far apart: each gets its own camera
  scene.add(b.root);
  return b;
});
const bey = built[0];

const cams = ALL ? built.map((b) => ({ cam: new THREE.PerspectiveCamera(28, 1, 0.1, 50), pos: [b.root.position.x, 4.4, 5.2], look: [b.root.position.x, 0.3, 0] })) : [
  { cam: new THREE.PerspectiveCamera(28, 1, 0.1, 50), pos: [0, 5.6, 0.001], look: [0, 0, 0] },
  { cam: new THREE.PerspectiveCamera(28, 1, 0.1, 50), pos: [0, 3.3, 4.0], look: [0, 0.3, 0] },
  { cam: new THREE.PerspectiveCamera(28, 1, 0.1, 50), pos: [0, 0.4, 5.2], look: [0, 0.33, 0] },
];
// frame to the widest bey on show (a long blade reaches well past the usual ~1.5 width)
const widest = Math.max(...built.map((b) => { const s = new THREE.Box3().setFromObject(b.root).getSize(new THREE.Vector3()); return Math.max(s.x, s.z); }));
// the views are tall and narrow: fit the width (horizontal field of view), not just the height
const panelAspect = innerWidth / (ALL ? 3 : 3) / innerHeight;
const zoom = Math.max(1, widest / (1.75 * Math.min(1, panelAspect / 0.9)));
for (const c of cams) {
  const [lx, ly, lz] = c.look;
  c.cam.position.set(lx + (c.pos[0] - lx) * zoom, ly + (c.pos[1] - ly) * zoom, lz + (c.pos[2] - lz) * zoom);
  c.cam.lookAt(...c.look);
}

const timer = new THREE.Timer();
timer.connect(document);
renderer.setAnimationLoop(() => {
  timer.update();
  const dt = timer.getDelta();
  for (const b of built) b.root.rotation.y -= dt * (spin ? 30 : 0.25);
  const w = innerWidth / cams.length, h = innerHeight;
  cams.forEach((c, i) => {
    c.cam.aspect = w / h;
    c.cam.updateProjectionMatrix();
    renderer.setViewport(i * w, 0, w, h);
    renderer.setScissor(i * w, 0, w, h);
    renderer.render(scene, c.cam);
  });
});
addEventListener('resize', () => renderer.setSize(innerWidth, innerHeight));
window.SHOWROOM = { built };
if (ALL) document.querySelectorAll('.cap').forEach((c, i) => (c.textContent = built[i].design.name + ' · ' + built[i].design.type));
