// Host-based online sessions. The host's browser runs the only simulation; guests send their
// controls and draw what the host sends back.
// Two data channels per guest:
//   ctl  : reliable, ordered JSON (lobby, rounds, important events, pings)
//   fast : unreliable, unordered (snapshots host -> guest, controls guest -> host), so nothing
//          ever waits behind a lost packet
// Test bad networks on a guest with ?lag=120&jitter=40&loss=5 (ms, ms, %), applied both ways.
import { hostRoom, joinRoom } from './signal.js';
import { decodeSnapshot, MSG_SNAP } from './codec.js';

const now = () => performance.now() / 1000;
const params = new URLSearchParams(location.search);
const FAKE = { lag: Number(params.get('lag') || 0) / 1000, jitter: Number(params.get('jitter') || 0) / 1000, loss: Number(params.get('loss') || 0) / 100 };
const faking = FAKE.lag > 0 || FAKE.jitter > 0 || FAKE.loss > 0;

const sendJSON = (ch, m) => {
  if (ch && ch.readyState === 'open') ch.send(JSON.stringify(m));
};

// ====================================================================== host
export class NetHost {
  // cb: { onJoin(peer), onLeave(peer), onMsg(peer, msg), onInput(peer, msg) }
  constructor(cb) {
    this.cb = cb;
    this.peers = new Map(); // id -> peer
    this.room = null;
    this.nextId = 1;
  }

  async open({ roomName, hostName, isPublic }) {
    this.room = await hostRoom({ name: roomName, host: hostName, isPublic, onPeer: (pc, name) => this._onPeer(pc, name) });
    this.pinger = setInterval(() => {
      for (const p of this.peers.values()) sendJSON(p.ctl, { t: 'ping', c: now(), rtt: p.rtt });
    }, 1000);
    return this.room.code;
  }

  _onPeer(pc, name) {
    const peer = { id: this.nextId++, name, pc, ctl: null, fast: null, rtt: 0.08, joined: false, gone: false };
    pc.ondatachannel = (e) => {
      const ch = e.channel;
      ch.binaryType = 'arraybuffer';
      if (ch.label === 'ctl') {
        peer.ctl = ch;
        ch.onmessage = (m) => this._ctl(peer, JSON.parse(m.data));
        ch.onclose = () => this._gone(peer);
      } else {
        peer.fast = ch;
        ch.onmessage = (m) => {
          if (typeof m.data === 'string') this.cb.onInput(peer, JSON.parse(m.data));
        };
      }
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed' || pc.connectionState === 'disconnected') this._gone(peer);
    };
    this.peers.set(peer.id, peer);
  }

  _ctl(peer, msg) {
    if (msg.t === 'pong') {
      const rtt = now() - msg.c;
      peer.rtt = peer.rtt ? peer.rtt * 0.7 + rtt * 0.3 : rtt;
      return;
    }
    if (msg.t === 'hello' && !peer.joined) {
      peer.joined = true;
      sendJSON(peer.ctl, { t: 'welcome', id: peer.id });
      this.cb.onJoin(peer, msg);
      return;
    }
    if (msg.t === 'leave') return this._gone(peer);
    if (peer.joined) this.cb.onMsg(peer, msg);
  }

  _gone(peer) {
    if (peer.gone) return;
    peer.gone = true;
    this.peers.delete(peer.id);
    try {
      peer.pc.close();
    } catch {}
    if (peer.joined) this.cb.onLeave(peer);
  }

  send(peer, msg) {
    sendJSON(peer.ctl, msg);
  }
  broadcast(msg) {
    const s = JSON.stringify(msg);
    for (const p of this.peers.values()) if (p.joined && p.ctl?.readyState === 'open') p.ctl.send(s);
  }
  // snapshots: skip a peer whose channel is backed up (sending more would only add delay)
  broadcastFast(buf) {
    for (const p of this.peers.values()) {
      const ch = p.fast;
      if (p.joined && ch && ch.readyState === 'open' && ch.bufferedAmount < 32768) ch.send(buf);
    }
  }
  kick(id) {
    const p = this.peers.get(id);
    if (!p) return;
    sendJSON(p.ctl, { t: 'closed', reason: 'The host removed you from the room.' });
    setTimeout(() => this._gone(p), 200);
  }
  close(reason = 'The host closed the room.') {
    clearInterval(this.pinger);
    for (const p of [...this.peers.values()]) {
      sendJSON(p.ctl, { t: 'closed', reason });
      const pc = p.pc;
      setTimeout(() => pc.close(), 300);
    }
    this.peers.clear();
    this.room?.close();
    this.room = null;
  }
}

// ====================================================================== guest
export class NetGuest {
  // cb: { onMsg(msg), onSnap(snap), onClose(reason) }
  constructor(cb) {
    this.cb = cb;
    this.rtt = 0.08;
    this.closed = false;
    this.clock = new SnapClock();
  }

