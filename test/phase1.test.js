import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { Store } from '../server/store.js'; import { start } from '../server/http.js'; import { sample, seg } from './sample.js';
import { localToUtc, hotelDate, daylightMin } from '../shared/time.js'; import { optionTimes, DEFAULTS, connectionIssues } from '../shared/engine.js';
import { stayTotal, allocate, transportTotal } from '../shared/money.js'; import { parseListing } from '../shared/links.js';
export const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'trip-')); const fresh = () => { const dir = tmp(), s = new Store(dir); return { dir, s, r: sample(s) }; };
const noTime = b => JSON.stringify(b, (k, v) => (k === 'updated' ? undefined : v));

test('1. Editing one trip does not affect the other', () => {
  const { s, r } = fresh(), before = noTime(s.bundle(r.t2)), copy = s.duplicateTrip(r.t), c0 = noTime(s.bundle(copy));
  assert.equal(s.bundle(copy).evaluation.totals.total.expected, s.bundle(r.t).evaluation.totals.total.expected);
  s.update(r.t, 'cities', r.rom, { ideal: 5, daily: { food: { low: 99, high: 99 }, currency: 'EUR' } }); s.prices.add(r.t, 'transport', r.bi, { currency: 'EUR', breakdown: { basis: 'person', base: 999 } });
  s.updateTrip(r.t, { currency: 'USD', startDate: '2027-06-03' }); s.remove(r.t, 'cities', r.ibz, true); s.remove(r.t, 'travellers', r.ben);
  assert.equal(noTime(s.bundle(r.t2)), before); assert.equal(noTime(s.bundle(copy)), c0); s.deleteTrip(r.t); assert.equal(noTime(s.bundle(copy)), c0); s.close();
});
test('3. Updating a price adds a record and keeps the old one, which cannot be changed', () => {
  const { s, r } = fresh(), a = s.prices.history(r.bi)[0].records[0]; s.prices.add(r.t, 'transport', r.bi, { currency: 'EUR', breakdown: { basis: 'person', base: 55 } });
  const h = s.prices.history(r.bi); assert.equal(h.length, 1); assert.equal(h[0].records.length, 2); assert.deepEqual({ ...h[0].records[0] }, { ...a });
  assert.throws(() => s.db.run('UPDATE price_records SET amount=1 WHERE id=?', a.id), /never changed/); assert.throws(() => s.db.run('DELETE FROM price_records WHERE id=?', a.id), /never deleted/);
  const st = s.prices.stats(h, 'EUR')[0].stats; assert.deepEqual([st.first, st.latest, st.lowest, st.highest, st.change, st.pct], [120, 165, 120, 165, 45, 37.5]); s.close();
});
test('3b. Exchange-rate moves are separated from price moves', () => {
  const { s, r } = fresh(); s.fx.save('USD', 'EUR', 0.9, 'test'); s.prices.add(r.t, 'stay', r.stay, { currency: 'USD', breakdown: { nightly: 100 } }); s.fx.save('USD', 'EUR', 0.8, 'test'); s.prices.add(r.t, 'stay', r.stay, { currency: 'USD', breakdown: { nightly: 110 } });
  const h = s.prices.history(r.stay); h[0].records = h[0].records.slice(1); const x = s.prices.stats(h, 'EUR')[0].stats; assert.deepEqual([x.first, x.latest, x.priceChange, x.fxChange, x.change], [270, 264, 24, -30, -6]); s.close();
});
test('4. Changing the number of nights starts a new price series and explains why', () => {
  const { s, r } = fresh(); s.update(r.t, 'stays', r.stay, { checkOut: '2027-06-08' }); let o = s.bundle(r.t).stays[0]; assert.equal(o.price.state, 'needs_new'); assert.match(o.price.why, /Nights: 3 → 4/);
  assert.ok(s.bundle(r.t).evaluation.totals.total.unknown > 0);
  const x = s.prices.add(r.t, 'stay', r.stay, { currency: 'EUR', breakdown: { nightly: 100 } }); assert.ok(x.newSeries); const h = s.prices.history(r.stay); assert.equal(h.length, 2); assert.match(h[1].reason, /Nights: 3 → 4/); assert.equal(h[0].records[0].amount, 348); s.close();
});
test('7. Listing links: cleaned, dates and guests kept, duplicates found, unsafe links refused', () => {
  const a = parseListing('https://www.booking.com/hotel/es/x.en-gb.html?aid=1&label=z&checkin=2027-06-04&checkout=2027-06-07&group_adults=2&group_children=1&sid=q'); assert.equal(a.platform, 'booking'); assert.deepEqual([a.checkIn, a.checkOut, a.guests], ['2027-06-04', '2027-06-07', 3]); assert.ok(!/aid|label|sid/.test(a.url)); assert.match(a.url, /checkin=2027-06-04.*group_adults=2/);
  const b = parseListing('https://www.airbnb.com/rooms/123?check_in=2027-06-04&check_out=2027-06-07&adults=2&source_impression_id=p3'); assert.equal(b.platform, 'airbnb'); assert.equal(b.guests, 2); assert.equal(b.key, parseListing('https://www.airbnb.pt/rooms/123').key); assert.ok(!b.url.includes('impression'));
  assert.equal(parseListing('https://hotel.example.com/r?id=7&utm_source=x').url, 'https://hotel.example.com/r?id=7'); assert.ok(parseListing('javascript:alert(1)').error); assert.equal(parseListing('https://notbooking.com/x').platform, 'other');
  const { s, r } = fresh(); s.insert(r.t, 'stays', { cityId: r.ibz, link: 'https://www.booking.com/hotel/es/imaginary-example.html?checkin=2027-06-04' }); const S = s.bundle(r.t).stays; assert.equal(S.length, 2); assert.ok(S.every(x => x.duplicateLink)); assert.match(S[0].link, /^https:\/\/www\.booking\.com\/hotel\/es\/imaginary-example\.en-gb\.html\?checkin=2027-06-04/); s.close();
});
test('8. Time zones, date line, clock changes and overnight journeys', () => {
  const min = o => optionTimes({ segments: [o] }, DEFAULTS).journey; assert.equal(min(seg('A', 'CCC', '2027-05-31T19:00', 'BCN', '2027-06-01T08:40')), 460); assert.equal(min(seg('A', 'BCN', '2027-06-01T12:00', 'CCC', '2027-06-01T14:30')), 510);
  const mk = (z1, d, z2, a) => (localToUtc(a, z2) - localToUtc(d, z1)) / 60000; assert.equal(mk('Asia/Tokyo', '2027-06-02T17:00', 'America/Los_Angeles', '2027-06-02T11:00'), 600);
  assert.equal(mk('Europe/Madrid', '2027-03-27T23:00', 'Europe/Madrid', '2027-03-28T06:00'), 360); assert.equal(mk('Europe/Madrid', '2027-10-30T23:00', 'Europe/Madrid', '2027-10-31T06:00'), 480); assert.equal(mk('Asia/Kolkata', '2027-06-01T10:00', 'Asia/Kathmandu', '2027-06-01T12:00'), 105);
  assert.equal(hotelDate('2027-06-05T01:30'), '2027-06-04'); assert.equal(hotelDate('2027-06-05T07:00'), '2027-06-05'); assert.ok(Math.abs(daylightMin(41.4, '2027-06-21') - 908) < 12);
  const { s, r } = fresh(); const go = (dep, arr) => { s.update(r.t, 'transport', r.ir, { segments: [seg('NT', 'IBZ', dep, 'ROM', arr)] }); return s.bundle(r.t).evaluation.stops.map(x => x.arrive + ' ' + x.depart); };
  assert.equal(go('2027-06-07T23:00', '2027-06-08T07:30')[2], '2027-06-08 2027-06-11'); assert.equal(go('2027-06-07T23:00', '2027-06-08T01:00')[2], '2027-06-07 2027-06-10'); s.close();
});
test('9. Baggage fees can change which flight is cheapest', () => {
  const { s, r } = fresh(), add = (n, base, checked) => { const id = s.insert(r.t, 'transport', { toCityId: r.bcn, travellerIds: [r.ana], baggage: { cabin: { qty: 1 }, checked: { qty: checked } }, segments: [seg(n, 'AAA', '2027-06-01T09:00', 'BCN', '2027-06-01T11:55')] }); return [id, x => s.prices.add(r.t, 'transport', id, { currency: 'EUR', breakdown: { basis: 'person', base, ...x } })]; };
  const [low, pl] = add('LOW1', 50, 0), [full, pf] = add('FULL1', 85, 1); pl({}); pf({}); const get = i => s.bundle(r.t).transport.find(o => o.id === i); assert.ok(get(low).price.amount < get(full).price.amount); assert.equal(get(low).times.shortfall[0].name, 'Ana Sample');
  s.select(r.t, low, true); assert.ok(s.bundle(r.t).evaluation.unknown.some(u => /baggage/i.test(u.label)), 'missing bag is an unknown cost, not free');
  pl({ baggageBy: { [r.ana]: 45 } }); assert.equal(get(low).price.amount, 95); assert.ok(get(low).price.amount > get(full).price.amount); assert.ok(!s.bundle(r.t).evaluation.unknown.length); s.close();
});
test('10. Tourist tax supports per-person-per-night rules', () => {
  const t = (rule, n = 10, g = 4) => stayTotal({ nightly: 100, touristTax: rule }, { nights: n, guests: g }); assert.equal(t({ mode: 'person_night', amount: 2.5 }).tax, 100); assert.equal(t({ mode: 'person_night', amount: 2.5, maxNights: 7, exempt: 1 }).tax, 52.5); assert.equal(t({ mode: 'percent', amount: 5 }).tax, 50); assert.equal(t({ mode: 'night', amount: 3 }).tax, 30); assert.equal(t({ mode: 'stay', amount: 3 }).total, 1003);
});
test('11. Individual totals are correct for different start and end places', () => {
  const { s, r } = fresh(), e = s.bundle(r.t).evaluation, T = i => e.travellers[i]; // shared: 40+60+70 flights, 120+116+120+80 beds, 12 days food at 30
  assert.equal(T(r.ana).total.expected, 80 + 170 + 150 + 436 + 360); assert.equal(T(r.ben).total.expected, 110 + 170 + 120 + 436 + 360); assert.equal(T(r.cat).total.expected, 420 + 170 + 120 + 436 + 360);
  assert.equal([r.ana, r.ben, r.cat].reduce((a, i) => a + T(i).total.expected, 0), e.totals.total.expected); assert.deepEqual(e.conflicts, []);
  s.update(r.t, 'travellers', r.ben, { joinCityId: r.ibz }); const f = s.bundle(r.t).evaluation; assert.ok(!Object.values(f.days[r.ben]).includes(r.bcn)); assert.ok(f.travellers[r.ben].total.byDay === undefined); s.close();
  assert.deepEqual(allocate(100, { a: 1, b: 1, c: 1 }), { a: 33.34, b: 33.33, c: 33.33 }); assert.equal(transportTotal({ basis: 'person', base: 10, baggageBy: { a: 5 } }, ['a', 'b']), 25);
});
test('12a. Unknown prices are never counted as zero', () => { const { s, r } = fresh(), a = s.bundle(r.t).evaluation; s.prices.add(r.t, 'transport', r.ra, { kind: 'unavailable' }); const b = s.bundle(r.t).evaluation; assert.equal(b.totals.total.expected, a.totals.total.expected - 210); assert.equal(b.totals.total.unknown, 1); assert.match(b.unknown[0].why, /No longer available/); assert.equal(s.summaries().find(t => t.id === r.t).totals.total.unknown, 1); s.close(); });
test('Booked price is locked while later prices are still recorded', () => { const { s, r } = fresh(); s.book(r.t, r.bi, { reference: 'ABC' }); s.prices.add(r.t, 'transport', r.bi, { currency: 'EUR', breakdown: { basis: 'person', base: 10 } }); const o = s.bundle(r.t).transport.find(x => x.id === r.bi); assert.equal(o.price.amount, 120); assert.equal(o.price.label, 'Booked'); assert.equal(o.series[0].records.length, 2); assert.throws(() => s.select(r.t, r.bi, false), /booked/); s.close(); });
test('Connections: tight, impossible, airport change, separate tickets', () => { const o = { separateTickets: true, segments: [seg('A', 'AAA', '2027-06-01T09:00', 'BCN', '2027-06-01T12:00'), seg('B', 'BCN', '2027-06-01T13:30', 'ROM', '2027-06-01T15:20')] }, c = x => connectionIssues(x, DEFAULTS).map(i => i.code); assert.deepEqual(c(o), ['separate_tickets', 'tight']); assert.deepEqual(c({ ...o, separateTickets: false }), []); o.segments[1].from = { ...o.segments[1].from, code: 'GRO' }; assert.deepEqual(c({ ...o, separateTickets: false }), ['airport_change', 'tight']); });
test('13. Data survives a restart and a backup and restore, with attachments', () => {
  const { dir, s, r } = fresh(), doc = s.addDocument(r.t, { name: 'ticket.pdf', mime: 'application/pdf' }, Buffer.from('fake ticket')), b0 = JSON.stringify(s.bundle(r.t)), z = s.backup(); s.close();
  const s2 = new Store(dir); assert.equal(JSON.stringify(s2.bundle(r.t)), b0); s2.deleteTrip(r.t); assert.ok(!fs.existsSync(s2.filePath(doc))); s2.restore(z); assert.equal(JSON.stringify(s2.bundle(r.t)), b0); assert.equal(fs.readFileSync(s2.filePath(doc), 'utf8'), 'fake ticket'); assert.equal(fs.readdirSync(s2.db.backups).filter(x => x.startsWith('before-restore')).length, 1);
  const bad = Buffer.from(z); bad[bad.indexOf('planner.db') + 400] ^= 255; assert.throws(() => s2.restore(bad)); assert.throws(() => s2.restore(Buffer.from('nope'))); assert.equal(JSON.stringify(s2.bundle(r.t)), b0); s2.close();
  const other = new Store(tmp()); other.restore(z); assert.equal(JSON.stringify(other.bundle(r.t)), b0); other.close();
});
test('Server: only this computer, no cross-site writes', async () => {
  process.env.QUIET = '1'; const app = await start({ dir: tmp(), port: 0, adapters: {} }), u = app.url + '/api/trips', post = h => fetch(u, { method: 'POST', body: '{"name":"x","currency":"EUR"}', headers: { 'content-type': 'application/json', ...h } });
  assert.equal((await post({})).status, 403); assert.equal((await post({ 'x-trip-planner': '1', origin: 'https://evil.example' })).status, 403); assert.equal((await post({ 'x-trip-planner': '1' })).status, 200); assert.equal((await fetch(app.url + '/shared/..%2fpackage.json')).status, 404); assert.equal((await fetch(app.url + '/..%2f..%2fserver/db.js')).status, 404); await app.stop();
});
