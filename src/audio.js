// Sound design v2: all synthesized (no asset files, all original), positional (HRTF panners follow
// the camera), glued with a generated arena reverb, a saturating impact bus and a limiter.
//
// What makes it read as METAL instead of plastic:
//  - modal synthesis: struck parts are rendered once (at unlock) into buffers as many inharmonic
//    plate modes, each with its own decay, plus slightly detuned twins so the ring BEATS/shimmers
//  - layered impacts: crack (transient) + clank (body) + "kiiin" ring (tail) + sub boom + sparks crackle
//  - impacts duck the spin loops for a moment, so hits feel loud without being loud
//  - the reverb darkens as it decays (like a real hall), instead of flat white noise
//
//  whir     : per-top loop. Metallic "singing" (beating sine pairs) + air rush + tip hiss + body hum,
//             AM'd at the blade-pass rate; pitch follows spin, so a dying top audibly winds down
//  rush     : wind roar that builds with the player's speed (non-positional) -> the "rush"
//  clash    : crack + clank + ring + thud (+ sub boom + air blast on big hits) + spark crackle
//  lockGrind: continuous ratcheting metal screech while two tops are locked
//  grind / scrape : short gritty metal grains   wall / wallBreak : stone thump, crumble, debris
//  dash     : jet whoosh + rising metal swell   launch : ripcord ratchet zip, snap, landing ching
//  burst    : crack, sub drop, shatter, parts clattering away, long tail
//  critical / combo : bright metallic accents (not positional)

const PLATE = [1, 1.59, 2.14, 2.3, 2.65, 2.92, 3.16, 3.5, 3.6, 4.06, 4.15, 4.6, 5.13, 5.4]; // free plate-ish
const BELL = [1, 2.76, 5.4, 8.93, 1.505, 3.92]; // ringing bar/rim

// ---------------------------------------------------------------- offline buffer synthesis
// sum of exponentially decaying sinusoids (cheap recursive oscillators), stereo-detuned for width
function modal(ctx, dur, o) {
  const sr = ctx.sampleRate;
  const n = Math.floor(dur * sr);
  const buf = ctx.createBuffer(2, n, sr);
  const modes = o.ratios.map((r, k) => ({
    f: o.f0 * r * (1 + (Math.random() - 0.5) * (o.jitter ?? 0.02)),
    a: (0.55 + 0.45 * Math.random()) / Math.pow(k + 1, o.tilt ?? 0.6),
    tau: (o.decay * (0.6 + 0.8 * Math.random())) / (1 + k * (o.damp ?? 0.3)),
    beat: (0.4 + Math.random()) * (o.beat ?? 0),
    ph: Math.random() * Math.PI * 2,
  }));
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    for (const m of modes) {
      const f = m.f + (ch ? m.beat : -m.beat) * 0.5;
      if (f > sr * 0.45) continue;
      const w = (2 * Math.PI * f) / sr, c = Math.cos(w), s = Math.sin(w);
      const dec = Math.exp(-1 / (m.tau * sr));
      let re = m.a * Math.cos(m.ph + ch * 0.7), im = m.a * Math.sin(m.ph + ch * 0.7);
      const len = Math.min(n, Math.ceil(m.tau * sr * 7));
      // soft 1.5 ms attack so the click comes from the transient layer, not a step
      const att = Math.max(1, Math.floor(sr * (o.attack ?? 0.0015)));
      for (let i = 0; i < len; i++) {
        d[i] += i < att ? (im * i) / att : im;
        const r2 = (re * c - im * s) * dec;
        im = (re * s + im * c) * dec;
        re = r2;
      }
    }
    if (o.click) {
      // strike transient: a burst of differentiated (bright) noise
      let prev = 0;
      const cl = Math.floor(sr * 0.006);
      for (let i = 0; i < cl && i < n; i++) {
        const x = (Math.random() * 2 - 1) * Math.exp(-i / (sr * 0.0012));
        d[i] += (x - prev) * o.click;
        prev = x;
      }
    }
  }
  finish(buf, o.peak ?? 0.9, o.drive ?? 1.3);
  return buf;
}

// sparse micro-clicks with decaying density: welding/grinder sparks
function crackle(ctx, dur, density, decay) {
  const sr = ctx.sampleRate, n = Math.floor(dur * sr);
  const buf = ctx.createBuffer(2, n, sr);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < n; i++) {
      if (Math.random() < ((density / sr) * Math.exp(-i / (decay * sr)))) {
        const a = (0.3 + Math.random() * 0.7) * Math.exp(-i / (decay * sr * 1.5));
        const L = 8 + Math.floor(Math.random() * 40);
        let prev = 0;
        for (let k = 0; k < L && i + k < n; k++) {
          const x = (Math.random() * 2 - 1) * a * (1 - k / L);
          d[i + k] += x - prev * 0.6; // bright
          prev = x;
        }
      }
    }
  }
  finish(buf, 0.8, 1.5);
  return buf;
}

// metal pieces bouncing away: each piece pings at shrinking intervals
function clatter(ctx, dur, pieces, fLo, fHi, dull = 0) {
  const sr = ctx.sampleRate, n = Math.floor(dur * sr);
  const buf = ctx.createBuffer(2, n, sr);
  for (let p = 0; p < pieces; p++) {
    const ch = p % 2;
    const d = buf.getChannelData(ch), d2 = buf.getChannelData(1 - ch);
    const f0 = fLo + Math.random() * (fHi - fLo);
    let t = Math.random() * 0.12, gap = 0.12 + Math.random() * 0.18, amp = 0.5 + Math.random() * 0.5;
    while (t < dur - 0.05 && amp > 0.03) {
      const i0 = Math.floor(t * sr);
      for (const [r, a, tau] of [[1, 1, 0.05], [2.76, 0.5, 0.025], [5.4, 0.25, 0.012]]) {
        const f = f0 * r * (1 - dull * 0.5);
        if (f > sr * 0.45) continue;
        const w = (2 * Math.PI * f) / sr;
        const T = tau * (1 - dull * 0.6);
        const len = Math.min(n - i0, Math.floor(T * sr * 6));
        for (let i = 0; i < len; i++) {
          const v = Math.sin(w * i) * a * amp * Math.exp(-i / (T * sr));
          d[i0 + i] += v;
          d2[i0 + i] += v * 0.35;
        }
      }
      t += gap;
      gap *= 0.68;
      amp *= 0.62;
    }
  }
  finish(buf, 0.85, 1.2);
  return buf;
}

// brick/stone crumble: dense dull grains thinning out
function crumble(ctx, dur) {
  const sr = ctx.sampleRate, n = Math.floor(dur * sr);
  const buf = ctx.createBuffer(2, n, sr);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < n; i++) {
      if (Math.random() < (900 / sr) * Math.exp(-i / (0.25 * sr))) {
        const a = (0.3 + Math.random() * 0.7) * Math.exp(-i / (0.4 * sr));
        const L = Math.floor(sr * (0.004 + Math.random() * 0.02));
        let lp = 0;
        const k = 0.08 + Math.random() * 0.25; // low-passed grain: dull, stony
        for (let j = 0; j < L && i + j < n; j++) {
          lp += k * ((Math.random() * 2 - 1) - lp);
          d[i + j] += lp * a * 3 * (1 - j / L);
        }
      }
    }
  }
  finish(buf, 0.85, 1.4);
  return buf;
}