  async join(code, name, status, hello = {}) {
    const { pc, ctl, fast, code: c } = await joinRoom(code, name, status);
    this.pc = pc;
    this.ctl = ctl;
    this.fast = fast;
    this.code = c;
    ctl.onmessage = (m) => this._delay(() => this._ctl(JSON.parse(m.data)), true);
    fast.onmessage = (m) => {
      if (typeof m.data === 'string') return;
      if (faking && Math.random() < FAKE.loss) return;
      this._delay(() => {
        if (new Uint8Array(m.data)[0] !== MSG_SNAP) return;
        this.cb.onSnap(decodeSnapshot(m.data)); // arrival time = now (the clock reads it)
      }, false);
    };
    ctl.onclose = () => this._close('Lost the connection to the host.');
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') this._close('Lost the connection to the host.');
    };
    sendJSON(ctl, { t: 'hello', name, bey: hello.bey, spinDir: hello.spinDir });
  }

  // fake network conditions (testing): ordered messages keep their order
  _delay(fn, ordered) {
    if (!faking) return fn();
    let t = FAKE.lag / 2 + Math.random() * FAKE.jitter;
    if (ordered) {
      this._ordAt = Math.max(this._ordAt || 0, now() + t);
      t = this._ordAt - now();
    }
    setTimeout(fn, t * 1000);
  }

  _ctl(msg) {
    if (msg.t === 'ping') {
      if (msg.rtt) this.rtt = msg.rtt;
      this.send({ t: 'pong', c: msg.c });
      return;
    }
    if (msg.t === 'closed') return this._close(msg.reason);
    this.cb.onMsg(msg);
  }

  send(msg) {
    if (faking && msg.t === 'pong') return this._delayOut(() => sendJSON(this.ctl, msg), true);
    if (faking) return this._delayOut(() => sendJSON(this.ctl, msg), true);
    sendJSON(this.ctl, msg);
  }
  sendFast(msg) {
    if (!this.fast || this.fast.readyState !== 'open') return;
    const s = JSON.stringify(msg);
    if (!faking) return this.fast.send(s);
    if (Math.random() < FAKE.loss) return;
    this._delayOut(() => this.fast.readyState === 'open' && this.fast.send(s), false);
  }
  _delayOut(fn, ordered) {
    let t = FAKE.lag / 2 + Math.random() * FAKE.jitter;
    if (ordered) {
      this._outAt = Math.max(this._outAt || 0, now() + t);
      t = this._outAt - now();
    }
    setTimeout(fn, t * 1000);
  }

  _close(reason) {
    if (this.closed) return;
    this.closed = true;
    try {
      this.pc?.close();
    } catch {}
    this.cb.onClose(reason);
  }
  leave() {
    if (this.closed) return;
    sendJSON(this.ctl, { t: 'leave' });
    this.closed = true;
    const pc = this.pc;
    setTimeout(() => pc?.close(), 200);
  }
}

// ====================================================================== render clock
// Maps the host's sim time onto this machine's clock and picks how far behind to draw.
//  - offset: host sim time minus local time, taken from the snapshots that arrived FASTEST over the
//    last few seconds (the least-delayed ones), so a slow packet never drags the clock
//  - delay: one snapshot interval plus the recent worst lateness, so the next snapshot is almost
//    always already here when we need it (no guessing, so no rubberbanding). It grows quickly
//    when the network gets worse and shrinks slowly when it settles.
export class SnapClock {
  constructor() {
    this.samples = []; // [localTime, offset]
    this.offset = null;
    this.interval = 1 / 60;
    this.lastTime = null;
    this.late = 0.01;
    this.delay = 0.08;
    this.render = -Infinity;
  }
  arrive(simTime, local) {
    const off = simTime - local;
    this.samples.push([local, off]);
    while (this.samples.length && local - this.samples[0][0] > 3) this.samples.shift();
    let best = -Infinity;
    for (const s of this.samples) best = Math.max(best, s[1]);
    // a big jump forward (host hitch, round reset): take it at once; otherwise drift gently
    if (this.offset == null || Math.abs(best - this.offset) > 0.5) this.offset = best;
    else this.offset += (best - this.offset) * 0.1;
    const lateness = Math.max(0, this.offset - off);
    this.late = Math.max(lateness, this.late * 0.995); // decays over a few seconds
    if (this.lastTime != null && simTime > this.lastTime) {
      const gap = Math.min(0.2, simTime - this.lastTime);
      this.interval += (gap - this.interval) * 0.05;
    }
    if (this.lastTime == null || simTime > this.lastTime) this.lastTime = simTime;
  }
  reset() {
    this.samples = [];
    this.offset = null;
    this.lastTime = null;
    this.render = -Infinity;
  }
  // host sim time as of right now (no delay): for the launch beeps
  hostNow(local = now()) {
    return this.offset == null ? null : local + this.offset;
  }
  toLocal(simTime) {
    return this.offset == null ? null : simTime - this.offset;
  }
  // the sim time to draw this frame
  tick(dt, local = now()) {
    if (this.offset == null) return null;
    const target = Math.min(0.25, Math.max(0.035, this.interval * 1.25 + this.late + 0.01));
    if (target > this.delay) this.delay = Math.min(target, this.delay + dt * 0.25);
    else this.delay = Math.max(target, this.delay - dt * 0.04);
    const t = local + this.offset - this.delay;
    // never run backwards; a huge jump (new round, long stall) snaps
    if (t < this.render && this.render - t < 0.5) return this.render;
    this.render = t;
    return t;
  }
}
