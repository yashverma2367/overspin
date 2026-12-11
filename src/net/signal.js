// Rooms over the Firebase Realtime Database REST API (no SDK, no sign-in).
//   overspin/lobby/<CODE>              public room list entry (public rooms only), refreshed every 10 s
//   overspin/signal/<CODE>             { open, created, v }
//   overspin/signal/<CODE>/joins/<id>  { name, offer }  written by a joiner; the host writes .../answer
// The joiner creates the WebRTC offer, the host answers. ICE is gathered up front (non-trickle), so
// each side writes exactly one message. The host listens with a server-sent-events stream.
import { FIREBASE_DB_URL, NET_ROOT, TURN_SERVERS, PROTOCOL_VERSION, MAX_PLAYERS } from './config.js';

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no I/O/0/1
const STUN = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
const STALE_MS = 30000; // a room not refreshed for this long is gone
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const netConfigured = () => !!FIREBASE_DB_URL;

async function rest(path, method = 'GET', body, keepalive = false) {
  if (!FIREBASE_DB_URL) throw new Error('Online play is not set up yet (src/net/config.js has no database URL).');
  const res = await fetch(`${FIREBASE_DB_URL}/${NET_ROOT}/${path}.json`, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    keepalive,
  });
  if (!res.ok) throw new Error(`Room server refused the request (${method} ${res.status}). Check the database rules.`);
  return res.json();
}

export function newPeerConnection() {
  return new RTCPeerConnection({ iceServers: [...STUN, ...TURN_SERVERS] });
}

function gathered(pc, ms = 4000) {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    const check = () => pc.iceGatheringState === 'complete' && done();
    const done = () => {
      pc.removeEventListener('icegatheringstatechange', check);
      resolve();
    };
    pc.addEventListener('icegatheringstatechange', check);
    setTimeout(done, ms);
  });
}

// ---------------------------------------------------------------- room list
export async function listRooms() {
  const all = (await rest('lobby')) || {};
  const now = Date.now();
  const rooms = [];
  for (const [code, r] of Object.entries(all)) {
    if (!r || typeof r !== 'object') continue;
    const age = now - (r.updatedAt || 0);
    // long-dead entries (host closed the tab without cleaning up): anyone may clear them
    if (age > STALE_MS * 4) rest(`lobby/${code}`, 'DELETE').catch(() => {});
    if (age > STALE_MS || r.v !== PROTOCOL_VERSION) continue;
    rooms.push({ code, ...r });
  }
  return rooms.sort((a, b) => (a.state === b.state ? b.players - a.players : a.state === 'lobby' ? -1 : 1));
}

// ---------------------------------------------------------------- host
// onPeer(pc, name, joinId) runs for every joiner once the answer is written
export async function hostRoom({ name, host, isPublic, onPeer }) {
  let code = '';
  for (let tries = 0; tries < 8; tries++) {
    code = Array.from({ length: 5 }, () => CODE_CHARS[(Math.random() * CODE_CHARS.length) | 0]).join('');
    if (!(await rest(`signal/${code}`))) break;
  }
  await rest(`signal/${code}`, 'PUT', { open: true, created: Date.now(), v: PROTOCOL_VERSION });

  const meta = { name: String(name).slice(0, 24), host: String(host).slice(0, 16), mode: 'ffa', players: 1, max: MAX_PLAYERS, state: 'lobby', v: PROTOCOL_VERSION };
  const publish = () => isPublic && rest(`lobby/${code}`, 'PUT', { ...meta, updatedAt: { '.sv': 'timestamp' } }).catch((e) => console.warn('[net] room list', e));
  await publish();
  const beat = setInterval(publish, 10000);

  const handled = new Set();
  const handle = async (id, join) => {
    if (handled.has(id) || !join || !join.offer || join.answer) return;
    handled.add(id);
    const pc = newPeerConnection();
    await pc.setRemoteDescription({ type: 'offer', sdp: join.offer });
    await pc.setLocalDescription(await pc.createAnswer());
    await gathered(pc);
    await rest(`signal/${code}/joins/${id}/answer`, 'PUT', pc.localDescription.sdp);
    onPeer(pc, String(join.name || 'Guest').slice(0, 16), id);
  };
  const es = new EventSource(`${FIREBASE_DB_URL}/${NET_ROOT}/signal/${code}/joins.json`);
  const onEvent = (e) => {
    const { path, data } = JSON.parse(e.data);
    if (!data) return;
    if (path === '/') for (const [id, j] of Object.entries(data)) handle(id, j).catch(console.warn);
    else if (path.split('/').length === 2) handle(path.split('/')[1], data).catch(console.warn);
  };
  es.addEventListener('put', onEvent);
  es.addEventListener('patch', onEvent);

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    clearInterval(beat);
    es.close();
    rest(`signal/${code}`, 'DELETE', undefined, true).catch(() => {});
    if (isPublic) rest(`lobby/${code}`, 'DELETE', undefined, true).catch(() => {});
  };
  addEventListener('pagehide', close, { once: true });
  return {
    code,
    isPublic,
    // players / state changed: refresh the list entry right away (and the open flag for joiners)
    update(patch) {
      const wasOpen = meta.players < MAX_PLAYERS;
      Object.assign(meta, patch);
      const open = meta.players < MAX_PLAYERS;
      if (open !== wasOpen) rest(`signal/${code}/open`, 'PUT', open).catch(() => {});
      publish();
    },
    close,
  };
}

