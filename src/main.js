import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import R from '@dimforge/rapier3d-compat';
import { Sim, STEP, POINTS, MAP_HALF, LOCK_TIME } from './sim.js';
import { Bot } from './bot.js';
import { BEYS, BEY_KEYS } from './parts.js';
import { TopView, prewarmModels } from './view.js';
import { World } from './world.js';
import { setBeyEnvironment } from './beymodel.js';
import { Fx } from './fx.js';
import { Audio, DBG_GROUPS, musicPref } from './audio.js';
import { ShoulderCam } from './camera.js';
import { ClashFX } from './clash.js';
import { Launcher, arcVelocity } from './launcher.js';
import { ClipRecorder } from './recorder.js';
import { bowlHeight } from './terrain.js';
import { gainMeter, moveDef, SPECIAL_COST, ULT_COST } from './moves.js';
import { net, initOnline, openOnline, onPickChanged, backToLobby, quitOnline, guestInMatch, onlineError } from './online.js';
import { encodeSnapshot, packEvent, unpackEvent, COSMETIC } from './net/codec.js';
import { SnapBuffer, hermite, slerp, lerpV, Smoother } from './net/buffer.js';
import { SnapClock } from './net/session.js';
import { Predictor } from './net/predict.js';

await R.init();

// ---------- renderer / scene ----------
const canvas = document.getElementById('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
// adaptive resolution: start at up to 1.5x, then let the frame-time governor below settle it
let pixelRatio = Math.min(1.25, devicePixelRatio);
renderer.setPixelRatio(pixelRatio);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap; // already soft; PCFSoft is deprecated (r182+)
renderer.toneMapping = THREE.NeutralToneMapping; // keeps saturated plastic hues (ACES pushes reds to pink)
renderer.toneMappingExposure = 1.1;
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x07080c);
scene.fog = new THREE.Fog(0x07080c, 60, 160);
// studio environment so metal parts actually reflect something
const pmrem = new THREE.PMREMGenerator(renderer);
setBeyEnvironment(pmrem.fromScene(new RoomEnvironment(), 0.04).texture);
pmrem.dispose();
const camera = new THREE.PerspectiveCamera(55, 1, 0.1, 300);
Launcher.camera = camera; // lightning strips on the railguns face the camera
scene.add(new THREE.HemisphereLight(0x9fb4ff, 0x1a1020, 0.9));
const rimLight = new THREE.DirectionalLight(0x66ccff, 1.2);
rimLight.position.set(-15, 8, -20);
scene.add(rimLight);
const sun = new THREE.DirectionalLight(0xffffff, 2.4);
sun.position.set(12, 30, 10);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
Object.assign(sun.shadow.camera, { left: -25, right: 25, top: 25, bottom: -25, near: 1, far: 80 });
scene.add(sun, sun.target);

function resize() {
  renderer.setSize(innerWidth, innerHeight, false);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize);
resize();

// sky dome: navy horizon fading to black, with a ring of stadium lights overhead
// (gives the burst cam's low "looking up" shots something behind the flying parts)
{
  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(260, 48, 24),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      vertexShader: 'varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: `varying vec3 vP;
        void main(){
          float h = clamp(vP.y, 0.0, 1.0);
          vec3 horizon = vec3(0.05, 0.10, 0.18), zenith = vec3(0.012, 0.014, 0.03);
          vec3 c = mix(horizon, zenith, pow(h, 0.55));
          // stadium light ring: a band of bright dots around 35 degrees up
          float band = smoothstep(0.03, 0.0, abs(vP.y - 0.57));
          float a = atan(vP.z, vP.x);
          float dots = smoothstep(0.82, 0.98, cos(a * 48.0));
          c += vec3(0.75, 0.85, 1.0) * band * dots * 1.4 + vec3(0.08, 0.12, 0.2) * band;
          gl_FragColor = vec4(c, 1.0);
        }`,
    }),
  );
  dome.renderOrder = -10;
  scene.add(dome);
}

const sim = new Sim(R);
const world = new World(scene, sim); // destructible ground, brick walls, debris
const fx = new Fx(scene);
const shoulder = new ShoulderCam(camera, sim);
fx.camera = camera;

// ---------- manga radial speed lines (2D overlay), centred on a world point
const speedCanvas = document.createElement('canvas');
speedCanvas.id = 'speedlines';
document.body.appendChild(speedCanvas);
const speedCtx = speedCanvas.getContext('2d');
let speedFx = null;
function speedLines(pos, dur = 0.75, color = '255,255,255', edge = false) {
  speedFx = { pos: new THREE.Vector3(pos.x, pos.y, pos.z), t: 0, dur, color, edge };
}
// collision effects (rebuilt from scratch, see src/clash.js)
const clashFx = new ClashFX(scene, {
  onFocusLines: (p, dur) => speedLines(p, dur, '255,255,255', true), // focus lines from the screen edges
  flashLight: (p, color, intensity, dur) => fx.flash(p, color, intensity, dur),
});
// ---------- floor scratches: tops carve the arena floor as they fight (persistent wear)
// floor marks live on the world's crack canvas (blended into the ground shader, follows craters)
const scratch = (...args) => world.scratch(...args);
function gouge(p, n = 8, len = 1.4) {
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2, r = Math.random() * 0.8, l = len * (0.4 + Math.random());
    const x = p.x + Math.cos(a) * r, z = p.z + Math.sin(a) * r;
    world.scratch(x, z, x + Math.cos(a) * l, z + Math.sin(a) * l, { dark: 0.5, bright: 0.18, width: 1.5 + Math.random() * 1.5 });
  }
}

// ---------- impact frame: one or two frames of colour negative on the biggest hits
let impactUntil = 0;
function impactFrame(ms = 60) {
  impactUntil = performance.now() + ms;
  renderer.domElement.style.filter = 'invert(1) hue-rotate(180deg) contrast(1.35) saturate(0.6)';
}

function drawSpeedLines(dt) {
  const W = (speedCanvas.width = innerWidth), H = (speedCanvas.height = innerHeight);
  speedCtx.clearRect(0, 0, W, H);
  if (!speedFx) return;
  speedFx.t += dt;
  const k = speedFx.t / speedFx.dur;
  if (k >= 1) {
    speedFx = null;
    return;
  }
  const v = speedFx.pos.clone().project(camera);
  const cx = (v.x * 0.5 + 0.5) * W, cy = (-v.y * 0.5 + 0.5) * H;
  const R = Math.hypot(W, H);
  // edge mode (clash focus lines): lines only live near the screen border, centre stays clear
  const inner = speedFx.edge ? Math.min(W, H) * (0.42 - k * 0.08) : Math.min(W, H) * (0.12 + k * 0.25);
  const a = (1 - k) * 0.85;
  for (let i = 0; i < 70; i++) {
    const ang = Math.random() * Math.PI * 2;
    const w = 0.004 + Math.random() * 0.012;
    const r0 = inner * (0.8 + Math.random() * 0.8);
    speedCtx.fillStyle = `rgba(${speedFx.color},${a * (0.35 + Math.random() * 0.65)})`;
    speedCtx.beginPath();
    speedCtx.moveTo(cx + Math.cos(ang) * r0, cy + Math.sin(ang) * r0);
    speedCtx.lineTo(cx + Math.cos(ang - w) * R, cy + Math.sin(ang - w) * R);
    speedCtx.lineTo(cx + Math.cos(ang + w) * R, cy + Math.sin(ang + w) * R);
    speedCtx.closePath();
    speedCtx.fill();
  }
}

// ---------- markers: cyan tick ring under your top, chevron over the locked target
function tickRingTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  g.translate(128, 128);
  g.strokeStyle = 'rgba(80,240,255,0.95)';
  g.lineWidth = 6;
  g.beginPath();
  g.arc(0, 0, 112, 0, Math.PI * 2);
  g.stroke();
  g.lineWidth = 3;
  g.setLineDash([10, 14]);
  g.beginPath();
  g.arc(0, 0, 92, 0, Math.PI * 2);
  g.stroke();
  g.setLineDash([]);
  g.lineWidth = 8;
  for (let i = 0; i < 4; i++) {
    g.save();
    g.rotate((i / 4) * Math.PI * 2);
    g.beginPath();
    g.moveTo(0, -126);
    g.lineTo(0, -100);
    g.stroke();
    g.restore();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
const playerRing = new THREE.Mesh(
  new THREE.PlaneGeometry(1, 1),
  new THREE.MeshBasicMaterial({ map: tickRingTexture(), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }),
);
playerRing.rotation.x = -Math.PI / 2;
playerRing.renderOrder = 2;
playerRing.visible = false;
scene.add(playerRing);
const chevronShape = new THREE.Shape([new THREE.Vector2(-0.22, 0.2), new THREE.Vector2(0, -0.08), new THREE.Vector2(0.22, 0.2), new THREE.Vector2(0.22, 0.06), new THREE.Vector2(0, -0.22), new THREE.Vector2(-0.22, 0.06)]);
const targetChevron = new THREE.Mesh(
  new THREE.ExtrudeGeometry(chevronShape, { depth: 0.06, bevelEnabled: false }),
  new THREE.MeshBasicMaterial({ color: 0x5dff8a }),
);
targetChevron.geometry.center();
targetChevron.visible = false;
scene.add(targetChevron);

// ---------- screen-space callouts
// ---------- audio debug panel (` key): mute sound groups live, see every sound as it plays ----------
let dbgEl = null;
function toggleAudioDebug() {
  audio.dbg.on = !audio.dbg.on;
  if (!dbgEl) {
    dbgEl = document.createElement('pre');
    dbgEl.style.cssText = 'position:fixed;top:10px;right:10px;z-index:99;margin:0;padding:10px 12px;background:rgba(5,8,14,.88);color:#cfe3ff;font:12px/1.45 ui-monospace,monospace;border:1px solid #2b3a55;border-radius:8px;pointer-events:none;min-width:330px';
    document.body.appendChild(dbgEl);
    setInterval(() => audio.dbg.on && drawAudioDebug(), 100);
  }
  dbgEl.style.display = audio.dbg.on ? 'block' : 'none';
  drawAudioDebug();
}
function drawAudioDebug() {
  if (!dbgEl) return;
  const d = audio.dbg;
  const lines = ['AUDIO DEBUG  (` to close)', 'press a number to mute / unmute:'];
  for (const [k, g] of Object.entries(DBG_GROUPS)) lines.push(`  ${k}  ${d.mute.has(Number(k)) ? 'MUTED ' : 'on    '} ${g.name}`);
  lines.push(`  9  ${d.noComp ? 'OFF   ' : 'on    '} master compressor`);
  lines.push(`  0  ${d.noDuck ? 'OFF   ' : 'on    '} ducking (loops dip on hits)`);
  lines.push('', 'last sounds (newest first):', ...(d.log.length ? d.log : ['  (none yet)']));
  dbgEl.textContent = lines.join('\n');
}

// banners on screen right now: a new one stacks above any it would cover (one hit can raise
// CRITICAL + BLADE STRIKE + ... at the same spot), and the same banner twice in a row is dropped
const livePopups = [];
function popup(text, pos, color = '#ffffff', big = false) {
  const v = new THREE.Vector3(pos.x, pos.y + 0.6, pos.z).project(camera);
  if (v.z > 1) return;
  const now = performance.now();
  for (let i = livePopups.length - 1; i >= 0; i--) if (livePopups[i].until < now) livePopups.splice(i, 1);
  const x = (v.x * 0.5 + 0.5) * innerWidth;
  let y = (-v.y * 0.5 + 0.5) * innerHeight;
  if (livePopups.some((p) => p.text === text && now - p.at < 350 && Math.abs(p.x - x) < 200)) return;
  const el = document.createElement('div');
  el.className = 'popup' + (big ? ' big' : '');
  const span = document.createElement('span');
  span.textContent = text;
  el.appendChild(span);
  el.style.setProperty('--pc', color);
  el.style.left = `${x}px`;
  el.style.top = `${y}px`;
  $('popups').appendChild(el);
  // layout size (the pop-in animation starts at 1.5x scale, so the on-screen rect would be too big)
  const w = span.offsetWidth, h = span.offsetHeight;
  // move up past every live banner it overlaps (boxes are centred on x, y)
  for (let moved = true, n = 0; moved && n < 8; n++) {
    moved = false;
    for (const p of livePopups) {
      if (Math.abs(p.x - x) < (p.w + w) / 2 + 4 && Math.abs(p.y - y) < (p.h + h) / 2 + 4) {
        y = p.y - (p.h + h) / 2 - 6;
        moved = true;
      }
    }
  }
  el.style.top = `${y}px`;
  livePopups.push({ text, x, y, w, h, at: now, until: now + 900 });
  setTimeout(() => el.remove(), 900);
}
function tint(color, op) {
  const f = $('tint');
  f.style.transition = 'none';
  f.style.background = color;
  f.style.opacity = op;
  requestAnimationFrame(() => {
    f.style.transition = 'opacity 0.3s ease-out';
    f.style.opacity = 0;
  });
}
const CRIT = 32; // launch speed (u/s) that counts as a CRITICAL hit
const audio = new Audio();

// ---------- DOM ----------
const $ = (id) => document.getElementById(id);
for (const k of BEY_KEYS) {
  const o = document.createElement('option');
  o.value = k;
  o.textContent = BEYS[k].name;
  $('pBey').appendChild(o);
}
const uiColor = (bey) => '#' + BEYS[bey].colors.clear.toString(16).padStart(6, '0');
const titleCase = (n) => n.charAt(0) + n.slice(1).toLowerCase().replace(/ (\w)/g, (m, c) => ' ' + c.toUpperCase());
function buildMenu() {
  const pick = $('topPick');
  const blurbs = { Attack: 'Hits hard and bursts others, but its own lock breaks quickly.', Defense: 'Heavy and hard to burst. Shrugs off attackers.', Stamina: 'Light on its feet and spins for ages. Outlast, don\'t brawl.' };
  const meters = (S) => [
    ['Attack', Math.min(1, S.smash / 2)],
    ['Defense', Math.min(1, S.notches / 5)],
    ['Stamina', Math.min(1, 0.03 / S.tip.drain + 0.2)],
  ];
  pick.innerHTML = '';
  for (const k of BEY_KEYS) {
    const d = BEYS[k];
    const b = document.createElement('button');
    b.className = 'top';
    b.style.setProperty('--tc', uiColor(k));
    b.setAttribute('aria-pressed', String($('pBey').value === k));
    b.innerHTML = `<div class="card"><div class="nm">${titleCase(d.name)}</div><div class="ty">${d.type}</div>
      <div class="st">${meters(d.stats).map(([n, v]) => `<span>${n}</span><i><b style="width:${Math.round(v * 100)}%"></b></i>`).join('')}</div>
      <div class="blurb">${d.blurb || blurbs[d.type]}</div></div>`;
    b.onclick = () => {
      $('pBey').value = k;
      document.documentElement.style.setProperty('--you', uiColor(k));
      buildMenu();
      onPickChanged();
    };
    pick.appendChild(b);
  }
  document.documentElement.style.setProperty('--you', uiColor($('pBey').value));
  for (const seg of document.querySelectorAll('.seg[data-for]')) {
    const sel = $(seg.dataset.for);
    seg.innerHTML = '';
    for (const o of sel.options) {
      const btn = document.createElement('button');
      btn.innerHTML = `<span>${o.textContent}</span>`;
      btn.setAttribute('aria-pressed', String(sel.value === o.value));
      btn.onclick = () => {
        sel.value = o.value;
        if (sel.id === 'music') audio.setMusic(o.value === 'on');
        buildMenu();
        if (sel.id === 'pSpin') onPickChanged();
      };
      seg.appendChild(btn);
    }
  }
}
$('music').value = musicPref() ? 'on' : 'off';
buildMenu();
// build every model up front (CSG) so rounds start without a hitch
prewarmModels(BEY_KEYS);

