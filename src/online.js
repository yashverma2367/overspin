// Online menu: room list, host / join by code, and the lobby. The match itself is wired in main.js.
// Roles: net.role = null (offline) | 'host' | 'guest'. Lobby players: { id, name, bey, spinDir, ready, host }
// (the host is id 0). Up to MAX_PLAYERS people; a match needs 2 or more, no bots.
import { NetHost, NetGuest } from './net/session.js';
import { listRooms, netConfigured } from './net/signal.js';
import { MAX_PLAYERS } from './net/config.js';
import { BEYS } from './beydata.js';

const $ = (id) => document.getElementById(id);
const NAME_KEY = 'overspin.name';
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const colorOf = (bey) => '#' + (BEYS[bey]?.colors.clear ?? 0xffffff).toString(16).padStart(6, '0');
const cleanName = (s) => String(s || '').replace(/[^\p{L}\p{N} _-]/gu, '').trim().slice(0, 12).toUpperCase();

export const net = {
  role: null,
  host: null, // NetHost
  guest: null, // NetGuest
  myId: 0,
  code: '',
  isPublic: true,
  players: [],
  target: 5, // points to win
  phase: 'off', // off | browse | lobby | match
};

let ctx = null;
let listTimer = null;

// ctx: { myPick(): {bey, spinDir}, startMatch(players, target), onHostMsg(peer, msg), onInput(peer, msg),
//        onPlayerLeft(id), onGuestMsg(msg), onSnap(snap), leftRoom(reason), unlock() }
export function initOnline(c) {
  ctx = c;
  $('olName').value = localStorage.getItem(NAME_KEY) || '';
  $('olName').oninput = () => localStorage.setItem(NAME_KEY, cleanName($('olName').value));
  $('olHostPub').onclick = () => hostRoom(true);
  $('olHostPriv').onclick = () => hostRoom(false);
  $('olJoin').onclick = () => joinRoom($('olCode').value);
  $('olCode').onkeydown = (e) => e.key === 'Enter' && joinRoom($('olCode').value);
  $('olBack').onclick = () => closeOnline();
  $('olLeave').onclick = () => leaveRoom();
  $('olReady').onclick = () => toggleReady();
  $('olStart').onclick = () => startMatch();
}

function myName() {
  const n = cleanName($('olName').value);
  return n || 'BLADER';
}

// ---------------------------------------------------------------- screens
export function openOnline() {
  document.body.classList.add('online');
  net.phase = 'browse';
  show('browse');
  if (!netConfigured()) {
    $('olList').innerHTML = `<p class="ol-empty">Online play needs the database URL in <code>src/net/config.js</code>.</p>`;
    return;
  }
  refreshList();
  clearInterval(listTimer);
  listTimer = setInterval(refreshList, 3000);
}
export function closeOnline() {
  clearInterval(listTimer);
  document.body.classList.remove('online');
  net.phase = 'off';
}
function show(which) {
  $('olBrowse').classList.toggle('hidden', which !== 'browse');
  $('olLobby').classList.toggle('hidden', which !== 'lobby');
  $('olStatus').classList.toggle('hidden', which !== 'status');
}
function status(text, isError = false) {
  show('status');
  $('olStatus').innerHTML = `<p class="${isError ? 'err' : ''}">${esc(text)}</p>${isError ? '<button class="ol-btn" id="olStatusBack">Back</button>' : ''}`;
  if (isError) $('olStatusBack').onclick = () => openOnline();
}

async function refreshList() {
  if (net.phase !== 'browse' || document.hidden) return;
  try {
    const rooms = await listRooms();
    if (net.phase !== 'browse') return;
    const el = $('olList');
    if (!rooms.length) {
      el.innerHTML = `<p class="ol-empty">No open rooms right now. Host one and share the code.</p>`;
      return;
    }
    el.innerHTML = rooms
      .map((r) => {
        const full = r.players >= r.max;
        const live = r.state === 'match';
        return `<button class="ol-room" data-code="${esc(r.code)}" ${full ? 'disabled' : ''}>
          <b>${esc(r.name)}</b><span class="ol-n">${r.players} / ${r.max}</span>
          <small>${live ? 'Match in progress, you join the next one' : 'In the lobby'}</small></button>`;
      })
      .join('');
    for (const b of el.querySelectorAll('.ol-room')) b.onclick = () => joinRoom(b.dataset.code);
  } catch (e) {
    $('olList').innerHTML = `<p class="ol-empty err">${esc(e.message)}</p>`;
  }
}

