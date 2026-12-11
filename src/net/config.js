// Online play config. Firebase Realtime Database is only used for the public room list and the
// WebRTC handshake; the match itself runs in the host's browser and goes peer-to-peer.
// The database URL is public client config, not a secret: the database rules protect it.
// Paths used: overspin/lobby/<CODE> (public list) and overspin/signal/<CODE> (handshake).

const DATABASE_URL = 'https://bender-sand-default-rtdb.asia-southeast1.firebasedatabase.app'; // e.g. https://your-project-default-rtdb.europe-west1.firebasedatabase.app
// dev only: ?fakedb uses an in-memory stand-in served by the Vite dev server (see vite.config.js)
const FAKE_DB = import.meta.env.DEV && new URLSearchParams(location.search).has('fakedb');
export const FIREBASE_DB_URL = FAKE_DB ? `${location.origin}/__fakedb` : DATABASE_URL;
export const NET_ROOT = 'overspin';
// Optional TURN relays for networks that block direct connections: [{ urls, username, credential }]
export const TURN_SERVERS = [];
export const PROTOCOL_VERSION = 1; // bump when the wire format changes: older hosts drop out of the list
export const MAX_PLAYERS = 10;