// ---------- input ----------
const keys = new Set();
addEventListener('keydown', (e) => {
  if (e.code === 'Space' || e.code === 'Tab') e.preventDefault();
  if (e.repeat) return;
  keys.add(e.code);
  if (e.code === 'Space' && lockHasPlayer()) lockPress();
  if (e.code === 'Space' && game.state === 'charge') launchKey(true);
  audio.unlock();
  if (e.code === 'KeyR' && game.state !== 'menu' && !net.role) {
    if (game.state === 'matchEnd') rematch();
    else startRound();
  }
  if (e.code === 'Escape' && game.state !== 'menu') leaveMatch();
  // over-the-shoulder camera: Q = left shoulder, E = right shoulder, Tab = next target
  if (e.code === 'KeyQ') shoulder.setSide(-1);
  if (e.code === 'KeyE') shoulder.setSide(1);
  if (e.code === 'Tab') {
    if (game.locked) game.targetIdx++;
    else {
      game.locked = true; // Tab re-locks onto the nearest
      game.targetIdx = 0;
    }
  }
  if (e.code === 'Backquote') toggleAudioDebug();
  if (audio.dbg.on && /^Digit[0-9]$/.test(e.code)) {
    audio.dbgToggle(Number(e.code.slice(5)));
    drawAudioDebug();
  }
  if (e.code === 'KeyF') game.locked = !game.locked; // free movement <-> lock-on
  if (e.code === 'KeyC' && game.state === 'fight') game.pendingMove = 'special';
  if (e.code === 'KeyV' && game.state === 'fight') game.pendingMove = 'ult';
  if (e.code === 'KeyM') {
    const on = audio.toggleMusic();
    $('music').value = on ? 'on' : 'off';
    if (game.player?.body) popup(on ? 'Music on' : 'Music off', game.player.body.translation(), '#eeece6', false);
  }
});
// free mode: mouse look (pointer is captured on click during a match)
renderer.domElement.addEventListener('mousedown', () => {
  if (game.state !== 'menu' && document.pointerLockElement !== renderer.domElement) renderer.domElement.requestPointerLock?.();
});
addEventListener('mousemove', (e) => {
  if (document.pointerLockElement !== renderer.domElement) return;
  if (game.state === 'charge' && game.lp) {
    game.lp.aim = Math.max(-0.65, Math.min(0.65, game.lp.aim - e.movementX * 0.003));
    return;
  }
  if (game.locked) {
    // a hard flick of the mouse breaks the lock, like most action games
    if (Math.abs(e.movementX) > 60) game.locked = false;
    else return;
  }
  shoulder.addYaw(e.movementX * 0.0035);
});
addEventListener('keyup', (e) => {
  keys.delete(e.code);
});
// ---------- clash lock minigame: the spinning dial ----------
// A needle sweeps round a dial; a gold arc sits somewhere on it. Press SPACE while the needle is
// in the gold (white core = PERFECT). One press per lap. Each lap is an exchange against the
// opponent's own strike: whoever strikes better shoves the lock their way. Laps get faster and
// the gold gets narrower. Push the meter all the way (or lead after 3 laps) to win the lock.
const LOCK_LAPS = 3;
const LOCK_SCORE = [0, 0.3, 0.48]; // miss / good / perfect
const DIAL_C = 2 * Math.PI * 46; // dial circumference in svg units
const lockHasPlayer = () => !!(sim.clashLock && game.player && (sim.clashLock.a === game.player || sim.clashLock.b === game.player));
function lockNewLap(G) {
  G.lap++;
  G.t = 0;
  G.done = false;
  G.dur = Math.max(0.85, 1.55 * Math.pow(0.9, G.lap - 1)); // seconds per sweep
  G.w = Math.max(36, 86 - 8 * (G.lap - 1)) / 360; // gold arc width (fraction of a turn)
  G.z0 = 0.28 + Math.random() * (0.68 - G.w); // never right at the start: time to react
  const zone = $('lkZone'), perf = $('lkPerf');
  zone.style.strokeDasharray = `${G.w * DIAL_C} ${DIAL_C}`;
  zone.style.strokeDashoffset = `${-G.z0 * DIAL_C}`;
  perf.style.strokeDasharray = `${G.w * 0.3 * DIAL_C} ${DIAL_C}`;
  perf.style.strokeDashoffset = `${-(G.z0 + G.w * 0.35) * DIAL_C}`;
  $('lkLap').textContent = `${G.lap} / ${LOCK_LAPS}`;
  $('lkDial').classList.remove('win', 'lose', 'even');
}
// your strike for this lap is in: show it, then wait for the exchange to resolve (lockLap event)
function lockStrikeResult(q) {
  const G = game.lk, L = sim.clashLock;
  if (!G || !L || G.done) return;
  G.done = true;
  G.waitLap = G.lap;
  const r = $('lkResult');
  r.innerHTML = `<span class="q${q}">${LOCK_NAMES[q]}</span><small>Them: ...</small>`;
  r.classList.remove('pop');
  void r.offsetWidth;
  r.classList.add('pop');
  if (q === 2) audio.critical();
  if (net.role === 'guest') net.guest.send({ t: 'lockStrike', lap: G.lap, q });
  else submitLockStrike(game.player, G.lap, q);
}
const LOCK_NAMES = ['MISS', 'GOOD', 'PERFECT'];
// Exchanges are resolved where the sim runs (offline, or the online host): each lap waits for both
// tops' strikes (a bot strikes the moment you do), then shoves the lock and tells everyone.
function submitLockStrike(top, lap, q) {
  const L = sim.clashLock;
  if (!L || !top || (top !== L.a && top !== L.b)) return;
  const S = (L.strikes ||= new Map());
  const key = (t) => `${t.id}:${lap}`;
  if (S.has(key(top))) return;
  S.set(key(top), q);
  const other = top === L.a ? L.b : L.a;
  const bot = game.bots.find((b) => b.top === other);
  if (bot && !S.has(key(other))) S.set(key(other), bot.lockStrike(lap));
  if (!S.has(key(L.a)) || !S.has(key(L.b))) return;
  const qa = S.get(key(L.a)), qb = S.get(key(L.b));
  const delta = LOCK_SCORE[qa] - LOCK_SCORE[qb];
  sim.lockPush(L.a, delta);
  gainMeter(L.a, [0, 0.03, 0.06][qa]);
  gainMeter(L.b, [0, 0.03, 0.06][qb]);
  sim.events.push({ type: 'lockLap', a: L.a, b: L.b, lap, qa, qb, delta, pos: { x: L.mid.x, y: L.mid.y, z: L.mid.z } });
  if (lap >= LOCK_LAPS) L.endAt = sim.time + 0.6; // the last exchange lands, then the lock breaks
}
function lockPress() {
  const G = game.lk;
  if (!G || G.done) return;
  const a = G.t / G.dur;
  const inside = a >= G.z0 && a <= G.z0 + G.w;
  const perfect = Math.abs(a - (G.z0 + G.w / 2)) <= G.w * 0.15;
  lockStrikeResult(perfect ? 2 : inside ? 1 : 0);
}
function lockFrame(dt) {
  const L = sim.clashLock;
  const ui = $('lockui');
  if (!L) {
    if (!ui.classList.contains('hidden')) ui.classList.add('hidden');
    game.lk = null;
    audio.lockGrindStop();
    return;
  }
  // the grind: contact glow, sparks out both sides, rumble, grit
  const pos = { x: L.mid.x + L.dir.x * L.meter * 0.35, y: L.mid.y, z: L.mid.z + L.dir.z * L.meter * 0.35 };
  clashFx.sustain(L.a, L.b, pos, 0.75);
  const side = { x: -L.dir.z, z: L.dir.x };
  if (Math.random() < 0.8) fx.streaks(pos, side, 4, 0xffc070, { speed: 16, spread: 0.7, life: 0.3, up: 0.5, gravity: 24, drag: 3 });
  if (Math.random() < 0.8) fx.streaks(pos, { x: -side.x, z: -side.z }, 4, 0xffc070, { speed: 16, spread: 0.7, life: 0.3, up: 0.5, gravity: 24, drag: 3 });
  fx.addShake(0.6 * dt * 4);
  audio.lockGrind(pos, 0.8 + Math.random() * 0.2);
  if (!lockHasPlayer()) return;
  if (!game.lk) {
    game.lk = { lap: 0 };
    const opp = L.a === game.player ? L.b : L.a;
    ui.style.setProperty('--them', uiColor(opp.bey));
    ui.style.setProperty('--me', uiColor(game.player.bey));
    $('lkThem').textContent = titleCase(opp.name);
    lockNewLap(game.lk);
  }
  const G = game.lk;
  ui.classList.remove('hidden');
  if (G.done) {
    // short beat between exchanges, then the next (faster) lap; the sim ends the lock after the last
    if (G.waitLap == null) {
      G.pause -= dt;
      if (G.pause <= 0 && G.lap < LOCK_LAPS) lockNewLap(G);
    }
  } else {
    G.t += dt;
    if (DEMO && G.t / G.dur >= G.z0 + G.w * (0.4 + Math.random() * 0.25)) lockPress();
    if (!G.done && G.t >= G.dur) lockStrikeResult(0); // needle went all the way round: missed
  }
  $('lkNeedle').setAttribute('transform', `rotate(${Math.min(1, G.t / G.dur) * 360})`);
  const m = Math.max(-1, Math.min(1, L.meter * (L.a === game.player ? 1 : -1))); // + = you're winning
  $('lkFill').style.width = `${(m + 1) * 50}%`;
  $('lkKnob').style.left = `${(m + 1) * 50}%`;
}
function lockShot(L) {
  const me = L.a === game.player ? L.a : L.b;
  const sgn = me === L.a ? 1 : -1;
  const d = new THREE.Vector3(L.dir.x * sgn, 0, L.dir.z * sgn); // from you toward them
  const side = new THREE.Vector3(-d.z, 0, d.x).multiplyScalar(shoulder.side || 1);
  const mid = new THREE.Vector3(L.mid.x, L.mid.y, L.mid.z);
  shoulder.playShot((t) => {
    const push = Math.min(1, t / LOCK_TIME); // slow push-in for tension
    const dist = 4.6 - push * 1.0;
    const ang = 0.55 + t * 0.06;
    const off = d.clone().multiplyScalar(-Math.cos(ang) * dist).addScaledVector(side, Math.sin(ang) * dist);
    return { pos: mid.clone().add(off).add(new THREE.Vector3(0, 1.5 - push * 0.3, 0)), look: mid.clone().add(new THREE.Vector3(0, 0.1, 0)), fov: 50 - push * 6, roll: 0.06 * (shoulder.side || 1) };
  }, 60);
  game.lockShot = shoulder.shot;
}

// camera-relative: W pushes toward what the camera looks at (the locked target)
function aim() {
  let fwd = 0,
    strafe = 0;
  if (keys.has('KeyW') || keys.has('ArrowUp')) fwd += 1;
  if (keys.has('KeyS') || keys.has('ArrowDown')) fwd -= 1;
  if (keys.has('KeyA') || keys.has('ArrowLeft')) strafe -= 1;
  if (keys.has('KeyD') || keys.has('ArrowRight')) strafe += 1;
  return shoulder.toWorld(fwd, strafe);
}

// lock-on target: opponents sorted by distance; Tab steps through them
function lockTarget() {
  if (!game.locked) return null;
  const me = game.player;
  const others = game.tops.filter((t) => t !== me && t.state === 'spinning' && t.body);
  if (!others.length) return null;
  if (me?.body) {
    const p = me.body.translation();
    others.sort((a, b) => {
      const qa = a.body.translation(), qb = b.body.translation();
      return Math.hypot(qa.x - p.x, qa.z - p.z) - Math.hypot(qb.x - p.x, qb.z - p.z);
    });
  }
  return others[((game.targetIdx % others.length) + others.length) % others.length];
}

// ---------- game state ----------
const game = {
  state: 'menu', // menu | charge | fight | roundEnd | matchEnd
  locked: true, // camera + W locked onto an opponent (F toggles free movement)
  mode: 'duel',
  tops: [],
  views: [],
  bots: [],
  player: null,
  scores: new Map(),
  roster: [], // persistent competitor descriptors across rounds
  timeScale: 1,
  slowmo: 0,
  freeze: 0,
  acc: 0,
  endTimer: 0,
  charge: 0,
  charging: false,
  lastHit: new Map(), // top -> {by, t}
  targetIdx: 0,
  combo: { n: 0, t: -9 },
  swooshAt: new Map(),
  // online
  remote: new Map(), // host: top -> peer id of the person driving it
  remoteIn: new Map(), // host: peer id -> latest controls
  remoteSeen: new Map(), // host: peer id -> { dc, mv } presses already used
  remoteLaunch: new Map(), // host: peer id -> launch result
  netReliable: [], // host: packed events waiting to be sent
  netCosmetic: [],
  snapAcc: 0,
  snaps: new SnapBuffer(), // guest
  clock: new SnapClock(), // guest
  evQ: [], // guest: events waiting for their moment
  smooth: new Map(), // guest: top -> Smoother
  moveSeq: 0,
  tick: 0, // guest: our input tick (one per physics step); the host acks the last one it ran
  tickAcc: 0,
  sentTicks: [], // guest: recent [tick, input] (each packet repeats the last few)
  presses: [], // guest: recent [id, tick, slot] C / V presses
  pred: null, // guest: Predictor for our own top
};