// ---------------------------------------------------------------- host
async function hostRoom(isPublic) {
  ctx.unlock();
  clearInterval(listTimer);
  status('Opening a room...');
  const name = myName();
  const host = new NetHost({
    onJoin: (peer, hello) => hostJoin(peer, hello),
    onLeave: (peer) => hostLeave(peer),
    onMsg: (peer, msg) => hostMsg(peer, msg),
    onInput: (peer, msg) => ctx.onInput(peer, msg),
  });
  try {
    net.code = await host.open({ roomName: `${name}'s room`, hostName: name, isPublic });
  } catch (e) {
    host.close();
    return status(e.message, true);
  }
  net.role = 'host';
  net.host = host;
  net.isPublic = isPublic;
  net.myId = 0;
  const pick = ctx.myPick();
  net.players = [{ id: 0, name, bey: pick.bey, spinDir: pick.spinDir, ready: true, host: true }];
  net.phase = 'lobby';
  renderLobby();
  // fresh pings in the lobby list
  const pings = setInterval(() => {
    if (net.host !== host) return clearInterval(pings);
    if (net.phase === 'lobby') syncLobby(false);
  }, 3000);
}

function uniqueName(name) {
  const taken = new Set(net.players.map((p) => p.name));
  if (!taken.has(name)) return name;
  for (let i = 2; ; i++) if (!taken.has(`${name.slice(0, 9)} ${i}`)) return `${name.slice(0, 9)} ${i}`;
}

function hostJoin(peer, hello) {
  if (net.players.length >= MAX_PLAYERS) return net.host.kick(peer.id);
  const bey = BEYS[hello.bey] ? hello.bey : 'razorFang';
  net.players.push({ id: peer.id, name: uniqueName(cleanName(hello.name) || 'BLADER'), bey, spinDir: hello.spinDir === -1 ? -1 : 1, ready: false, waiting: net.phase === 'match' });
  syncLobby();
}
function hostLeave(peer) {
  net.players = net.players.filter((p) => p.id !== peer.id);
  ctx.onPlayerLeft(peer.id);
  syncLobby();
}
function hostMsg(peer, msg) {
  const p = net.players.find((q) => q.id === peer.id);
  if (!p) return;
  if (msg.t === 'pick') {
    if (BEYS[msg.bey]) p.bey = msg.bey;
    p.spinDir = msg.spinDir === -1 ? -1 : 1;
    syncLobby();
  } else if (msg.t === 'ready') {
    p.ready = !!msg.on;
    syncLobby();
  } else ctx.onHostMsg(peer, msg);
}
// host: push the lobby to everyone and to the room list
export function syncLobby(listToo = true) {
  if (net.role !== 'host') return;
  for (const p of net.players) {
    const peer = net.host.peers.get(p.id);
    p.ping = peer ? Math.round(peer.rtt * 1000) : 0;
  }
  net.host.broadcast({ t: 'lobby', players: net.players, target: net.target, phase: net.phase, code: net.code });
  if (listToo) net.host.room?.update({ players: net.players.length, state: net.phase === 'match' ? 'match' : 'lobby', mode: net.players.length > 2 ? 'ffa' : 'duel' });
  if (net.phase === 'lobby') renderLobby();
}

function startMatch() {
  if (net.role !== 'host') return;
  const ready = net.players.filter((p) => p.ready || p.host);
  if (net.players.length < 2 || ready.length < net.players.length) return;
  net.phase = 'match';
  for (const p of net.players) p.waiting = false;
  syncLobby();
  ctx.startMatch(net.players.map((p) => ({ ...p })), net.target);
}

// host: the match is over, everyone back to the lobby
export function backToLobby() {
  if (net.role !== 'host') return;
  net.phase = 'lobby';
  for (const p of net.players) p.ready = !!p.host;
  syncLobby();
}

// ---------------------------------------------------------------- guest
async function joinRoom(code) {
  ctx.unlock();
  if (!String(code).trim()) return;
  clearInterval(listTimer);
  const guest = new NetGuest({
    onMsg: (msg) => guestMsg(msg),
    onSnap: (snap) => ctx.onSnap(snap),
    onClose: (reason) => {
      if (net.guest !== guest) return;
      resetNet();
      ctx.leftRoom(reason);
    },
  });
  try {
    await guest.join(code, myName(), (s) => status(s), ctx.myPick());
  } catch (e) {
    return status(e.message, true);
  }
  net.role = 'guest';
  net.guest = guest;
  net.code = guest.code;
  status('Joined. Waiting for the lobby...');
}

