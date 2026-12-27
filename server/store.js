import fs from 'node:fs';
import path from 'node:path';
import { isNs } from '../shared/ns.js';
import { Db, ITEM_TABLES, stamp, openDb, SCHEMA_VERSION } from './db.js';
import { Prices } from './prices.js';
import { id, now, fail, HttpError } from './util.js';
import { evaluate, mergeSettings, optionTimes, connectionList, connectionIssues, baggageShortfall, settle } from '../shared/engine.js';
import { isDate, isLocal, validTz, diffDays } from '../shared/time.js';
import { num } from '../shared/money.js';
import { normaliseSegments } from '../shared/tickets.js';
import { parseListing, safeUrl } from '../shared/links.js';
import { zipRead, zipWrite } from './zip.js';

const NAMES = { travellers: 'travellers', cities: 'cities', transport: 'transport', stays: 'stays', activities: 'activities', budget_items: 'budgetItems', expenses: 'expenses', checklist: 'checklist', documents: 'documents' };
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

class Fx {
  constructor(s) { this.s = s; }
  save(base, quote, rate, source, date = now().slice(0, 10)) { if (!(rate > 0)) fail('The exchange rate must be above zero'); this.s.db.run('INSERT OR REPLACE INTO fx_rates VALUES(?,?,?,?,?,?)', date, base, quote, rate, source, now()); }
  one(a, b, date) {
    const f = (x, y) => this.s.db.get('SELECT * FROM fx_rates WHERE base=? AND quote=? AND date<=? ORDER BY date DESC LIMIT 1', x, y, date || '9999') || (date && this.s.db.get('SELECT * FROM fx_rates WHERE base=? AND quote=? ORDER BY date LIMIT 1', x, y));
    const d = f(a, b), i = f(b, a);
    if (d && (!i || d.date >= i.date)) return { rate: d.rate, date: d.date, source: d.source };
    return i ? { rate: 1 / i.rate, date: i.date, source: i.source } : null;
  }
  rate(a, b, date) {
    if (a === b) return { rate: 1, date: date || now().slice(0, 10), source: 'same currency' };
    const d = this.one(a, b, date), x = this.one('EUR', a, date), y = this.one('EUR', b, date), c = x && y ? { rate: y.rate / x.rate, date: x.date < y.date ? x.date : y.date, source: x.source } : null;
    return d && (!c || d.date >= c.date) ? d : c;
  }
}
const j = JSON.parse;
const strip = (o, ...k) => { const c = { ...o }; for (const x of k) delete c[x]; return c; };
const isoCur = c => /^[A-Z]{3}$/.test(c || '');