const BOT_NAMES = ['VOLTA', 'KRAKEN', 'NOVA', 'GRIMM', 'ZEPHYR', 'ONYX'];
const pick = (a) => a[Math.floor(Math.random() * a.length)];

$('go').addEventListener('click', () => {
  audio.unlock();
  audio.startMusic();
  game.round = 0;
  game.history = [];
  game.mode = $('mode').value;
  const skill = Number($('skill').value);
  const you = { name: 'YOU', bey: $('pBey').value, spinDir: Number($('pSpin').value), isBot: false, me: true };
  const n = game.mode === 'duel' ? 1 : 3;
  const names = [...BOT_NAMES].sort(() => Math.random() - 0.5);
  game.roster = [you];
  for (let i = 0; i < n; i++) {
    game.roster.push({ name: names[i], bey: pick(BEY_KEYS), spinDir: Math.random() < 0.25 ? -1 : 1, isBot: true, skill });
  }
  game.scores = new Map(game.roster.map((r) => [r.name, 0]));
  game.target = game.mode === 'duel' ? 4 : 6;
  $('menu').classList.add('hidden');
  startRound();
});

$('goOnline').addEventListener('click', () => {
  audio.unlock();
  openOnline();
});

function toMenu() {
  clearRound();
  $('lockui').classList.add('hidden');
  game.state = 'menu';
  $('menu').classList.remove('hidden');
  $('hud').classList.add('hidden');
  $('charge').classList.add('hidden');
  $('banner').classList.add('hidden');
  $('call').classList.add('hidden');
  $('result').classList.add('hidden');
}

const METER_CARRY = 0.6;
function clearRound() {
  launchCleanup();
  game.lp = null;
  if (game.launchers) for (const l of game.launchers.values()) l.dispose();
  game.launchers = null;
  for (const v of game.views) v.dispose();
  clashFx.detachAll();
  // the special/ultimate meter carries into the next round (60% of it): a full meter starts the
  // next round with the special ready and the ultimate well on its way
  for (const t of game.tops) if (t.roster) t.roster.meterCarry = (t.meter || 0) * METER_CARRY;
  sim.clearTops();
  document.body.classList.remove('still');
  audio.stopWhirs();
  game.tops = [];
  game.views = [];
  game.bots = [];
  game.lastHit.clear();
  game.remote.clear();
  game.remoteLaunch.clear();
  game.evQ = [];
  game.smooth.clear();
}

function spawnPoints(n) {
  if (n === 2) return [{ x: 0, z: 13 }, { x: 0, z: -13 }];
  return Array.from({ length: n }, (_, i) => {
    const a = Math.PI / 2 + (i / n) * Math.PI * 2;
    return { x: Math.cos(a) * 15, z: Math.sin(a) * 15 };
  });
}

function startRound(opts = {}) {
  clearRound();
  game.round = (game.round || 0) + 1;
  // online: every match starts on a fresh arena, the same on every screen
  if (net.role && game.round === 1) {
    sim.terrain.reviveAll();
    world.showAllBricks();
    world.clearMarks();
  }
  $('banner').classList.add('hidden');
  $('call').classList.add('hidden');
  $('result').classList.add('hidden');
  $('keys').classList.toggle('quiet', game.round > 2); // the key legend shows for the first rounds only
  const n = game.roster.length;
  game.launchers = new Map();
  game.roster.forEach((r, i) => {
    const top = sim.addTop(r);
    // rim launchers evenly around the stadium; the player's is always at the near side (+z)
    const lau = new Launcher(scene, Math.PI / 2 + (i / n) * Math.PI * 2, BEYS[r.bey].colors.clear, r.spinDir);
    lau.fx = fx; // sparks off the rails on the shot
    const m = lau.muzzle();
    top.spawn({ x: m.x, y: m.y, z: m.z }, Math.random() * 6);
    top.body.setGravityScale(0, true); // hover until launched
    top.roster = r;
    top.meter = r.meterCarry || 0; // carried over from the last round (a new match starts at 0)
    game.launchers.set(top, lau);
    game.tops.push(top);
    const view = new TopView(top, scene);
    game.views.push(view);
    clashFx.attachView(top, view);
    if (r.isBot) game.bots.push(new Bot(top, r.skill));
    else if (r.me) {
      game.player = top;
      if (DEMO) game.demoBot = new Bot(top, 1);
    }
    if (net.role === 'host' && !r.me && r.peer != null) game.remote.set(top, r.peer);
    // guest: the host moves every top; here they're just puppets (no collisions, no gravity)
    if (net.role === 'guest') {
      for (const h of top.colliderHandles) sim.world.getCollider(h)?.setCollisionGroups(0);
      game.smooth.set(top, new Smoother());
    }
  });
  buildCards();
  game.targetIdx = 0;
  shoulder.shot = null; // cancel any burst cam still playing
  shoulder.snap(game.player, lockTarget());
  game.state = 'charge';
  game.timeScale = 1;
  game.slowmo = 0;
  launchBegin(opts.beatAt);
  $('hud').classList.remove('hidden');
  if (net.role === 'host') {
    // guests start the same round: same roster, the beeps at the same moment (in host sim time)
    const beatAt = sim.time + (game.lp.beatTimes[0] - performance.now() / 1000);
    net.host.broadcast({ t: 'round', round: game.round, roster: game.roster.map((r) => ({ name: r.name, bey: r.bey, spinDir: r.spinDir, peer: r.peer })),
      scores: [...game.scores], target: game.target, mode: game.mode, history: game.history, beatAt, simNow: sim.time });
  }
}

// ---------- launch sequence: rim launchers ----------
// Three beeps. On each, a white ring closes onto the gold one: tap SPACE as they line up (more spin).
// Right after the third beep every top fires from its launcher. Aim with A/D or the mouse meanwhile.
const LAUNCH_BEATS = 3;
const BEAT = 0.75; // seconds between beeps
function launchBegin(startAt) {
  const ui = $('charge');
  const notchX = [24, 52, 80]; // % along the ripcord where each beep's notch sits
  ui.innerHTML = `<div class="rip-head"><span>Round ${game.round || 1}</span><b id="lpTitle">Charge the rails</b></div>
    <div class="rip-lane">
      <div class="rip-cord"><i class="ring"></i><i class="strip"></i></div>
      <div id="lpTeeth">${notchX.map((x) => `<i class="notch" style="left:${x}%"></i>`).join('')}</div>
      <i class="rip-mark" id="lpMark"></i>
    </div>
    <div class="lp-result" id="lpResult"></div>
    <div class="sub" id="lpHint">Tap <kbd>Space</kbd> as the marker hits each notch. Aim with <kbd>A</kbd><kbd>D</kbd> or the mouse.</div>`;
  ui.classList.remove('hidden');
  ui.classList.add('lp');
  ui.dataset.phase = 'beats';
  const start = startAt ?? performance.now() / 1000 + (net.role ? 1.7 : 1.3); // a moment to see the rings before the first beep
  game.lp = { phase: 'beats', t: 0, aim: 0, score: 0, judged: [], fired: new Set(), preview: null,
    beatTimes: Array.from({ length: LAUNCH_BEATS }, (_, i) => start + i * BEAT), nextBeep: 0 };
  for (const b of game.bots) {
    const sk = b.skill ?? 0.7;
    b.launchPower = Math.min(1, 0.62 + sk * 0.3 + (Math.random() - 0.5) * 0.12);
    b.aim = (Math.random() - 0.5) * 0.5;
    game.launchers.get(b.top).setAim(b.aim);
  }
  launchPreview();
  // launch cam: up behind the player's launcher, looking down the barrel at the landing marker
  const lau = lpPlayerLauncher();
  if (lau) {
    // behind and above the railgun: breech, top and barrel in front, the bowl beyond
    shoulder.playShot((t) => {
      const d = lau.dir(), b = lau.base, m = lau.muzzle();
      const side = new THREE.Vector3(-d.z, 0, d.x);
      const sway = Math.sin(t * 0.7) * 0.2;
      return {
        pos: new THREE.Vector3(b.x - d.x * 4.6 + side.x * (1.2 + sway), b.y + 4.6, b.z - d.z * 4.6 + side.z * (1.2 + sway)),
        look: new THREE.Vector3(m.x + d.x * 5, m.y - 1.4, m.z + d.z * 5),
        fov: 56,
        roll: 0,
      };
    }, 600);
    game.launchShot = shoulder.shot;
  }
}
function lpPlayerLauncher() {
  return game.player && game.launchers?.get(game.player);
}
// where a launcher's shot lands: 55 u in from the rim along its aim, kept inside the bowl
function landingPoint(lau) {
  const d = lau.dir();
  const p = new THREE.Vector3(lau.base.x + d.x * 55, 0, lau.base.z + d.z * 55);
  const r = Math.hypot(p.x, p.z);
  if (r > 80) p.multiplyScalar(80 / r);
  p.y = bowlHeight(p.x, p.z) + 0.5;
  return p;
}
// dashed arc + landing ring for the player's launcher
function launchPreview() {
  const lau = lpPlayerLauncher();
  if (!lau) return;
  const L = game.lp;
  if (!L.preview) {
    const geo = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(40 * 3), 3));
    const line = new THREE.Line(geo, new THREE.LineDashedMaterial({ color: 0xffd23f, dashSize: 0.8, gapSize: 0.6, transparent: true, opacity: 0.9 }));
    const ring = new THREE.Mesh(new THREE.RingGeometry(1.6, 2.1, 40), new THREE.MeshBasicMaterial({ color: 0xffd23f, transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthWrite: false }));
    ring.rotation.x = -Math.PI / 2;
    scene.add(line, ring);
    L.preview = { line, ring };
  }
  // the shot runs along the floor: a dashed line down the slope from the lane
  const from = lau.muzzle(), d = lau.dir(), len = 40;
  const pos = L.preview.line.geometry.attributes.position;
  for (let i = 0; i < 40; i++) {
    const k = 3 + (i / 39) * len, x = from.x + d.x * k, z = from.z + d.z * k;
    pos.setXYZ(i, x, bowlHeight(x, z) + 0.12, z);
  }
  pos.needsUpdate = true;
  L.preview.line.computeLineDistances();
  const ex = from.x + d.x * (len + 3), ez = from.z + d.z * (len + 3);
  L.preview.ring.position.set(ex, bowlHeight(ex, ez) + 0.1, ez);
}
function launchCleanup() {
  const L = game.lp;
  if (L?.preview) {
    for (const o of [L.preview.line, L.preview.ring]) {
      scene.remove(o);
      o.geometry.dispose();
      o.material.dispose();
    }
    L.preview = null;
  }
  $('charge').classList.add('hidden');
  $('charge').classList.remove('lp');
}
function lpResult(text, cls) {
  const r = $('lpResult');
  if (!r) return;
  r.className = 'lp-result ' + cls;
  r.textContent = text;
  r.style.animation = 'none';
  void r.offsetWidth;
  r.style.animation = '';
}
// SPACE during the launch sequence: judged against the nearest beep that hasn't been judged yet
function launchKey(down) {
  const L = game.lp;
  if (!L || !down || game.state !== 'charge' || L.phase !== 'beats') return;
  const now = performance.now() / 1000;
  let best = -1, bd = 9;
  L.beatTimes.forEach((t, i) => {
    if (L.judged[i] === undefined && Math.abs(now - t) < bd) (bd = Math.abs(now - t)), (best = i);
  });
  if (best < 0 || bd > 0.3) return; // nowhere near a beep: ignore (no punishment for early nerves)
  const q = bd <= 0.1 ? 2 : bd <= 0.2 ? 1 : 0;
  lpJudge(best, q);
}
function lpJudge(i, q) {
  const L = game.lp;
  L.judged[i] = q;
  L.score += [0, 0.6, 1][q];
  const tooth = $('lpTeeth')?.children[i];
  if (tooth) tooth.className = 'notch q' + q;
  if (q) {
    audio.play('ratchet', { detune: q === 2 ? 120 : 0 });
    const lau = lpPlayerLauncher();
    if (lau) lau.notch(); // one capacitor cell charges
    lpResult(q === 2 ? 'PERFECT' : 'GOOD', 'q' + q);
  } else {
    audio.play('slip');
    lpResult('MISS', 'q0');
  }
}
// per frame while state === 'charge'
function launchFrame(dt) {
  const L = game.lp;
  if (!L) return;
  const now = performance.now() / 1000;
  L.t += dt;
  const lau = lpPlayerLauncher();
  if (lau && !L.fired.has(game.player) && L.phase === 'beats') {
    let turn = 0;
    if (keys.has('KeyA') || keys.has('ArrowLeft')) turn += 1;
    if (keys.has('KeyD') || keys.has('ArrowRight')) turn -= 1;
    if (turn) L.aim += turn * dt * 0.9;
    L.aim = Math.max(-0.65, Math.min(0.65, L.aim));
    if (lau.aimOffset !== L.aim) {
      lau.setAim(L.aim);
      launchPreview();
    }
    shoulder.yaw = lau.yaw; // so the shoulder cam is already facing the right way when the shot ends
  }
  // tops hang under their muzzles until fired; the ratchet drums turn during the beeps
  for (const t of game.tops) {
    const la = game.launchers.get(t);
    if (!la) continue;
    // bots load their ripcord on the beat; yours loads on your taps (lpJudge)
    if (t !== game.player && L.phase === 'beats') la.setLoaded(L.beatTimes.filter((bt) => now >= bt).length);
    // host: a guest's launcher follows their aim
    const pid = game.remote.get(t);
    const rAim = pid != null ? game.remoteIn.get(pid)?.aim : null;
    if (rAim != null && !L.fired.has(t) && la.aimOffset !== rAim) la.setAim(Math.max(-0.65, Math.min(0.65, rAim)));
    la.update(dt);
    if (L.fired.has(t) || net.role === 'guest') continue; // (a guest's tops are placed by the host)
    const m = la.muzzle();
    t.body.setTranslation({ x: m.x, y: m.y, z: m.z }, true);
    t.body.setAngvel({ x: 0, y: -t.spinDir * 3, z: 0 }, true);
    t.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
  }
  if (L.phase !== 'beats') return;
  if (DEMO) L.beatTimes.forEach((t, i) => { if (L.judged[i] === undefined && now >= t) lpJudge(i, 2); });
  // the beeps (the third one is the launch call)
  while (L.nextBeep < LAUNCH_BEATS && now >= L.beatTimes[L.nextBeep]) {
    audio.play(L.nextBeep === LAUNCH_BEATS - 1 ? 'go' : 'count');
    L.nextBeep++;
  }
  // the marker slides along the ripcord at a steady pace, reaching notch i exactly on beep i
  const mk = $('lpMark');
  if (mk) {
    const x = 24 + ((now - L.beatTimes[0]) / BEAT) * 28;
    mk.style.left = `${Math.max(0, Math.min(100, x))}%`;
  }
  // beeps that passed without a tap are misses
  L.beatTimes.forEach((t, i) => {
    if (L.judged[i] === undefined && now - t > 0.2) lpJudge(i, 0);
  });
  const fireAt = L.beatTimes[LAUNCH_BEATS - 1] + 0.2;
  if (net.role === 'guest') {
    // send our taps and aim; the host fires everyone, our top leaves when its launch arrives
    if (now >= fireAt) {
      L.phase = 'sent';
      net.guest.send({ t: 'launch', score: L.score, perfect: L.judged.every((q) => q === 2), aim: L.aim });
      $('charge').classList.add('hidden');
    }
    return;
  }
  // launch: right after the third beep (its tap window just closed); online, the host waits just
  // long enough for the guests' last taps to arrive
  if (now >= fireAt + hostLaunchGrace()) {
    L.phase = 'done';
    const perfect = L.judged.every((q) => q === 2);
    for (const t of game.tops) {
      const rl = game.remote.has(t) ? game.remoteLaunch.get(game.remote.get(t)) : null;
      launchFire(t, t === game.player ? (perfect ? 'perfect' : 'good') : rl?.perfect ? 'perfect' : 'good');
    }
    launchCleanup();
    game.state = 'fight';
  }
}
function launchFire(top, quality) {
  const L = game.lp;
  if (L.fired.has(top)) return;
  L.fired.add(top);
  const lau = game.launchers.get(top);
  const isMe = top === game.player;
  let power = isMe ? 0.55 + 0.45 * Math.min(1, L.score / LAUNCH_BEATS) : game.bots.find((b) => b.top === top)?.launchPower ?? 0.8;
  const rl = game.remote.has(top) ? game.remoteLaunch.get(game.remote.get(top)) : null;
  if (rl) {
    power = 0.55 + 0.45 * Math.min(1, (Number(rl.score) || 0) / LAUNCH_BEATS);
    if (typeof rl.aim === 'number') lau.setAim(Math.max(-0.65, Math.min(0.65, rl.aim)));
  } else if (game.remote.has(top)) power = 0.8; // their taps never arrived: a plain launch
  // the railgun fires the top straight down its barrel, along the floor (you can steer right away)
  const d = lau.dir();
  const speed = 28 + 12 * power + (quality === 'perfect' ? 4 : 0);
  const v = { x: d.x * speed, y: 1.2, z: d.z * speed };
  top.body.setGravityScale(1, true);
  top.launchedAt = sim.time;
  top.launchGraceUntil = top.time + 2.5; // props smashed on the way in don't click the lock
  top.launchSettle = 0;
  top.launch(v, power);
  if (quality === 'false') top.kickLean({ x: Math.random() - 0.5, y: 0, z: Math.random() - 0.5 }, 0.6); // wobbly start
  lau.fire();
  if (quality === 'perfect') gainMeter(top, 0.15); // a perfect launch starts you with some meter
  sim.events.push({ type: 'launchFire', top, quality }); // guests fire their copy of the launcher
  if (isMe) launchFireFx(lau, quality);
}
// your own launch: sound, shake, camera out of the launch shot
function launchFireFx(lau, quality) {
  const L = game.lp;
  {
    audio.launch();
    audio.dash(lau.mouth());
    fx.addShake(0.6);
    if (game.launchShot && shoulder.shot === game.launchShot) shoulder.shot.dur = shoulder.shot.t + 0.6;
    game.launchShot = null;
    if (L?.preview) L.preview.line.visible = L.preview.ring.visible = false;
    const label = { perfect: ['PERFECT LAUNCH', 'Full spin and a faster shot', '#ffd54a'], good: ['LAUNCH', '', '#eeece6'] }[quality] || ['LAUNCH', '', '#eeece6'];
    if (quality === 'perfect') banner(label[0], label[1], label[2], 0.9);
  }
}

