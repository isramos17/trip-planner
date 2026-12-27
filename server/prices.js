import { transportTotal, transportShares, stayTotal, hasAnyPrice, r2, num, fmtMoney } from '../shared/money.js';
import { diffDays } from '../shared/time.js';
import { nsFixed, nsStations, nsRateChange } from '../shared/ns.js';
import { tickets, nsTicket, ticketName, missingTickets } from '../shared/tickets.js';
import { id, now, fail } from './util.js';

const sorted = a => [...(a || [])].sort();
const bag = b => Object.fromEntries(['personal', 'cabin', 'checked'].map(k => [k, { qty: num(b?.[k]?.qty) || 0, kg: num(b?.[k]?.kg), dims: b?.[k]?.dims || '' }]));
// Everything that makes two prices comparable. A change here starts a new series.
export function contextOf(type, o) {
  if (type === 'transport') {
    const s = o.segments || [], common = { travellers: sorted(o.travellerIds), fare: o.fareType || '', baggage: bag(o.baggage), refund: o.refundRules || '' };
    if (nsFixed(o)) return { dates: 'any date (fixed NS fare)', stations: nsStations(o), service: 'NS', ...common };
    // In a mixed trip the NS part has a fixed fare, so only the dates and services of the other tickets matter.
    const G = o.flexible ? [] : tickets(o); if (G.length > 1 && G.some(g => nsTicket(o, g))) { const at = f => G.map(g => (nsTicket(o, g) ? null : g.map(i => f(s[i])).join(' + '))); return { dates: at(x => (x.dep || '').slice(0, 10)).map(x => x ?? 'any date (NS)').join(', '), stations: G.filter(g => nsTicket(o, g)).map(g => nsStations({ segments: g.map(i => s[i]) }) + ` (${s[g[0]].fareType || ''})`).join(', '), service: at(x => [x.operator, x.number].filter(Boolean).join(' ')).map(x => x ?? 'NS').join(' + '), ...common }; }
    return { dates: o.flexible ? 'any date' : s.map(x => (x.dep || '').slice(0, 10)).join(', '), service: s.map(x => [x.operator, x.number].filter(Boolean).join(' ')).filter(Boolean).join(' + '), ...common };
  }
  return { checkIn: o.checkIn || '', checkOut: o.checkOut || '', nights: o.checkIn && o.checkOut ? diffDays(o.checkIn, o.checkOut) : 0, travellers: sorted(o.travellerIds), room: o.roomType || '', rooms: num(o.rooms) || 1, cancellation: o.cancellationTerms || '' };
}
const LABEL = { dates: 'Travel dates', service: 'Flight or service', stations: 'Stations', travellers: 'Travellers', fare: 'Fare type', baggage: 'Baggage allowance', refund: 'Refund rules', checkIn: 'Check-in', checkOut: 'Check-out', nights: 'Nights', room: 'Room type', rooms: 'Rooms', cancellation: 'Cancellation terms' };
const bagText = b => ['personal', 'cabin', 'checked'].map(k => `${b[k].qty} ${k}${b[k].kg ? ` ${b[k].kg}kg` : ''}`).join(', ');
export function explainChange(a, b) {
  const out = [];
  for (const k of Object.keys(b)) if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) {
    const f = v => (k === 'baggage' ? bagText(v) : k === 'travellers' ? `${v.length} selected` : v === '' || v == null ? 'not set' : v);
    out.push(k === 'travellers' && a[k]?.length === b[k].length ? 'Travellers changed' : `${LABEL[k]}: ${f(a[k])} → ${f(b[k])}`);
  }
  return out.join('; ');
}
const nightsGuests = o => ({ nights: Math.max(0, diffDays(o.checkIn, o.checkOut)), guests: (o.travellerIds || []).length });