// normalize + gentle tanh saturation (denser, louder-sounding)
function finish(buf, peak, drive) {
  let m = 1e-6;
  for (let ch = 0; ch < buf.numberOfChannels; ch++) for (const x of buf.getChannelData(ch)) m = Math.max(m, Math.abs(x));
  const g = 1 / m, nt = Math.tanh(drive);
  for (let ch = 0; ch < buf.numberOfChannels; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < d.length; i++) d[i] = (Math.tanh(d[i] * g * drive) / nt) * peak;
  }
}

const pick = (a) => a[Math.floor(Math.random() * a.length)];
const rnd = (a, b) => a + Math.random() * (b - a);

// baked, layered SFX (public/sfx, built by tools/audio). Events listed in manifest.json; anything not
// loaded (yet) falls back to the synthesized sounds below.
const SFX_BASE = (import.meta.env?.BASE_URL || '/') + 'sfx/';
const SPIN_GAIN = 0.55; // spin loops sit well under the hits (subtle: players hear them for whole matches)
const TIP_GAIN = 0.6;
// Loops must not "whoop" when a clash flings a top: speed-driven layers keep a FIXED pitch and their level
// follows a slow-attack / medium-release envelope, so a knockback spike can't swell them; the spin pitch
// follows a smoothed spin so a hit-induced tilt doesn't dip it.
const ENV = { tipUp: 0.35, tipDown: 0.25, rushUp: 1.0, rushDown: 0.5, spinDown: 3.0 };
const RUSH_GAIN = 0.22; // wind at speed: barely there (user: annoying over long play)
// battle music (CC0 rock, see sfx_src/CREDITS.md): alternates tracks with a crossfade, sits under the sfx
const MUSIC = ['music_throttle', 'music_glitch_rock'];
const MUSIC_GAIN = 0.32; // ~ -10 dB: a bed, not the main event
const MUSIC_KEY = 'overspin.musicOn';
localStorage.removeItem('overspin.music'); // old key: an 'off' saved there muted the game with no way to see why
export const musicPref = () => localStorage.getItem(MUSIC_KEY) !== 'off';
const MUSIC_XFADE = 2.5; // seconds of overlap between tracks (each track has a baked 3 s fade-out)
const follow = (cur, target, dt, up, down) => cur + (target - cur) * (1 - Math.exp(-dt / (target > cur ? up : down)));

// debug panel groups (main.js: ` opens the panel, 1-8 mute a group, 9 compressor, 0 ducking)
export const DBG_GROUPS = {
  1: { name: 'hits + burst', events: ['hit_light', 'hit_medium', 'hit_heavy', 'burst', 'burst_debris'] },
  2: { name: 'spin loops', events: ['spin_loop'] },
  3: { name: 'tip grind', events: ['tip_grind'] },
  4: { name: 'wind', events: ['rush_loop'] },
  5: { name: 'rub/scrape/wall/land', events: ['rub', 'scrape', 'wall_hit', 'wall_break', 'land'] },
  6: { name: 'dash/launch/crit/combo', events: ['dash', 'launch', 'critical', 'combo'] },
  7: { name: 'lock grind', events: ['lock_grind'] },
  8: { name: 'music', events: [] },
};
const groupOf = (event) => Number(Object.keys(DBG_GROUPS).find((k) => DBG_GROUPS[k].events.includes(event)) || 0);

export class Audio {
  constructor() {
    this.dbg = { on: false, mute: new Set(), log: [], noComp: false, noDuck: false };
    this.ctx = null;
    this.whirs = new Map();
    this.rate = 1; // slow-mo pitch factor
    this.samples = null; // event -> { def, buffers[] } once loaded
    this.voices = new Map(); // event -> active one-shot sources (voice cap)
    this.lastVar = new Map(); // event -> last variant index (no immediate repeats)
    this.lastPlay = new Map(); // event -> time (cooldown)
    this.loops = new Map(); // top id -> { spin, tip } sample loop voices
  }

  // ---------------------------------------------------------------- debug
  _dbgLog(text) {
    if (!this.dbg.on) return;
    this.dbg.log.unshift(`${this.ctx.currentTime.toFixed(2).padStart(7)}  ${text}`);
    this.dbg.log.length = Math.min(this.dbg.log.length, 14);
  }
  dbgMuted(event) {
    return this.dbg.mute.has(groupOf(event));
  }
  dbgToggle(key) {
    if (key === 9) {
      this.dbg.noComp = !this.dbg.noComp;
      this.comp.ratio.value = this.dbg.noComp ? 1 : 5;
      this.comp.threshold.value = this.dbg.noComp ? 0 : -14;
    } else if (key === 0) {
      this.dbg.noDuck = !this.dbg.noDuck;
      this.duckGain.gain.cancelScheduledValues(this.ctx.currentTime);
      this.duckGain.gain.value = 1;
    } else if (DBG_GROUPS[key]) {
      if (this.dbg.mute.has(key)) this.dbg.mute.delete(key);
      else this.dbg.mute.add(key);
      if (key === 8) this.musicDuck.gain.value = this.dbg.mute.has(8) ? 0 : 1;
    }
  }

  // play a baked one-shot by name (UI / launch sequence); falls back to nothing if not loaded yet
  play(event, opts = {}) {
    if (!this.ctx) return null;
    return this._sample(event, opts.pos || null, opts);
  }

  // ---------------------------------------------------------------- music
  async startMusic() {
    if (!this.ctx || this.musicOn) return;
    this.musicOn = true;
    // let the sound effects load first (they matter for the first clash)
    for (let i = 0; i < 100 && !this.sfxReady; i++) await new Promise((r) => setTimeout(r, 100));
    const ext = new window.Audio().canPlayType('audio/ogg; codecs="opus"') ? 'ogg' : 'm4a';
    try {
      this.musicBufs = await Promise.all(MUSIC.map(async (m) => this.ctx.decodeAudioData(await (await fetch(`${SFX_BASE}${m}.${ext}`)).arrayBuffer())));
    } catch (e) {
      console.warn('[audio] music failed to load', e);
      this.musicOn = false;
      return;
    }
    this._musicTrack(Math.floor(Math.random() * MUSIC.length), this.ctx.currentTime + 0.1);
  }
  // play track i at `when`, and line up the next one to start MUSIC_XFADE before this one ends
  _musicTrack(i, when) {
    const c = this.ctx;
    const src = c.createBufferSource();
    src.buffer = this.musicBufs[i];
    src.connect(this.musicBus);
    src.start(when);
    this.musicSrc = src;
    const next = when + src.buffer.duration - MUSIC_XFADE;
    // create the next source a few seconds ahead; its start time is sample-accurate on the audio clock
    clearTimeout(this.musicTimer);
    this.musicTimer = setTimeout(() => this._musicTrack((i + 1) % this.musicBufs.length, next), Math.max(0, (next - c.currentTime - 4) * 1000));
  }
  toggleMusic() {
    const on = !musicPref();
    this.setMusic(on);
    return on;
  }
  // music on/off: saved, and applied at once if audio is already running
  setMusic(on) {
    localStorage.setItem(MUSIC_KEY, on ? 'on' : 'off');
    if (this.ctx) this.musicBus.gain.setTargetAtTime(on ? MUSIC_GAIN : 0, this.ctx.currentTime, 0.15);
  }
  // music steps back for big moments (burst slow-mo), then returns
  duckMusic(db = -8, hold = 1.5) {
    if (!this.ctx) return;
    const g = this.musicDuck.gain, t = this.ctx.currentTime;
    g.cancelScheduledValues(t);
    g.setValueAtTime(g.value, t);
    g.setTargetAtTime(10 ** (db / 20), t, 0.08);
    g.setTargetAtTime(1, t + hold, 0.6);
  }

