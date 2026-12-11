// Dev clip recorder: captures the game into a 1280x720 canvas (3D frame + the HTML calls/stickers
// redrawn on top, since HTML overlays aren't part of the WebGL canvas) plus the game's own audio,
// then POSTs the WebM to the dev server, which saves it in ./clips (see vite.config.js).
const W = 1280, H = 720;

export class ClipRecorder {
  constructor(glCanvas, audio) {
    this.gl = glCanvas;
    this.audio = audio;
    this.cv = document.createElement('canvas');
    this.cv.width = W;
    this.cv.height = H;
    this.g = this.cv.getContext('2d');
    this.rec = null;
    this.events = []; // { t (s since start), type, ... }
  }
  get recording() {
    return !!this.rec;
  }
  mark(type, extra = {}) {
    if (this.rec) this.events.push({ t: +((performance.now() - this.t0) / 1000).toFixed(2), type, ...extra });
  }
  start(name = 'clip') {
    this.name = name;
    const stream = this.cv.captureStream(60);
    const a = this.audio;
    if (a.ctx && a.limiter) {
      this.dest = a.ctx.createMediaStreamDestination();
      a.limiter.connect(this.dest);
      for (const tr of this.dest.stream.getAudioTracks()) stream.addTrack(tr);
    }
    const mime = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'].find((m) => MediaRecorder.isTypeSupported(m));
    this.chunks = [];
    this.rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 10_000_000, audioBitsPerSecond: 192_000 });
    this.rec.ondataavailable = (e) => e.data.size && this.chunks.push(e.data);
    this.rec.start(1000);
    this.t0 = performance.now();
    this.events = [];
  }
  async stop() {
    if (!this.rec) return null;
    const r = this.rec;
    this.rec = null;
    await new Promise((res) => {
      r.onstop = res;
      r.stop();
    });
    if (this.dest) this.audio.limiter.disconnect(this.dest);
    const blob = new Blob(this.chunks, { type: 'video/webm' });
    const res = await fetch(`/__clip?name=${encodeURIComponent(this.name)}`, { method: 'POST', body: blob });
    return { ...(await res.json()), events: this.events, seconds: +((performance.now() - this.t0) / 1000).toFixed(1) };
  }

  // called right after renderer.render() (same task, so the WebGL buffer is still valid)
  frame() {
    if (!this.rec) return;
    const g = this.g, src = this.gl;
    // cover-crop the game view into 16:9
    const sa = src.width / src.height, da = W / H;
    let sw = src.width, sh = src.height, sx = 0, sy = 0;
    if (sa > da) (sw = sh * da), (sx = (src.width - sw) / 2);
    else (sh = sw / da), (sy = (src.height - sh) / 2);
    g.drawImage(src, sx, sy, sw, sh, 0, 0, W, H);
    const cssW = innerWidth, cssH = innerHeight;
    const toX = (px) => ((px / cssW) * src.width - sx) * (W / sw);
    const toY = (py) => ((py / cssH) * src.height - sy) * (H / sh);
    const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
    const slantRect = (x, y, w, h, fill) => {
      g.save();
      g.translate(x + w / 2, y + h / 2);
      g.transform(1, 0, -0.21, 1, 0, 0); // skewX(-12deg)
      g.fillStyle = 'rgba(4,6,10,0.55)';
      g.fillRect(-w / 2 + 4, -h / 2 + 4, w, h);
      g.fillStyle = fill;
      g.fillRect(-w / 2, -h / 2, w, h);
      g.restore();
    };
    const text = (s, x, y, size, color, weight = 900, family = 'Big Shoulders Display', align = 'center') => {
      g.font = `${weight} ${size}px "${family}", sans-serif`;
      g.textAlign = align;
      g.textBaseline = 'middle';
      g.fillStyle = color;
      g.fillText(s, x, y);
    };
    // in-world stickers (CRITICAL, CLASH LOCK, ...)
    for (const el of document.querySelectorAll('#popups .popup')) {
      const r = el.getBoundingClientRect(), span = el.firstChild;
      if (!span) continue;
      const op = +getComputedStyle(el).opacity;
      if (op < 0.05) continue;
      g.globalAlpha = op;
      const big = el.classList.contains('big');
      const size = big ? 30 : 22;
      g.font = `900 ${size}px "Big Shoulders Display", sans-serif`;
      const w = g.measureText(span.textContent).width + 26;
      const cx = toX(r.left + r.width / 2), cy = toY(r.top + r.height / 2);
      slantRect(cx - w / 2, cy - size * 0.65, w, size * 1.3, getComputedStyle(el).getPropertyValue('--pc') || '#eeece6');
      text(span.textContent, cx, cy + 1, size, '#10151f');
      g.globalAlpha = 1;
    }
    // small banner (PERFECT LAUNCH, ...)
    const ban = document.getElementById('banner');
    if (ban && !ban.classList.contains('hidden')) {
      const t = document.getElementById('bannerTitle').textContent;
      const col = getComputedStyle(ban).getPropertyValue('--bc') || '#eeece6';
      g.font = '900 46px "Big Shoulders Display", sans-serif';
      const w = g.measureText(t).width + 50;
      slantRect(W / 2 - w / 2, H * 0.2, w, 60, col);
      text(t, W / 2, H * 0.2 + 31, 46, '#10151f');
    }
    // the finish call band
    const call = document.getElementById('call');
    if (call && !call.classList.contains('hidden')) {
      const t = document.getElementById('callTitle').textContent, sub = document.getElementById('callSub').textContent;
      const col = getComputedStyle(call).getPropertyValue('--cc') || '#ff3b3b';
      const cy = call.classList.contains('cine') ? H * 0.22 : H * 0.42;
      g.save();
      g.translate(W / 2, cy);
      g.rotate(-0.07);
      g.fillStyle = 'rgba(4,6,10,0.5)';
      g.fillRect(-W, -55 + 8, W * 2, 110);
      g.fillStyle = col;
      g.fillRect(-W, -55, W * 2, 110);
      g.rotate(0.07);
      g.transform(1, 0, -0.21, 1, 0, 0);
      text(t, 5, 5, 104, 'rgba(4,6,10,0.35)');
      text(t, 0, 0, 104, '#ffffff');
      g.restore();
      g.font = '600 26px "Barlow Semi Condensed", sans-serif';
      const w = g.measureText(sub).width + 44;
      slantRect(W / 2 - w / 2, cy + 82, w, 44, css('--slate') || '#1a2130');
      text(sub, W / 2, cy + 104, 26, '#eeece6', 600, 'Barlow Semi Condensed');
    }
    // watermark
    g.globalAlpha = 0.85;
    g.save();
    g.translate(W - 120, H - 34);
    g.transform(1, 0, -0.21, 1, 0, 0);
    text('OVERSPIN', 0, 0, 34, '#eeece6');
    g.restore();
    g.globalAlpha = 1;
  }
}
