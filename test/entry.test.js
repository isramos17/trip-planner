import test from 'node:test'; import assert from 'node:assert/strict';
import { Store } from '../server/store.js'; import { sample } from './sample.js'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { parseNum, fmtMoney, fmtEach } from '../shared/money.js'; import { parseHhmm, toHhmm } from '../shared/time.js'; import { NS_FARES, NS_DEAL, nsRateChange } from '../shared/ns.js';
test('Typed amounts keep their cents, with a point or a comma', () => {
  assert.deepEqual(['12.05', '12,05', '12.', '0.99', '1.250,50', '1,250.50', '-3.7', '', '-', 'x'].map(parseNum), [12.05, 12.05, 12, 0.99, 1250.5, 1250.5, -3.7, null, null, null]);
  assert.equal(fmtMoney(100, 'EUR'), '€100'); assert.equal(fmtEach(100, 'EUR'), '€100.00'); assert.equal(fmtEach(12.5, 'EUR'), '€12.50'); assert.equal(fmtEach(1200, 'JPY'), 'JP¥1,200');
});
test('Journey time is read as hh:mm', () => {
  assert.deepEqual(['01:30', '1:05', '26:00', '90', '1:75', ''].map(parseHhmm), [90, 65, 1560, null, null, null]); assert.deepEqual([90, 65, 0, 1560].map(toHhmm), ['01:30', '01:05', '00:00', '26:00']);
});
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'trip-'));
const setup = () => { const s = new Store(tmp()), r = sample(s), p = n => ({ name: n, tz: 'Europe/Amsterdam' }), at = (d, a = 'Utrecht Centraal', b = 'Maastricht') => [{ mode: 'train', number: 'IC 800', from: p(a), to: p(b), dep: `${d}T10:00`, arr: `${d}T12:00` }];
  const id = s.insert(r.t, 'transport', { fromCityId: r.bcn, toCityId: r.ibz, trainType: 'ns', fareType: NS_FARES[0], segments: at('2027-02-10') }), oid = id.id || id; return { s, r, at, oid, st: () => s.bundle(r.t).transport.find(o => o.id === oid).price }; };
test('An NS fare stays valid on another date and train, but not for other stations or another fare', () => {
  const { s, r, at, oid, st } = setup(); s.prices.add(r.t, 'transport', oid, { currency: 'EUR', breakdown: { basis: 'person', base: 12.05 }, at: '2026-12-27T10:00:00.000Z' }); const a = st(); assert.equal(a.state, 'ok');
  const later = at('2027-02-20'); later[0].number = 'IC 900'; s.update(r.t, 'transport', oid, { segments: later }); assert.equal(st().state, 'ok'); assert.equal(st().amount, a.amount);
  s.update(r.t, 'transport', oid, { segments: at('2027-02-20', 'Utrecht Centraal', 'Roermond') }); assert.equal(st().state, 'needs_new'); assert.match(st().why, /Stations/);
  s.update(r.t, 'transport', oid, { segments: at('2027-02-20'), fareType: NS_FARES[1] }); assert.equal(st().state, 'needs_new'); s.close();
});
test('A dated NS deal and any other train still need a new price for a new date', () => {
  for (const x of [{ fareType: NS_DEAL }, { trainType: '' }]) { const { s, r, at, oid, st } = setup(); s.update(r.t, 'transport', oid, x); s.prices.add(r.t, 'transport', oid, { currency: 'EUR', breakdown: { base: 9 } }); s.update(r.t, 'transport', oid, { segments: at('2027-02-11') }); assert.equal(st().state, 'needs_new'); s.close(); }
});
test('An NS fare is flagged only when a rate change falls between saving it and travelling', () => {
  assert.equal(nsRateChange('2026-12-27', '2027-05-31'), null); assert.equal(nsRateChange('2026-12-27', '2027-06-01'), '2027-06-01'); assert.equal(nsRateChange('2027-06-02', '2027-12-31'), null); assert.equal(nsRateChange('2027-06-02', '2028-01-05'), '2028-01-01');
  const { s, r, at, oid, st } = setup(); s.prices.add(r.t, 'transport', oid, { currency: 'EUR', breakdown: { base: 9 }, at: '2026-12-01T10:00:00.000Z' }); assert.equal(st().stale, false, 'age alone does not matter'); s.update(r.t, 'transport', oid, { segments: at('2027-07-10') }); assert.equal(st().state, 'ok'); assert.equal(st().stale, true); assert.match(st().staleWhy, /2027-06-01/); s.close();
});
test('A journey time that is not hh:mm is refused', () => { const { s, r } = setup(); assert.throws(() => s.insert(r.t, 'transport', { fromCityId: r.bcn, toCityId: r.ibz, flexible: true, mode: 'train', durationMin: '1:7' }), /01:30/); s.close(); });