export class Store {
  constructor(dir) { this.db = new Db(dir); this.prices = new Prices(this); this.fx = new Fx(this); }
  close() { this.db.close(); }
  // ---- settings ----
  settings() { const r = this.db.get("SELECT value FROM meta WHERE key='settings'"); return r ? j(r.value) : {}; }
  saveSettings(s) { if (s.transitContact && !/^https:\/\/[\w.-]+\.[a-z]{2,}\/[\w./~-]+$/i.test(s.transitContact)) fail('The address of the published code must look like https://github.com/name/project'); this.db.run("INSERT OR REPLACE INTO meta VALUES('settings',?)", JSON.stringify(s)); }
  cacheGet(k, maxAgeDays) { const r = this.db.get('SELECT * FROM cache WHERE key=?', k); return r && Date.now() - Date.parse(r.at) < maxAgeDays * 864e5 ? j(r.value) : null; }
  cacheSet(k, v) { this.db.run('INSERT OR REPLACE INTO cache VALUES(?,?,?)', k, JSON.stringify(v), now()); return v; }
  // ---- trips ----
  trip(tid) { const r = this.db.get('SELECT * FROM trips WHERE id=?', tid) || fail('Trip not found', 404); return { ...r, archived: !!r.archived, data: j(r.data), plan: j(r.plan) }; }
  checkTrip(d) {
    if (d.startDate && !isDate(d.startDate)) fail('The start date is not valid');
    if (d.endDate && !isDate(d.endDate)) fail('The end date is not valid');
    if (d.startDate && d.endDate && d.endDate < d.startDate) fail('The end date is before the start date');
    if (!isoCur(d.currency)) fail('The main currency must be a 3-letter code such as EUR');
    return d;
  }
  createTrip(p) {
    const name = String(p.name || '').trim() || fail('Give the trip a name'), t = id(), data = this.checkTrip({ startDate: '', endDate: '', currency: 'EUR', style: 'balanced', budget: { main: {}, total: {}, contingencyPct: 10 }, settings: {}, ...strip(p, 'name', 'status', 'travellerCount') });
    this.db.tx(() => {
      this.db.run('INSERT INTO trips VALUES(?,?,?,0,?,?,?,?)', t, name, p.status || 'idea', JSON.stringify(data), JSON.stringify({ startDate: data.startDate, stops: [], transportIds: [], stayIds: [] }), now(), now());
      for (let i = 1; i <= Math.min(20, num(p.travellerCount) || 0); i++) this.insert(t, 'travellers', { name: `Traveller ${i}`, ageGroup: 'adult', bags: { personal: 1, cabin: 1, checked: 0 } });
    });
    return t;
  }
  updateTrip(tid, p) {
    const t = this.trip(tid), data = this.checkTrip({ ...t.data, ...strip(p, 'name', 'status', 'archived') }), name = p.name === undefined ? t.name : String(p.name).trim() || fail('Give the trip a name');
    const plan = t.plan; if (data.startDate !== t.data.startDate && (!plan.startDate || plan.startDate === t.data.startDate)) plan.startDate = data.startDate;
    this.db.run('UPDATE trips SET name=?,status=?,archived=?,data=?,plan=?,updated=? WHERE id=?', name, p.status || t.status, (p.archived ?? t.archived) ? 1 : 0, JSON.stringify(data), JSON.stringify(plan), now(), tid);
  }
  deleteTrip(tid) {
    this.trip(tid); const files = this.items(tid, 'documents').map(d => d.id);
    this.db.tx(() => { this.db.run('DELETE FROM transport WHERE trip_id=?', tid); this.db.run('DELETE FROM stays WHERE trip_id=?', tid); this.db.run('DELETE FROM trips WHERE id=?', tid); });
    for (const f of files) fs.rmSync(this.filePath(f), { force: true });
  }
  duplicateTrip(tid, name) {
    const t = this.trip(tid), map = new Map(), nid = x => { if (!map.has(x)) map.set(x, id()); return map.get(x); }, nt = nid(tid);
    const own = tb => this.db.all(`SELECT * FROM ${tb} WHERE trip_id=?`, tid), rows = Object.fromEntries([...ITEM_TABLES, 'price_series', 'price_records', 'itineraries', 'plan_history'].map(tb => [tb, own(tb)]));
    for (const tb of Object.keys(rows)) if (tb !== 'plan_history') for (const r of rows[tb]) nid(r.id);
    // Traveller lists inside price contexts are sorted by id, so they are sorted again after the ids change.
    const fix = o => { if (Array.isArray(o)) o.forEach(fix); else if (o && typeof o === 'object') { if (Array.isArray(o.travellers) && o.travellers.every(x => typeof x === 'string')) o.travellers.sort(); Object.values(o).forEach(fix); } return o; };
    const re = s => JSON.stringify(fix(j(s.replace(UUID, m => map.get(m) || m)))), copied = [];
    try {
      this.db.tx(() => {
        this.db.run('INSERT INTO trips VALUES(?,?,?,0,?,?,?,?)', nt, name || `${t.name} (copy)`, t.status, re(JSON.stringify(t.data)), re(JSON.stringify(t.plan)), now(), now());
        for (const tb of ITEM_TABLES) for (const r of rows[tb]) this.db.run(`INSERT INTO ${tb} VALUES(?,?,?,?,?,?)`, nid(r.id), nt, r.sort, re(r.data), r.created, r.updated);
        for (const r of rows.price_series) this.db.run('INSERT INTO price_series VALUES(?,?,?,?,?,?,?)', nid(r.id), nt, r.option_type, nid(r.option_id), re(r.context), r.reason, r.created);
        let seq = this.db.get('SELECT MAX(seq) m FROM price_records').m || 0;
        for (const r of rows.price_records) this.db.run('INSERT INTO price_records VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', nid(r.id), ++seq, nid(r.series_id), nt, nid(r.option_id), r.at, r.kind, r.label, r.source, r.currency, r.amount, r.low, r.high, re(r.breakdown), r.note, r.fx_rate, r.fx_to, r.fx_date, r.fx_source);
        for (const r of this.db.all('SELECT v.* FROM price_voids v JOIN price_records r ON r.id=v.record_id WHERE r.trip_id=?', tid)) this.db.run('INSERT INTO price_voids VALUES(?,?,?)', nid(r.record_id), r.reason, r.at);
        for (const r of rows.itineraries) this.db.run('INSERT INTO itineraries VALUES(?,?,?,?,?,?,?)', nid(r.id), nt, r.name, r.note, r.created, r.is_final, re(r.snapshot));
        for (const d of rows.documents) { fs.copyFileSync(this.filePath(d.id), this.filePath(nid(d.id))); copied.push(nid(d.id)); }
      });
    } catch (e) { for (const f of copied) fs.rmSync(this.filePath(f), { force: true }); throw e; }
    return nt;
  }
  // ---- items ----
  table(n) { const t = Object.keys(NAMES).find(k => k === n || NAMES[k] === n); return t || fail('Unknown list', 404); }
  items(tid, tb) { return this.db.all(`SELECT * FROM ${tb} WHERE trip_id=? ORDER BY sort,created,rowid`, tid).map(r => ({ ...j(r.data), id: r.id, created: r.created, updated: r.updated })); }
  item(tid, tb, iid) { const r = this.db.get(`SELECT * FROM ${tb} WHERE id=? AND trip_id=?`, iid, tid) || fail('This item was not found in the trip', 404); return { ...j(r.data), id: r.id }; }
  anyOption(tid, oid) { for (const tb of ['transport', 'stays']) { const r = this.db.get(`SELECT * FROM ${tb} WHERE id=? AND trip_id=?`, oid, tid); if (r) return { table: tb, type: tb === 'stays' ? 'stay' : 'transport', data: { ...j(r.data), id: r.id } }; } return null; }
  validate(tid, tb, d) {
    const req = (k, m) => { if (!String(d[k] ?? '').trim()) fail(m); }, date = (k, m) => { if (d[k] && !isDate(d[k])) fail(`${m} is not a valid date`); }, pos = (v, m) => { if (v !== '' && v != null && !(num(v) >= 0)) fail(`${m} must be zero or more`); };
    const has = (t, i, m) => { if (i && !this.db.get(`SELECT 1 x FROM ${t} WHERE id=? AND trip_id=?`, i, tid)) fail(m); };
    for (const i of d.travellerIds || []) has('travellers', i, 'A selected traveller does not belong to this trip');
    for (const k of ['cityId', 'fromCityId', 'toCityId', 'joinCityId', 'leaveCityId']) has('cities', d[k], 'A selected city does not belong to this trip');
    if (tb === 'travellers') { req('name', 'Give the traveller a name'); pos(d.budget, 'Budget'); for (const p of [d.start, d.end]) if (p?.name && p.tz && !validTz(p.tz)) fail(`Unknown time zone ${p.tz}`); }
    if (tb === 'cities') {
      req('name', 'Give the city a name'); date('fixedArrive', 'Fixed arrival'); date('fixedDepart', 'Fixed departure');
      if (d.tz && !validTz(d.tz)) fail(`Unknown time zone ${d.tz}`);
      const [a, b, c] = [num(d.min), num(d.ideal), num(d.max)]; for (const n of [a, b, c]) if (n != null && (n < 0 || !Number.isInteger(n))) fail('Nights must be whole numbers');
      if (a != null && c != null && a > c) fail('Minimum nights is above maximum nights'); if (b != null && ((a != null && b < a) || (c != null && b > c))) fail('Ideal nights must lie between minimum and maximum');
      for (const r of [d.daily?.food, d.daily?.local, d.daily?.activities, d.lodging]) if (r) { pos(r.low, 'Cost'); pos(r.high, 'Cost'); if (num(r.low) != null && num(r.high) != null && num(r.high) < num(r.low)) fail('The high estimate is below the low estimate'); }
      d.tags = [...new Set((d.tags || []).map(t => String(t).trim().replace(/^#+/, '').toLowerCase().replace(/\s+/g, '-')).filter(Boolean))];
    }
    if (tb === 'transport') {
      if (!d.fromCityId && !d.toCityId) fail('Choose at least one trip city as the start or end of this journey');
      if (d.fromCityId && d.fromCityId === d.toCityId) fail('Start and end city are the same');
      d.segments ||= []; if (!d.flexible) Object.assign(d, normaliseSegments(d)); if (!d.flexible && !d.segments.length) fail('Add at least one segment, or mark this as a rough estimate for any date');
      d.segments.forEach((s, i) => { for (const [k, n] of [['dep', 'departure'], ['arr', 'arrival']]) if (s[k] && !isLocal(s[k])) fail(`Segment ${i + 1}: the ${n} time is not valid`); if (s.dep && !validTz(s.from?.tz)) fail(`Segment ${i + 1}: set the departure time zone`); if (s.arr && !validTz(s.to?.tz)) fail(`Segment ${i + 1}: set the arrival time zone`); });
      if (!d.flexible) { const T = optionTimes(d, mergeSettings(this.settings())); T.legs.forEach((l, i) => { if (l.min != null && l.min <= 0) fail(`Segment ${i + 1} arrives before it departs. Check the dates and time zones.`); if (l.min > 4320) fail(`Segment ${i + 1} takes longer than 3 days. Check the dates.`); }); }
      else if (d.durationMin != null && d.durationMin !== '' && !(num(d.durationMin) != null && num(d.durationMin) >= 0)) fail('Write the journey time as hours and minutes, for example 01:30');
      if (d.link && !safeUrl(d.link)) fail('The booking link must start with http or https');
      if (!d.title) { d.titleAuto = true; const a = d.segments[0], b = d.segments.at(-1), nums = d.segments.map(s => s.number).filter(Boolean).join(' + '); d.title = nums || (a ? `${a.operator || (isNs(d) ? 'NS' : a.mode) || 'Transport'} ${a.from?.code || a.from?.name || ''}–${b.to?.code || b.to?.name || ''}` : isNs(d) ? `NS ${d.fromStation || '?'}–${d.toStation || '?'}` : `${d.mode || 'Transport'} estimate`); }
    }
    if (tb === 'stays') {
      req('cityId', 'Choose the city'); date('checkIn', 'Check-in'); date('checkOut', 'Check-out'); if (d.checkIn && d.checkOut && diffDays(d.checkIn, d.checkOut) < 1) fail('Check-out must be after check-in');
      if (d.link) { const p = parseListing(d.link); if (p.error) fail(p.error); d.link = p.url; d.platform = p.platform; d.platformName = p.platformName; d.linkKey = p.key; } else { d.linkKey = null; }
      if (!d.name) d.name = d.platformName ? `${d.platformName} listing` : fail('Give the stay a name or a link'); pos(d.capacity, 'Capacity');
    }
    if (tb === 'activities') { req('title', 'Give the activity a title'); if (!isDate(d.date)) fail('Choose a date'); pos(d.cost, 'Cost'); for (const k of ['start', 'end']) if (d[k] && !/^\d\d:\d\d$/.test(d[k])) fail('Times must look like 09:30'); if (d.start && d.end && d.end <= d.start) fail('The activity ends before it starts'); }
    if (tb === 'expenses') { req('title', 'Describe the expense'); if (!(num(d.amount) > 0)) fail('Enter an amount above zero'); date('date', 'Date'); if (d.paidBy) has('travellers', d.paidBy, 'The payer does not belong to this trip'); if (d.currency && !isoCur(d.currency)) fail('Currency must be a 3-letter code'); }
    if (tb === 'budget_items') { req('label', 'Give the budget line a name'); pos(d.low, 'Amount'); pos(d.high, 'Amount'); if (num(d.high) != null && num(d.low) != null && num(d.high) < num(d.low)) fail('The high estimate is below the low estimate'); date('date', 'Date'); }
    if (tb === 'checklist') { req('text', 'Write the checklist item'); if (d.link && !safeUrl(d.link)) fail('The link must start with http or https'); }
    return d;
  }
  insert(tid, tb, data) {
    this.trip(tid); let d = strip(data, 'id', 'created', 'updated', 'price', 'series', 'times', 'uiStatus', 'booked');
    const all = this.db.all('SELECT id FROM travellers WHERE trip_id=?', tid).map(x => x.id);
    if ((tb === 'transport' || tb === 'stays') && !d.travellerIds) d.travellerIds = all;
    if (tb === 'transport' || tb === 'stays') { d.status ||= 'idea'; d.currency ||= this.trip(tid).data.currency; }
    if (tb === 'expenses' && d.currency && d.currency !== this.trip(tid).data.currency) this.lockExpenseRate(tid, d);
    d = this.validate(tid, tb, d); const i = id(), s = (this.db.get(`SELECT MAX(sort) m FROM ${tb} WHERE trip_id=?`, tid).m || 0) + 1;
    this.db.tx(() => {
      this.db.run(`INSERT INTO ${tb} VALUES(?,?,?,?,?,?)`, i, tid, s, JSON.stringify(d), now(), now());
      if (tb === 'cities' && d.must !== false) { const t = this.trip(tid); this.setPlan(tid, { ...t.plan, stops: [...t.plan.stops, { cityId: i, nights: num(d.ideal) ?? num(d.min) ?? 2 }] }, false); }
      this.touch(tid);
    });
    return i;
  }
  lockExpenseRate(tid, d) { const c = this.trip(tid).data.currency, r = num(d.fxRate) ? { rate: num(d.fxRate) } : this.fx.rate(d.currency, c, d.date); if (r) { d.fxRate = r.rate; d.fxTo = c; } }
  update(tid, tb, iid, patch) {
    const old = this.item(tid, tb, iid); let d = { ...old, ...strip(patch, 'created', 'updated', 'price', 'series', 'times', 'uiStatus', 'booked') }; delete d.id;
    if (tb === 'expenses' && ['amount', 'currency', 'date', 'fxRate'].some(k => d[k] !== old[k])) { if (patch.fxRate === old.fxRate) delete d.fxRate; if (d.currency && d.currency !== this.trip(tid).data.currency) this.lockExpenseRate(tid, d); }
    if (d.status === 'selected' || d.status === 'booked') d.status = 'shortlisted';
    if (tb === 'transport') { if (d.title !== old.title) d.titleAuto = !d.title; else if (d.titleAuto) d.title = ''; }
    d = this.validate(tid, tb, d); this.write(tb, iid, d);
    if (d.status === 'rejected' && !d.booked && (tb === 'transport' || tb === 'stays')) { const k = tb === 'stays' ? 'stayIds' : 'transportIds', p = this.trip(tid).plan; if (p[k].includes(iid)) this.setPlan(tid, { ...p, [k]: p[k].filter(x => x !== iid) }); }
    this.touch(tid);
  }
  write(tb, iid, d) { const c = { ...d }; delete c.id; delete c.created; delete c.updated; this.db.run(`UPDATE ${tb} SET data=?,updated=? WHERE id=?`, JSON.stringify(c), now(), iid); }
  touch(tid) { this.db.run('UPDATE trips SET updated=? WHERE id=?', now(), tid); }
  remove(tid, tb, iid, force) {
    const it = this.item(tid, tb, iid);
    if (it.booked && !force) fail('This is booked. Remove the booking first, or confirm that you want to delete it.', 409, { needsForce: true });
    this.db.tx(() => {
      if (tb === 'cities') {
        const tr = this.items(tid, 'transport').filter(o => o.fromCityId === iid || o.toCityId === iid), st = this.items(tid, 'stays').filter(o => o.cityId === iid);
        if ((tr.length || st.length) && !force) fail(`${it.name} still has ${tr.length} transport and ${st.length} accommodation option(s). Deleting the city also deletes them and their price history. To keep them, remove the city from the route instead.`, 409, { needsForce: true });
        for (const o of tr) this.dropOption(tid, 'transport', o.id); for (const o of st) this.dropOption(tid, 'stays', o.id);
        for (const t of this.items(tid, 'travellers')) if (t.joinCityId === iid || t.leaveCityId === iid) this.write('travellers', t.id, { ...t, joinCityId: t.joinCityId === iid ? null : t.joinCityId, leaveCityId: t.leaveCityId === iid ? null : t.leaveCityId });
        for (const tb2 of ['activities', 'expenses', 'budget_items']) for (const a of this.items(tid, tb2)) if (a.cityId === iid) this.write(tb2, a.id, { ...a, cityId: null });
        const p = this.trip(tid).plan; this.setPlan(tid, { ...p, stops: p.stops.filter(s => s.cityId !== iid) }, false); this.db.run('DELETE FROM plan_history WHERE trip_id=?', tid);
      }
      if (tb === 'travellers') {
        if (this.items(tid, 'expenses').some(e => e.paidBy === iid || e.custom?.[iid])) fail(`${it.name} has paid or shared expenses. Change those first.`);
        for (const tb2 of ['transport', 'stays', 'activities', 'budget_items', 'expenses', 'checklist']) for (const o of this.items(tid, tb2)) {
          if (o.travellerId === iid) this.write(tb2, o.id, { ...o, travellerId: null });
          if (o.travellerIds?.includes(iid)) { const left = o.travellerIds.filter(x => x !== iid); if (!left.length && (tb2 === 'activities' || tb2 === 'budget_items')) this.db.run(`DELETE FROM ${tb2} WHERE id=?`, o.id); else this.write(tb2, o.id, { ...o, travellerIds: left }); }
        }
      }
      if (tb === 'transport' || tb === 'stays') this.dropOption(tid, tb, iid); else this.db.run(`DELETE FROM ${tb} WHERE id=?`, iid);
      if (tb === 'documents') fs.rmSync(this.filePath(iid), { force: true });
      this.touch(tid);
    });
  }
  dropOption(tid, tb, oid) {
    this.db.run(`DELETE FROM ${tb} WHERE id=?`, oid); this.db.run('DELETE FROM price_series WHERE option_id=?', oid);
    const p = this.trip(tid).plan, f = a => a.filter(x => x !== oid); this.setPlan(tid, { ...p, transportIds: f(p.transportIds), stayIds: f(p.stayIds) }, false);
    for (const d of this.items(tid, 'documents')) if (d.ownerId === oid) this.write('documents', d.id, { ...d, ownerId: null });
  }
  // ---- plan ----
  setPlan(tid, p, history = true) {
    const t = this.trip(tid), known = new Set(this.db.all('SELECT id FROM cities WHERE trip_id=?', tid).map(x => x.id)), seen = new Set();
    if (p.startDate && !isDate(p.startDate)) fail('The route start date is not valid');
    const stops = (p.stops || []).map(s => ({ cityId: s.cityId, nights: num(s.nights) ?? 0 }));
    for (const s of stops) { if (!known.has(s.cityId)) fail('The route contains a city that is not in this trip'); if (seen.has(s.cityId)) fail('A city can appear only once in the route'); seen.add(s.cityId); if (!Number.isInteger(s.nights) || s.nights < 0 || s.nights > 365) fail('Nights must be a whole number from 0 to 365'); }
    const ok = tb => new Set(this.db.all(`SELECT id FROM ${tb} WHERE trip_id=?`, tid).map(x => x.id)), T = ok('transport'), S = ok('stays');
    const n = { startDate: p.startDate || t.data.startDate || '', stops, transportIds: [...new Set(p.transportIds || [])].filter(x => T.has(x)), stayIds: [...new Set(p.stayIds || [])].filter(x => S.has(x)) };
    if (JSON.stringify(n) === JSON.stringify(t.plan)) return;
    this.db.tx(() => { if (history) { this.push(tid, 'undo', t.plan); this.db.run("DELETE FROM plan_history WHERE trip_id=? AND stack='redo'", tid); } this.db.run('UPDATE trips SET plan=?,updated=? WHERE id=?', JSON.stringify(n), now(), tid); });
  }
  push(tid, st, plan) { const m = this.db.get('SELECT MAX(seq) m FROM plan_history WHERE trip_id=? AND stack=?', tid, st).m || 0; this.db.run('INSERT INTO plan_history VALUES(?,?,?,?)', tid, st, m + 1, JSON.stringify(plan)); this.db.run('DELETE FROM plan_history WHERE trip_id=? AND stack=? AND seq<=?', tid, st, m - 100); }
  step(tid, from, to) {
    const r = this.db.get('SELECT * FROM plan_history WHERE trip_id=? AND stack=? ORDER BY seq DESC LIMIT 1', tid, from) || fail(`Nothing to ${from}`);
    this.db.tx(() => { this.push(tid, to, this.trip(tid).plan); this.db.run('DELETE FROM plan_history WHERE trip_id=? AND stack=? AND seq=?', tid, from, r.seq); this.setPlan(tid, j(r.plan), false); });
  }
  select(tid, oid, on) {
    const o = this.anyOption(tid, oid) || fail('Option not found', 404), t = this.trip(tid), k = o.type === 'stay' ? 'stayIds' : 'transportIds', list = this.items(tid, o.table), d = o.data;
    if (d.booked) fail('A booked option is always part of the plan. Remove the booking first.');
    let ids = t.plan[k].filter(x => x !== oid);
    if (on) {
      const share = x => x.travellerIds.some(i => d.travellerIds.includes(i)), clash = list.filter(x => x.id !== oid && share(x) && (o.type === 'stay' ? x.cityId === d.cityId && !(x.checkIn && d.checkIn && (x.checkOut <= d.checkIn || d.checkOut <= x.checkIn)) : (x.fromCityId || null) === (d.fromCityId || null) && (x.toCityId || null) === (d.toCityId || null)));
      const b = clash.find(x => x.booked); if (b) fail(`${b.title || b.name} is already booked for these travellers.`);
      ids = [...ids.filter(x => !clash.some(c => c.id === x)), oid]; if (d.status === 'rejected') this.write(o.table, oid, { ...d, status: 'shortlisted' });
    }
    this.setPlan(tid, { ...t.plan, [k]: ids });
  }
  book(tid, oid, p) {
    const o = this.anyOption(tid, oid) || fail('Option not found', 404), st = this.prices.state(o.type, o.data, this.trip(tid).data.currency, this.eff(tid));
    if (p.on === false) { const d = { ...o.data }; delete d.booked; this.write(o.table, oid, d); this.touch(tid); return; }
    if (o.data.booked) { this.write(o.table, oid, { ...o.data, booked: { ...o.data.booked, reference: p.reference ?? o.data.booked.reference } }); return; }
    if (!st.recordId || st.state === 'needs_new' || st.state === 'partial' || st.state === 'unavailable') fail('Enter the price you paid first, then mark it as booked.');
    if (st.label === 'Estimate') fail('The latest price is only an estimate. Enter the price you paid first.');
    this.db.tx(() => { this.select(tid, oid, true); this.write(o.table, oid, { ...this.anyOption(tid, oid).data, booked: { recordId: st.recordId, at: now(), reference: p.reference || '' } }); this.touch(tid); });
  }
  eff(tid, data) { const d = data || this.trip(tid).data; return { ...mergeSettings(this.settings(), d.settings), tripDate: d.endDate || d.startDate || '' }; }
  // ---- views ----
  context(tid) {
    const t = this.trip(tid), cur = t.data.currency, S = this.eff(tid, t.data), opt = (tb, type) => this.items(tid, tb).map(o => ({ ...o, price: this.prices.state(type, o, cur, S) }));
    const c = { trip: { id: tid, name: t.name, status: t.status, ...t.data, plan: t.plan }, settings: this.settings(), travellers: this.items(tid, 'travellers'), cities: this.items(tid, 'cities'), transport: opt('transport', 'transport'), stays: opt('stays', 'stay'), activities: this.items(tid, 'activities'), budgetItems: this.items(tid, 'budget_items'), expenses: this.items(tid, 'expenses') };
    c.rates = this.rates(c, cur); return c;
  }
  rates(c, cur) {
    const set = new Set(); for (const x of c.cities) { set.add(x.daily?.currency); set.add(x.lodging?.currency); } for (const x of [...c.transport, ...c.stays, ...c.activities, ...c.budgetItems, ...c.expenses]) set.add(x.currency);
    const out = {}; for (const x of set) if (x && x !== cur) { const r = this.fx.rate(x, cur); if (r) out[x] = r.rate; } return out;
  }
  bundle(tid) {
    const c = this.context(tid), t = this.trip(tid), S = this.eff(tid, t.data), ev = evaluate(c), deco = (o, type) => {
      const inPlan = (type === 'stay' ? t.plan.stayIds : t.plan.transportIds).includes(o.id), out = { ...o, uiStatus: o.booked ? 'booked' : inPlan ? 'selected' : o.status || 'idea', series: this.prices.stats(this.prices.history(o.id), c.trip.currency) };
      if (type === 'transport') { const T = optionTimes(o, S); out.times = { ...T, connectionsList: connectionList(o, S), issues: connectionIssues(o, S), shortfall: baggageShortfall(o, c.travellers) }; }
      return out;
    };
    const dup = {}; for (const s of c.stays) if (s.linkKey) (dup[s.linkKey] ??= []).push(s.id);
    return { trip: { ...c.trip, archived: t.archived, updated: t.updated }, travellers: c.travellers, cities: c.cities, transport: c.transport.map(o => deco(o, 'transport')), stays: c.stays.map(o => ({ ...deco(o, 'stay'), duplicateLink: (dup[o.linkKey]?.length || 0) > 1 })), activities: c.activities, budgetItems: c.budgetItems, expenses: c.expenses, checklist: this.items(tid, 'checklist'), documents: this.items(tid, 'documents'), itineraries: this.itineraries(tid), evaluation: ev, best: this.cacheGet(`best:${tid}`, 3650), settle: settle(c), rates: c.rates, settings: S, canUndo: !!this.db.get("SELECT 1 x FROM plan_history WHERE trip_id=? AND stack='undo'", tid), canRedo: !!this.db.get("SELECT 1 x FROM plan_history WHERE trip_id=? AND stack='redo'", tid) };
  }
  summaries() {
    return this.db.all('SELECT id FROM trips ORDER BY archived, updated DESC').map(({ id: i }) => {
      const t = this.trip(i), base = { id: i, name: t.name, status: t.status, archived: t.archived, startDate: t.data.startDate, endDate: t.data.endDate, currency: t.data.currency, updated: t.updated };
      try { const c = this.context(i), e = evaluate(c), names = Object.fromEntries(c.cities.map(x => [x.id, x.name])); return { ...base, cities: t.plan.stops.map(s => names[s.cityId]), travellers: c.travellers.map(x => x.name), totals: e.totals, errors: e.conflicts.filter(x => x.level === 'error').length }; } catch (e) { return { ...base, cities: [], travellers: [], broken: e.message }; }
    });
  }
  // ---- saved itineraries ----
  itineraries(tid) {
    return this.db.all('SELECT * FROM itineraries WHERE trip_id=? ORDER BY created DESC', tid).map(r => { const s = j(r.snapshot), today = this.today(tid, s); return { id: r.id, name: r.name, note: r.note, created: r.created, isFinal: !!r.is_final, stops: s.evaluation.stops, saved: brief(s.evaluation, s.ctx), today: { ...brief(today.ev, today.ctx), changes: today.changes }, currency: s.ctx.trip.currency, plan: s.ctx.trip.plan }; });
  }
  saveItinerary(tid, p) {
    const name = String(p.name || '').trim() || fail('Give the itinerary a name'), ctx = this.context(tid); if (!ctx.trip.plan.stops.length) fail('Add at least one city to the route before saving');
    const same = this.db.get('SELECT * FROM itineraries WHERE trip_id=? AND name=?', tid, name);
    if (same && !p.overwrite) fail(`An itinerary called "${name}" already exists. Choose another name, or confirm that you want to replace it.`, 409, { exists: same.id });
    ctx.settings = mergeSettings(ctx.settings); const snap = JSON.stringify({ version: 1, ctx, evaluation: evaluate(ctx) }), i = id();
    this.db.tx(() => { if (same) this.db.run('DELETE FROM itineraries WHERE id=?', same.id); this.db.run('INSERT INTO itineraries VALUES(?,?,?,?,?,?,?)', i, tid, name, String(p.note || ''), now(), same?.is_final || 0, snap); });
    return i;
  }
  itinerary(tid, iid) { const r = this.db.get('SELECT * FROM itineraries WHERE id=? AND trip_id=?', iid, tid) || fail('Saved itinerary not found', 404); return { ...r, snapshot: j(r.snapshot) }; }
  // "Price today": the frozen plan, valued with the newest records for exactly the same conditions.
  today(tid, snap) {
    const c = structuredClone(snap.ctx), cur = c.trip.currency, S = mergeSettings(c.settings, c.trip.settings), changes = [];
    for (const [tb, type] of [['transport', 'transport'], ['stays', 'stay']]) for (const o of c[tb]) {
      const live = this.db.get(`SELECT data FROM ${tb} WHERE id=? AND trip_id=?`, o.id, tid); if (!live) { o.price = { ...o.price, why: 'The option was deleted; this is the price when saved', deleted: true }; continue; }
      const was = o.price, st = this.prices.state(type, { ...o, booked: j(live.data).booked }, cur, S, { context: was.context }); o.price = st; if (st.label === 'Booked') o.booked = j(live.data).booked;
      if (snap.evaluation.lines.some(l => l.optionId === o.id) && was.recordId !== st.recordId) changes.push({ optionId: o.id, name: o.title || o.name, from: was.state === 'ok' ? was.amount : null, to: st.state === 'ok' ? st.amount : null, date: st.date, state: st.state });
    }
    c.rates = { ...c.rates, ...this.rates(c, cur) }; return { ctx: c, ev: evaluate(c), changes };
  }
  patchItinerary(tid, iid, p) {
    this.itinerary(tid, iid);
    if (p.name !== undefined) { const n = String(p.name).trim() || fail('Give the itinerary a name'); if (this.db.get('SELECT 1 x FROM itineraries WHERE trip_id=? AND name=? AND id<>?', tid, n, iid)) fail('Another itinerary already has this name'); this.db.run('UPDATE itineraries SET name=? WHERE id=?', n, iid); }
    if (p.note !== undefined) this.db.run('UPDATE itineraries SET note=? WHERE id=?', String(p.note), iid);
    if (p.isFinal !== undefined) this.db.tx(() => { this.db.run('UPDATE itineraries SET is_final=0 WHERE trip_id=?', tid); if (p.isFinal) this.db.run('UPDATE itineraries SET is_final=1 WHERE id=?', iid); });
  }
  duplicateItinerary(tid, iid) { const r = this.db.get('SELECT * FROM itineraries WHERE id=? AND trip_id=?', iid, tid) || fail('Saved itinerary not found', 404); let n = `${r.name} (copy)`, k = 2; while (this.db.get('SELECT 1 x FROM itineraries WHERE trip_id=? AND name=?', tid, n)) n = `${r.name} (copy ${k++})`; this.db.run('INSERT INTO itineraries VALUES(?,?,?,?,?,0,?)', id(), tid, n, r.note, now(), r.snapshot); }
  deleteItinerary(tid, iid) { this.itinerary(tid, iid); this.db.run('DELETE FROM itineraries WHERE id=?', iid); }
  restoreItinerary(tid, iid) {
    const s = this.itinerary(tid, iid).snapshot, p = s.ctx.trip.plan, have = new Set(this.items(tid, 'cities').map(c => c.id)), names = Object.fromEntries(s.ctx.cities.map(c => [c.id, c.name])), missing = p.stops.filter(x => !have.has(x.cityId)).map(x => names[x.cityId]);
    const opts = new Set([...this.items(tid, 'transport'), ...this.items(tid, 'stays')].map(o => o.id)), gone = [...p.transportIds, ...p.stayIds].filter(x => !opts.has(x)).length;
    this.setPlan(tid, { ...p, stops: p.stops.filter(x => have.has(x.cityId)) }); return { missing, gone };
  }
  // ---- library ----
  library() { return this.db.all('SELECT * FROM library ORDER BY name').map(r => ({ id: r.id, kind: r.kind, name: r.name, ...j(r.data), libraryId: r.id })); }
  saveLibrary(kind, d) { const name = String(d.name || '').trim() || fail('Give it a name'), old = this.db.get('SELECT id FROM library WHERE kind=? AND name=?', kind, name); if (!['traveller', 'city', 'baggage'].includes(kind)) fail('Unknown library type'); this.db.run('INSERT OR REPLACE INTO library VALUES(?,?,?,?,?)', old?.id || id(), kind, name, JSON.stringify(strip(d, 'id', 'created', 'updated', 'kind', 'libraryId', 'joinCityId', 'leaveCityId', 'fixedArrive', 'fixedDepart', 'lockedPos', 'earliestDeparture', 'latestReturn')), now()); }
  deleteLibrary(i) { this.db.run('DELETE FROM library WHERE id=?', i); }
  // ---- files ----
  filePath(i) { if (!/^[0-9a-f-]{36}$/.test(i)) fail('Bad file id'); return path.join(this.db.files, i); }
  addDocument(tid, meta, buf) {
    if (!buf.length) fail('The file is empty'); const i = this.insert(tid, 'documents', { name: String(meta.name || 'file').replace(/[\\/\0\r\n"]/g, '_').slice(0, 200), mime: String(meta.mime || 'application/octet-stream').slice(0, 100), size: buf.length, ownerId: meta.ownerId || null, kind: meta.kind || 'document', note: '' });
    try { fs.writeFileSync(this.filePath(i), buf, { flush: true }); } catch (e) { this.db.run('DELETE FROM documents WHERE id=?', i); throw e; } return i;
  }
  document(i) { const r = this.db.get('SELECT * FROM documents WHERE id=?', i) || fail('File not found', 404); return { ...j(r.data), id: i, path: this.filePath(i) }; }
  // ---- backup ----
  backup() {
    const tmp = path.join(this.db.backups, `.tmp-${id()}.db`);
    try {
      this.db.snapshotTo(tmp); const docs = this.db.all('SELECT id FROM documents').map(d => d.id), files = [{ name: 'manifest.json', data: JSON.stringify({ app: 'trip-planner', schema: SCHEMA_VERSION, created: now(), attachments: docs.length }) }, { name: 'planner.db', data: fs.readFileSync(tmp) }];
      for (const d of docs) { if (!fs.existsSync(this.filePath(d))) fail(`An attachment is missing on disk (${this.document(d).name}). Delete it from Documents, then try again.`, 500); files.push({ name: `attachments/${d}`, data: fs.readFileSync(this.filePath(d)) }); } return zipWrite(files);
    } finally { fs.rmSync(tmp, { force: true }); }
  }
  // Checks the whole backup first, keeps a safety copy of the present data, then swaps.
  restore(buf) {
    let z; try { z = zipRead(buf); } catch (e) { fail(e instanceof HttpError ? e.message : `This backup cannot be read: ${e.message}`); }
    const man = z.get('manifest.json') && j(z.get('manifest.json').toString()); if (man?.app !== 'trip-planner' || !z.get('planner.db')) fail('This is not a Trip Planner backup');
    if (man.schema > SCHEMA_VERSION) fail('This backup was made by a newer version of the app. Update the app first.');
    const tmp = path.join(this.db.backups, `.restore-${id()}.db`); let docs;
    try {
      fs.writeFileSync(tmp, z.get('planner.db')); const d = openDb(tmp);
      try { if (d.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') fail('The database in this backup is damaged'); docs = d.prepare('SELECT id FROM documents').all().map(x => x.id); d.exec('PRAGMA journal_mode=DELETE'); } finally { d.close(); }
      for (const x of docs) { this.filePath(x); if (!z.has(`attachments/${x}`)) fail('An attachment is missing from this backup. Nothing was changed.'); }
      const safety = path.join(this.db.backups, `before-restore-${stamp()}.zip`); fs.writeFileSync(safety, this.backup());
      const old = this.db.all('SELECT id FROM documents').map(d => d.id);
      for (const x of docs) fs.writeFileSync(this.filePath(x), z.get(`attachments/${x}`));
      this.db.close(); for (const s of ['-wal', '-shm']) fs.rmSync(this.db.file + s, { force: true });
      fs.copyFileSync(tmp, this.db.file); this.db.open();
      for (const x of old) if (!docs.includes(x)) fs.rmSync(this.filePath(x), { force: true });
      return { safety, trips: this.db.get('SELECT COUNT(*) n FROM trips').n };
    } finally { for (const s of ['', '-wal', '-shm', '-journal']) fs.rmSync(tmp + s, { force: true }); }
  }
}
function brief(e, c) {
  const n = Object.fromEntries(c.cities.map(x => [x.id, x.name])), share = o => (o.expected ? Math.round((o.booked + o.quoted) / o.expected * 100) : null), used = new Set(e.lines.filter(l => l.optionId).map(l => l.optionId));
  return { totals: e.totals, time: e.time, unknown: e.unknown, travellers: e.travellers, perPerson: c.travellers.length ? e.totals.total.expected / c.travellers.length : null, stops: e.stops.map(s => ({ name: n[s.cityId], arrive: s.arrive, depart: s.depart, nights: s.nights })), confirmed: share(e.totals.total), estimated: e.totals.total.expected ? 100 - share(e.totals.total) : null,
    stays: c.stays.filter(o => used.has(o.id)).map(o => ({ name: o.name, city: n[o.cityId], amount: o.price.state === 'ok' ? o.price.amount : null, date: o.price.date, label: o.price.label, checkIn: o.checkIn, checkOut: o.checkOut })), transport: c.transport.filter(o => used.has(o.id)).map(o => ({ name: o.title, amount: o.price.state === 'ok' ? o.price.amount : null, date: o.price.date, label: o.price.label })), errors: e.conflicts.filter(x => x.level === 'error').length };
}