// ---------- HUD ----------
function buildCards() {
  const wrap = $('cards');
  wrap.innerHTML = '';
  wrap.classList.toggle('ffa', game.tops.length > 2);
  const many = game.tops.length > 4;
  wrap.classList.toggle('many', many);
  // duel: you on the left, them on the right. ffa: you top-left, the rest alternate right / left
  const slots = many ? Array.from({ length: 10 }, (_, i) => [i % 2 ? 'r' : 'l', Math.floor(i / 2)]) : [['l', 0], ['r', 0], ['l', 1], ['r', 1]];
  const order = [game.player, ...game.tops.filter((t) => t !== game.player)].filter(Boolean);
  game.cardEls = new Map();
  order.forEach((t, i) => {
    const [side, rowI] = slots[i] || ['r', 2];
    const c = document.createElement('div');
    c.className = `pl ${side}`;
    c.style.top = `${rowI * (many ? 60 : 84)}px`;
    c.style.setProperty('--tc', uiColor(t.bey));
    const who = t === game.player ? 'You' : titleCase(t.name);
    c.innerHTML = `<div class="who"><b>${who}</b><small>${titleCase(t.meta.layer.name)}</small><em>${game.scores.get(t.name)}</em></div>
      <div class="spin"><i></i></div>
      <div class="lock">${'<b><i></i></b>'.repeat(t.notches)}<span class="lockl">burst lock</span></div>
      <div class="meter"><span class="mbar"><i></i><u></u></span><span class="ml">${t === game.player && moveDef(t, 'special') ? '<kbd>C</kbd> special <kbd>V</kbd> ultimate' : 'meter'}</span></div>`;
    wrap.appendChild(c);
    game.cardEls.set(t, { c, bar: c.querySelector('.spin i'), pips: [...c.querySelectorAll('.lock b')], meter: c.querySelector('.mbar'), mfill: c.querySelector('.mbar i') });
  });
  const sc = $('score');
  if (game.mode === 'duel') {
    const opp = game.tops.find((t) => t !== game.player);
    sc.innerHTML = `<div class="sc"><span>${game.scores.get(myKey())} – ${opp ? game.scores.get(opp.name) : 0}</span></div><div class="rd">Round ${game.round || 1}, first to ${game.target}</div>`;
  } else sc.innerHTML = `<div class="sc"><span>Round ${game.round || 1}</span></div><div class="rd">First to ${game.target} points</div>`;
}

// your name in the score table ('YOU' offline, your lobby name online)
const myKey = () => game.roster.find((r) => r.me)?.name ?? 'YOU';

function updateCards() {
  if (!game.cardEls) return;
  for (const [t, el] of game.cardEls) {
    el.bar.style.width = `${Math.max(0, t.spinFrac()) * 100}%`;
    el.c.classList.toggle('dead', t.state !== 'spinning' && t.state !== 'idle');
    const mt = t.meter || 0;
    el.mfill.style.width = `${mt * 100}%`;
    el.meter.classList.toggle('half', mt >= SPECIAL_COST && mt < ULT_COST);
    el.meter.classList.toggle('full', mt >= ULT_COST);
    el.pips.forEach((p, k) => {
      const f = Math.max(0, Math.min(1, t.lock - k));
      p.firstChild.style.transform = `scaleX(${f})`;
      p.classList.toggle('full', f >= 1);
    });
  }
}

let bannerTimer = 0;
function banner(title, sub, color = '#eeece6', dur = 2.2) {
  const b = $('banner');
  if (!shoulder.inShot) b.classList.remove('cine');
  b.classList.add('hidden');
  void b.offsetWidth; // restart animation
  b.style.setProperty('--bc', color);
  $('bannerTitle').textContent = title;
  $('bannerSub').textContent = sub;
  b.classList.remove('hidden');
  bannerTimer = dur;
}

// the finish call: a colour band slams across the screen with a plain line saying what happened
let callTimer = 0;
function finishCall(title, sub, color, dur = 3.2) {
  const c = $('call');
  c.classList.toggle('cine', shoulder.inShot);
  c.classList.add('hidden');
  void c.offsetWidth; // restart the animation
  c.style.setProperty('--cc', color);
  $('callTitle').textContent = title;
  $('callSub').innerHTML = `<span>${sub}</span>`;
  c.classList.remove('hidden');
  callTimer = dur;
  $('banner').classList.add('hidden');
}

function screenFlash(op = 0.8) {
  const f = $('flash');
  f.style.transition = 'none';
  f.style.opacity = op;
  requestAnimationFrame(() => {
    f.style.transition = 'opacity 0.45s ease-out';
    f.style.opacity = 0;
  });
}

// ---------- sim events -> juice + scoring ----------
const hex = (n) => '#' + n.toString(16).padStart(6, '0');