  // ---------------------------------------------------------------- baked samples
  async _loadSamples() {
    const c = this.ctx;
    const ext = new window.Audio().canPlayType('audio/ogg; codecs="opus"') ? 'ogg' : 'm4a';
    try {
      const manifest = await (await fetch(SFX_BASE + 'manifest.json')).json();
      // each event goes live the moment ITS files are decoded (the old synth sounds were filling in
      // for everything until the very last file had loaded)
      this.samples = {};
      const order = ['hit_light', 'hit_medium', 'hit_heavy', 'launch', 'spin_loop', 'tip_grind', 'burst', 'burst_debris'];
      const entries = Object.entries(manifest).filter(([k]) => !k.startsWith('_'))
        .sort(([a], [b]) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99));
      await Promise.all(entries.map(async ([event, def]) => {
        const buffers = await Promise.all(def.files.map(async (f) => c.decodeAudioData(await (await fetch(`${SFX_BASE}${f}.${ext}`)).arrayBuffer())));
        this.samples[event] = { def, buffers };
        if (event === 'spin_loop') for (const w of this.whirs.values()) w.out.gain.setTargetAtTime(0, c.currentTime, 0.2);
      }));
      this.sfxReady = true;
    } catch (e) {
      console.warn('[audio] baked sfx failed to load, using synth fallback', e);
    }
  }
  has(event) {
    return !!this.samples?.[event];
  }
  _panner(pos, ref = 5) {
    const p = this.ctx.createPanner();
    p.panningModel = 'equalpower';
    p.distanceModel = 'inverse';
    p.refDistance = ref;
    p.rolloffFactor = 1;
    if (pos) {
      p.positionX.value = pos.x;
      p.positionY.value = pos.y;
      p.positionZ.value = pos.z;
    }
    return p;
  }
  // one-shot: random variant (never the same twice), random detune/gain, voice cap, cooldown
  _sample(event, pos, { gainDb = 0, at = 0, detune = null } = {}) {
    const S = this.samples?.[event];
    if (!S) return null;
    if (this.dbgMuted(event)) {
      this._dbgLog(`(muted) ${event}`);
      return null;
    }
    const c = this.ctx, d = S.def, now = c.currentTime;
    if (d.cooldown_ms && !at && now - (this.lastPlay.get(event) ?? -9) < d.cooldown_ms / 1000) return null;
    this.lastPlay.set(event, now);
    const n = S.buffers.length;
    let i = Math.floor(Math.random() * n);
    if (n > 1 && i === this.lastVar.get(event)) i = (i + 1 + Math.floor(Math.random() * (n - 1))) % n;
    this.lastVar.set(event, i);
    this._dbgLog(`${event} ${d.files[i].slice(-1)}${at ? ` +${(at * 1000) | 0}ms` : ''}  ${gainDb ? `${gainDb.toFixed(1)} dB` : ''}`);
    const src = c.createBufferSource();
    src.buffer = S.buffers[i];
    src.playbackRate.value = this.rate;
    src.detune.value = detune ?? (Math.random() * 2 - 1) * (d.pitch_range || 0);
    const g = c.createGain();
    g.gain.value = 10 ** (((d.gain_db || 0) + gainDb + (Math.random() * 3 - 1.5)) / 20);
    src.connect(g);
    let tail = g;
    if (d.positional && pos) tail = g.connect(this._panner(pos));
    tail.connect(this.battleBus);
    src.start(now + at);
    // voice cap: steal the oldest
    const list = this.voices.get(event) || [];
    list.push(src);
    while (list.length > (d.max_voices || 8)) try { list.shift().stop(); } catch {}
    this.voices.set(event, list);
    src.onended = () => {
      const l = this.voices.get(event);
      if (l) l.splice(l.indexOf(src) >>> 0, 1);
      g.disconnect();
      if (tail !== g) tail.disconnect();
    };
    return src;
  }
  // looping voice (spin / tip grind / lock grind): random start point so copies never line up
  _loopVoice(event, variant, bus, positional = true) {
    const S = this.samples[event];
    const c = this.ctx;
    const src = c.createBufferSource();
    src.buffer = S.buffers[variant % S.buffers.length];
    src.loop = true;
    const lp = c.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 20000;
    const g = c.createGain();
    g.gain.value = 0;
    const p = positional ? this._panner(null, 3) : null;
    src.connect(lp).connect(g);
    (p ? g.connect(p) : g).connect(bus);
    src.start(0, Math.random() * src.buffer.duration);
    return { src, lp, g, p, base: 10 ** ((S.def.gain_db || 0) / 20), detune: (Math.random() * 2 - 1) * 35 };
  }
  _stopLoop(v, t = 0.15) {
    if (!v) return;
    const now = this.ctx.currentTime;
    v.g.gain.setTargetAtTime(0, now, t / 3);
    try { v.src.stop(now + t + 0.05); } catch {}
  }

  unlock() {
    // browsers only allow audio after a real user gesture; resume if it was suspended
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return;
    }
    const c = (this.ctx = new (window.AudioContext || window.webkitAudioContext)());
    // master: glue compressor -> brickwall-ish limiter
    this.master = c.createGain();
    this.master.gain.value = 0.85;
    const comp = (this.comp = c.createDynamicsCompressor());
    comp.threshold.value = -14;
    comp.knee.value = 6;
    comp.ratio.value = 5;
    comp.attack.value = 0.002;
    comp.release.value = 0.16;
    const lim = (this.limiter = c.createDynamicsCompressor()); // final output (the clip recorder taps it)
    lim.threshold.value = -2;
    lim.knee.value = 0;
    lim.ratio.value = 20;
    lim.attack.value = 0.0005;
    lim.release.value = 0.08;
    // slow-mo muffle sits between the sfx master and the glue compressor
    this.muffle = c.createBiquadFilter();
    this.muffle.type = 'lowpass';
    this.muffle.frequency.value = 20000;
    this.muffle.Q.value = 0.5;
    this.muffleHz = 20000;
    this.master.connect(this.muffle).connect(comp).connect(lim).connect(c.destination);
    // music skips the glue compressor (hits would make it pump) and only meets the limiter
    this.musicBus = c.createGain();
    this.musicBus.gain.value = musicPref() ? MUSIC_GAIN : 0;
    this.musicDuck = c.createGain();
    this.musicBus.connect(this.musicDuck).connect(lim);
    // stop burning CPU/battery (and stop the music) while the tab is hidden
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) c.suspend();
      else c.resume();
    });
    // impact bus: saturation for weight/grit
    this.fxBus = c.createGain();
    const shaper = c.createWaveShaper();
    const curve = new Float32Array(1024);
    for (let i = 0; i < 1024; i++) {
      const x = (i / 1023) * 2 - 1;
      curve[i] = Math.tanh(x * 2.2) / Math.tanh(2.2);
    }
    shaper.curve = curve;
    shaper.oversample = '2x';
    const pre = c.createGain();
    pre.gain.value = 0.9;
    this.fxBus.connect(pre).connect(shaper).connect(this.master);
    // baked one-shots: already mastered, so a clean bus (no extra saturation) + a little arena reverb
    this.battleBus = c.createGain();
    this.battleBus.gain.value = 0.9;
    this.battleBus.connect(this.master);
    // loop bus (spin whirs, rush wind): ducked by big hits
    this.loopBus = c.createGain();
    this.duckGain = c.createGain();
    this.loopBus.connect(this.duckGain).connect(this.master);
    // arena reverb
    this.verb = c.createConvolver();
    this.verb.buffer = this._impulse(2.3);
    this.verbSend = c.createGain();
    this.verbSend.gain.value = 0.38;
    this.verbSend.connect(this.verb).connect(this.master);
    const bv = c.createGain();
    bv.gain.value = 0.12;
    this.battleBus.connect(bv).connect(this.verbSend);
    this._loadSamples();
    // shared noise
    const len = c.sampleRate * 2;
    this.noise = c.createBuffer(1, len, c.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;

    // ---- the sample bank (rendered once, ~100 ms)
    this.bank = {
      // heavy body of a hit: "GAKIN"
      clank: [0, 1, 2, 3].map(() => modal(c, 0.7, { f0: rnd(780, 1250), ratios: PLATE, decay: 0.32, tilt: 0.45, damp: 0.22, beat: 3, click: 2.5, drive: 1.6 })),
      // long bright ring: "KIIIIN"
      ring: [0, 1, 2, 3].map(() => modal(c, 2.2, { f0: rnd(1900, 2900), ratios: BELL, decay: 1.3, tilt: 0.8, damp: 0.35, beat: 6, jitter: 0.01, attack: 0.004 })),
      // small hard pings (grains, debris, accents)
      tick: [0, 1, 2, 3, 4, 5].map(() => modal(c, 0.18, { f0: rnd(2600, 5200), ratios: BELL.slice(0, 4), decay: 0.045, tilt: 0.7, click: 1.2 })),
      sparks: [crackle(c, 0.6, 2600, 0.14), crackle(c, 0.6, 2600, 0.14)],
      sizzle: crackle(c, 1.5, 1800, 10), // loopable steady crackle
      debris: [clatter(c, 1.6, 7, 1600, 4200), clatter(c, 1.6, 7, 1400, 3800)],
      rubble: clatter(c, 1.4, 9, 500, 1300, 0.8),
      crumble: crumble(c, 1.1),
    };
  }

  // stereo hall IR: early reflections + a tail that gets darker as it decays
  _impulse(sec) {
    const c = this.ctx;
    const n = Math.floor(c.sampleRate * sec);
    const b = c.createBuffer(2, n, c.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = b.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < n; i++) {
        const t = i / n;
        const k = 0.75 - 0.68 * t; // one-pole lowpass coefficient: bright -> dark
        lp += k * ((Math.random() * 2 - 1) - lp);
        d[i] = lp * Math.pow(1 - t, 2.4) * (i < c.sampleRate * 0.012 ? i / (c.sampleRate * 0.012) : 1);
      }
      // a few early reflections off the stadium walls
      for (let r = 0; r < 7; r++) {
        const i = Math.floor(c.sampleRate * (0.011 + r * 0.009 + Math.random() * 0.01));
        d[i] += (Math.random() < 0.5 ? -1 : 1) * (0.6 - r * 0.06);
      }
    }
    return b;
  }

  // ---- listener follows the camera
  setListener(cam) {
    if (!this.ctx) return;
    const L = this.ctx.listener;
    const p = cam.position;
    const e = cam.matrixWorld.elements; // camera looks down its -Z
    const f = { x: -e[8], y: -e[9], z: -e[10] };
    const t = this.ctx.currentTime;
    if (L.positionX) {
      L.positionX.setTargetAtTime(p.x, t, 0.02);
      L.positionY.setTargetAtTime(p.y, t, 0.02);
      L.positionZ.setTargetAtTime(p.z, t, 0.02);
      L.forwardX.setTargetAtTime(f.x, t, 0.02);
      L.forwardY.setTargetAtTime(f.y, t, 0.02);
      L.forwardZ.setTargetAtTime(f.z, t, 0.02);
      L.upX.value = 0;
      L.upY.value = 1;
      L.upZ.value = 0;
    } else {
      L.setPosition(p.x, p.y, p.z);
      L.setOrientation(f.x, f.y, f.z, 0, 1, 0);
    }
  }

  // slow motion: everything gets MUFFLED (lowpass), never pitched down -- pitch dives + recoveries
  // read as a big "whoooop". this.rate stays 1 so every playbackRate below is unaffected.
  setRate(r) {
    this.rate = 1;
    if (!this.ctx || !this.muffle) return;
    const k = Math.max(0, Math.min(1, (r - 0.35) / 0.65)); // 0 = deepest slow-mo, 1 = normal
    const target = k >= 0.999 ? 20000 : 900 * Math.pow(20000 / 900, k * k);
    if (Math.abs(target - this.muffleHz) > 1) {
      this.muffleHz = target;
      this.muffle.frequency.setTargetAtTime(target, this.ctx.currentTime, 0.08);
    }
  }

  // momentary dip of the loops (spin whirs, wind) so a hit punches through
  duck(depth, time) {
    if (!this.ctx || this.dbg.noDuck) return;
    const g = this.duckGain.gain, t = this.ctx.currentTime;
    const cur = g.value;
    const to = Math.min(cur, 1 - depth);
    g.cancelScheduledValues(t);
    g.setValueAtTime(cur, t);
    g.linearRampToValueAtTime(to, t + 0.012);
    g.setTargetAtTime(1, t + 0.05, time / 3);
  }

  // a panner at `pos` feeding a bus + reverb; returns its input node
  _out(pos, verb = 1, bus = this.fxBus) {
    const c = this.ctx;
    if (this.dbg.on) this._dbgLog(`SYNTH (old sound) from ${(new Error().stack.split('\n')[2] || '').trim().split(' ')[1] || '?'}`);
    const g = c.createGain();
    if (pos) {
      const p = c.createPanner();
      p.panningModel = 'equalpower';
      p.distanceModel = 'inverse';
      p.refDistance = 5;
      p.rolloffFactor = 1;
      p.positionX.value = pos.x;
      p.positionY.value = pos.y;
      p.positionZ.value = pos.z;
      g.connect(p);
      p.connect(bus);
      if (verb) {
        const s = c.createGain();
        s.gain.value = verb;
        p.connect(s).connect(this.verbSend);
      }
    } else {
      g.connect(bus);
      if (verb) {
        const s = c.createGain();
        s.gain.value = verb;
        g.connect(s).connect(this.verbSend);
      }
    }
    return g;
  }

  _play(out, buf, { gain = 1, rate = 1, at = 0, lp = 0, hp = 0, offset = 0, dur = 0 } = {}) {
    const c = this.ctx;
    const t = c.currentTime + at;
    const s = c.createBufferSource();
    s.buffer = buf;
    s.playbackRate.value = rate * this.rate;
    let node = s;
    if (lp) {
      const f = c.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = lp;
      node = node.connect(f);
    }
    if (hp) {
      const f = c.createBiquadFilter();
      f.type = 'highpass';
      f.frequency.value = hp;
      node = node.connect(f);
    }
    const g = c.createGain();
    g.gain.value = gain;
    node.connect(g).connect(out);
    s.start(t, offset);
    if (dur) {
      g.gain.setValueAtTime(gain, t + dur * 0.7);
      g.gain.linearRampToValueAtTime(0, t + dur);
      s.stop(t + dur + 0.02);
    }
    return s;
  }

  _noise(out, { dur, freq, q = 1, gain = 0.5, type = 'bandpass', sweep = 1, at = 0, attack = 0 }) {
    const c = this.ctx;
    const t = c.currentTime + at;
    const D = dur / this.rate;
    const src = c.createBufferSource();
    src.buffer = this.noise;
    src.playbackRate.value = this.rate;
    const f = c.createBiquadFilter();
    f.type = type;
    f.frequency.setValueAtTime(freq * this.rate, t);
    if (sweep !== 1) f.frequency.exponentialRampToValueAtTime(freq * sweep * this.rate, t + D);
    f.Q.value = q;
    const g = c.createGain();
    if (attack) {
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(gain, t + attack / this.rate);
    } else g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + D);
    src.connect(f).connect(g).connect(out);
    src.start(t, Math.random() * 1.5);
    src.stop(t + D + 0.05);
  }

  _tone(out, { freq, dur, gain, type = 'sine', slide = 1, at = 0, attack = 0.002 }) {
    const c = this.ctx;
    const t = c.currentTime + at;
    const D = dur / this.rate;
    const o = c.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq * this.rate, t);
    if (slide !== 1) o.frequency.exponentialRampToValueAtTime(Math.max(20, freq * slide * this.rate), t + D);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + D);
    o.connect(g).connect(out);
    o.start(t);
    o.stop(t + D + 0.05);
  }

  // ---------------------------------------------------------------- one-shots
  clash(pos, strength) {
    if (!this.ctx) return;
    const s = Math.min(1, strength / 40);
    const tier = s < 0.3 ? 'hit_light' : s < 0.65 ? 'hit_medium' : 'hit_heavy';
    if (this.samples?.[tier]) {
      if (this._sample(tier, pos)) {
        if (tier === 'hit_heavy') this.duck(0.37, 0.15); // spec: spin bus -4 dB, back in ~150 ms
        else if (tier === 'hit_medium') this.duck(0.2, 0.12);
      }
      return;
    }
    const B = this.bank;
    const out = this._out(pos, 0.6 + s * 0.6);
    // crack: the instant of contact
    this._noise(out, { dur: 0.025 + s * 0.03, freq: 4200, q: 0.7, gain: 0.5 + s * 0.7, type: 'highpass' });
    // clank: the struck body (heavier hits pitch down a little)
    this._play(out, pick(B.clank), { gain: 0.45 + s * 0.6, rate: rnd(0.92, 1.1) * (1 - s * 0.12) });
    // ring: the "kiiin" tail that hangs in the air
    if (s > 0.2) this._play(out, pick(B.ring), { gain: (s - 0.1) * 0.55, rate: rnd(0.94, 1.08) });
    // thud: weight
    this._tone(out, { freq: 150, slide: 0.32, dur: 0.12 + s * 0.25, gain: 0.25 + s * 0.6 });
    // sparks spraying off the contact
    this._play(out, pick(B.sparks), { gain: 0.12 + s * 0.4, rate: rnd(0.9, 1.15), hp: 1500, at: 0.005 });
    if (s > 0.55) {
      // big hit: sub boom + air blast + a second, higher ring for the anime "shing"
      const k = (s - 0.55) / 0.45;
      this._tone(out, { freq: 75, slide: 0.42, dur: 0.6 + k * 0.6, gain: 0.5 + k * 0.6, attack: 0.004 });
      this._noise(out, { dur: 0.5 + k * 0.4, freq: 1400, q: 0.8, gain: 0.3 + k * 0.35, sweep: 0.15 });
      this._play(out, pick(B.ring), { gain: 0.25 + k * 0.3, rate: rnd(1.3, 1.5), at: 0.02 });
    }
    this.duck(0.2 + s * 0.55, 0.15 + s * 0.45);
  }

  // short contact grain (tops rubbing)
  grind(pos, intensity = 1) {
    if (!this.ctx) return;
    if (this.samples?.rub) return void this._sample('rub', pos, { gainDb: -6 + 6 * Math.min(1, intensity) });
    const k = Math.min(1, intensity);
    const out = this._out(pos, 0.25);
    this._play(out, pick(this.bank.tick), { gain: 0.08 + k * 0.14, rate: rnd(0.7, 1.3) });
    this._noise(out, { dur: 0.06, freq: rnd(2500, 4500), q: 6, gain: 0.1 + k * 0.15 });
    if (Math.random() < 0.5) this._play(out, pick(this.bank.sparks), { gain: 0.1 + k * 0.15, rate: rnd(1, 1.4), hp: 2000, dur: 0.12, offset: Math.random() * 0.1 });
  }

  // locked rims grinding: one continuous voice, call every frame while locked (k 0..1), stop with lockGrindStop
  lockGrind(pos, k = 1) {
    if (!this.ctx) return;
    if (this.samples?.lock_grind) {
      const t = this.ctx.currentTime;
      if (!this.lockS) {
        this.lockS = this._loopVoice('lock_grind', Math.floor(Math.random() * 2), this.battleBus);
        this.lockS.p.refDistance = 5;
      }
      const L = this.lockS;
      L.p.positionX.setTargetAtTime(pos.x, t, 0.03);
      L.p.positionY.setTargetAtTime(pos.y, t, 0.03);
      L.p.positionZ.setTargetAtTime(pos.z, t, 0.03);
      L.src.playbackRate.setTargetAtTime(this.rate, t, 0.05);
      L.g.gain.setTargetAtTime(this.dbg.mute.has(7) ? 0 : L.base * Math.min(1, k), t, 0.06);
      return;
    }
    const c = this.ctx, t = c.currentTime;
    let L = this.lock;
    if (!L) {
      const p = c.createPanner();
      p.panningModel = 'equalpower';
      p.refDistance = 5;
      const out = c.createGain();
      out.gain.value = 0;
      out.connect(p).connect(this.fxBus);
      const vs = c.createGain();
      vs.gain.value = 0.5;
      p.connect(vs).connect(this.verbSend);
      // ratchet: resonant metal bands of noise chopped by a fast square LFO ("chchchch")
      const n = c.createBufferSource();
      n.buffer = this.noise;
      n.loop = true;
      const chop = c.createGain();
      chop.gain.value = 0.5;
      const lfo = c.createOscillator();
      lfo.type = 'square';
      lfo.frequency.value = 38;
      const lg = c.createGain();
      lg.gain.value = 0.5;
      lfo.connect(lg).connect(chop.gain);
      for (const [f, g] of [[2100, 0.7], [3350, 0.55], [4900, 0.4], [7200, 0.25]]) {
        const bp = c.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = f;
        bp.Q.value = 14;
        const bg = c.createGain();
        bg.gain.value = g * 3;
        n.connect(bp).connect(bg).connect(chop);
      }
      chop.connect(out);
      // squeal: a wavering high sine (metal on metal under pressure)
      const sq = c.createOscillator();
      sq.frequency.value = 2400;
      const vib = c.createOscillator();
      vib.frequency.value = 7;
      const vg = c.createGain();
      vg.gain.value = 120;
      vib.connect(vg).connect(sq.frequency);
      const sg = c.createGain();
      sg.gain.value = 0.05;
      sq.connect(sg).connect(out);
      // rumble underneath
      const rb = c.createOscillator();
      rb.type = 'sawtooth';
      rb.frequency.value = 62;
      const rl = c.createBiquadFilter();
      rl.type = 'lowpass';
      rl.frequency.value = 260;
      const rg = c.createGain();
      rg.gain.value = 0.35;
      rb.connect(rl).connect(rg).connect(out);
      // steady spark sizzle
      const sz = c.createBufferSource();
      sz.buffer = this.bank.sizzle;
      sz.loop = true;
      const szg = c.createGain();
      szg.gain.value = 0.35;
      sz.connect(szg).connect(out);
      [n, lfo, sq, vib, rb, sz].forEach((x) => x.start());
      L = this.lock = { p, out, lfo, sq, nodes: [n, lfo, sq, vib, rb, sz] };
    }
    L.p.positionX.setTargetAtTime(pos.x, t, 0.03);
    L.p.positionY.setTargetAtTime(pos.y, t, 0.03);
    L.p.positionZ.setTargetAtTime(pos.z, t, 0.03);
    L.lfo.frequency.setTargetAtTime((32 + Math.random() * 14) * this.rate, t, 0.05);
    L.sq.frequency.setTargetAtTime((2200 + Math.random() * 500) * this.rate, t, 0.1);
    L.out.gain.setTargetAtTime(0.22 * k, t, 0.04);
  }
  lockGrindStop() {
    if (this.lockS) {
      this._stopLoop(this.lockS, 0.25);
      this.lockS = null;
    }
    const L = this.lock;
    if (!L) return;
    this.lock = null;
    const t = this.ctx.currentTime;
    L.out.gain.setTargetAtTime(0, t, 0.04);
    L.nodes.forEach((x) => x.stop(t + 0.3));
  }

  scrape(pos) {
    if (!this.ctx) return;
    if (this.samples?.scrape) return void this._sample('scrape', pos);
    const out = this._out(pos, 0.2);
    this._noise(out, { dur: 0.08, freq: rnd(900, 1800), q: 4, gain: 0.14 });
    if (Math.random() < 0.4) this._play(out, pick(this.bank.tick), { gain: 0.06, rate: rnd(0.5, 0.8) });
  }

  // top into brick/stone: thump + grit + the top's own metal clank
  wall(pos, strength) {
    if (!this.ctx) return;
    const s = Math.min(1, strength / 20);
    if (this.samples?.wall_hit) {
      if (this._sample('wall_hit', pos, { gainDb: -10 + 10 * s })) this.duck(0.1 + s * 0.2, 0.15);
      return;
    }
    const out = this._out(pos, 0.8);
    this._tone(out, { freq: 110, slide: 0.38, dur: 0.22 + s * 0.2, gain: 0.35 + s * 0.5 });
    this._noise(out, { dur: 0.15 + s * 0.2, freq: 450, q: 0.8, gain: 0.35 + s * 0.4, type: 'lowpass' });
    this._play(out, this.bank.crumble, { gain: 0.15 + s * 0.35, rate: rnd(0.9, 1.2), dur: 0.15 + s * 0.3 });
    this._play(out, pick(this.bank.clank), { gain: 0.15 + s * 0.25, rate: rnd(0.8, 0.95), lp: 5000 });
    this.duck(0.15 + s * 0.3, 0.2);
  }

  // smashed through a wall: boom, crumble, bricks tumbling
  wallBreak(pos, k = 1) {
    if (!this.ctx) return;
    if (this.samples?.wall_break) {
      if (this._sample('wall_break', pos, { gainDb: -3 + 3 * Math.min(1, k) })) this.duck(0.37, 0.3);
      return;
    }
    const out = this._out(pos, 1.2);
    this._noise(out, { dur: 0.08, freq: 2500, q: 0.5, gain: 0.8 });
    this._tone(out, { freq: 80, slide: 0.35, dur: 0.9, gain: 0.8 + k * 0.3, attack: 0.004 });
    this._noise(out, { dur: 0.8, freq: 380, q: 0.6, gain: 0.7, type: 'lowpass' });
    this._play(out, this.bank.crumble, { gain: 0.9, rate: rnd(0.8, 1) });
    this._play(out, this.bank.rubble, { gain: 0.7, rate: rnd(0.85, 1.1), at: 0.05 });
    this._play(out, pick(this.bank.clank), { gain: 0.5, rate: 0.8 });
    this.duck(0.6, 0.6);
  }

  // dash: jet whoosh with a rising metal swell
  // top drops back onto the floor (k 0..1 = how hard)
  land(pos, k = 0.5) {
    if (!this.ctx) return;
    if (this.samples?.land) return void this._sample('land', pos, { gainDb: -9 + 9 * Math.min(1, k) });
    this.wall(pos, 4 + k * 14);
  }

  dash(pos) {
    if (!this.ctx) return;
    if (this.samples?.dash) return void this._sample('dash', pos);
    const out = this._out(pos, 0.3);
    this._noise(out, { dur: 0.4, freq: 320, q: 1.4, gain: 0.55, sweep: 8, attack: 0.05 });
    this._noise(out, { dur: 0.3, freq: 5000, q: 0.7, gain: 0.18, type: 'highpass', attack: 0.04 });
    this._tone(out, { freq: 380, slide: 2.4, dur: 0.3, gain: 0.05, type: 'triangle', attack: 0.06 });
    this._play(out, pick(this.bank.ring), { gain: 0.12, rate: 1.6, dur: 0.35 });
  }

  // ripcord: accelerating ratchet zip, snap, then the top lands with a ching
  launch() {
    if (!this.ctx) return;
    if (this.samples?.launch) return void this._sample('launch', null);
    const out = this._out(null, 0.5);
    let t = 0, gap = 0.045;
    while (t < 0.42) {
      this._play(out, pick(this.bank.tick), { gain: 0.12 + t * 0.4, rate: rnd(0.45, 0.6) + t, at: t, lp: 6000 });
      t += gap;
      gap = Math.max(0.009, gap * 0.86);
    }
    this._noise(out, { dur: 0.42, freq: 500, q: 1, gain: 0.35, sweep: 8, attack: 0.3 });
    this._tone(out, { freq: 300, slide: 5, dur: 0.42, gain: 0.05, type: 'sawtooth', attack: 0.3 });
    this._noise(out, { dur: 0.06, freq: 5000, q: 1, gain: 0.6, type: 'highpass', at: 0.42 }); // snap
    this._play(out, pick(this.bank.clank), { gain: 0.5, rate: 1.1, at: 0.46 }); // lands in the stadium
    this._play(out, pick(this.bank.ring), { gain: 0.25, rate: 1.2, at: 0.46 });
  }

  burst(pos) {
    if (!this.ctx) return;
    if (this.samples?.burst) {
      this._sample('burst', pos);
      // 3-5 debris clinks 30-120 ms apart, on the audio clock (no setTimeout)
      let t = 0.03 + Math.random() * 0.09;
      for (let i = 0, n = 3 + Math.floor(Math.random() * 3); i < n; i++, t += 0.03 + Math.random() * 0.09) {
        this._sample('burst_debris', { x: pos.x + (Math.random() - 0.5) * 2, y: pos.y, z: pos.z + (Math.random() - 0.5) * 2 }, { at: t, gainDb: -Math.random() * 3 });
      }
      this.duck(0.5, 0.4);
      this.duckMusic(-8, 1.8);
      return;
    }
    const B = this.bank;
    const out = this._out(pos, 1.6);
    this._noise(out, { dur: 0.1, freq: 2200, q: 0.4, gain: 1.2 }); // crack
    this._play(out, pick(B.clank), { gain: 1, rate: 0.75 });
    this._play(out, pick(B.ring), { gain: 0.6, rate: 0.85 });
    this._play(out, pick(B.ring), { gain: 0.35, rate: 1.4, at: 0.015 });
    this._tone(out, { freq: 62, slide: 0.4, dur: 1.6, gain: 1, attack: 0.005 }); // sub drop
    this._noise(out, { dur: 1.2, freq: 240, q: 0.6, gain: 0.8, type: 'lowpass' }); // roar
    this._noise(out, { dur: 0.7, freq: 1800, q: 0.8, gain: 0.4, sweep: 0.12 }); // air blast falling away
    for (let i = 0; i < 7; i++) this._play(out, pick(B.tick), { gain: 0.35, rate: rnd(0.7, 1.4), at: Math.random() * 0.06 }); // shatter
    this._play(out, B.sparks[0], { gain: 0.6, hp: 1200 });
    this._play(out, B.debris[0], { gain: 0.7, rate: rnd(0.9, 1.1), at: 0.08 });
    this._play(out, B.debris[1], { gain: 0.5, rate: rnd(0.8, 1), at: 0.2 });
    this.duck(0.85, 1.4);
  }

  critical() {
    if (!this.ctx) return;
    if (this.samples?.critical) return void this._sample('critical', null);
    const out = this._out(null, 0.6);
    this._play(out, pick(this.bank.ring), { gain: 0.3, rate: 1.55 });
    this._tone(out, { freq: 1568, dur: 0.25, gain: 0.08, type: 'triangle' });
    this._tone(out, { freq: 2349, dur: 0.4, gain: 0.07, type: 'triangle', at: 0.05 });
  }

  combo(n) {
    if (!this.ctx) return;
    // each extra hit in the chain rings a semitone higher (capped)
    if (this.samples?.combo) return void this._sample('combo', null, { detune: 100 * Math.min(10, Math.max(0, n - 2)) });
    const out = this._out(null, 0.3);
    this._play(out, pick(this.bank.tick), { gain: 0.25, rate: 0.7 * Math.pow(1.0595, Math.min(12, n * 2)) });
  }

  // ---------------------------------------------------------------- loops
  // wind roar that grows with the player's speed: the "rush"
  rush(speed) {
    if (!this.ctx) return;
    if (this.samples?.rush_loop) {
      const t = this.ctx.currentTime;
      if (!this.rushS) this.rushS = this._loopVoice('rush_loop', Math.floor(Math.random() * 2), this.loopBus, false);
      const R = this.rushS;
      const dt = Math.min(0.1, Math.max(0, t - (R.t ?? t)));
      R.t = t;
      const k = Math.max(0, Math.min(1, (speed - 22) / 30)); // only at real speed
      R.k = follow(R.k ?? 0, k * k, dt, ENV.rushUp, ENV.rushDown);
      // listener fatigue: the longer the wind keeps going, the further it fades (to -8 dB after ~6 s)
      R.on = R.k > 0.05 ? (R.on ?? 0) + dt : Math.max(0, (R.on ?? 0) - dt * 2);
      const tired = Math.max(0.4, 1 - Math.max(0, R.on - 2) / 7);
      R.g.gain.setTargetAtTime(this.dbg.mute.has(4) ? 0 : R.base * RUSH_GAIN * R.k * tired, t, 0.05);
      R.src.playbackRate.setTargetAtTime(this.rate, t, 0.05); // fixed pitch: no whoop on knockbacks
      if (this.rushV) this.rushV.g.gain.setTargetAtTime(0, t, 0.1); // synth wind off
      return;
    }
    const c = this.ctx, t = c.currentTime;
    let R = this.rushV;
    if (!R) {
      const n = c.createBufferSource();
      n.buffer = this.noise;
      n.loop = true;
      const bp = c.createBiquadFilter();
      bp.type = 'bandpass';
      bp.Q.value = 0.7;
      const hp = c.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 6000;
      const g = c.createGain();
      g.gain.value = 0;
      const hg = c.createGain();
      hg.gain.value = 0.25;
      n.connect(bp).connect(g);
      n.connect(hp).connect(hg).connect(g);
      g.connect(this.loopBus);
      n.start();
      R = this.rushV = { bp, g, n };
    }
    const k = Math.max(0, Math.min(1, (speed - 14) / 34));
    R.bp.frequency.setTargetAtTime((350 + speed * 28) * this.rate, t, 0.08);
    R.g.gain.setTargetAtTime(k * k * 0.24, t, 0.1);
  }

  // per-top spin voice
  whir(id, pos, spinRad, blades, speed, onFloor = true) {
    if (!this.ctx) return;
    if (this.samples?.spin_loop) return this._spinLoops(id, pos, spinRad, speed, onFloor);
    const c = this.ctx;
    let w = this.whirs.get(id);
    if (!w) {
      const p = c.createPanner();
      p.panningModel = 'equalpower';
      p.distanceModel = 'inverse';
      p.refDistance = 3;
      p.rolloffFactor = 1.2;
      const out = c.createGain();
      out.gain.value = 0;
      out.connect(p).connect(this.loopBus);
      const vs = c.createGain();
      vs.gain.value = 0.25;
      p.connect(vs).connect(this.verbSend);
      // blade-pass AM
      const am = c.createGain();
      am.gain.value = 0.75;
      const lfo = c.createOscillator();
      const lfoGain = c.createGain();
      lfoGain.gain.value = 0.25;
      lfo.connect(lfoGain).connect(am.gain);
      am.connect(out);
      // metallic singing: two partials, each a beating pair
      const sing = [];
      for (const [mul, g] of [[1, 0.16], [2.76, 0.07]]) {
        for (const det of [0, 1]) {
          const o = c.createOscillator();
          const og = c.createGain();
          og.gain.value = g;
          o.connect(og).connect(am);
          sing.push({ o, mul, det });
        }
      }
      // body hum
      const hum = c.createOscillator();
      hum.type = 'triangle';
      const hg = c.createGain();
      hg.gain.value = 0.18;
      hum.connect(hg).connect(am);
      // air: whirring noise; tip hiss
      const n = c.createBufferSource();
      n.buffer = this.noise;
      n.loop = true;
      const nf = c.createBiquadFilter();
      nf.type = 'bandpass';
      nf.Q.value = 1.1;
      const ng = c.createGain();
      ng.gain.value = 0.55;
      n.connect(nf).connect(ng).connect(am);
      const hp = c.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 5500;
      const hsg = c.createGain();
      hsg.gain.value = 0.2;
      n.connect(hp).connect(hsg).connect(out);
      const nodes = [lfo, hum, n, ...sing.map((x) => x.o)];
      nodes.forEach((x) => x.start());
      w = { p, out, lfo, sing, hum, nf, hsg, nodes, beat: 1.5 + Math.random() * 2.5 };
      this.whirs.set(id, w);
    }
    const t = c.currentTime;
    const frac = Math.min(1, Math.max(0, spinRad / 72));
    const r = this.rate * (1 + Math.min(0.12, speed * 0.003)); // a touch higher when it's flying
    w.p.positionX.setTargetAtTime(pos.x, t, 0.03);
    w.p.positionY.setTargetAtTime(pos.y, t, 0.03);
    w.p.positionZ.setTargetAtTime(pos.z, t, 0.03);
    w.lfo.frequency.setTargetAtTime(Math.max(2, ((spinRad * blades) / (Math.PI * 2)) * 0.5) * this.rate, t, 0.05);
    const f0 = 420 + frac * 1250;
    for (const s of w.sing) s.o.frequency.setTargetAtTime((f0 * s.mul + s.det * w.beat * s.mul) * r, t, 0.05);
    w.hum.frequency.setTargetAtTime((60 + frac * 150) * r, t, 0.05);
    w.nf.frequency.setTargetAtTime((800 + frac * 2600 + speed * 40) * r, t, 0.05);
    w.hsg.gain.setTargetAtTime(0.08 + Math.min(0.3, speed * 0.008), t, 0.08);
    w.out.gain.setTargetAtTime(spinRad > 1 ? 0.045 + frac * 0.1 + Math.min(0.06, speed * 0.0015) : 0, t, 0.08);
  }

  // per-top spin voice from the baked loops: pitch + brightness follow RPM, the tip grind follows ground speed
  _spinLoops(id, pos, spinRad, speed, onFloor) {
    const t = this.ctx.currentTime;
    let v = this.loops.get(id);
    if (!v) {
      v = { spin: this._loopVoice('spin_loop', id, this.loopBus), tip: this.samples.tip_grind ? this._loopVoice('tip_grind', id + 1, this.loopBus) : null };
      this.loops.set(id, v);
    }
    const dt = Math.min(0.1, Math.max(0, t - (v.t ?? t)));
    v.t = t;
    // smoothed spin: a clash tilting the axis briefly lowers the measured spin; don't let the pitch follow that
    // launch: jump straight up (no rising glide); spin lost in hits: sink slowly so it never "whoops"
    v.spinS = v.spinS === undefined || spinRad > v.spinS ? spinRad : follow(v.spinS, spinRad, dt, ENV.spinDown, ENV.spinDown);
    const rpm = Math.min(1, Math.max(0, v.spinS / 72));
    const alive = spinRad > 10; // silent during the pre-launch idle spin (3 rad/s): the loop fades in at launch
    for (const L of [v.spin, v.tip]) {
      if (!L) continue;
      L.p.positionX.setTargetAtTime(pos.x, t, 0.03);
      L.p.positionY.setTargetAtTime(pos.y, t, 0.03);
      L.p.positionZ.setTargetAtTime(pos.z, t, 0.03);
    }
    const S = v.spin;
    S.src.playbackRate.setTargetAtTime(Math.min(1.6, Math.max(0.6, 0.6 + rpm)) * this.rate, t, 0.1);
    S.src.detune.setTargetAtTime(S.detune, t, 0.05);
    S.lp.frequency.setTargetAtTime(800 * 2 ** (rpm * 4), t, 0.1);
    S.g.gain.setTargetAtTime(alive && !this.dbg.mute.has(2) ? S.base * SPIN_GAIN * (0.45 + 0.55 * rpm) : 0, t, 0.08);
    if (v.tip) {
      const T = v.tip;
      const target = alive && onFloor ? Math.min(1, Math.max(0, (speed - 6) / 30)) ** 1.5 : 0; // only when it's really moving
      v.tipK = follow(v.tipK ?? 0, target, dt, ENV.tipUp, ENV.tipDown);
      T.src.playbackRate.setTargetAtTime(this.rate, t, 0.05); // fixed pitch: no whoop on knockbacks
      T.g.gain.setTargetAtTime(this.dbg.mute.has(3) ? 0 : T.base * TIP_GAIN * v.tipK, t, 0.03);
    }
  }

  stopWhirs() {
    for (const v of this.loops.values()) {
      this._stopLoop(v.spin);
      this._stopLoop(v.tip);
    }
    this.loops.clear();
    for (const w of this.whirs.values()) {
      w.out.gain.value = 0;
      w.nodes.forEach((n) => n.stop());
    }
    this.whirs.clear();
    this.lockGrindStop();
    if (this.rushV) this.rushV.g.gain.value = 0;
    if (this.rushS) this.rushS.g.gain.setTargetAtTime(0, this.ctx.currentTime, 0.05);
  }
}