function guestMsg(msg) {
  if (msg.t === 'welcome') {
    net.myId = msg.id;
    return;
  }
  if (msg.t === 'lobby') {
    net.players = msg.players;
    net.target = msg.target;
    net.code = msg.code || net.code;
    const was = net.phase;
    if (msg.phase === 'lobby' || net.players.find((p) => p.id === net.myId)?.waiting) {
      net.phase = 'lobby';
      if (was === 'match') ctx.leftMatch?.();
      renderLobby();
    }
    return;
  }
  ctx.onGuestMsg(msg);
}
export function guestInMatch() {
  net.phase = 'match';
}

function toggleReady() {
  if (net.role !== 'guest') return;
  const me = net.players.find((p) => p.id === net.myId);
  if (!me) return;
  me.ready = !me.ready;
  net.guest.send({ t: 'ready', on: me.ready });
  renderLobby();
}

// the top picker on the menu changed
export function onPickChanged() {
  if (net.phase !== 'lobby') return;
  const pick = ctx.myPick();
  if (net.role === 'guest') net.guest.send({ t: 'pick', bey: pick.bey, spinDir: pick.spinDir });
  if (net.role === 'host') {
    Object.assign(net.players[0], pick);
    syncLobby();
  }
}

export function leaveRoom() {
  if (net.role === 'host') net.host.close();
  if (net.role === 'guest') net.guest.leave();
  resetNet();
  openOnline();
}
function resetNet() {
  net.role = null;
  net.host = null;
  net.guest = null;
  net.players = [];
  net.phase = 'off';
}
// Esc / menu during a match
export function quitOnline() {
  if (!net.role) return;
  if (net.role === 'host') net.host.close();
  if (net.role === 'guest') net.guest.leave();
  resetNet();
}

// ---------------------------------------------------------------- lobby view
function renderLobby() {
  show('lobby');
  const host = net.role === 'host';
  $('olCodeShow').textContent = net.code;
  $('olWho').textContent = host ? (net.isPublic ? 'Public room: listed for everyone, or share the code' : 'Private room: share the code') : 'Share the code to bring friends';
  $('olPlayers').innerHTML = net.players
    .map((p) => {
      const me = p.id === net.myId;
      const state = p.host ? 'Host' : p.waiting ? 'Joins next match' : p.ready ? 'Ready' : 'Not ready';
      return `<li style="--tc:${colorOf(p.bey)}" class="${p.ready || p.host ? 'ok' : ''}">
        <i></i><b>${esc(p.name)}${me ? ' <em>(you)</em>' : ''}</b>
        <span>${esc(BEYS[p.bey]?.name ?? '')}${p.spinDir === -1 ? ', left spin' : ''}</span>
        <small>${state}${!p.host && p.ping ? `, ${p.ping} ms` : ''}</small>
        ${host && !p.host ? `<button class="ol-kick" data-id="${p.id}" aria-label="Remove ${esc(p.name)}">Remove</button>` : ''}</li>`;
    })
    .join('');
  for (const b of $('olPlayers').querySelectorAll('.ol-kick')) b.onclick = () => net.host.kick(Number(b.dataset.id));
  $('olCount').textContent = `${net.players.length} / ${MAX_PLAYERS} players`;
  // points to win: the host picks, everyone sees it
  const seg = $('olTarget');
  seg.innerHTML = '';
  for (const n of [3, 5, 7]) {
    const b = document.createElement('button');
    b.innerHTML = `<span>${n}</span>`;
    b.setAttribute('aria-pressed', String(net.target === n));
    b.disabled = !host;
    b.onclick = () => {
      net.target = n;
      syncLobby();
    };
    seg.appendChild(b);
  }
  const allReady = net.players.every((p) => p.ready || p.host);
  $('olStart').classList.toggle('hidden', !host);
  $('olReady').classList.toggle('hidden', host);
  $('olStart').disabled = net.players.length < 2 || !allReady;
  $('olStart').textContent = net.players.length < 2 ? 'Waiting for players' : allReady ? 'Start match' : 'Waiting for ready';
  const me = net.players.find((p) => p.id === net.myId);
  $('olReady').textContent = me?.ready ? 'Not ready' : 'Ready';
  $('olReady').setAttribute('aria-pressed', String(!!me?.ready));
}

// show a problem (lost connection, room closed) on the online screen
export function onlineError(text) {
  status(text, true);
}