function handleEvents() {
  const col = (t) => t.meta.layer.color;
  for (const e of sim.events) {
    if (recorder.recording && CLIP_EVENTS.has(e.type) && !(e.type === 'rail' && !e.start)) recorder.mark(e.type, { s: e.strength ? Math.round(e.strength) : undefined, style: e.style, k: e.k });
    if (e.type === 'clash') {
      // collision visuals: entirely the new ClashFX (contact core, shard crown, light dust,
      // energy shells, focus lines) -- see src/clash.js
      const s = e.strength;
      const k = Math.min(1, s / 40);
      clashFx.impact(e.a, e.b, e.pos, k);
      // feel: hit-stop + shake + sound (not visual effects)
      fx.addShake(Math.min(0.9, k * 1.1));
      game.freeze = Math.max(game.freeze, Math.min(0.09, s * 0.003));
      audio.clash(e.pos, s);
      // ("CRITICAL" now means an underside hit, see the 'critical' event; a merely hard hit just shakes)
      // hit combo for the player
      if (e.attacker === game.player) {
        game.combo.n = sim.time - game.combo.t < 1.6 ? game.combo.n + 1 : 1;
        game.combo.t = sim.time;
        if (game.combo.n >= 2) {
          $('combo').innerHTML = `<b>${game.combo.n}</b><small>hit combo</small>`;
          $('combo').classList.remove('hidden');
          audio.combo(game.combo.n);
        }
      } else if (e.a === game.player || e.b === game.player) game.combo.n = 0;
      game.lastHit.set(e.a, { by: e.b, t: sim.time });
      game.lastHit.set(e.b, { by: e.a, t: sim.time });
    } else if (e.type === 'rail') {
      // grinding the strip: sparks peel off behind, a scrape now and then, the strip lights up
      fx.streaks(e.pos, { x: -e.dir.x, y: 0.15, z: -e.dir.z }, 4, 0xffb36b, { speed: 9 + e.speed * 0.2, spread: 0.5, life: 0.22, up: 0.3, gravity: 22, drag: 3 });
      if (e.start || Math.random() < 0.25) audio.scrape(e.pos);
      world.pulseStrip();
    } else if (e.type === 'moveStart') {
      // special / ultimate called: the name pops over the top, in its colour (no pause)
      const me = e.top === game.player;
      const p = e.top.body.translation();
      popup(e.name.toUpperCase(), { x: p.x, y: p.y + 1.2, z: p.z }, uiColor(e.top.bey), true);
      if (e.id === 'galeVeil') {
        // the wind gathers around it
        fx.swoosh(e.top, 0.6, 1);
        fx.puff({ x: p.x, y: p.y, z: p.z }, 4, 0xe6f2ff, 1.4);
        audio.dash(p);
      } else if (e.id === 'stillAir') {
        // the wind dies: the colour drains out of the arena, everyone else crawls
        document.body.classList.add('still');
        fx.ring({ x: p.x, y: p.y, z: p.z }, 0xe6f2ff, 30, 0.8, 0.02);
        audio.critical();
        if (e.top !== game.player) popup('SLOWED', game.player?.body ? game.player.body.translation() : p, '#9fc4ff', true);
      } else if (e.id === 'ironCounter') {
        // parry stance: a steel flash around the rim
        fx.aura(e.top, 0xdfe8ff, 0.45, 2.4);
        fx.ring({ x: p.x, y: p.y, z: p.z }, 0xdfe8ff, 2.6, 0.3, 0.12);
        audio.clash(p, 18);
      } else if (e.id === 'titanQuake') {
        audio.dash(p);
        fx.puff({ x: p.x, y: p.y, z: p.z }, 3);
      } else if (e.id === 'swordDance') {
        // a quick flourish before the first slash
        audio.dash(p);
        fx.streaks({ x: p.x, y: p.y + 0.3, z: p.z }, null, 18, 0xf0c040, { speed: 12, life: 0.3, up: 0.2, drag: 3 });
      } else if (e.id === 'awakenedBlade') {
        // the sword wakes: a burst of pale light and a ring, then it glows for the whole 6 s
        audio.critical();
        fx.flash({ x: p.x, y: p.y + 0.5, z: p.z }, 0xbff6ff, 90, 0.3);
        fx.ring({ x: p.x, y: p.y, z: p.z }, 0xbff6ff, 6, 0.45, 0.06);
        fx.aura(e.top, 0xbff6ff, 0.6, 3.6);
      } else if (e.id === 'ripperCharge') {
        // wind-up: brakes hard, tip screeching sparks
        audio.scrape(p);
        fx.streaks({ x: p.x, y: p.y + 0.05, z: p.z }, null, 26, 0xffc070, { speed: 10, life: 0.3, up: 0.3, gravity: 22, drag: 3 });
      } else {
        // guillotine: launches straight up
        audio.dash(p);
        fx.ring({ x: p.x, y: p.y, z: p.z }, col(e.top), 4, 0.35, 0.08);
        fx.puff({ x: p.x, y: p.y, z: p.z }, 4);
      }
      if (me) fx.addShake(0.25);
    } else if (e.type === 'moveRelease') {
      // the charge rockets off
      audio.dash(e.pos);
      fx.swoosh(e.top, 0.55, 1);
      fx.aura(e.top, col(e.top), 1.2, 2.8); // glows like a comet for the whole dash
      fx.streaks(e.pos, { x: -e.dir.x, z: -e.dir.z }, 30, 0xffb36b, { speed: 18, spread: 0.35, life: 0.35, up: 0.3, gravity: 22, drag: 3 });
      if (e.top === game.player) speedLines(e.pos, 0.4, '255,255,255', true);
    } else if (e.type === 'moveHit') {
      // a special / ultimate connects: hit-stop, heavy impact, the colour of the attacker
      const c = col(e.top);
      game.freeze = Math.max(game.freeze, e.id === 'crimsonGuillotine' ? 0.09 : 0.07);
      audio.clash(e.pos, e.id === 'crimsonGuillotine' ? 110 : 85);
      fx.star(e.pos, 0xffffff, 2.2, 0.2);
      fx.flash(e.pos, c, 120, 0.3);
      fx.streaks(e.pos, null, 70, c, { speed: 22, life: 0.45, up: 0.5, drag: 3 });
      fx.addShake(e.top === game.player || e.target === game.player ? 0.9 : 0.4);
      if (e.id === 'ripperCharge') popup('COMET HIT', e.pos, '#ffd54a', true);
    } else if (e.type === 'bladeStrike') {
      // the sword point connects: short hit-stop, a bright cut, gold popup
      game.freeze = Math.max(game.freeze, 0.05);
      audio.clash(e.pos, 70);
      fx.star(e.pos, 0xffffff, 1.6, 0.16);
      fx.streaks(e.pos, null, 40, col(e.top), { speed: 20, life: 0.35, up: 0.4, drag: 3 });
      fx.addShake(e.top === game.player || e.target === game.player ? 0.6 : 0.25);
      popup('BLADE STRIKE', e.pos, '#f0c040', true);
    } else if (e.type === 'danceSlash') {
      // each pass of the dance: a gold cut across the line it came in on
      fx.streaks(e.pos, { x: e.dir.x, z: e.dir.z }, 16, 0xf0c040, { speed: 18, spread: 0.6, life: 0.25, up: 0.15, drag: 4 });
      audio.dash(e.pos);
    } else if (e.type === 'bladeGlow') {
      // the awakened sword sheds a few pale sparks as it turns
      if (e.top.body) {
        const q = e.top.body.translation();
        fx.streaks({ x: q.x, y: q.y + 0.3, z: q.z }, null, 3, 0xbff6ff, { speed: 6, life: 0.3, up: 0.4, gravity: 2, drag: 3 });
      }
    } else if (e.type === 'bladeSleep') {
      if (e.top.body) {
        const q = e.top.body.translation();
        fx.puff({ x: q.x, y: q.y + 0.2, z: q.z }, 2, 0xbff6ff, 1);
      }
    } else if (e.type === 'veilWind') {
      // the veil keeps whirling for its whole 5 s
      if (e.top.body) fx.swoosh(e.top, 0.45, 0.9);
    } else if (e.type === 'veilEvade') {
      // the wind slips it off the attack's line
      audio.dash(e.pos);
      fx.puff(e.pos, 3, 0xe6f2ff, 1.2);
      fx.streaks({ x: e.pos.x, y: e.pos.y + 0.4, z: e.pos.z }, { x: -e.dir.x, z: -e.dir.z }, 10, 0xe6f2ff, { speed: 10, spread: 0.5, life: 0.3, up: 0.2, gravity: 4, drag: 3 });
      popup('EVADE', e.pos, '#dfeeff');
    } else if (e.type === 'stillEnd') {
      document.body.classList.remove('still');
      if (e.pos && e.why === 'done') {
        // the air rushes back: a gust from Lunar Sage
        fx.ring(e.pos, 0xe6f2ff, 26, 0.5, 0.04);
        fx.ring(e.pos, 0xffffff, 16, 0.35, 0.03);
        fx.puff(e.pos, 8, 0xe6f2ff, 2);
        if (e.top.body) fx.swoosh(e.top, 0.6, 1);
        audio.dash(e.pos);
        audio.clash(e.pos, 50);
        fx.addShake(0.5);
      }
    } else if (e.type === 'counter') {
      // parried: hit-stop, a ring of steel, the attacker thrown back
      game.freeze = Math.max(game.freeze, 0.08);
      popup('COUNTER', e.pos, '#ffd54a', true);
      fx.star(e.pos, 0xffffff, 2.2, 0.18);
      fx.flash(e.pos, 0xdfe8ff, 110, 0.25);
      fx.ring(e.pos, 0xdfe8ff, 5, 0.3, 0.06);
      fx.streaks(e.pos, null, 50, 0xdfe8ff, { speed: 20, life: 0.4, up: 0.4, drag: 3 });
      audio.clash(e.pos, 95);
      audio.critical();
      fx.addShake(e.top === game.player || e.target === game.player ? 0.8 : 0.35);
    } else if (e.type === 'counterWhiff') {
      popup('OPEN', e.pos, '#9aa3b5');
    } else if (e.type === 'quake') {
      // Titan Quake: the floor cracks and a ring of force rolls out across the bowl
      const c = col(e.top);
      fx.ring(e.pos, c, e.maxR, e.dur, 0.03);
      fx.ring(e.pos, 0xffffff, e.maxR * 0.85, e.dur * 0.9, 0.02);
      fx.breakFloor(e.pos, 34, 1);
      fx.puff(e.pos, 10, 0xcfd8e6, 2);
      audio.clash(e.pos, 115);
      const me = game.player?.body?.translation();
      const dMe = me ? Math.hypot(me.x - e.pos.x, me.z - e.pos.z) : 99;
      fx.addShake(dMe < e.maxR ? 1.1 : 0.4);
      game.freeze = Math.max(game.freeze, 0.05);
    } else if (e.type === 'quakePop') {
      // caught by the ring: thrown up off its feet
      fx.puff(e.pos, 3);
      fx.streaks({ x: e.pos.x, y: e.pos.y + 0.1, z: e.pos.z }, { x: 0, y: 1, z: 0 }, 14, 0xcfd8e6, { speed: 8, life: 0.35, up: 1, gravity: 20, drag: 3 });
      if (e.top === game.player) popup('STUNNED', e.pos, '#ffb36b');
    } else if (e.type === 'moveMiss') {
      // a comet that didn't reach anyone: just a movement skill, no fuss
    } else if (e.type === 'moveTrail') {
      // the comet's tail: sparks peeling off behind it in its colour
      fx.streaks({ x: e.pos.x, y: e.pos.y + 0.3, z: e.pos.z }, { x: -e.dir.x, z: -e.dir.z }, 6, col(e.top), { speed: 14, spread: 0.3, life: 0.35, up: 0.2, gravity: 8, drag: 3 });
      fx.streaks({ x: e.pos.x, y: e.pos.y + 0.1, z: e.pos.z }, { x: -e.dir.x, z: -e.dir.z }, 4, 0xfff0c0, { speed: 18, spread: 0.2, life: 0.25, up: 0.1, gravity: 10, drag: 3 });
    } else if (e.type === 'ultHang') {
      // hanging over the target: the name again, a ring of light marks where it will land
      const tg = e.top.move?.target;
      fx.aura(e.top, col(e.top), 0.55, 3.2);
      if (tg?.body) {
        const q = tg.body.translation();
        fx.ring({ x: q.x, y: q.y, z: q.z }, col(e.top), 3.2, 0.5, 0.12);
      }
      audio.critical();
    } else if (e.type === 'ultSlam') {
      // the guillotine lands: shockwave across the floor, chunks of floor, everything nearby shoved away
      const c = col(e.top);
      fx.ring(e.pos, c, 11, 0.55, 0.06);
      fx.ring(e.pos, 0xffffff, 7, 0.4, 0.05);
      fx.breakFloor(e.pos, 26, 0.8);
      fx.puff(e.pos, 8, 0xcfd8e6, 1.8);
      fx.streaks(e.pos, null, 60, 0xffc070, { speed: 18, life: 0.45, up: 0.6, drag: 3 });
      audio.clash(e.pos, e.hit ? 120 : 70);
      fx.addShake(1.1);
      game.freeze = Math.max(game.freeze, 0.06);
      if (!e.hit) popup('DODGED', e.pos, '#9aa3b5');
    } else if (e.type === 'critical') {
      // a hit got underneath the layer, between tip and layer: the lock takes x3 twist
      popup('CRITICAL', e.pos, '#ffd54a', true);
      audio.critical();
      fx.addShake(0.6);
      game.freeze = Math.max(game.freeze, 0.07);
      fx.streaks(e.pos, { x: 0, y: 1, z: 0 }, 40, 0xffd54a, { speed: 14, spread: 0.9, life: 0.35, up: 1.2, gravity: 20, drag: 3 });
    } else if (e.type === 'lockStart') {
      clashFx.impact(e.a, e.b, e.pos, 0.85);
      audio.clash(e.pos, 45);
      fx.addShake(0.8);
      game.freeze = Math.max(game.freeze, 0.1);
      speedLines(e.pos, 0.5, '255,255,255', true);
      if (e.a === game.player || e.b === game.player) {
        popup('CLASH LOCK', e.pos, '#ffd54a', true);
        lockShot(sim.clashLock || { a: e.a, b: e.b, mid: e.pos, dir: e.dir });
      }
    } else if (e.type === 'lockEnd') {
      if (game.lockShot && shoulder.shot === game.lockShot) shoulder.shot.dur = shoulder.shot.t + 0.45; // blend back out
      game.lockShot = null;
      $('lockui').classList.add('hidden');
      clashFx.impact(e.a, e.b, e.pos, 1);
      audio.clash(e.pos, 70);
      fx.addShake(1.3);
      game.freeze = Math.max(game.freeze, 0.14);
      speedLines(e.pos, 0.7);
      const mine = e.a === game.player || e.b === game.player;
      if (mine && e.winner === game.player) {
        popup('CLASH WON', e.pos, '#ffd54a', true);
        audio.critical();
      } else if (mine && e.loser === game.player) popup('CLASH LOST', e.pos, '#ff3b3b', true);
      else if (mine) popup('DEAD HEAT', e.pos, '#eeece6', true);
      if (e.winner) game.lastHit.set(e.loser, { by: e.winner, t: sim.time });
    } else if (e.type === 'lockLap') {
      // one exchange of the clash lock lands on both tops
      const k = Math.min(1, Math.abs(e.delta) * 1.6 + 0.2);
      if (e.a && e.b) clashFx.impact(e.a, e.b, e.pos, k * 0.6);
      audio.clash(e.pos, 15 + Math.abs(e.delta) * 70);
      fx.addShake(0.2 + k * 0.6);
      if (Math.abs(e.delta) > 0.25) speedLines(e.pos, 0.3, '255,255,255', true);
      const G = game.lk;
      if (G && G.waitLap === e.lap && (e.a === game.player || e.b === game.player)) {
        const mine = e.a === game.player ? e.qa : e.qb, theirs = e.a === game.player ? e.qb : e.qa;
        const d = LOCK_SCORE[mine] - LOCK_SCORE[theirs];
        $('lkResult').innerHTML = `<span class="q${mine}">${LOCK_NAMES[mine]}</span><small>Them: ${LOCK_NAMES[theirs].toLowerCase()}</small>`;
        $('lkDial').classList.add(d > 0 ? 'win' : d < 0 ? 'lose' : 'even');
        G.waitLap = null;
        G.pause = 0.6;
      }
    } else if (e.type === 'launchFire') {
      // guest: a top leaves its launcher (the host fired it)
      if (net.role === 'guest') {
        e.top.launchedAt = e.st;
        const lau = game.launchers?.get(e.top), L = game.lp;
        if (lau && L && !L.fired.has(e.top)) {
          L.fired.add(e.top);
          lau.fire();
          if (e.top === game.player) {
            launchFireFx(lau, e.quality);
            launchCleanup();
            game.state = 'fight';
          }
        }
      }
    } else if (e.type === 'finishCall') {
      presentFinish(e);
    } else if (e.type === 'grind') {
      clashFx.sustain(e.a, e.b, e.pos, 0.3 + Math.min(0.45, e.impulse * 1.5));
      audio.grind(e.pos, e.impulse * 4);
    } else if (e.type === 'scrape') {
      clashFx.scrape(e.top, e.pos);
      audio.scrape(e.pos);
    } else if (e.type === 'wall') {
      const k = Math.min(1, e.impulse / 15);
      clashFx.wall(e.top, e.pos, k);
      fx.addShake(Math.min(0.5, k * 0.6));
      audio.wall(e.pos, e.impulse);
    } else if (e.type === 'land') {
      fx.ring({ x: e.pos.x, y: e.pos.y + 0.05, z: e.pos.z }, 0xcff6ff, 3 + e.k * 6, 0.4, 0.05);
      fx.addShake(0.2 + e.k * 0.5);
      audio.land(e.pos, e.k);
    } else if (e.type === 'wallbreak') {
      // smashed through: bricks become debris (physics), we draw them + dust + crash
      world.hideBricks(e.broken);
      const k = Math.min(1, e.speed / 60);
      fx.puff(e.pos, Math.round(6 + k * 10), 0x9fb4cf, 1.6 + k * 2);
      clashFx.wall(e.top, e.pos, 1);
      fx.addShake(0.6 + k * 0.8);
      game.freeze = Math.max(game.freeze, 0.06);
      audio.wallBreak(e.pos, k);
      if (e.top === game.player) popup('BREAKTHROUGH', e.pos, '#eeece6', true);
      speedLines(e.pos, 0.35, '255,255,255', true);
    } else if (e.type === 'dash') {
      fx.swoosh(e.top, 0.45, 1);
      if (e.top.body) audio.dash(e.top.body.translation());
    } else if (e.type === 'burst') {
      const p = e.pos;
      const c = e.top.meta.layer.color;
      // impact: the break itself (orange-white spark fan + star) -- secondary of a double skips the
      // big screen effects so they don't stack
      fx.streaks(p, e.dir, 220, 0xffa040, { speed: 22, spread: 1.2, life: 0.7, len: 0.05, up: 0.5, drag: 4 });
      fx.streaks(p, null, 180, c, { speed: 26, life: 0.7, len: 0.05, up: 0.5, drag: 3 });
      fx.streaks(p, null, 120, 0xffffff, { speed: 18, life: 0.55, len: 0.05, up: 0.6, drag: 4 });
      fx.star(p, 0xffffff, 1.8, 0.22);
      fx.ring(p, c, 16, 0.6, 0.05);
      fx.flash(p, c, 160, 0.5);
      audio.burst(p);
      if (e.style === 'wall') audio.wall(p, 18);
      if (e.style === 'pierce' && e.by?.body) audio.dash(e.by.body.translation());
      // the arena breaks under it, and it's carved for good
      gouge(p, 24, 3);
      // light leaks out of the top as the layer pops off the disc
      const core = e.top.pieceBodies.get('core');
      if (core) fx.aura({ body: core }, 0xffffff, 0.45, 3.2);
      fx.glitter(p, 80, 0xffffff, 2.5);
      fx.embers(p, 60, 0xff9a3c, 4);
      fx.puff({ x: p.x, y: 0, z: p.z }, 8, 0xcfd8e6, 2.2);
      if (!e.secondary) {
        fx.ring(p, 0xffffff, 9, 0.35, 0.04);
        fx.lightSpikes(p, 18, 8);
        fx.blastDome(p, 0xcff6ff, 10, 0.6);
        speedLines(p, 0.8);
        fx.addShake(1.4);
        impactFrame(110); // negative impact frame, then...
        setTimeout(() => screenFlash(0.9), 110); // ...white-out
        tint('#7fe9ff', 0.3);
        const att = e.style === 'double' ? e.partner : e.by;
        if (att && att.body) fx.aura(att, col(att), 2.8, 2.6); // attacker glows like a comet through the shot
        // rush flurry: a rapid volley of hits before the break lands (fast attacks only)
        const rush = att && att.body && (e.style === 'pierce' || e.style === 'blowout' || e.style === 'critical');
        game.freeze = rush ? 0.34 : 0.22;
        if (rush) {
          for (let i = 0; i < 4; i++) {
            setTimeout(() => {
              const j = new THREE.Vector3(p.x + (Math.random() - 0.5) * 0.8, p.y + Math.random() * 0.3, p.z + (Math.random() - 0.5) * 0.8);
              fx.streaks(j, null, 30, col(att), { speed: 12, life: 0.25, drag: 6 });
              fx.star(j, 0xffffff, 1.2, 0.08);
              audio.clash(j, 22 + i * 6);
            }, i * 70);
          }
        }
        game.slowmo = 2.6; // then deep slow motion for the burst cam
        playBurstCam(e);
        $('banner').classList.add('cine'); // keep the title out of the shot
        $('call').classList.add('cine');
      }
      // the blast shoves everything nearby (except a piercing attacker, which keeps its line)
      if (net.role !== 'guest') for (const t of game.tops) {
        if (t === e.top || t === e.partner || t.state !== 'spinning' || (e.style === 'pierce' && t === e.by)) continue;
        const q = t.body.translation();
        const d = Math.hypot(q.x - p.x, q.z - p.z);
        if (d < 6) t.body.applyImpulse({ x: ((q.x - p.x) / d) * (6 - d) * 1.2, y: 1, z: ((q.z - p.z) / d) * (6 - d) * 1.2 }, true);
      }
      if (net.role !== 'guest') finish(e.top, 'burst', e);
    } else if (e.type === 'spinout') {
      if (net.role !== 'guest') finish(e.top, e.type);
    }
  }
  if (net.role === 'host') netCapture(sim.events);
  sim.events.length = 0;
}