// ---------------------------------------------------------------- join
// Throws a readable Error. status(text) reports progress for the join screen.
export async function joinRoom(codeIn, name, status = () => {}) {
  const code = String(codeIn).trim().toUpperCase();
  if (!/^[A-Z0-9]{5}$/.test(code)) throw new Error('Room codes are 5 letters or numbers.');
  status('Finding room...');
  const room = await rest(`signal/${code}`);
  if (!room) throw new Error(`No room called ${code}. Check the code.`);
  if (room.v !== PROTOCOL_VERSION) throw new Error('That host is on a different version of the game. Both of you refresh the page.');
  if (!room.open) throw new Error('That room is full.');

  const pc = newPeerConnection();
  const ctl = pc.createDataChannel('ctl', { ordered: true });
  const fast = pc.createDataChannel('fast', { ordered: false, maxRetransmits: 0 });
  ctl.binaryType = fast.binaryType = 'arraybuffer';
  await pc.setLocalDescription(await pc.createOffer());
  await gathered(pc);

  const id = Math.random().toString(36).slice(2, 10);
  status('Waiting for the host...');
  await rest(`signal/${code}/joins/${id}`, 'PUT', { name, offer: pc.localDescription.sdp });
  let answer = null;
  for (let t = 0; t < 40 && !answer; t++) {
    await sleep(500);
    answer = await rest(`signal/${code}/joins/${id}/answer`);
  }
  if (!answer) {
    pc.close();
    rest(`signal/${code}/joins/${id}`, 'DELETE').catch(() => {});
    throw new Error('The host did not answer. Their game may have closed.');
  }
  status(TURN_SERVERS.length ? 'Connecting (direct or through the relay)...' : 'Connecting to the host...');
  await pc.setRemoteDescription({ type: 'answer', sdp: answer });
  const blocked = TURN_SERVERS.length
    ? 'Could not reach the host, even through the relay.'
    : 'Your network blocks direct connections to the host. Try another network, or add a TURN relay in src/net/config.js.';
  const open = (ch) =>
    new Promise((resolve, reject) => {
      if (ch.readyState === 'open') return resolve();
      ch.onopen = () => resolve();
      pc.addEventListener('iceconnectionstatechange', () => pc.iceConnectionState === 'failed' && reject(new Error(blocked)));
      setTimeout(() => reject(new Error(blocked)), 15000);
    });
  try {
    await Promise.all([open(ctl), open(fast)]);
  } catch (e) {
    pc.close();
    throw e;
  } finally {
    rest(`signal/${code}/joins/${id}`, 'DELETE').catch(() => {});
  }
  return { pc, ctl, fast, code };
}
