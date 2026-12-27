import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { Store } from '../server/store.js'; import { start } from '../server/http.js'; import { sample, seg } from './sample.js'; import { connectionIssues, DEFAULTS } from '../shared/engine.js';
import { addSegment, changeMode, missingTickets, normaliseSegments, replaceSegment, setSameTicket, tickets, transferMinutes } from '../shared/tickets.js'; import { company, foundSegments, toOption } from '../shared/found.js'; import { searchPlaces, nearby } from '../server/adapters/places.js'; import { meetingPoints } from '../server/optimizer.js'; import { haversineKm } from '../shared/time.js';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'trip-')), AMS = { name: 'Schiphol Airport', tz: 'Europe/Amsterdam', lat: 52.309, lng: 4.762 }, UT = { name: 'Utrecht Centraal', tz: 'Europe/Amsterdam', lat: 52.089, lng: 5.11 };
const train = (dep, arr, x = {}) => ({ mode: 'train', number: '3000', operator: 'NS', trainType: 'ns', fareType: 'Full fare, 2nd class', from: UT, to: AMS, dep, arr, ...x }), fly = (dep, arr, x = {}) => ({ ...seg('FX1', 'BBB', dep, 'BCN', arr), from: { ...AMS, code: 'AMS' }, ...x });
const mixed = (d = '2027-05-10', x = {}) => ({ separateTickets: true, segments: [train(`${d}T08:00`, `${d}T08:35`), fly(`${d}T11:30`, `${d}T13:50`)], ...x });
test('Segments on one ticket share a price, others stand alone', () => {
  const o = { separateTickets: true, segments: [train(), fly(), fly('', '', { sameTicket: true })] }; assert.deepEqual(tickets(o), [[0], [1, 2]]); assert.deepEqual(tickets({ ...o, separateTickets: false }), [[0, 1, 2]]);
  const one = setSameTicket(o, 1, true); assert.equal(one.separateTickets, false); assert.deepEqual(tickets(setSameTicket(one, 2, false)), [[0, 1], [2]]);
  assert.deepEqual(missingTickets(o, { byTicket: [{ base: 9 }, { base: null }] }), [[1, 2]]); assert.deepEqual(missingTickets(o, { base: 100 }), []); assert.equal(missingTickets(o, { byTicket: [{ base: 9 }] }).length, 2);
});
test('A train to a flight needs time to reach the airport and check in, a flight to a train needs less', () => {
  const c = o => connectionIssues(o, DEFAULTS), codes = o => c(o).map(i => i.code); assert.deepEqual(codes(mixed()), ['separate_tickets']);
  const late = mixed(); late.segments[1].dep = '2027-05-10T10:30'; assert.deepEqual(codes(late), ['separate_tickets', 'tight']); assert.match(c(late)[1].text, /2h 10m minimum \(getting to the airport/);
  const back = { separateTickets: true, segments: [{ ...fly('2027-05-10T08:00', '2027-05-10T10:00'), to: { ...AMS, code: 'AMS' } }, { ...train('2027-05-10T11:05', '2027-05-10T11:40'), from: AMS, to: UT }] }; assert.deepEqual(codes(back), ['separate_tickets']);
  const far = mixed(); far.segments[0].to = { ...UT, name: 'Amsterdam Centraal', lat: 52.379, lng: 4.9 }; assert.deepEqual(codes(far), ['separate_tickets', 'transfer_between', 'tight'].filter(x => codes(far).includes(x))); assert.ok(codes(far).includes('transfer_between'));
  assert.equal(transferMinutes({ name: 'Casa do Sal', lat: 40.2, lng: -8.43 }, { name: 'Coimbra B', lat: 40.201, lng: -8.431 }, DEFAULTS), 0);
  const near = { segments: [{ ...train('2027-05-10T08:00', '2027-05-10T09:00'), to: { name: 'A', lat: 52, lng: 5 } , from: UT }, { ...train('2027-05-10T09:20', '2027-05-10T10:00'), from: { name: 'B', lat: 52.001, lng: 5, tz: 'Europe/Amsterdam' } }] }; near.segments[0].to.tz = 'Europe/Amsterdam'; assert.deepEqual(codes(near), []);
});
test('Adding a segment of another type moves the placeholder city and keeps the flight on its ticket', () => {
  const orig = { name: 'Utrecht', tz: 'Europe/Amsterdam', lat: 52.09, lng: 5.12 }, dest = { name: 'Prague', tz: 'Europe/Prague', lat: 50.08, lng: 14.44 }, o = { segments: [{ mode: 'train', from: orig, to: dest, dep: '', arr: '' }] };
  const a = addSegment(o, 'flight', { orig, dest }); assert.deepEqual(a.segments.map(s => s.mode), ['train', 'flight']); assert.equal(a.segments[0].to.name, undefined); assert.deepEqual(a.segments[1].to, { tz: 'Europe/Prague' }); assert.equal(tickets(a).length, 2);
  const two = { segments: [fly('', ''), fly('', '', { number: 'FX2' })] }, b = addSegment(two, 'train', { start: true, orig, dest }); assert.deepEqual(tickets(b), [[0], [1, 2]]); assert.equal(b.segments[0].from.name, 'Utrecht'); assert.equal(b.segments[0].to.name, 'Schiphol Airport');
  assert.deepEqual(changeMode(fly('2027-05-10T08:00', ''), 'bus').from, { ...AMS, exact: true }); assert.equal(changeMode(fly('', ''), 'bus').number, undefined);
  const r = replaceSegment(b, 0, foundSegments({ kind: 'ground', price: null, segments: [{ mode: 'train', number: '1', ns: true }, { mode: 'bus', number: '2' }, { mode: 'bus', number: '3' }] })); assert.deepEqual(tickets(r), [[0], [1, 2], [3, 4]]); assert.equal(r.segments[0].trainType, 'ns'); assert.equal('ns' in r.segments[0], false);
});
test('All-NS trips use the NS setting of the whole option, also after a flight is removed', () => {
  const o = normaliseSegments({ ...mixed(), segments: [train('', '')] }); assert.equal(o.trainType, 'ns'); assert.equal(o.fareType, 'Full fare, 2nd class'); assert.equal(o.separateTickets, false); assert.equal(o.segments[0].trainType, undefined);
  const back = normaliseSegments({ ...o, segments: [...o.segments, fly('', '')] }); assert.equal(back.trainType, ''); assert.equal(back.segments[0].trainType, 'ns');
  assert.equal(toOption({ kind: 'ground', source: 'x', at: '2027-01-01', ns: true, segments: [train('', '', { trainType: undefined, ns: true })] }, { travellerIds: [], currency: 'EUR' }).trainType, 'ns');
});
test('A trip with an unpriced ticket stays incomplete, and an NS part survives a new date', () => {
  const s = new Store(tmp()), r = sample(s), T = [r.ana, r.ben, r.cat], id = s.insert(r.t, 'transport', { fromCityId: r.bcn, toCityId: r.rom, travellerIds: T, ...mixed('2027-06-07') }), oid = id.id || id, st = () => s.bundle(r.t).transport.find(o => o.id === oid).price, known = () => s.bundle(r.t).evaluation;
  s.prices.add(r.t, 'transport', oid, { currency: 'EUR', breakdown: { basis: 'person', byTicket: [{ base: 12.05 }, { base: null }] } }); let p = st(); assert.equal(p.state, 'partial'); assert.equal(p.known, 36.15); assert.equal(p.amount, undefined); assert.match(p.missing.join(), /FX1/); assert.throws(() => s.book(r.t, oid, {}), /price/);
  s.select(r.t, oid, true); const line = known().lines.find(l => l.optionId === oid); if (line) { assert.equal(line.status, 'unknown'); assert.match(line.why, /missing/); }
  s.prices.add(r.t, 'transport', oid, { currency: 'EUR', breakdown: { basis: 'person', byTicket: [{ base: 12.05 }, { base: 80 }], taxes: 1, baggageBy: { [r.ana]: 20 } } }); p = st(); assert.equal(p.state, 'ok'); assert.equal(p.amount, 299.15); assert.equal(Math.round(Object.values(p.shares).reduce((a, x) => a + x, 0) * 100), 29915); assert.equal(p.stale, true, 'NS rates change on 1 June 2027');
  const m = mixed('2027-06-07'); m.segments[0] = train('2027-06-07T07:30', '2027-06-07T08:05', { number: '3002' }); s.update(r.t, 'transport', oid, { segments: m.segments }); assert.equal(st().state, 'ok', 'another NS train keeps the price');
  s.update(r.t, 'transport', oid, { segments: mixed('2027-06-08').segments }); assert.equal(st().state, 'needs_new', 'the flight has a new date');
  const h = s.bundle(r.t).transport.find(o => o.id === oid).series; assert.ok(h.every(x => (x.points || []).every(q => q.v === 299.15)), 'an incomplete price is not a price drop'); s.close();
});
test('Suggestions start with the trip, then stations and airports, and survive a source that is down', async () => {
  const trip = [{ name: 'Barcelona', lat: 41.39, lng: 2.17, tz: 'Europe/Madrid' }]; assert.deepEqual((await searchPlaces({ q: '', mode: 'train', trip })).results.map(x => x.name), ['Barcelona']);
  const f = (await searchPlaces({ q: '', mode: 'flight', trip })).results; assert.equal(f[0].code, 'BCN'); assert.equal((await searchPlaces({ q: 'utrecht', mode: 'train', trip })).results[0].name, 'Utrecht Centraal');
  const down = await searchPlaces({ q: 'barcel', mode: 'bus', trip, stops: async () => { throw new Error('down'); } }); assert.equal(down.error, 'down'); assert.equal(down.results[0].kind, 'trip'); assert.ok(down.results.some(x => x.code === 'BCN')); assert.equal(company('FlixBus-eu'), 'FlixBus'); assert.equal(company('Nederlandse Spoorwegen'), 'NS');
});
test('One segment is searched between its own places, not between the cities of the journey', async () => {
  const seen = [], app = await start({ dir: tmp(), port: 0, adapters: { ground: { id: 'g', name: 'Simulated', search: async x => { seen.push(x); return { options: [] }; } } } }), H = { 'x-trip-planner': '1', 'content-type': 'application/json' }, J = (m, u, b) => fetch(app.url + u, { method: m, headers: H, body: b && JSON.stringify(b) }).then(r => r.json());
  try { const t = (await J('POST', '/api/trips', { name: 'T', startDate: '2027-07-01', endDate: '2027-07-09', currency: 'EUR' })).id; await J('PUT', '/api/settings', { transitContact: 'https://github.com/a/b' }); const c = (await J('POST', `/api/trips/${t}/cities`, { name: 'Utrecht', lat: 52.09, lng: 5.12, tz: 'Europe/Amsterdam' })).cities.at(-1).id;
  await J('POST', `/api/trips/${t}/find`, { kind: 'ground', fromCityId: c, date: '2027-07-02', from: UT, to: AMS }); assert.equal(seen[0].from.name, 'Utrecht Centraal'); assert.equal(seen[0].to.name, 'Schiphol Airport');
  const p = await J('GET', `/api/trips/${t}/places?mode=train&q=`); assert.equal(p.results[0].name, 'Utrecht'); } finally { app.stop(); }
});
test('A free ticket costs 0 at a meeting point, not an unknown amount', () => {
  const s = new Store(tmp()), r = sample(s); s.prices.add(r.t, 'transport', r.inAna, { currency: 'EUR', breakdown: { basis: 'person', base: 0 } });
  const c = meetingPoints(s.context(r.t)).cities.find(x => x.name === 'Barcelona'); assert.equal(c.people.find(p => p.name === 'Ana Sample').cost, 0); assert.equal(c.unknown, 0); assert.equal(c.cost, 530); s.close();
});
test('A nearby place names the trip city that is really closest, in any order', () => {
  const [x] = nearby([{ name: 'Barcelona', lat: 41.39, lng: 2.17 }], {}), at = (name, off) => ({ name, lat: x.lat + off, lng: x.lng }), far = at('Far', 0.4505), close = at('Close', 0.45), twin = at('Also close', 0.45), who = L => nearby(L, {}).find(n => n.name === x.name && n.country === x.country);
  assert.equal(Math.round(haversineKm(far, x)), Math.round(haversineKm(close, x))); for (const L of [[far, close], [close, far]]) assert.equal(who(L).near, 'Close'); for (const L of [[close, twin], [twin, close]]) assert.equal(who(L).near, 'Also close'); assert.ok(Number.isInteger(who([close]).km));
});