const BURST_TITLES = { pierce: 'PIERCING BURST', double: 'DOUBLE BURST', counter: 'COUNTER BURST', wall: 'WALL BURST', blowout: 'BLOWOUT BURST', critical: 'CRITICAL BURST' };
// "you" for the player, a readable name for everyone else
const who = (t) => (t === game.player ? 'you' : titleCase(t.name));
const Who = (t) => (t === game.player ? 'You' : titleCase(t.name));

// a round finisher: scored where the sim runs (offline / host), then announced to everyone
function finish(top, how, e = {}) {
  if (game.state !== 'fight') return;
  if (e.style === 'double' && e.secondary) return; // one call for both tops of a double burst
  const pts = POINTS[how];
  let scorer = null;
  if (e.style !== 'double') {
    if (game.mode === 'duel') scorer = game.tops.find((t) => t !== top);
    else {
      const lh = game.lastHit.get(top);
      if (e.by && e.by !== top) scorer = e.by;
      else if (lh && sim.time - lh.t < 4) scorer = lh.by;
    }
    if (scorer) game.scores.set(scorer.name, game.scores.get(scorer.name) + pts);
  }
  const alive = game.tops.filter((t) => t.state === 'spinning');
  const roundOver = game.mode === 'duel' || alive.length <= 1;
  if (game.mode === 'ffa' && roundOver && alive[0]) game.scores.set(alive[0].name, game.scores.get(alive[0].name) + 1); // survivor bonus
  const endTimer = how === 'burst' ? 4.0 : 3.2; // let the burst cam play out
  if (roundOver) {
    game.state = 'roundEnd';
    game.endTimer = endTimer;
  }
  sim.events.push({ type: 'finishCall', top, how, style: e.style || null, scorer, pts: scorer ? pts : 0, roundOver, endTimer, scores: [...game.scores] });
}
function presentFinish(e) {
  const { top, how, scorer, pts } = e;
  if (!top) return;
  const title = how === 'burst' ? BURST_TITLES[e.style] || 'BURST FINISH' : 'SPIN FINISH';
  game.scores = new Map(e.scores);
  if (e.style === 'double') {
    // both burst on the same clash: nobody scores this one
    finishCall(title, 'Both tops burst on the same hit. No points.', '#9aa7b8');
    game.history.push({ round: game.round, how: 'draw', text: 'Double burst', pts: 0 });
  } else {
    const gets = scorer ? ` +${pts} to ${who(scorer)}.` : ' No points.';
    let sub;
    if (how === 'burst') {
      if (e.style === 'counter') sub = `${Who(top)} burst ${top === game.player ? 'yourself' : 'itself'} on the hit.${gets}`;
      else if (scorer) sub = `${Who(scorer)} burst ${who(top)}.${gets}`;
      else sub = `${Who(top)} burst.${gets}`;
    } else sub = `${Who(top)} ran out of spin.${gets}`;
    const color = top === game.player ? '#5b6577' : how === 'burst' ? '#ff3b3b' : '#e89a10';
    finishCall(title, sub, color);
    // raw names: each screen says "You" for itself when it shows the table
    game.history.push({ round: game.round, how, text: title.charAt(0) + title.slice(1).toLowerCase(), scorer: scorer ? scorer.name : null, loser: top.name, pts: scorer ? pts : 0 });
  }
  buildCards();
  if (e.roundOver) {
    game.state = 'roundEnd';
    game.endTimer = e.endTimer;
  }
}

// ---------- BURST CAM ----------
// Auto-framed: every frame the camera fits a bounding sphere around its subject (the bursting
// top's actual pieces, plus the attacker in later beats) so the burst is always in shot.
// Three beats after the anime: 1) the break: tight, low, dutch-tilted, the top fills the frame;
// 2) flight: camera low behind the attacker looking up as the pieces are launched sky-high;
// 3) settle: rise and widen. Each style picks its own angles.
function playBurstCam(e) {
  const V = (x, y, z) => new THREE.Vector3(x, y, z);
  const victim = e.top;
  const att = e.style === 'double' ? e.partner : e.by && e.by !== victim ? e.by : null;
  const dir = e.dir ? V(e.dir.x, 0, e.dir.z).normalize() : V(1, 0, 0); // where the pieces are thrown
  const side = V(-dir.z, 0, dir.x);
  const roll = Math.random() < 0.5 ? 0.3 : -0.3;
  const P = V(e.pos.x, e.pos.y, e.pos.z);
  const ptsOf = (top) => {
    if (!top) return [];
    if (top.body) return [top.body.worldCom()];
    return [...top.pieceBodies.values()].map((b) => b.worldCom());
  };
  // the burst top's two main pieces (core + disc) are the hero; small sectors can fly far off
  const heroPts = (top) => {
    const out = [];
    for (const id of ['core', 'disc', 'driver']) {
      const b = top.pieceBodies.get(id);
      if (b) out.push(b.worldCom());
    }
    return out.length ? out : ptsOf(top);
  };
  const ease = (x) => x * x * (3 - 2 * x);
  const seg = (t, a, b) => ease(Math.min(1, Math.max(0, (t - a) / (b - a))));
  const rot = (v, ang) => V(v.x * Math.cos(ang) - v.z * Math.sin(ang), 0, v.x * Math.sin(ang) + v.z * Math.cos(ang));

  // style angles: view direction = from the subject toward the camera
  let view1, view2, elev1 = 0.22, elev2 = 0.02, flightWithAttacker = true;
  if (e.style === 'pierce') {
    const line = e.attackerVel ? V(e.attackerVel.x, 0, e.attackerVel.z).normalize() : dir;
    view1 = V(-line.z, 0, line.x); // side-on to the attacker's line
    view2 = rot(line, Math.PI * 0.85).normalize(); // low, behind-ish the attacker as it punches through
  } else if (e.style === 'counter') {
    view1 = dir.clone().negate(); // in front of the top that broke itself
    view2 = rot(dir.clone().negate(), 0.6);
  } else if (e.style === 'wall') {
    view1 = dir.clone(); // from inside the arena, pieces rebound toward camera
    view2 = rot(dir, 0.5);
    flightWithAttacker = false;
  } else if (e.style === 'double') {
    view1 = side.clone();
    view2 = side.clone();
    elev1 = 0.3;
  } else {
    view1 = rot(side, -0.5); // blowout: beside the break, a little in front of the attacker
    view2 = dir.clone().negate(); // then low behind the attacker, looking up at the launched pieces
  }

  const ctr = P.clone();
  let rad = 0.9;
  const fovFor = (t) => 38 + seg(t, 0.5, 1.3) * 18 + seg(t, 2.0, 2.7) * 6;
  shoulder.playShot((t, dt) => {
    // subject: beat 1 = the bursting top alone; beat 2+ = its pieces (+ attacker / partner)
    let pts = t < 0.55 ? heroPts(victim) : ptsOf(victim);
    if (e.style === 'double') pts = pts.concat(t < 0.55 ? heroPts(e.partner) : ptsOf(e.partner));
    else if (t >= 0.55 && att && flightWithAttacker) pts = pts.concat(ptsOf(att));
    // keep the subject tight: drop pieces that have flown far from the hero centre
    const hero = heroPts(victim)[0] || P;
    pts = pts.filter((q) => Math.hypot(q.x - hero.x, q.z - hero.z) < 22);
    const c = V(0, 0, 0);
    for (const q of pts) c.add(V(q.x, q.y, q.z));
    if (pts.length) c.divideScalar(pts.length);
    let r = 0.9;
    for (const q of pts) r = Math.max(r, Math.hypot(q.x - c.x, q.y - c.y, q.z - c.z) + 0.8);
    const k = 1 - Math.exp(-dt * 7);
    ctr.lerp(c, k);
    rad += (r - rad) * k;

    const b2 = seg(t, 0.45, 1.1);
    const b3 = seg(t, 2.0, 2.7);
    let view = view1.clone().lerp(view2, b2);
    if (e.style === 'double') view = rot(side, t * 0.9); // orbit both
    view.normalize();
    const elev = elev1 + (elev2 - elev1) * b2 + b3 * 0.45;
    const fov = fovFor(t);
    const fill = t < 0.55 ? 0.62 : 0.66 - b3 * 0.12;
    const dist = Math.max(1.7, rad / (Math.sin(((fov / 2) * Math.PI) / 180) * (1 / fill)));
    const d3 = V(view.x * Math.cos(elev), Math.sin(elev), view.z * Math.cos(elev));
    const pos = ctr.clone().addScaledVector(d3, dist);
    pos.y = Math.max(0.3, pos.y);
    // in the flight beat the camera sits low and looks up at the airborne pieces
    const look = ctr.clone();
    return { pos, look, fov, roll: roll * (1 - b2 * 0.75) * (1 - b3) };
  }, 2.8);
}

function checkMatchEnd() {
  for (const [name, sc] of game.scores) {
    if (sc >= game.target) {
      game.state = 'matchEnd';
      game.endTimer = 4.5;
      if (net.role === 'host') net.host.broadcast({ t: 'matchEnd', winner: name, scores: [...game.scores], history: game.history });
      showResult(name);
      return true;
    }
  }
  return false;
}
function showResult(winnerName) {
  const me = myKey();
  const won = winnerName === me;
  const opp = game.mode === 'duel' ? game.roster.find((r) => !r.me) : null;
  const scoreLine = opp ? `<b>${game.scores.get(me)} – ${game.scores.get(opp.name)}</b> against ${titleCase(opp.name)}` : `<b>${game.scores.get(me)}</b> points, ${won ? 'you' : titleCase(winnerName)} reached ${game.target}`;
  const rows = game.history.map((h) => `<li><span class="n">Round ${h.round}</span><span class="how ${h.how}">${h.text}</span><span>${h.pts ? `${h.scorer === me ? 'You' : titleCase(h.scorer)} +${h.pts}` : 'No points'}</span></li>`).join('');
  const r = $('result');
  r.style.setProperty('--rc', won ? 'var(--gold)' : 'var(--burst)');
  r.innerHTML = `<div class="box"><h2>${won ? 'Victory' : 'Defeat'}</h2>
    <div class="final">${won ? 'You won' : `${titleCase(winnerName)} won`} ${scoreLine}</div>
    <ol>${rows}</ol>
    <div class="btns">${
      net.role === 'host'
        ? '<button class="main" id="rematch">Back to lobby</button><button class="alt" id="toMenu">Close room <kbd>Esc</kbd></button>'
        : net.role === 'guest'
          ? '<span class="wait">The host takes everyone back to the lobby</span><button class="alt" id="toMenu">Leave <kbd>Esc</kbd></button>'
          : '<button class="main" id="rematch">Rematch <kbd>R</kbd></button><button class="alt" id="toMenu">Menu <kbd>Esc</kbd></button>'
    }</div></div>`;
  r.classList.remove('hidden');
  $('call').classList.add('hidden');
  if (document.pointerLockElement) document.exitPointerLock?.();
  if ($('rematch')) $('rematch').onclick = () => (net.role === 'host' ? hostToLobby() : rematch());
  $('toMenu').onclick = () => leaveMatch();
}
function rematch() {
  for (const k of game.scores.keys()) game.scores.set(k, 0);
  game.round = 0;
  game.history = [];
  startRound();
}

// ---------- camera ----------
const camFocus = new THREE.Vector3(0, 0, 0);
let camZoom = 1;
const INSPECT = new URLSearchParams(location.search).has('inspect');
const DEMO = new URLSearchParams(location.search).has('demo'); // an AI drives your top (for recording clips)
const CLIP_EVENTS = new Set(['clash', 'burst', 'lockStart', 'lockEnd', 'critical', 'rail', 'land', 'wallbreak', 'spinout']);
let inspectAngle = 0;
function updateCamera(dt) {
  if (INSPECT && game.player && game.player.body) {
    // close-up turntable on the player's top (for judging models)
    inspectAngle += dt * 0.5;
    const p = game.player.body.translation();
    camera.position.set(p.x + Math.sin(inspectAngle) * 2.2, p.y + 1.5, p.z + Math.cos(inspectAngle) * 2.2);
    camera.lookAt(p.x, p.y + 0.35, p.z);
    return;
  }
  const me = game.player;
  const spectate = me && !me.body ? me.burstAt || null : null;
  lockFrame(dt);
  const riding = me?.railing != null && me.state === 'spinning';
  const anchor = shoulder.update(dt, { player: me, target: riding ? null : lockTarget(), shake: fx.shake, spectate, ride: riding });
  if (anchor) {
    camFocus.copy(anchor);
    sun.position.set(anchor.x + 12, 30, anchor.z + 10);
    sun.target.position.copy(anchor);
  }
}

