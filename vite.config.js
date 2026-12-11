import { defineConfig } from 'vite';
import fs from 'node:fs';
import path from 'node:path';

// dev-only: the in-game clip recorder POSTs finished recordings here; they're saved to ./clips
const clipSaver = {
  name: 'clip-saver',
  configureServer(server) {
    server.middlewares.use('/__clip', (req, res) => {
      if (req.method !== 'POST') return res.writeHead(405).end();
      const name = (new URL(req.url, 'http://x').searchParams.get('name') || 'clip').replace(/[^a-z0-9_-]/gi, '_');
      const dir = path.resolve('clips');
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `${name}.webm`);
      const out = fs.createWriteStream(file);
      req.pipe(out);
      out.on('finish', () => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ file, bytes: fs.statSync(file).size })));
    });
  },
};

// dev-only: a tiny in-memory stand-in for the Firebase Realtime Database REST API (GET / PUT / DELETE
// on <path>.json, server timestamps, and server-sent-event streams), so online play can be tested
// across local tabs with ?fakedb, without touching the real database
const fakeDb = {
  name: 'fake-db',
  configureServer(server) {
    let root = {};
    const subs = new Set(); // { path: [..], res }
    const split = (p) => p.split('/').filter(Boolean);
    const get = (parts) => parts.reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), root) ?? null;
    const stamp = (v) => (v && typeof v === 'object' ? ('.sv' in v ? Date.now() : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, stamp(x)]))) : v);
    const set = (parts, v) => {
      if (!parts.length) return void (root = v ?? {});
      let o = root;
      for (const k of parts.slice(0, -1)) o = o[k] && typeof o[k] === 'object' ? o[k] : (o[k] = {});
      if (v == null) delete o[parts.at(-1)];
      else o[parts.at(-1)] = v;
    };
    const notify = (parts) => {
      for (const s of subs) {
        const a = s.path, n = Math.min(a.length, parts.length);
        if (a.slice(0, n).join('/') !== parts.slice(0, n).join('/')) continue;
        const rel = parts.length > a.length ? '/' + parts.slice(a.length).join('/') : '/';
        const data = parts.length > a.length ? get(parts) : get(a);
        s.res.write(`event: put\ndata: ${JSON.stringify({ path: rel, data })}\n\n`);
      }
    };
    server.middlewares.use('/__fakedb', (req, res) => {
      const url = new URL(req.url, 'http://x');
      const parts = split(url.pathname.replace(/\.json$/, ''));
      res.setHeader('access-control-allow-origin', '*');
      if (req.method === 'GET' && (req.headers.accept || '').includes('text/event-stream')) {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
        res.write(`event: put\ndata: ${JSON.stringify({ path: '/', data: get(parts) })}\n\n`);
        const sub = { path: parts, res };
        subs.add(sub);
        req.on('close', () => subs.delete(sub));
        return;
      }
      if (req.method === 'GET') return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(get(parts)));
      if (req.method === 'DELETE') {
        set(parts, null);
        notify(parts);
        return res.writeHead(200, { 'content-type': 'application/json' }).end('null');
      }
      if (req.method === 'PUT') {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
          const v = stamp(JSON.parse(body || 'null'));
          set(parts, v);
          notify(parts);
          res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(v));
        });
        return;
      }
      res.writeHead(405).end();
    });
  },
};

export default defineConfig({
  base: './',
  build: { target: 'es2022' },
  server: { port: 5199 },
  plugins: [clipSaver, fakeDb],
});
