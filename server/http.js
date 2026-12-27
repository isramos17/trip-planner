import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Store } from './store.js';
import { fail, HttpError } from './util.js';
import { parseListing } from '../shared/links.js';
import * as places from './adapters/places.js';
import { frankfurter } from './adapters/fx.js';
import { extraRoutes } from './routes-extra.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const CSP = "default-src 'self'; img-src 'self' data: blob: https://tile.openstreetmap.org; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const MAX = 1024 ** 3;

export function makeApp({ dir, adapters = {} }) {
  const A = { fx: frankfurter, geocoder: places.openMeteoGeocoder, ...adapters }; let store = new Store(dir);
  const app = { dir, A, get store() { return store; } };
  const S = () => store, view = tid => S().bundle(tid);
  // Fetch today's rate once per currency pair. Working offline just leaves the rate to be typed in.
  app.ensureRate = async (from, to) => {
    if (!from || from === to || S().settings().offline) return; const today = new Date().toISOString().slice(0, 10), key = `fx:${from}:${to}`;
    if (S().cacheGet(key, 0.5)?.today === today || Date.now() < (app.fxPause || 0)) return;
    try { const r = await A.fx.latest('EUR', [...new Set([from, to])].filter(c => c !== 'EUR')); for (const [q, v] of Object.entries(r.rates)) S().fx.save('EUR', q, v, r.source, r.dates?.[q] || r.date); S().cacheSet(key, { today }); } catch { app.fxPause = Date.now() + 6e5; /* offline: manual rate, retry in 10 minutes */ }
  };
  const R = [], on = (m, p, f) => R.push({ m, re: new RegExp('^' + p.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), f }); app.on = on;
  on('GET', '/api/ping', () => ({ tripPlanner: true }));
  on('GET', '/api/state', () => ({ trips: S().summaries(), settings: S().settings(), library: S().library(), dataFolder: dir, sources: app.sources() }));
  on('PUT', '/api/settings', ({ body }) => { S().saveSettings(body); return { settings: S().settings() }; });
  on('POST', '/api/trips', ({ body }) => ({ id: S().createTrip(body) }));
  on('GET', '/api/trips/:t', ({ p }) => view(p.t));
  on('PATCH', '/api/trips/:t', async ({ p, body }) => { S().updateTrip(p.t, body); if (body.currency) for (const c of Object.keys(await currencies(p.t))) await app.ensureRate(c, body.currency); return view(p.t); });
  const currencies = t => { const c = S().context(t), o = {}; for (const x of [...c.transport, ...c.stays, ...c.expenses, ...c.activities, ...c.budgetItems]) { if (x.currency) o[x.currency] = 1; if (x.price?.currency) o[x.price.currency] = 1; } return o; };
  on('DELETE', '/api/trips/:t', ({ p }) => { S().deleteTrip(p.t); return { ok: true }; });
  on('POST', '/api/trips/:t/duplicate', ({ p, body }) => ({ id: S().duplicateTrip(p.t, body.name) }));
  on('POST', '/api/trips/:t/prices', async ({ p, body }) => { const cur = S().trip(p.t).data.currency; if (body.currency && !body.fxRate) await app.ensureRate(body.currency, cur); const r = S().prices.add(p.t, body.type, body.optionId, body); return { ...view(p.t), result: r }; });
  on('POST', '/api/trips/:t/prices/:r/void', ({ p, body }) => { S().prices.void(p.t, p.r, body.reason); return view(p.t); });
  on('POST', '/api/trips/:t/select', ({ p, body }) => { S().select(p.t, body.optionId, body.on); return view(p.t); });
  on('POST', '/api/trips/:t/book', ({ p, body }) => { S().book(p.t, body.optionId, body); return view(p.t); });
  on('PUT', '/api/trips/:t/plan', ({ p, body }) => { S().setPlan(p.t, body); return view(p.t); });
  on('POST', '/api/trips/:t/undo', ({ p }) => { S().step(p.t, 'undo', 'redo'); return view(p.t); });
  on('POST', '/api/trips/:t/redo', ({ p }) => { S().step(p.t, 'redo', 'undo'); return view(p.t); });
  on('POST', '/api/trips/:t/itineraries', ({ p, body }) => { const i = S().saveItinerary(p.t, body); return { ...view(p.t), result: { id: i } }; });
  on('PATCH', '/api/trips/:t/itineraries/:i', ({ p, body }) => { S().patchItinerary(p.t, p.i, body); return view(p.t); });
  on('DELETE', '/api/trips/:t/itineraries/:i', ({ p }) => { S().deleteItinerary(p.t, p.i); return view(p.t); });
  on('POST', '/api/trips/:t/itineraries/:i/duplicate', ({ p }) => { S().duplicateItinerary(p.t, p.i); return view(p.t); });
  on('POST', '/api/trips/:t/itineraries/:i/restore', ({ p }) => { const r = S().restoreItinerary(p.t, p.i); return { ...view(p.t), result: r }; });
  on('POST', '/api/trips/:t/files', ({ p, q, raw }) => { S().addDocument(p.t, q, raw); return view(p.t); });
  on('GET', '/files/:f', ({ p, res }) => {
    const d = S().document(p.f), inline = /^(image\/(png|jpeg|gif|webp|avif)|application\/pdf)$/.test(d.mime); if (!fs.existsSync(d.path)) fail('The file is missing on disk', 404);
    res.writeHead(200, { 'content-type': inline ? d.mime : 'application/octet-stream', 'content-length': fs.statSync(d.path).size, 'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(d.name)}`, 'x-content-type-options': 'nosniff', 'cache-control': 'private, max-age=3600' }); fs.createReadStream(d.path).pipe(res);
  });
  on('GET', '/api/backup', ({ res }) => { const b = S().backup(); res.writeHead(200, { 'content-type': 'application/zip', 'content-length': b.length, 'content-disposition': `attachment; filename="trip-planner-backup-${new Date().toISOString().slice(0, 16).replace(/[T:]/g, '-')}.zip"` }); res.end(b); });
  on('POST', '/api/restore', ({ raw }) => S().restore(raw));
  on('POST', '/api/library/:k', ({ p, body }) => { S().saveLibrary(p.k, body); return { library: S().library() }; });
  on('DELETE', '/api/library/:i', ({ p }) => { S().deleteLibrary(p.i); return { library: S().library() }; });
  on('POST', '/api/parse-link', ({ body }) => parseListing(body.url));
  on('GET', '/api/search/cities', ({ q }) => places.searchCities(q.q, q.online !== '0' && !S().settings().offline, A.geocoder));
  on('GET', '/api/search/airports', ({ q }) => ({ results: places.searchAirports(q.q) }));
  on('GET', '/api/starter', ({ q }) => ({ info: places.starterInfo(q.name, { lat: +q.lat || null, lng: +q.lng }) }));
  on('GET', '/api/fx', async ({ q }) => { await app.ensureRate(q.from, q.to); return { rate: S().fx.rate(q.from, q.to) }; });
  extraRoutes(app, on, S, view);
  // Generic item routes come last so that named routes win.
  on('POST', '/api/trips/:t/:k', async ({ p, body }) => { const tb = S().table(p.k); if (tb === 'documents') fail('Upload files instead'); if (body.currency) await app.ensureRate(body.currency, S().trip(p.t).data.currency); const i = S().insert(p.t, tb, body); return { ...view(p.t), result: { id: i } }; });
  on('PATCH', '/api/trips/:t/:k/:i', async ({ p, body }) => { if (body.currency) await app.ensureRate(body.currency, S().trip(p.t).data.currency); S().update(p.t, S().table(p.k), p.i, body); return view(p.t); });
  on('DELETE', '/api/trips/:t/:k/:i', ({ p, q }) => { S().remove(p.t, S().table(p.k), p.i, q.force === '1'); return view(p.t); });

  const send = (res, code, o) => { const b = Buffer.from(JSON.stringify(o)); res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'content-length': b.length, 'cache-control': 'no-store' }); res.end(b); };
  app.handler = async (req, res) => {
    try {
      // Only this computer may talk to the app: blocks other sites from reading or changing the data.
      const host = (req.headers.host || '').replace(/:\d+$/, ''); if (!['localhost', '127.0.0.1', '[::1]'].includes(host)) fail('Open the app at http://localhost', 403);
      const org = req.headers.origin; if (req.method !== 'GET' && ((org && new URL(org).host !== req.headers.host) || !req.headers['x-trip-planner'])) fail('Request from another site was blocked', 403);
      const u = new URL(req.url, 'http://localhost'), pth = decodeURIComponent(u.pathname);
      res.setHeader('content-security-policy', CSP); res.setHeader('x-content-type-options', 'nosniff'); res.setHeader('referrer-policy', 'strict-origin-when-cross-origin');
      if (pth.startsWith('/api/') || pth.startsWith('/files/')) {
        for (const r of R) { if (r.m !== req.method) continue; const m = r.re.exec(pth); if (!m) continue; const c = { p: { ...m.groups }, q: Object.fromEntries(u.searchParams), req, res };
          if (req.method !== 'GET') { c.raw = await readBody(req); if (/json/.test(req.headers['content-type'] || '')) { try { c.body = c.raw.length ? JSON.parse(c.raw) : {}; } catch { fail('Unreadable request'); } if (!c.body || typeof c.body !== 'object') fail('Unreadable request'); } else c.body = {}; }
          const out = await r.f(c); if (out !== undefined && !res.headersSent) send(res, 200, out); return; }
        fail('Not found', 404);
      }
      const base = pth.startsWith('/shared/') ? ROOT : path.join(ROOT, 'public'), f = path.normalize(path.join(base, pth === '/' ? 'index.html' : pth));
      if (!f.startsWith(pth.startsWith('/shared/') ? path.join(ROOT, 'shared') : base) || !fs.existsSync(f) || !fs.statSync(f).isFile()) fail('Not found', 404);
      res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-cache' }); fs.createReadStream(f).pipe(res);
    } catch (e) {
      const known = e instanceof HttpError; if (!known) console.error(e); if (res.headersSent) return res.destroy();
      send(res, known ? e.status : 500, { error: known ? e.message : `Something went wrong: ${e.message}`, needsForce: e.needsForce, exists: e.exists });
    }
  };
  app.close = () => store.close(); return app;
}
const readBody = req => new Promise((ok, no) => { const c = []; let n = 0; req.on('data', d => { n += d.length; if (n > MAX) { no(new HttpError('The file is too large (limit 1 GB)', 413)); req.destroy(); } else c.push(d); }); req.on('end', () => ok(Buffer.concat(c))); req.on('error', no); });

export function openBrowser(url) {
  const c = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : [process.platform === 'darwin' ? 'open' : 'xdg-open', [url]];
  spawn(c[0], c[1], { stdio: 'ignore', detached: true, windowsHide: true }).on('error', () => {});
}
export async function start({ dir, port, open, adapters }) {
  const app = makeApp({ dir, adapters }), server = http.createServer(app.handler);
  await new Promise((ok, no) => { server.once('error', e => { app.close(); no(e); }); server.listen(port, '127.0.0.1', ok); });
  try { app.store.db.dailyBackup(); } catch (e) { console.error('Automatic backup failed:', e.message); }
  const url = `http://localhost:${server.address().port}`; app.url = url; app.server = server;
  if (!process.env.QUIET) console.log(`\n  Trip Planner is running at ${url}\n  Your data is in ${dir}\n  Keep this window open. Close it to stop the app.\n`);
  if (open) openBrowser(url);
  const stop = () => { server.close(); try { app.close(); } catch { /* closed */ } process.exit(0); }; if (!adapters) for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, stop);
  app.stop = () => new Promise(ok => { app.close(); server.close(ok); server.closeAllConnections(); }); return app;
}