function updateMarkers(dt) {
  const me = game.player;
  playerRing.visible = !!(me && me.body && me.state === 'spinning' && game.state !== 'menu');
  if (playerRing.visible) {
    const p = me.body.translation();
    const r = me.meta.radius * 2.9;
    playerRing.position.set(p.x, sim.terrain.heightAt(p.x, p.z) + 0.03, p.z);
    playerRing.scale.set(r, r, 1);
    playerRing.rotation.z += dt * 0.8;
  }
  const t = game.state === 'fight' ? lockTarget() : null;
  targetChevron.visible = !!t;
  if (t) {
    const q = t.body.translation();
    targetChevron.position.set(q.x, q.y + t.meta.height + 0.55 + Math.sin(performance.now() / 180) * 0.08, q.z);
    targetChevron.rotation.y += dt * 3;
  }
}

// ---------- main loop ----------
const timer = new THREE.Timer();
timer.connect(document); // freezes delta while the tab is hidden
// frame-time governor: drop render resolution when below ~50 fps, raise it with headroom
let ftAvg = 16.7, ftCheck = 0;
function governResolution(dt) {
  ftAvg += (dt * 1000 - ftAvg) * 0.05;
  if ((ftCheck += dt) < 1.5) return;
  ftCheck = 0;
  const maxPR = Math.min(1.5, devicePixelRatio);
  let next = pixelRatio;
  if (ftAvg > 20 && pixelRatio > 0.75) next = Math.max(0.75, pixelRatio - 0.25);
  else if (ftAvg < 11 && pixelRatio < maxPR) next = Math.min(maxPR, pixelRatio + 0.25);
  if (next !== pixelRatio) {
    pixelRatio = next;
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(innerWidth, innerHeight, false);
  }
}

// your controls this instant (camera-relative); dash homes in on the locked-on opponent when nothing
// (or only forward) is held
function localInput() {
  const a = aim();
  const dash = keys.has('Space') || keys.has('ShiftLeft');
  let dashDir = null;
  const side = keys.has('KeyA') || keys.has('KeyD') || keys.has('ArrowLeft') || keys.has('ArrowRight');
  const back = keys.has('KeyS') || keys.has('ArrowDown');
  const target = lockTarget();
  const tgt = dash && !side && !back ? target : null;
  if (tgt && game.player?.body) {
    const p = game.player.body.translation(), q = tgt.body.translation();
    dashDir = { x: q.x - p.x, z: q.z - p.z };
  }
  return { x: a.x, z: a.z, dash, dashDir, target };
}

// fixed-step simulation (offline, or the online host)
function stepGame(simDt) {
  game.acc += simDt;
  let n = 0;
  while (game.acc >= STEP && n < 12) {
    const inputs = new Map();
    if (game.state === 'fight' || game.state === 'roundEnd') {
      if (game.player) {
        inputs.set(game.player, DEMO && game.demoBot ? game.demoBot.think(STEP, game.tops) : { ...localInput(), move: game.pendingMove || null });
        game.pendingMove = null; // C / V: used (or refused if the meter is short) on this step
      }
      for (const b of game.bots) inputs.set(b.top, b.think(STEP, game.tops));
      for (const [top, pid] of game.remote) {
        const inp = remoteStepInput(pid);
        if (inp) inputs.set(top, inp);
      }
    }
    sim.step(inputs);
    if (sim.clashLock) {
      sim.updateLock(STEP);
      if (sim.clashLock?.endAt != null && sim.time >= sim.clashLock.endAt) sim.endLock();
    }
    for (const t of game.tops) if (t.state === 'burst' && t.burstTime === undefined) t.burstTime = sim.time;
    handleEvents();
    game.acc -= STEP;
    n++;
  }
  if (n === 12) game.acc = 0;
}

// round / match flow timers (offline, or the online host; guests follow the host's messages)
function roundTimers(dt) {
  if (game.state === 'roundEnd' && net.role !== 'guest') {
    game.endTimer -= dt;
    if (game.endTimer <= 0 && !checkMatchEnd()) startRound();
  }
}

function frame() {
  timer.update();
  let dt = Math.min(0.05, timer.getDelta());
  governResolution(dt);

  if (game.state === 'charge') launchFrame(dt);

  // time control: burst slow-mo + hit-stop. Online the host's sim must keep real time for everyone,
  // so the hit-stops stay as shake and sound only.
  if (game.slowmo > 0 && !net.role) {
    game.slowmo -= dt;
    game.timeScale = game.slowmo > 0.6 ? 0.14 : 0.14 + ((0.6 - game.slowmo) / 0.6) * 0.86;
  } else {
    game.timeScale = 1;
    if (net.role) game.slowmo = 0;
  }
  let simDt = dt * game.timeScale;
  if (game.freeze > 0) {
    game.freeze -= dt;
    if (!net.role) simDt = 0;
  }

  if (game.state !== 'menu') {
    if (net.role === 'guest') guestFrame(dt);
    else {
      stepGame(simDt);
      if (net.role === 'host') netHostSend(dt);
    }

    for (const v of game.views) v.update(simDt, sim.time);
    if (game.state === 'fight' && game.launchers) for (const l of game.launchers.values()) l.update(dt);
    for (const t of game.tops) {
      if (!t.body) {
        audio.whir(t.id, t.burstAt || { x: 0, y: 0, z: 0 }, 0, 1, 0);
        continue;
      }
      const v = t.body.linvel();
      const speed = Math.hypot(v.x, v.z);
      const pos = t.body.translation();
      const onFloor = pos.y - sim.terrain.heightAt(pos.x, pos.z) < 0.25;
      audio.whir(t.id, pos, t.state === 'spinning' ? t.spin() : 0, BEYS[t.bey].layer.rim.count, speed, onFloor);
      if (t === game.player) audio.rush(t.state === 'spinning' ? speed : 0);
      // wind arcs wrapping the top whenever it's really moving (overlapping, continuous)
      if (t.state === 'spinning' && speed > 22 && sim.time - (game.swooshAt.get(t) ?? -9) > 0.22) {
        game.swooshAt.set(t, sim.time);
        fx.swoosh(t, 0.5, Math.min(1, (speed - 18) / 30));
      }
      // tip sparks spraying back off the floor at speed
      if (t.state === 'spinning' && onFloor && speed > 16) fx.tipSparks(t.id, { x: pos.x, y: pos.y + 0.03, z: pos.z }, v, t.spinDir, speed, dt);
      // carve the floor: faint wear at speed, real cracks when it's going too fast
      const lastP = t._scr;
      if (onFloor && speed > 9) {
        if (lastP && Math.hypot(pos.x - lastP.x, pos.z - lastP.z) < 3) {
          scratch(lastP.x, lastP.z, pos.x, pos.z, { dark: 0.05 + Math.min(0.12, speed / 400), bright: 0.03 });
        }
        t._scr = { x: pos.x, z: pos.z };
      } else t._scr = null;
    }
    updateCards();
    roundTimers(dt);
  }

  if (bannerTimer > 0) {
    bannerTimer -= dt;
    if (bannerTimer <= 0) $('banner').classList.add('hidden');
  }
  if (callTimer > 0) {
    callTimer -= dt;
    if (callTimer <= 0) $('call').classList.add('hidden');
  }

  if (impactUntil && performance.now() > impactUntil) {
    impactUntil = 0;
    renderer.domElement.style.filter = '';
  }
  world.update(dt, sim.time);
  fx.update(simDt > 0 ? simDt : dt * 0.2);
  fx.updateReal(dt);
  fx.updateDebris(simDt > 0 ? simDt : dt * 0.05);
  clashFx.update(simDt > 0 ? simDt : dt * 0.12, sim.time);
  updateCamera(dt);
  drawSpeedLines(dt);
  updateMarkers(dt);
  audio.setListener(camera);
  audio.setRate(game.state === 'menu' ? 1 : Math.max(0.35, game.timeScale));
  if (game.combo.n >= 2 && sim.time - game.combo.t > 1.6) {
    game.combo.n = 0;
    $('combo').classList.add('hidden');
  }
  renderer.render(scene, camera);
  recorder.frame();
}

// ====================================================================== online: host
const slotOf = (t) => game.tops.indexOf(t);
function netCapture(events) {
  for (const e of events) {
    const packed = packEvent(e, slotOf, sim.time);
    (COSMETIC.has(e.type) ? game.netCosmetic : game.netReliable).push(packed);
  }
}
// fewer snapshots a second in big rooms keeps the host's upload in check (the guests blend between them)
const snapInterval = () => (game.tops.length <= 4 ? 1 / 60 : game.tops.length <= 7 ? 1 / 45 : 1 / 30);
function netHostSend(dt) {
  if (game.netReliable.length) {
    net.host.broadcast({ t: 'ev', r: game.round, list: game.netReliable });
    game.netReliable = [];
  }
  const iv = snapInterval();
  game.snapAcc += dt;
  if (game.snapAcc < iv * 0.9) return;
  game.snapAcc = Math.min(iv, game.snapAcc - iv);
  if (game.snapAcc < 0) game.snapAcc = 0;
  const ackOf = (t) => {
    const pid = game.remote.get(t);
    const seen = pid != null ? game.remoteSeen.get(pid) : null;
    return seen ? [seen.ack | 0, 1] : [0, 0];
  };
  net.host.broadcastFast(encodeSnapshot(game.round, sim.time, game.tops, sim.clashLock, game.netCosmetic, ackOf));
  game.netCosmetic = [];
}
// 16-bit tick numbers: is a newer than b?
const newer = (a, b) => {
  const d = (a - b) & 0xffff;
  return d > 0 && d < 32768;
};
// A guest's inputs arrive as numbered ticks (one per physics step on their side). The host runs exactly
// one tick per step, in order, from a short buffer that soaks up network jitter, so its copy of their
// top gets the same controls step for step as their prediction did. Starved (late packet): repeat the
// last tick (the queue then runs one longer, so it sizes itself to the jitter). A long queue drains gently.
function hostTakeInput(pid, msg) {
  let S = game.remoteSeen.get(pid);
  if (!S) game.remoteSeen.set(pid, (S = { q: new Map(), next: null, last: null, ack: 0, presses: new Map(), done: new Set(), mergeIn: 8 }));
  const num = (v) => (Number.isFinite(v) ? Math.max(-1.5, Math.min(1.5, v)) : 0);
  for (const r of Array.isArray(msg.r) ? msg.r : []) {
    const [t0, n, x, z, d, ddx, ddz, tg] = r;
    if (!Number.isInteger(t0) || !Number.isInteger(n) || n < 1 || n > 64) continue;
    const inp = { x: num(x), z: num(z), dash: !!d, dashDir: ddx || ddz ? { x: num(ddx), z: num(ddz) } : null, tg: Number.isInteger(tg) ? tg : -1 };
    for (let k = 0; k < n; k++) {
      const t = (t0 + k) & 0xffff;
      if (S.next != null && newer(S.next, t)) continue; // already run
      if (!S.q.has(t)) S.q.set(t, inp);
    }
  }
  for (const pr of Array.isArray(msg.p) ? msg.p : []) {
    const [id, tick, slot] = pr;
    if (Number.isInteger(id) && !S.done.has(id) && (slot === 'special' || slot === 'ult')) S.presses.set(id, { tick, slot });
  }
}
function remoteStepInput(pid) {
  const S = game.remoteSeen.get(pid);
  if (!S || !S.q.size && !S.last) return null;
  if (S.next == null) {
    if (S.q.size < 3) return null; // a small head start soaks up the first jitter
    let oldest = null;
    for (const t of S.q.keys()) if (oldest == null || newer(oldest, t)) oldest = t;
    S.next = oldest;
  }
  let newest = S.next;
  for (const t of S.q.keys()) if (newer(t, newest)) newest = t;
  // A queue that got long (our frame hitched and dropped steps) drains gently: now and then two of
  // their ticks share one step. Each costs their prediction a ~1-step nudge, too small to see, where
  // dropping a chunk of ticks would visibly pull their top back. Only a half-second pile-up skips.
  const backlog = (newest - S.next) & 0xffff;
  if (backlog > 90) S.next = (newest - 12) & 0xffff;
  else if (backlog > 12 && --S.mergeIn <= 0 && S.q.has(S.next) && S.q.has((S.next + 1) & 0xffff)) {
    S.mergeIn = 8;
    S.ack = S.next;
    S.next = (S.next + 1) & 0xffff;
  }
  let inp = S.q.get(S.next);
  if (inp) {
    S.last = inp;
    S.ack = S.next;
    S.next = (S.next + 1) & 0xffff;
  } else inp = S.last;
  for (const t of S.q.keys()) if (!newer(t, S.ack)) S.q.delete(t);
  if (!inp) return null;
  // C / V presses: on their tick (or as soon as we notice one we passed)
  let move = null;
  for (const [id, pr] of S.presses) {
    if (pr.tick === S.ack || newer(S.ack, pr.tick)) {
      S.presses.delete(id);
      S.done.add(id);
      if (!move) move = pr.slot;
    }
  }
  const tg = inp.tg >= 0 ? game.tops[inp.tg] : null;
  return { x: inp.x, z: inp.z, dash: inp.dash, dashDir: inp.dashDir, move, target: tg?.state === 'spinning' ? tg : null };
}
function hostLaunchGrace() {
  if (net.role !== 'host') return 0;
  let rtt = 0;
  for (const p of net.host.peers.values()) rtt = Math.max(rtt, p.rtt || 0);
  return Math.min(0.25, rtt / 2 + 0.05);
}
function hostStartMatch(players, target) {
  audio.unlock();
  audio.startMusic();
  game.round = 0;
  game.history = [];
  game.roster = players.map((p) => ({ name: p.name, bey: p.bey, spinDir: p.spinDir, isBot: false, me: p.id === net.myId, peer: p.id }));
  game.scores = new Map(game.roster.map((r) => [r.name, 0]));
  game.target = target;
  game.mode = game.roster.length === 2 ? 'duel' : 'ffa';
  game.remoteIn.clear();
  game.remoteSeen.clear();
  $('menu').classList.add('hidden');
  startRound();
  syncBgTicker();
}
function hostToLobby() {
  toMenu();
  backToLobby();
}
// a guest left mid-match: their top keeps spinning without a driver
function hostPlayerLeft(id) {
  game.remoteIn.delete(id);
  const r = game.roster.find((q) => q.peer === id);
  if (r && game.state !== 'menu') banner(`${titleCase(r.name)} left`, 'Their top keeps spinning on its own', '#9aa7b8', 2);
}