export class Prices {
  constructor(store) { this.s = store; }
  get db() { return this.s.db; }
  history(optionId) {
    const series = this.db.all('SELECT * FROM price_series WHERE option_id=? ORDER BY rowid', optionId).map(x => ({ ...x, context: JSON.parse(x.context), records: [] }));
    const by = new Map(series.map(x => [x.id, x]));
    for (const r of this.db.all('SELECT r.*, v.reason AS void_reason FROM price_records r LEFT JOIN price_voids v ON v.record_id=r.id WHERE r.option_id=? ORDER BY r.at, r.seq', optionId)) by.get(r.series_id).records.push({ ...r, breakdown: JSON.parse(r.breakdown) });
    return series;
  }
  add(tripId, type, optionId, p) {
    const table = type === 'transport' ? 'transport' : 'stays', o = this.s.item(tripId, table, optionId);
    if (type === 'stay' && !(o.checkIn && o.checkOut && diffDays(o.checkIn, o.checkOut) > 0)) fail('Set check-in and check-out dates before adding a price');
    if (!(o.travellerIds || []).length) fail('Choose which travellers this option covers before adding a price');
    const trip = this.s.trip(tripId), kind = p.kind === 'unavailable' ? 'unavailable' : 'price', b = p.breakdown || {}, cur = String(p.currency || trip.data.currency).toUpperCase();
    if (!/^[A-Z]{3}$/.test(cur)) fail('Currency must be a 3-letter code');
    const label = ['Manual', 'Live', 'Estimate'].includes(p.label) ? p.label : 'Manual';
    const neg = JSON.stringify(b, (k, v) => (typeof v === 'number' && v < 0 ? fail('Price parts cannot be negative') : v)); void neg;
    let amount = null, low = null, high = null;
    if (kind === 'price') {
      if (label === 'Estimate') {
        low = num(p.low); high = num(p.high);
        if (low == null || high == null || low < 0 || high < low) fail('An estimate needs a low and a high value');
        low = r2(low); high = r2(high); amount = r2((low + high) / 2);
      } else {
        if (!hasAnyPrice(b, type)) fail('Enter a price. Leave the option without a price if you do not know it.');
        amount = type === 'transport' ? transportTotal(b, o.travellerIds) : stayTotal(b, nightsGuests(o)).total;
        if (amount < 0) fail('The discount is larger than the price');
      }
    }
    const ctx = contextOf(type, o), all = this.history(optionId), same = all.findLast(x => JSON.stringify(x.context) === JSON.stringify(ctx));
    const fx = cur === trip.data.currency ? { rate: 1, date: now().slice(0, 10), source: 'same currency' } : num(p.fxRate) > 0 ? { rate: num(p.fxRate), date: now().slice(0, 10), source: 'entered by you' } : this.s.fx.rate(cur, trip.data.currency);
    if (cur !== trip.data.currency && num(p.fxRate) > 0) this.s.fx.save(cur, trip.data.currency, num(p.fxRate), 'entered by you');
    return this.db.tx(() => {
      let sid = same?.id;
      if (!sid) {
        sid = id();
        const last = all.at(-1);
        this.db.run('INSERT INTO price_series VALUES(?,?,?,?,?,?,?)', sid, tripId, type, optionId, JSON.stringify(ctx), last ? explainChange(last.context, ctx) : 'First price', now());
      }
      const rid = id(), seq = (this.db.get('SELECT MAX(seq) m FROM price_records').m || 0) + 1;
      this.db.run('INSERT INTO price_records VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', rid, seq, sid, tripId, optionId, p.at || now(), kind, label, String(p.source || (label === 'Manual' ? 'Entered by you' : label)), cur, amount, low, high, JSON.stringify(b), String(p.note || ''), fx?.rate ?? null, fx ? trip.data.currency : null, fx?.date ?? null, fx?.source ?? null);
      return { recordId: rid, seriesId: sid, newSeries: !same };
    });
  }
  void(tripId, recordId, reason) {
    const r = this.db.get('SELECT * FROM price_records WHERE id=? AND trip_id=?', recordId, tripId) || fail('Price not found', 404);
    const o = this.s.anyOption(tripId, r.option_id);
    if (o?.data.booked?.recordId === recordId) fail('This is the locked booking price');
    this.db.run('INSERT OR REPLACE INTO price_voids VALUES(?,?,?)', recordId, String(reason || 'Entered by mistake'), now());
  }
  convert(r, cur) {
    if (r.currency === cur) return 1;
    if (r.fx_to === cur && r.fx_rate) return r.fx_rate;
    return this.s.fx.rate(r.currency, cur, r.at.slice(0, 10))?.rate ?? null;
  }
  // The price that counts right now for an option (or for a frozen context of it).
  state(type, o, cur, settings, { context, series } = {}) {
    const all = series || this.history(o.id), ctx = JSON.stringify(context || contextOf(type, o));
    const cond = JSON.parse(ctx);
    let rec, ser;
    if (o.booked?.recordId) for (const s of all) for (const r of s.records) if (r.id === o.booked.recordId && (!context || JSON.stringify(s.context) === ctx)) { rec = r; ser = s; }
    const paid = !!rec;
    if (!rec) { ser = all.findLast(s => JSON.stringify(s.context) === ctx); rec = ser?.records.filter(r => !r.void_reason).at(-1); }
    const base = { context: cond };
    if (!rec) {
      const last = all.flatMap(s => s.records).filter(r => !r.void_reason).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.seq - b.seq)).at(-1);
      return last ? { ...base, state: 'needs_new', label: 'Unknown', why: explainChange(all.find(s => s.id === last.series_id).context, cond) || 'Needs a price', last: { amount: last.amount, currency: last.currency, date: last.at } } : { ...base, state: 'unknown', label: 'Unknown' };
    }
    const meta = { ...base, recordId: rec.id, seriesId: ser.id, date: rec.at, source: rec.source, currency: rec.currency, orig: rec.amount, breakdown: rec.breakdown };
    if (rec.kind === 'unavailable') return { ...meta, state: 'unavailable', label: 'Unknown' };
    const rate = this.convert(rec, cur), ns = type === 'transport' && nsFixed(o), today = now().slice(0, 10), nsLeg = type === 'transport' && !ns && !o.flexible ? tickets(o).find((g, i, L) => L.length > 1 && nsTicket(o, g)) : null, travel = [today, o.segments?.[nsLeg ? nsLeg[0] : 0]?.dep?.slice(0, 10) || (o.flexible && settings.tripDate) || ''].sort().at(-1), change = (ns || nsLeg) && !paid ? nsRateChange(rec.at.slice(0, 10), travel) : null,
      staleWhy = change ? `NS fares are due to change on ${change}, after you saved this one` : undefined, stale = ns ? !!change : !!change || !paid && diffDays(rec.at.slice(0, 10), now().slice(0, 10)) > (num(settings.staleDays) ?? 7);
    const label = paid ? 'Booked' : rec.label;
    if (!rate) return { ...meta, state: 'no_fx', label: 'Unknown', stale };
    const gaps = type === 'transport' && rec.label !== 'Estimate' ? missingTickets(o, rec.breakdown) : [];
    if (gaps.length) return { ...meta, state: 'partial', label: 'Unknown', stale, rate, known: r2(rec.amount * rate), missing: gaps.map(g => ticketName(o, g)) };
    const amount = r2(rec.amount * rate), ids = type === 'transport' ? cond.travellers : null;
    let shares = null;
    if (ids?.length) { const s0 = rec.label === 'Estimate' ? transportShares({}, rec.amount, ids) : transportShares(rec.breakdown, rec.amount, ids); shares = s0; }
    return { ...meta, state: 'ok', label, stale, staleWhy, rate, amount, low: r2((rec.low ?? rec.amount) * rate), high: r2((rec.high ?? rec.amount) * rate), shares, baggagePriced: type === 'transport' && ((num(rec.breakdown.baggage) || 0) > 0 || Object.values(rec.breakdown.baggageBy || {}).some(v => num(v) > 0)) };
  }
  // Per-series statistics, with real price moves separated from exchange-rate moves.
  stats(series, cur) {
    return series.map(s => {
      const rs = s.records.filter(r => r.kind === 'price' && !r.void_reason && !(r.breakdown?.byTicket || []).some(t => num(t?.base) == null)).map(r => { const rate = this.convert(r, cur); return { ...r, rate, conv: rate == null ? null : r2(r.amount * rate) }; });
      const out = { ...s, unavailable: s.records.filter(r => !r.void_reason).at(-1)?.kind === 'unavailable' };
      if (!rs.length) return out;
      const f = rs[0], l = rs.at(-1), okAll = rs.every(r => r.conv != null), sameCur = rs.every(r => r.currency === f.currency);
      if (okAll) {
        const by = [...rs].sort((a, b) => a.conv - b.conv);
        out.stats = { currency: cur, first: f.conv, latest: l.conv, lowest: by[0].conv, highest: by.at(-1).conv, change: r2(l.conv - f.conv), pct: f.conv ? r2((l.conv - f.conv) / f.conv * 100) : null, firstAt: f.at, latestAt: l.at };
        if (sameCur) { const fxPart = r2(f.amount * (l.rate - f.rate)); out.stats.fxChange = fxPart; out.stats.priceChange = r2(out.stats.change - fxPart); out.stats.origChange = r2(l.amount - f.amount); out.stats.origCurrency = f.currency; }
      }
      out.points = rs.map(r => ({ at: r.at, v: r.conv, text: fmtMoney(r.amount, r.currency), label: r.label }));
      return out;
    });
  }
}
