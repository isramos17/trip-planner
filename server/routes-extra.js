import { optimize, meetingPoints } from './optimizer.js';
import { fail, now } from './util.js';
import { findFlight, aeroDataBox, normNumber } from './adapters/flights.js';
import { serpApiFlights, groundAdapters, findFlights, findGround } from './adapters/find.js';
import { nsFare, stationNames } from './adapters/ns.js';
import { openMeteo, daylight } from './adapters/climate.js';
import { wikivoyage } from './adapters/cityinfo.js';
import * as places from './adapters/places.js';
import { Secrets } from './secrets.js';
import { ics, tables } from './exports.js';
import { xlsx, csv } from './zipx.js';
import { estimateLeg } from '../shared/engine.js';
import { haversineKm, addDays } from '../shared/time.js';

export function extraRoutes(app, on, S) {
  const A = (app.A = { flights: aeroDataBox, flightSearch: serpApiFlights, ground: groundAdapters.transitous, climate: openMeteo, cityInfo: wikivoyage, ...app.A }), keys = new Secrets(app.dir), today = () => now().slice(0, 10), offline = () => !!S().settings().offline;
  app.sources = () => [{ id: A.flightSearch.id, what: 'Flight search', name: A.flightSearch.name, key: true, ready: !!keys.get(A.flightSearch.id) }, { id: A.flights.id, what: 'Flight number lookup', name: A.flights.name, key: true, ready: !!keys.get(A.flights.id) }, { what: 'Train and bus search', name: A.ground.name, off: !S().settings().transitContact }, { what: 'NS fares', name: 'Built-in NS rates, valid until 1 June 2027' }, { what: 'City search', name: 'Built-in list, plus Open-Meteo' }, { what: 'Exchange rates', name: 'Frankfurter (central bank rates)' }, { what: 'Climate and forecast', name: 'Open-Meteo' }, { what: 'City descriptions', name: 'Wikivoyage' }, { what: 'Map background', name: 'OpenStreetMap, with built-in country outlines' }];
  on('PUT', '/api/keys', ({ body }) => { for (const k of [A.flights.id, A.flightSearch.id]) if (body[k] !== undefined) keys.set(k, body[k]); return { sources: app.sources() }; });
  on('POST', '/api/trips/:t/optimize', ({ p, body }) => { const r = optimize(S().context(p.t), body); if (r.balance) S().cacheSet(`best:${p.t}`, { cost: r.balance.cost, person: r.balance.person, unknown: r.balance.unknown, at: now() }); return r; });
  on('GET', '/api/trips/:t/meeting', ({ p }) => meetingPoints(S().context(p.t)));
  on('POST', '/api/flights/lookup', async ({ body }) => {
    const number = normNumber(body.number); if (offline()) return { status: 'no_key', message: 'The app is set to work offline. What you typed is kept, so you can go on by hand.' };
    const k = `flight:${A.flights.id}:${number}:${body.date}`, c = !body.fresh && S().cacheGet(k, 1); if (c) return c; const r = await findFlight({ adapter: A.flights, key: keys.get(A.flights.id), number, date: body.date, today: today() }); if (r.status === 'ok' || r.status === 'unpublished') S().cacheSet(k, r); return r;
  });
  on('GET', '/api/ns/stations', () => ({ stations: stationNames() }));
  on('GET', '/api/ns/fare', ({ q }) => nsFare(q.from, q.to));
  const stopCache = new Map();
  on('GET', '/api/trips/:t/places', async ({ p, q }) => {
    const c = S().context(p.t), contact = S().settings().transitContact, seen = new Set(), trip = [...c.cities, ...c.travellers.flatMap(t => [t.start, t.end])].filter(x => x?.name && !seen.has(x.name) && seen.add(x.name)), mode = String(q.mode || 'train');
    const stops = contact && !offline() && A.ground.stops && ['train', 'bus', 'ferry'].includes(mode) ? async t => { const k = `${mode}:${t.trim().toLowerCase()}`; if (!stopCache.has(k)) { const r = await A.ground.stops({ q: t.trim(), mode, contact }); if (stopCache.size > 500) stopCache.clear(); stopCache.set(k, r); } return stopCache.get(k); } : null;
    return places.searchPlaces({ q: String(q.q || '').slice(0, 80), mode, trip, near: /^-?[\d.]+,-?[\d.]+$/.test(q.at || '') ? { lat: +q.at.split(',')[0], lng: +q.at.split(',')[1] } : c.cities.find(x => x.id === q.city), stops });
  });
  on('POST', '/api/trips/:t/find', async ({ p, body }) => {
    const c = S().context(p.t), T = c.travellers.filter(t => body.travellerIds?.includes(t.id)), place = (id, end) => { if (id) return c.cities.find(x => x.id === id) || fail('City not found', 404); const t = T[0]; return (end ? (t?.end?.name ? t.end : t?.start) : t?.start) || {}; };
    // One segment is searched between its own two places. A place without a position uses the city of the journey.
    const own = x => (x && Number.isFinite(x.lat) && Number.isFinite(x.lng) && Math.abs(x.lat) <= 90 && Math.abs(x.lng) <= 180 ? { name: String(x.name || x.code || 'place'), lat: x.lat, lng: x.lng, tz: x.tz, exact: !!x.exact } : null), pf = own(body.from), pt = own(body.to);
    if (!body.fromCityId && !body.toCityId && !(pf && pt)) fail('Choose two places first'); if (!/^\d{4}-\d\d-\d\d$/.test(body.date || '')) fail('Choose a date'); const from = pf || place(body.fromCityId), to = pt || place(body.toCityId, true), flight = body.kind === 'flight', cur = c.trip.currency;
    if (!from.name || !to.name) return { status: 'no_place', message: 'Add a start location for this traveller first.' }; if (body.date < today()) return { status: 'none', message: 'This date is in the past.' }; if (offline()) return { status: 'off', message: 'The app is set to work offline.' };
    const at = p => [p.lat, p.lng].map(x => (+x).toFixed(3)).join() + (p.exact ? '!' : ''), a = flight ? A.flightSearch : A.ground, k = `find:${a.id}:${at(from)}:${at(to)}:${body.date}:${flight ? [cur, body.codes?.from, body.codes?.to] : ''}`, hit = !body.fresh && S().cacheGet(k, flight ? 1 : 7); if (hit) return { ...hit, cached: true };
    const r = flight ? await findFlights({ adapter: a, key: keys.get(a.id), from, to, codes: body.codes, date: body.date, currency: cur }) : await findGround({ adapter: a, contact: S().settings().transitContact, from, to, date: body.date, today: today() }); r.at = now(); if (r.status === 'ok') S().cacheSet(k, r); return r;
  });
  on('GET', '/api/trips/:t/climate/:c', async ({ p }) => {
    const b = S().bundle(p.t), c = b.cities.find(x => x.id === p.c) || fail('City not found', 404), s = b.evaluation.stops.find(x => x.cityId === c.id), a = s?.arrive || b.trip.startDate, z = s?.depart || b.trip.endDate || a; if (!a) return { message: 'Set trip dates to see the climate for them.' }; if (c.lat == null) return { message: 'Add latitude and longitude to this city first.' };
    const out = { from: a, to: z, daylight: daylight(c.lat, a, z) }; if (offline()) return { ...out, message: 'Working offline.' }; const k = `climate:${c.lat.toFixed(2)}:${c.lng.toFixed(2)}:${a.slice(5)}:${z.slice(5)}`;
    try { out.averages = S().cacheGet(k, 180) || S().cacheSet(k, await A.climate.averages(c.lat, c.lng, a, z, today())); } catch (e) { out.error = e.message; } try { out.forecast = await A.climate.forecast(c.lat, c.lng, a, z, today()); } catch (e) { out.forecastError = e.message; } return out;
  });
  on('GET', '/api/cityinfo', async ({ q }) => { if (offline()) return { error: 'The app is set to work offline.' }; const k = `info:${q.name}`, c = S().cacheGet(k, 60); if (c) return { info: c }; try { const i = await A.cityInfo.info(q.name); if (i) S().cacheSet(k, i); return { info: i }; } catch (e) { return { error: e.message }; } });
  on('GET', '/api/trips/:t/suggestions', ({ p }) => {
    const b = S().bundle(p.t), C = Object.fromEntries(b.cities.map(c => [c.id, c])), st = b.evaluation.stops, near = places.nearby(b.cities.filter(c => c.lat != null), { exclude: b.cities.map(c => c.name) }), slow = [], day = [];
    const leg = (x, y) => { const l = b.evaluation.legs.find(l => l.fromCityId === x && l.toCityId === y); return l?.group ?? estimateLeg(C[x], C[y])?.minutes ?? 0; };
    st.forEach((s, i) => { if (st.length < 2) return; const pr = st[i - 1], nx = st[i + 1], extra = Math.max(0, (pr ? leg(pr.cityId, s.cityId) : 0) + (nx ? leg(s.cityId, nx.cityId) : 0) - (pr && nx ? estimateLeg(C[pr.cityId], C[nx.cityId])?.minutes ?? 0 : 0)), per = extra / Math.max(1, s.nights); if (pr && nx && per >= 180) slow.push({ name: s.name, extra: Math.round(extra), nights: s.nights, per: Math.round(per), must: C[s.cityId].must !== false });
      for (const o of st) if (o !== s && s.nights <= 1) { const k = haversineKm(C[s.cityId], C[o.cityId]); if (k != null && k < 80) day.push({ name: s.name, base: o.name, km: Math.round(k) }); } });
    return { nearby: near, slow, dayTrips: [...day, ...near.filter(n => n.km < 80).map(n => ({ name: n.name, base: n.near, km: n.km, isNew: true }))].slice(0, 8) };
  });
  const file = (res, name, mime, data) => { const d = Buffer.from(data); res.writeHead(200, { 'content-type': mime, 'content-length': d.length, 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}` }); res.end(d); };
  on('GET', '/api/trips/:t/export/:f', ({ p, res }) => {
    const b = S().bundle(p.t), n = b.trip.name.replace(/[^\p{L}\p{N} _-]/gu, '').trim() || 'trip', T = tables(b);
    if (p.f === 'ics') return file(res, n + '.ics', 'text/calendar; charset=utf-8', ics(b)); if (p.f === 'xlsx') return file(res, n + '.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', xlsx(Object.entries(T).map(([name, rows]) => ({ name, rows })))); if (p.f === 'costs.csv') return file(res, n + ' costs.csv', 'text/csv; charset=utf-8', csv(T.Costs)); if (p.f === 'prices.csv') return file(res, n + ' price history.csv', 'text/csv; charset=utf-8', csv(T['Price history'])); return fail('Unknown export', 404);
  });
  void addDays;
}