// ====================================================================== online: guest
function guestRound(msg) {
  guestInMatch();
  clearRound();
  $('menu').classList.add('hidden');
  $('result').classList.add('hidden');
  game.roster = msg.roster.map((r) => ({ ...r, isBot: false, me: r.peer === net.myId }));
  game.scores = new Map(msg.scores);
  game.target = msg.target;
  game.mode = msg.mode;
  game.history = msg.history || [];
  game.round = msg.round - 1; // startRound counts it up
  game.snaps.reset(msg.round);
  game.clock.reset();
  game.inAcc = 0;
  // the beeps: host sim time -> our clock (half a round trip for the message to get here)
  const nowS = performance.now() / 1000;
  const beatAt = nowS + (msg.beatAt - msg.simNow) - (net.guest.rtt || 0.08) / 2;
  if (game.round === 0) audio.startMusic();
  startRound({ beatAt });
  game.pred ||= new Predictor(R);
  if (game.round === 1) game.pred.reviveAll();
  game.pred.setRound(game.roster, game.tops.indexOf(game.player));
}
function guestMsg(msg) {
  if (msg.t === 'round') return guestRound(msg);
  if (msg.t === 'ev') {
    if (msg.r !== game.round || game.state === 'menu') return;
    for (const e of msg.list) game.evQ.push(e);
    return;
  }
  if (msg.t === 'matchEnd') {
    game.scores = new Map(msg.scores);
    game.history = msg.history || game.history;
    game.state = 'matchEnd';
    showResult(msg.winner);
  }
}
function guestSnap(snap) {
  if (game.state === 'menu' || snap.round !== (game.round & 255)) return;
  game.clock.arrive(snap.time, performance.now() / 1000);
  if (!game.snaps.push(snap)) return;
  for (const e of snap.cosmetic) game.evQ.push(e);
}
// our controls this frame (C / V press included once)
function guestInput() {
  let press = null;
  if (game.pendingMove) {
    press = game.pendingMove;
    game.pendingMove = null;
  }
  const playing = game.state === 'fight' || game.state === 'roundEnd';
  const inp = playing && game.player?.body ? localInput() : { x: 0, z: 0, dash: false, dashDir: null, target: null };
  return { x: inp.x, z: inp.z, dash: inp.dash, dashDir: inp.dashDir, target: inp.target ? slotOf(inp.target) : -1, move: playing ? press : null };
}
// one packet per frame: the ticks made since the last few frames (identical ticks folded into runs), so
// a lost packet costs nothing, plus recent C / V presses
function sendGuestTicks() {
  const r3 = (v) => Math.round(v * 1000) / 1000;
  const runs = [];
  for (const [t, i] of game.sentTicks) {
    const row = [t, 1, r3(i.x), r3(i.z), i.dash ? 1 : 0, i.dashDir ? r3(i.dashDir.x) : 0, i.dashDir ? r3(i.dashDir.z) : 0, i.target];
    const last = runs[runs.length - 1];
    if (last && ((last[0] + last[1]) & 0xffff) === t && row.slice(2).every((v, k) => v === last[k + 2])) last[1]++;
    else runs.push(row);
  }
  net.guest.sendFast({ t: 'in', r: runs, p: game.presses, aim: game.lp?.aim ?? 0 });
}
function guestFrame(dt) {
  const inp = guestInput();
  const rt = game.clock.tick(dt);
  if (rt == null) {
    guestTicks(dt, inp); // no snapshot yet: the tops wait on their launchers
    return;
  }
  sim.time = rt;
  // local-only physics: burst pieces and brick rubble (the tops themselves are placed below)
  game.acc += dt;
  let n = 0;
  while (game.acc >= STEP && n < 12) {
    sim.world.step();
    game.acc -= STEP;
    n++;
  }
  if (n === 12) game.acc = 0;
  sim.terrain.update(rt);
  guestApply(rt, dt);
  guestEvents(rt);
  guestTicks(dt, inp);
}
const poseOf = (b) => {
  const p = b.translation(), q = b.rotation(), v = b.linvel(), w = b.angvel();
  return { p: { x: p.x, y: p.y, z: p.z }, q: { x: q.x, y: q.y, z: q.z, w: q.w }, v: { x: v.x, y: v.y, z: v.z }, w: { x: w.x, y: w.y, z: w.z } };
};
// our own top: predicted from our controls right now (see net/predict.js); everyone else stays as drawn
const NOPRED = new URLSearchParams(location.search).has('nopred'); // testing: guests without prediction
function guestTicks(dt, inp) {
  // our input ticks: one per physics step, same pace as the host's steps
  game.tickAcc += dt;
  const ticks = [];
  let n = 0;
  while (game.tickAcc >= STEP && n < 12) {
    game.tick = (game.tick + 1) & 0xffff;
    const ti = { ...inp, move: n === 0 ? inp.move : null };
    if (ti.move) {
      game.presses.push([++game.moveSeq, game.tick, ti.move]);
      if (game.presses.length > 4) game.presses.shift();
    }
    ticks.push([game.tick, ti]);
    game.sentTicks.push([game.tick, ti]);
    game.tickAcc -= STEP;
    n++;
  }
  if (n === 12) game.tickAcc = 0;
  while (game.sentTicks.length > 12) game.sentTicks.shift();
  guestPredict(dt, ticks);
  sendGuestTicks();
}
function guestPredict(dt, ticks) {
  const P = game.pred, me = game.player;
  if (!P || !me || NOPRED) return;
  const newest = game.snaps.snaps[game.snaps.snaps.length - 1];
  const slot = game.tops.indexOf(me);
  const s = newest?.tops.find((x) => x.slot === slot);
  const L = newest?.lock;
  const lockedIn = L && (L.a === slot || L.b === slot); // a clash lock is the host's show: just watch it
  const ok = (game.state === 'fight' || game.state === 'roundEnd') && me.body && me.state === 'spinning' && s && s.body && s.state === 'spinning' && !lockedIn;
  if (!ok) {
    if (P.on) {
      P.stop();
      // hand back to the drawn (past) position without a jump
      const sm = game.smooth.get(me);
      if (sm && me.body) {
        const p = me.body.translation();
        sm.shown = { x: p.x, y: p.y, z: p.z };
        sm.wasExtra = true;
      }
    }
    return;
  }
  if (!P.on) {
    const p = me.body.translation();
    P.start(s, { x: p.x, y: p.y, z: p.z }, s.meter);
    P.lastSnap = newest.time;
  } else if (newest.time > P.lastSnap) {
    P.lastSnap = newest.time;
    P.reconcile(s, s.meter);
  }
  // stand-ins for everyone else, where they're drawn right now
  // (only tops near enough to touch us this frame: keeps the steps and replays cheap in big rooms)
  const mp = P.me.body.translation();
  const near = (t) => {
    const q = t.body.translation();
    return Math.hypot(q.x - mp.x, q.z - mp.z) < 10;
  };
  const puppets = game.tops.map((t, i) => (i === slot || !t.body || t.state !== 'spinning' || !near(t) ? null : poseOf(t.body)));
  const still = newest.tops.find((x) => x.move?.id === 'stillAir' && x.slot !== slot)?.slot ?? -1;
  let dashed = false;
  for (const [tick, ti] of ticks) if (P.stepTick(ti, tick, puppets, still, s.stunned)) dashed = true;
  P.decay(dt);
  if (dashed) {
    // your dash: right now, not when the host's echo arrives
    fx.swoosh(me, 0.45, 1);
    audio.dash(me.body.translation());
  }
  const b = P.me.body, p = P.shown();
  me.body.setTranslation(p, true);
  me.body.setRotation(b.rotation(), true);
  me.body.setLinvel(b.linvel(), true);
  me.body.setAngvel(b.angvel(), true);
  me.railing = P.me.railing;
  const m = P.me.move;
  me.move = m ? { ...m, target: m.target ? game.tops[P.sim.tops.indexOf(m.target)] || null : null } : null;
}
function guestApply(rt, dt) {
  const smp = game.snaps.sample(rt);
  if (!smp) return;
  const { a, b, k, T, extra } = smp;
  // clash lock (for the dial and the grind effects)
  const lk = (k > 0.5 && b ? b : a).lock;
  if (lk && game.tops[lk.a] && game.tops[lk.b]) {
    const prev = sim.clashLock;
    sim.clashLock = { a: game.tops[lk.a], b: game.tops[lk.b], mid: lk.mid, dir: lk.dir, meter: lk.meter, t: prev ? prev.t + dt : 0 };
  } else sim.clashLock = null;
  a.tops.forEach((s0, i) => {
    const t = game.tops[s0.slot];
    if (!t) return;
    const s1 = b && b.tops[i]?.slot === s0.slot ? b.tops[i] : null;
    const kk = s1 ? k : 0;
    t.lock = s1 ? s0.lock + (s1.lock - s0.lock) * kk : s0.lock;
    t.meter = s0.meter;
    if (!(t === game.player && game.pred?.on)) {
      t.railing = s0.railing;
      t.move = s0.move ? { ...s0.move, target: s0.move.target >= 0 ? game.tops[s0.move.target] : null } : null;
    }
    // a burst only happens when its event plays (with the pieces); a spin finish just shows
    if (t.state !== 'burst' && s0.state !== 'burst') t.state = s0.state;
    if (t === game.player && game.pred?.on) return; // predicted (guestPredict)
    if (!t.body || !s0.body) return;
    let p, q, v, w;
    if (s1 && s1.body) {
      p = hermite(s0.p, s0.v, s1.p, s1.v, T, kk);
      q = slerp(s0.q, s1.q, kk);
      v = lerpV(s0.v, s1.v, kk);
      w = lerpV(s0.w, s1.w, kk);
    } else {
      const e = extra || 0;
      p = { x: s0.p.x + s0.v.x * e, y: s0.p.y + s0.v.y * e, z: s0.p.z + s0.v.z * e };
      q = s0.q;
      v = s0.v;
      w = s0.w;
    }
    const sm = game.smooth.get(t);
    if (sm) p = sm.apply(p, s1 ? 0 : extra, dt);
    t.body.setTranslation(p, true);
    t.body.setRotation(q, true);
    t.body.setLinvel(v, true);
    t.body.setAngvel(w, true);
  });
}
function guestEvents(rt) {
  if (!game.evQ.length) return;
  game.evQ.sort((x, y) => x.st - y.st);
  let i = 0;
  while (i < game.evQ.length && game.evQ[i].st <= rt) i++;
  if (!i) return;
  const due = game.evQ.splice(0, i);
  for (const raw of due) {
    const e = unpackEvent(raw, game.tops);
    if (e.type === 'dash' && e.top === game.player && game.pred?.on) continue; // played when we pressed it
    if (e.type === 'wallbreak') game.pred?.smash(e.broken || [], e.normal || { x: 1, y: 0, z: 0 }, e.speed || 10);
    if (e.type === 'burst' && e.top?.body) e.top.burst({ style: e.style, dir: e.dir, push: e.push || 0, lift: e.lift || 0 });
    if (e.type === 'burst' && !e.top?.pieceBodies.size) continue; // already gone
    if (e.type === 'wallbreak') e.broken = sim.terrain.smashIds(e.broken || [], e.normal || { x: 1, y: 0, z: 0 }, e.speed || 10, rt);
    sim.events.push(e);
  }
  handleEvents();
}
function guestLeftMatch() {
  // the host took everyone back to the lobby
  toMenu();
}

// ====================================================================== online: shared
function leaveMatch() {
  const wasOnline = !!net.role;
  quitOnline();
  toMenu();
  if (wasOnline) openOnline();
}

initOnline({
  myPick: () => ({ bey: $('pBey').value, spinDir: Number($('pSpin').value) === -1 ? -1 : 1 }),
  unlock: () => audio.unlock(),
  startMatch: hostStartMatch,
  onHostMsg: (peer, msg) => {
    const top = [...game.remote].find(([, id]) => id === peer.id)?.[0];
    if (msg.t === 'launch') game.remoteLaunch.set(peer.id, msg);
    else if (msg.t === 'lockStrike' && top && [0, 1, 2].includes(msg.q)) submitLockStrike(top, msg.lap, msg.q);
  },
  onInput: (peer, msg) => {
    game.remoteIn.set(peer.id, { aim: Number.isFinite(msg.aim) ? msg.aim : 0 }); // launcher aim
    hostTakeInput(peer.id, msg);
  },
  onPlayerLeft: hostPlayerLeft,
  onGuestMsg: guestMsg,
  onSnap: guestSnap,
  leftMatch: guestLeftMatch,
  leftRoom: (reason) => {
    toMenu();
    openOnline();
    onlineError(reason);
  },
});

// the host keeps the match running while its tab is in the background (requestAnimationFrame
// stops there): a worker ticks the sim and the sending ~60 times a second, without drawing
let bgWorker = null, bgLast = 0;
function syncBgTicker() {
  if (document.hidden && net.role === 'host') {
    if (bgWorker) return;
    bgLast = performance.now();
    bgWorker = new Worker(URL.createObjectURL(new Blob(['setInterval(() => postMessage(0), 16);'], { type: 'text/javascript' })));
    bgWorker.onmessage = () => {
      if (!document.hidden || net.role !== 'host' || game.state === 'menu') return;
      const t = performance.now();
      const dt = Math.min(0.1, (t - bgLast) / 1000);
      bgLast = t;
      if (game.state === 'charge') launchFrame(dt);
      stepGame(dt);
      netHostSend(dt);
      roundTimers(dt);
      fx.update(dt);
      fx.updateReal(dt);
      clashFx.update(dt, sim.time);
    };
  } else if (bgWorker) {
    bgWorker.terminate();
    bgWorker = null;
    timer.update(); // don't count the hidden time as one huge frame
  }
}
document.addEventListener('visibilitychange', syncBgTicker);

const recorder = new ClipRecorder(renderer.domElement, audio);
renderer.setAnimationLoop(frame);

// debug handle for console / automated checks
window.OVERSPIN = { game, sim, audio, fx, renderer, camera, recorder, get pixelRatio() { return pixelRatio; } };
// dev only: lets a test reach the game state and fire banners
if (import.meta.env.DEV) Object.assign(window, { __game: game, __popup: popup, __net: net });
