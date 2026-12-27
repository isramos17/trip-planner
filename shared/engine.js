// Pure calculation engine: takes a trip context, returns dates, legs, costs, times and conflicts.
// It never reads the clock, network or database, so a frozen snapshot always gives the same answer.
import { addDays, diffDays, dateRange, localToUtc, hotelDate, haversineKm, maxDate, minDate, weekday, hm } from './time.js';
import { r2, num, allocate } from './money.js';
import { separateAt, transferMinutes, kmBetween } from './tickets.js';

export const DEFAULTS = {
  staleDays: 7, earlyCutoff: '05:00', contingencyPct: 10,
  before: { flight: 120, train: 20, bus: 20, ferry: 60, car: 10 }, after: { flight: 40, train: 10, bus: 10, ferry: 25, car: 10 },
  transfer: { flight: 45, train: 20, bus: 20, ferry: 25, car: 0 },
  minConn: { same: 60, separate: 180, ground: 15, airportChange: 240 },
  dayHours: { relaxed: 5, balanced: 8, intensive: 11 }, maxSlackDays: 1,
};
export const MODES = ['flight', 'train', 'bus', 'ferry', 'car'];
export const CATEGORIES = ['transport', 'accommodation', 'local', 'food', 'activities', 'insurance', 'extras'];
export function mergeSettings(...list) {
  const out = structuredClone(DEFAULTS);
  for (const s of list) for (const [k, v] of Object.entries(s || {})) if (v !== '' && v != null) out[k] = typeof v === 'object' && !Array.isArray(v) ? { ...out[k], ...Object.fromEntries(Object.entries(v).filter(([, x]) => x !== '' && x != null)) } : v;
  return out;
}
const iv = (v, d) => num(v) ?? d;

// ---------- transport option helpers ----------
export function optionTimes(o, S) {
  const segs = o.segments || [], n = segs.length, first = segs[0], last = segs[n - 1];
  const m1 = first?.mode || o.mode || 'flight', m2 = last?.mode || m1;
  const tf = num(o.transferFrom?.minutes), tt = num(o.transferTo?.minutes);
  const pre = iv(S.before[m1], 0) + (tf ?? iv(S.transfer[m1], 0)), post = iv(S.after[m2], 0) + (tt ?? iv(S.transfer[m2], 0));
  const out = { pre, post, assumedTransfer: tf == null || tt == null, legs: [], connections: Math.max(0, n - 1) };
  if (o.flexible) {
    out.journey = num(o.durationMin); out.door = out.journey == null ? null : pre + out.journey + post;
    out.offset = o.overnight ? 1 : 0; return out;
  }
  for (const s of segs) { const a = localToUtc(s.dep, s.from?.tz), b = localToUtc(s.arr, s.to?.tz); out.legs.push({ dep: a, arr: b, min: a != null && b != null ? (b - a) / 60000 : null }); }
  const d = out.legs[0]?.dep, a = out.legs[n - 1]?.arr;
  if (first?.dep) out.depDate = first.dep.slice(0, 10);
  if (last?.arr) { out.arrDate = last.arr.slice(0, 10); out.hotelArr = hotelDate(last.arr, S.earlyCutoff); out.arrLocal = last.arr; }
  if (first?.dep) out.depLocal = first.dep;
  if (out.depDate && out.hotelArr) out.offset = Math.max(0, diffDays(out.depDate, out.hotelArr));
  if (d != null && a != null) { out.journey = (a - d) / 60000; out.dep = d; out.arr = a; out.start = d - pre * 60000; out.end = a + post * 60000; out.door = pre + out.journey + post; }
  return out;
}
export function connectionIssues(o, S) {
  const T = optionTimes(o, S), out = [], segs = o.segments || [];
  if (o.flexible) return out;
  T.legs.forEach((l, i) => { if (l.min != null && l.min <= 0) out.push({ level: 'error', code: 'time_order', text: `Segment ${i + 1} arrives before it departs. Check the times and time zones.` }); });
  for (let i = 1; i < segs.length; i++) {
    const a = segs[i - 1], b = segs[i], w = T.legs[i].dep != null && T.legs[i - 1].arr != null ? (T.legs[i].dep - T.legs[i - 1].arr) / 60000 : null;
    const fly = a.mode === 'flight' && b.mode === 'flight', change = fly && a.to?.code && b.from?.code && a.to.code !== b.from.code;
    const split = separateAt(o, i), mixed = (a.mode === 'flight') !== (b.mode === 'flight'), km = kmBetween(a.to, b.from), moved = change || (!fly && (a.to?.code || a.to?.name) && (b.from?.code || b.from?.name) && (a.to.code || a.to.name) !== (b.from.code || b.from.name) && !(km != null && km < 0.6));
    const way = mixed || (km != null && km >= 2) ? transferMinutes(a.to, b.from, S, mixed) : 0;
    const where = a.to?.name || a.to?.code || 'the connection';
    if (change) out.push({ level: 'warn', code: 'airport_change', text: `Airport change: arrive at ${a.to.code}, leave from ${b.from.code}.` });
    if (split) out.push({ level: 'warn', code: 'separate_tickets', text: `Separate tickets at ${where}: a delay is your own risk${fly ? ', and bags may need to be collected and checked in again' : ''}.` });
    if (!fly && km >= 2) out.push({ level: 'warn', code: 'transfer_between', text: `You travel about ${Math.round(km)} km yourself from ${a.to.name || a.to.code} to ${b.from.name || b.from.code}. Add it as a segment, or remember that its cost is not included.` });
    if (w == null) continue;
    // Between a flight and another transport: leave the first, travel to the next stop, and be there as early as your settings say.
    const need = mixed ? (num(S.after[a.mode]) ?? 0) + way + (num(S.before[b.mode]) ?? 0) : change ? S.minConn.airportChange : fly ? (split ? S.minConn.separate : S.minConn.same) : way ? Math.max(S.minConn.same, way + S.minConn.ground) : moved ? S.minConn.same : S.minConn.ground;
    if (w < 0) out.push({ level: 'error', code: 'connection_impossible', text: `Impossible connection at ${where}: the next segment leaves ${hm(-w)} before you arrive.` });
    else if (w < need) out.push({ level: 'warn', code: 'tight', text: `Tight connection at ${where}: ${hm(w)}, below your ${hm(need)} minimum${mixed ? (b.mode === 'flight' ? ' (getting to the airport and checking in)' : ' (leaving the airport and getting to the next departure)') : ''}.` });
  }
  return out;
}
export function connectionList(o, S) {
  const T = optionTimes(o, S), segs = o.segments || [];
  return segs.slice(1).map((s, i) => ({ place: segs[i].to?.name || segs[i].to?.code || '', minutes: T.legs[i + 1]?.dep != null && T.legs[i]?.arr != null ? (T.legs[i + 1].dep - T.legs[i].arr) / 60000 : null }));
}
export function baggageShortfall(o, travellers) {
  if (!(o.segments || []).some(s => s.mode === 'flight') && o.mode !== 'flight') return [];
  const out = [];
  for (const t of travellers.filter(t => (o.travellerIds || []).includes(t.id))) {
    const miss = [];
    for (const k of ['cabin', 'checked']) { const need = num(t.bags?.[k]) || 0, have = num(o.baggage?.[k]?.qty) || 0; if (need > have) miss.push(`${need - have} ${k}`); }
    const kg = num(t.bags?.checkedKg), lim = num(o.baggage?.checked?.kg);
    if (kg && lim && (num(o.baggage?.checked?.qty) || 0) > 0 && kg > lim) miss.push(`${kg} kg bag over the ${lim} kg limit`);
    // Baggage that nobody has checked is unknown, which is not the same as none.
    const unknown = ['cabin', 'checked'].some(k => (num(t.bags?.[k]) || 0) > 0 && num(o.baggage?.[k]?.qty) == null);
    if (miss.length) out.push({ id: t.id, name: t.name, miss, unknown });
  }
  return out;
}
export function estimateLeg(a, b) {
  const km = haversineKm(a, b); if (km == null) return null;
  const ground = km * 1.25 / 80 * 60 + 40, air = 250 + km / 780 * 60, min = Math.min(ground, air);
  return { km: Math.round(km), minutes: Math.round(min), low: Math.round(min * 0.75), high: Math.round(min * 1.4), by: ground <= air ? 'ground' : 'air' };
}
// Local time limits for a traveller: their own earliest departure and latest return, or the trip dates when those are empty.
export function travelWindow(t, trip) {
  const f = (v, end) => (!v ? null : v.length === 10 ? v + (end ? 'T23:59' : 'T00:00') : v.slice(0, 16));
  return [f(t.earliestDeparture) || f(trip.startDate), f(t.latestReturn, 1) || f(trip.endDate, 1)];
}
export const samePlace = (a, b) => { const k = haversineKm(a, b); return k != null && k < 12; };
export function convert(amount, cur, ctx) {
  const a = num(amount); if (a == null) return null;
  if (!cur || cur === ctx.trip.currency) return r2(a);
  const r = ctx.rates?.[cur]; return r ? r2(a * r) : null;
}

// ---------- dates ----------
export function layoutStops(ctx, plan, S) {
  const cities = new Map(ctx.cities.map(c => [c.id, c])), byOpt = new Map(ctx.transport.map(o => [o.id, o]));
  const chosen = selectedIds(ctx.transport, plan.transportIds).map(i => byOpt.get(i));
  const stops = []; let d = plan.startDate || ctx.trip.startDate;
  plan.stops.forEach((s, i) => {
    const c = cities.get(s.cityId); if (!c || !d) return;
    const nights = Math.max(0, iv(s.nights, 0)), depart = addDays(d, nights);
    stops.push({ index: i, cityId: c.id, name: c.name, arrive: d, depart, nights });
    const next = plan.stops[i + 1]; let off = 0;
    if (next) for (const o of chosen) if (o.fromCityId === c.id && o.toCityId === next.cityId) off = Math.max(off, optionTimes(o, S).offset || 0);
    d = addDays(depart, off);
  });
  return stops;
}
export const selectedIds = (options, ids) => options.filter(o => o.booked || (ids || []).includes(o.id)).map(o => o.id);

export function evaluate(ctx, planArg) {
  const plan = planArg || ctx.trip.plan, S = mergeSettings(ctx.settings, ctx.trip.settings), trip = ctx.trip;
  const cityOf = new Map(ctx.cities.map(c => [c.id, c])), T = ctx.travellers, allIds = T.map(t => t.id), nameOf = Object.fromEntries(T.map(t => [t.id, t.name]));
  const conflicts = [], lines = [], minor = [];
  const flag = (level, code, text, ref) => conflicts.push({ level, code, text, ...ref });
  const stops = layoutStops(ctx, plan, S);
  const chosenT = selectedIds(ctx.transport, plan.transportIds).map(i => ctx.transport.find(o => o.id === i));
  const chosenS = selectedIds(ctx.stays, plan.stayIds).map(i => ctx.stays.find(o => o.id === i));
  const used = new Set();
  const priceLine = (o, extra, problem) => {
    const p = o.price || { state: 'unknown' }, ids = extra.weights ? null : o.travellerIds.filter(i => allIds.includes(i));
    const weights = extra.weights || Object.fromEntries((ids.length ? ids : allIds).map(i => [i, 1]));
    const base = { main: true, optionId: o.id, label: o.title || o.name || 'Option', ...extra, weights, date: extra.date, priceLabel: p.label, at: p.date, source: p.source, stale: p.stale };
    if (problem && !o.booked) return lines.push({ ...base, status: 'unknown', why: problem, needsPrice: true });
    if (p.state !== 'ok') return lines.push({ ...base, status: 'unknown', needsPrice: p.state === 'needs_new', why: { needs_new: `Needs new price (${p.why})`, unknown: 'No price entered', unavailable: 'No longer available', no_fx: `No exchange rate for ${p.currency}`, partial: `Price missing for ${p.missing?.join('; ')}` }[p.state] || 'No price entered' });
    let fixed = null;
    if (p.shares && !extra.weights) { const conv = allocate(p.amount, p.shares); fixed = Object.keys(conv).length ? conv : null; if (Object.keys(p.shares).some(k => !allIds.includes(k))) fixed = null; }
    lines.push({ ...base, status: p.label === 'Booked' ? 'booked' : p.label === 'Estimate' ? 'estimate' : 'quoted', amount: p.amount, low: p.low, high: p.high, fixed });
  };

  // --- general checks ---
  if (!T.length) flag('warn', 'no_travellers', 'Add at least one traveller.');
  if (stops.length) {
    if (trip.startDate && stops[0].arrive < trip.startDate) flag('error', 'before_start', `The route starts on ${stops[0].arrive}, before the trip start ${trip.startDate}.`);
    const end = stops.at(-1).depart;
    if (trip.endDate && end > trip.endDate) flag('error', 'after_end', `The route ends on ${end}, ${diffDays(trip.endDate, end)} day(s) after the trip end ${trip.endDate}.`, { over: diffDays(trip.endDate, end) });
    else if (trip.endDate && end < trip.endDate) flag('info', 'spare_days', `${diffDays(end, trip.endDate)} day(s) are not planned yet.`);
  }
  const inPlan = new Set(stops.map(s => s.cityId));
  for (const c of ctx.cities) if (c.must && !inPlan.has(c.id)) flag('error', 'must_missing', `${c.name} is a must-visit but is not in the route.`, { cityId: c.id });
  stops.forEach((s, i) => {
    const c = cityOf.get(s.cityId), ref = { cityId: c.id };
    if (num(c.min) != null && s.nights < num(c.min)) flag('warn', 'min_nights', `${c.name}: ${s.nights} night(s), below your minimum of ${c.min}.`, ref);
    if (num(c.max) != null && s.nights > num(c.max)) flag('warn', 'max_nights', `${c.name}: ${s.nights} night(s), above your maximum of ${c.max}.`, ref);
    if (c.fixedArrive && c.fixedArrive !== s.arrive) flag('error', 'fixed_date', `${c.name} must start on ${c.fixedArrive}, but the route arrives on ${s.arrive}.`, ref);
    if (c.fixedDepart && c.fixedDepart !== s.depart) flag('error', 'fixed_date', `${c.name} must end on ${c.fixedDepart}, but the route leaves on ${s.depart}.`, ref);
    if (num(c.lockedPos) && num(c.lockedPos) !== i + 1) flag('error', 'locked', `${c.name} is locked to position ${c.lockedPos}, but is number ${i + 1}.`, ref);
  });

  // --- who is where ---
  const idx = new Map(stops.map((s, i) => [s.cityId, i])), last = stops.length - 1, who = {};
  for (const t of T) {
    let j = 0, l = last;
    if (t.joinCityId) { if (idx.has(t.joinCityId)) j = idx.get(t.joinCityId); else if (last >= 0) flag('error', 'join', `${t.name} joins in ${cityOf.get(t.joinCityId)?.name || 'a removed city'}, which is not in the route.`, { travellerId: t.id }); }
    if (t.leaveCityId) { if (idx.has(t.leaveCityId)) l = idx.get(t.leaveCityId); else if (last >= 0) flag('error', 'leave', `${t.name} leaves from ${cityOf.get(t.leaveCityId)?.name || 'a removed city'}, which is not in the route.`, { travellerId: t.id }); }
    if (last >= 0 && l < j) { flag('error', 'join_order', `${t.name} leaves before joining in this city order.`, { travellerId: t.id }); l = j; }
    who[t.id] = { join: j, leave: l, from: stops[j]?.arrive, to: stops[l]?.depart, minutes: 0, estMinutes: 0, route: [], intervals: [] };
  }

  // --- legs ---
  const legs = [];
  const buildLeg = (leg) => {
    const { from, to, ids } = leg, cands = chosenT.filter(o => (o.fromCityId || null) === (leg.fromCityId || null) && (o.toCityId || null) === (leg.toCityId || null));
    leg.choices = []; const need = new Set(ids);
    const usable = cands.filter(o => o.travellerIds.some(i => need.has(i))).map(o => ({ o, t: optionTimes(o, S) })).map(x => {
      let bad = null; const { o, t } = x;
      if (!o.flexible) {
        if (!t.depDate || !t.arrDate) bad = 'Needs dates';
        else if (leg.kind === 'in') { const s = stops[leg.stop]; if (t.hotelArr < s.arrive || t.hotelArr >= maxDate(s.depart, addDays(s.arrive, 1))) bad = `Needs new price: arrives ${t.hotelArr}, the route needs ${s.arrive}`; }
        else if (leg.kind === 'out') { const s = stops[leg.stop]; if (t.depDate > s.depart || t.depDate < s.arrive) bad = `Needs new price: leaves ${t.depDate}, the route needs ${s.depart}`; }
        else if (t.depDate !== leg.date) bad = `Needs new price: leaves ${t.depDate}, the route needs ${leg.date}`;
      }
      return { ...x, bad };
    }).sort((a, b) => !!a.bad - !!b.bad || !!b.o.booked - !!a.o.booked);
    let legDoor = 0;
    for (const { o, t, bad } of usable) {
      const cover = o.travellerIds.filter(i => need.has(i));
      if (!cover.length) { if (!o.booked) flag('warn', 'double_transport', `${o.title || 'An option'} overlaps another selected option for ${leg.label}.`, { optionId: o.id }); continue; }
      cover.forEach(i => need.delete(i)); used.add(o.id);
      const extraPeople = o.travellerIds.filter(i => !ids.includes(i));
      if (extraPeople.length) flag('warn', 'extra_people', `${o.title || leg.label} is priced for ${extraPeople.map(i => nameOf[i] || 'a removed traveller').join(', ')}, who do not travel this leg.`, { optionId: o.id });
      leg.choices.push({ optionId: o.id, ids: cover, bad, door: t.door, connections: t.connections, assumedTransfer: t.assumedTransfer, overnight: (t.offset || 0) > 0 });
      if (bad) flag(o.booked ? 'error' : 'warn', o.booked ? 'booked_mismatch' : 'needs_price', o.booked ? `Booked: ${o.title || leg.label} does not match the route any more. The booking was not changed. ${bad.replace('Needs new price: ', '')}.` : `${o.title || leg.label}: ${bad}.`, { optionId: o.id });
      priceLine(o, { category: 'transport', date: t.depDate || leg.date, cityId: leg.toCityId || leg.fromCityId, legId: leg.id }, bad);
      const short = baggageShortfall(o, T.filter(x => cover.includes(x.id)));
      if (short.length && !o.price?.baggagePriced) {
        const txt = short.map(s => `${s.name}: ${s.miss.join(', ')}`).join('; ');
        lines.push({ category: 'transport', main: true, status: 'unknown', label: `Extra baggage on ${o.title || leg.label}`, why: short.some(s => s.unknown) ? `Not known if the fare includes it (${txt})` : `Not included and not priced (${txt})`, weights: Object.fromEntries(short.map(s => [s.id, 1])), optionId: o.id, date: t.depDate, cityId: leg.toCityId || leg.fromCityId });
        flag('warn', 'baggage', short.some(s => s.unknown) ? `Baggage not checked on ${o.title || leg.label}. ${txt}. Enter the bags that the fare includes, or the baggage fee.` : `Insufficient baggage on ${o.title || leg.label}. ${txt}. Add the baggage fee to get the real price.`, { optionId: o.id });
      }
      for (const [k, tr, place] of [['from', o.transferFrom, leg.fromCityId], ['to', o.transferTo, leg.toCityId]]) {
        const lo = num(tr?.low) ?? num(tr?.cost), hi = num(tr?.high) ?? lo;
        if (lo == null) { minor.push(`Transfer ${k === 'from' ? 'to departure' : 'from arrival'} for ${o.title || leg.label}`); continue; }
        const a = convert(lo, o.currency, ctx), b = convert(hi, o.currency, ctx);
        const L = { category: 'local', main: false, label: `Transfer ${k === 'from' ? 'to departure' : 'from arrival'}: ${o.title || leg.label}`, weights: Object.fromEntries(cover.map(i => [i, 1])), date: k === 'from' ? t.depDate || leg.date : t.arrDate || leg.date, cityId: place || leg.toCityId || leg.fromCityId, optionId: o.id, transfer: true };
        lines.push(a == null || b == null ? { ...L, status: 'unknown', why: `No exchange rate for ${o.currency}` } : { ...L, status: 'estimate', low: a, high: b, amount: r2((a + b) / 2) });
      }
      for (const c of connectionIssues(o, S)) flag(c.level, c.code, `${o.title || leg.label}: ${c.text}`, { optionId: o.id });
      for (const i of cover) {
        const w = who[i];
        if (t.door != null) { w.minutes += t.door; if (t.start != null) w.intervals.push([t.start, t.end]); }
        else w.unknownTime = true;
        if (o.flexible && t.door != null) w.estMinutes += t.door;
        if (!bad && !o.flexible) {
          if (leg.kind === 'in') { w.from = maxDate(t.hotelArr, stops[leg.stop].arrive); w.arrAt = t.arrLocal; }
          if (leg.kind === 'out') { w.to = minDate(t.depDate, stops[leg.stop].depart); w.depAt = t.depLocal; }
          const tr = T.find(x => x.id === i);
          const [lim0, lim1] = travelWindow(tr, trip);
          if (leg.kind === 'in' && lim0 && t.depLocal < lim0) flag('error', 'availability', `${tr.name} cannot leave before ${lim0.replace('T', ' ')}${tr.earliestDeparture ? '' : ' (trip start)'}, but ${o.title || 'the option'} leaves ${t.depLocal.replace('T', ' ')}.`, { travellerId: i, optionId: o.id });
          if (leg.kind === 'out' && lim1 && t.arrLocal > lim1) flag('error', 'availability', `${tr.name} must be back by ${lim1.replace('T', ' ')}${tr.latestReturn ? '' : ' (trip end)'}, but ${o.title || 'the option'} arrives ${t.arrLocal.replace('T', ' ')}.`, { travellerId: i, optionId: o.id });
          if (leg.kind === 'in' && t.hotelArr > stops[leg.stop].arrive) flag('info', 'late_join', `${tr.name} arrives on ${t.hotelArr}, after the group's first day in ${to.name}.`, { travellerId: i });
        }
        w.route.push({ kind: leg.kind, optionId: o.id, from: from?.name, to: to?.name, date: t.depDate || leg.date, minutes: t.door });
      }
      legDoor = Math.max(legDoor, t.door || 0);
      leg.offset = Math.max(leg.offset || 0, t.offset || 0);
    }
    leg.uncovered = [...need];
    if (need.size) {
      const e = estimateLeg(from, to); leg.estimate = e;
      lines.push({ category: 'transport', main: true, status: 'unknown', missing: true, label: leg.label, why: `No option selected for ${leg.uncovered.map(i => nameOf[i]).join(', ')}`, weights: Object.fromEntries(leg.uncovered.map(i => [i, 1])), date: leg.date, cityId: leg.toCityId || leg.fromCityId, legId: leg.id });
      for (const i of need) { const w = who[i]; if (e) { w.minutes += e.minutes; w.estMinutes += e.minutes; } else w.unknownTime = true; w.route.push({ kind: leg.kind, from: from?.name, to: to?.name, date: leg.date, minutes: e?.minutes ?? null, estimate: true }); }
      if (e) legDoor = Math.max(legDoor, e.minutes);
    }
    leg.group = legDoor || null;
    leg.from = from?.name; leg.to = to?.name; delete leg.ids0;
    legs.push(leg);
  };
  if (stops.length) {
    for (const [stop, s] of stops.entries()) {
      const c = cityOf.get(s.cityId), groups = new Map();
      for (const t of T.filter(t => who[t.id].join === stop)) {
        if (!t.start?.name) { flag('info', 'no_start', `${t.name} has no start location, so the journey there is not counted.`, { travellerId: t.id }); minor.push(`Journey to the trip for ${t.name}`); continue; }
        if (samePlace(t.start, c)) continue;
        const shared = chosenT.find(o => !o.fromCityId && o.toCityId === c.id && o.travellerIds.includes(t.id) && o.travellerIds.length > 1);
        const k = shared ? shared.id : t.start.name; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(t);
      }
      for (const [k, g] of groups) buildLeg({ id: `in:${s.cityId}:${k}`, kind: 'in', stop, fromCityId: null, toCityId: c.id, from: g[0].start, to: c, ids: g.map(t => t.id), date: s.arrive, label: `${g[0].start.name} → ${c.name}` });
      const n = stops[stop + 1];
      if (n) {
        const d = cityOf.get(n.cityId), ids = T.filter(t => who[t.id].join <= stop && who[t.id].leave > stop).map(t => t.id);
        if (ids.length) buildLeg({ id: `mid:${c.id}:${d.id}`, kind: 'mid', stop, fromCityId: c.id, toCityId: d.id, from: c, to: d, ids, date: s.depart, label: `${c.name} → ${d.name}` });
      }
      const outG = new Map();
      for (const t of T.filter(t => who[t.id].leave === stop)) {
        const e = t.end?.name ? t.end : t.start;
        if (!e?.name) { minor.push(`Journey home for ${t.name}`); continue; }
        if (samePlace(e, c)) continue;
        const shared = chosenT.find(o => o.fromCityId === c.id && !o.toCityId && o.travellerIds.includes(t.id) && o.travellerIds.length > 1);
        const k = shared ? shared.id : e.name; if (!outG.has(k)) outG.set(k, []); outG.get(k).push({ t, e });
      }
      for (const [k, g] of outG) buildLeg({ id: `out:${s.cityId}:${k}`, kind: 'out', stop, fromCityId: c.id, toCityId: null, from: c, to: g[0].e, ids: g.map(x => x.t.id), date: s.depart, label: `${c.name} → ${g[0].e.name}` });
    }
  }
  for (const o of chosenT) if (!used.has(o.id)) {
    flag(o.booked ? 'error' : 'warn', o.booked ? 'booked_unused' : 'unused', o.booked ? `Booked: ${o.title || 'transport'} is not used by this route. It was not changed and its cost still counts.` : `${o.title || 'A selected option'} does not fit this route any more.`, { optionId: o.id });
    if (o.booked) priceLine(o, { category: 'transport', date: optionTimes(o, S).depDate, cityId: null });
  }
  // Consecutive journeys must be physically possible for each traveller.
  for (const t of T) { const x = who[t.id].intervals; for (let i = 1; i < x.length; i++) if (x[i][0] < x[i - 1][1]) flag('error', 'overlap_transport', `${t.name}: one journey starts before the previous one ends.`, { travellerId: t.id }); }

  // --- accommodation ---
  const stayRows = [];
  for (const s of stops) {
    const c = cityOf.get(s.cityId), present = {}; // traveller -> nights needing a bed
    T.forEach(t => { const w = who[t.id], i = idx.get(s.cityId); if (i < w.join || i > w.leave) return; const a = i === w.join ? maxDate(w.from, s.arrive) : s.arrive, b = i === w.leave ? minDate(w.to, s.depart) : s.depart; const n = dateRange(a, b); if (n.length) present[t.id] = new Set(n); });
    const mine = chosenS.filter(o => o.cityId === c.id), row = { cityId: c.id, choices: [], uncovered: {} };
    for (const o of mine) {
      used.add(o.id);
      const okDates = o.checkIn && o.checkOut && diffDays(o.checkIn, o.checkOut) > 0, nights = okDates ? dateRange(o.checkIn, o.checkOut) : [], guests = o.travellerIds.filter(i => allIds.includes(i));
      const alone = !mine.some(x => x !== o && x.travellerIds.some(i => guests.includes(i)));
      let bad = null;
      if (!okDates) bad = 'Needs dates';
      else if (o.checkIn < s.arrive || o.checkOut > s.depart || (alone && (o.checkIn !== guests.reduce((m, i) => { const f = present[i] && [...present[i]][0]; return f && (!m || f < m) ? f : m; }, null) || o.checkOut !== s.depart && guests.some(i => present[i] && [...present[i]].some(d => d >= o.checkOut))))) bad = `Needs new price: ${o.checkIn} to ${o.checkOut}, the route needs ${s.arrive} to ${s.depart}`;
      row.choices.push({ optionId: o.id, bad });
      if (bad) flag(o.booked ? 'error' : 'warn', o.booked ? 'booked_mismatch' : 'needs_price', o.booked ? `Booked: ${o.name || 'stay'} in ${c.name} does not match the route any more (${o.checkIn} to ${o.checkOut}). The booking was not changed.` : `${o.name || 'Stay'} in ${c.name}: ${bad}.`, { optionId: o.id });
      if (num(o.capacity) != null && num(o.capacity) < guests.length) flag('error', 'capacity', `${o.name || 'Stay'} fits ${o.capacity}, but ${guests.length} travellers are assigned.`, { optionId: o.id });
      const w = {}; for (const i of guests) { const n = nights.filter(d => present[i]?.has(d)).length; if (n) w[i] = n; }
      const cover = bad && !o.booked ? guests : Object.keys(w);
      for (const i of cover) { if (bad && !o.booked) { present[i]?.clear(); continue; } for (const d of nights) if (present[i].has(d)) present[i].delete(d); }
      priceLine(o, { category: 'accommodation', cityId: c.id, date: o.checkIn, nights: nights.length ? nights : null, weights: Object.keys(w).length ? w : Object.fromEntries((guests.length ? guests : allIds).map(i => [i, 1])) }, bad);
      const arr = T.map(t => ({ t, a: legs.filter(l => l.toCityId === c.id).flatMap(l => l.choices).filter(x => x.ids.includes(t.id) && !x.bad).map(x => ctx.transport.find(q => q.id === x.optionId)).map(q => optionTimes(q, S))[0] })).filter(x => x.a?.arrLocal && guests.includes(x.t.id));
      if (o.checkInTo && arr.length) { const late = arr.filter(x => utcMin(x.a.arrLocal, x.a.post) > `${x.a.hotelArr}T${o.checkInTo}` ); if (late.length) flag('warn', 'late_checkin', `${late.map(x => x.t.name).join(', ')} reach ${o.name || 'the stay'} after check-in closes at ${o.checkInTo}.`, { optionId: o.id }); }
    }
    const left = Object.entries(present).filter(([, n]) => n.size), pn = left.reduce((a, [, n]) => a + n.size, 0);
    if (pn) {
      row.uncovered = Object.fromEntries(left.map(([i, n]) => [i, n.size]));
      const lo = convert(c.lodging?.low, c.lodging?.currency, ctx), hi = convert(c.lodging?.high ?? c.lodging?.low, c.lodging?.currency, ctx), weights = row.uncovered, nights = [...new Set(left.flatMap(([, n]) => [...n]))].sort();
      const L = { category: 'accommodation', main: true, cityId: c.id, date: s.arrive, nights, weights, label: `Accommodation in ${c.name}`, missing: true };
      lines.push(lo != null && hi != null ? { ...L, status: 'estimate', low: r2(lo * pn), high: r2(hi * pn), amount: r2((lo + hi) / 2 * pn), why: 'Your nightly estimate' } : { ...L, status: 'unknown', why: `No option selected (${nights.length} night${nights.length > 1 ? 's' : ''})` });
    }
    stayRows.push(row);
  }
  for (const o of chosenS) if (!used.has(o.id)) { if (o.booked) { flag('error', 'booked_unused', `Booked: ${o.name || 'stay'} is in a city that is not in the route. Its cost still counts.`, { optionId: o.id }); priceLine(o, { category: 'accommodation', date: o.checkIn, cityId: o.cityId }); } }

  // --- daily spending: each calendar day belongs to the city the traveller is in (arrival day counts for the new city) ---
  const days = {}; // traveller -> date -> cityId
  for (const t of T) {
    const w = who[t.id]; days[t.id] = {}; if (!stops.length) continue;
    for (let d = w.from; d <= w.to; d = addDays(d, 1)) { const s = stops.findLast((s, i) => i >= w.join && i <= w.leave && s.arrive <= d); if (s) days[t.id][d] = s.cityId; }
  }
  for (const s of stops) {
    const c = cityOf.get(s.cityId), cnt = {}, dates = new Set();
    for (const t of T) for (const [d, cid] of Object.entries(days[t.id])) if (cid === c.id) { cnt[t.id] = (cnt[t.id] || 0) + 1; dates.add(d); }
    const pd = Object.values(cnt).reduce((a, b) => a + b, 0); s.personDays = pd; if (!pd) continue;
    let any = false;
    for (const k of ['food', 'local', 'activities']) {
      const r = c.daily?.[k]; if (num(r?.low) == null && num(r?.high) == null) continue; any = true;
      const lo = convert(r.low ?? r.high, c.daily.currency, ctx), hi = convert(num(r.high) ?? r.low, c.daily.currency, ctx);
      const L = { category: k, main: false, daily: true, label: `${{ food: 'Food', local: 'Local transport', activities: 'Activities' }[k]} in ${c.name}`, weights: { ...cnt }, cityId: c.id, date: s.arrive, days: [...dates].sort() };
      lines.push(lo == null || hi == null ? { ...L, status: 'unknown', why: `No exchange rate for ${c.daily.currency}` } : { ...L, status: 'estimate', low: r2(lo * pd), high: r2(hi * pd), amount: r2((lo + hi) / 2 * pd) });
    }
    if (!any) minor.push(`Daily spending in ${c.name}`);
  }
  // --- planned activities, budget items, unplanned expenses ---
  for (const a of ctx.activities || []) {
    if (a.free || a.kind === 'note') continue;
    const ids = (a.travellerIds?.length ? a.travellerIds : allIds).filter(i => allIds.includes(i)); if (!ids.length) continue;
    const amt = convert(a.cost, a.currency, ctx), L = { category: 'activities', main: false, label: a.title, weights: Object.fromEntries(ids.map(i => [i, 1])), date: a.date, cityId: a.cityId || days[ids[0]]?.[a.date] || null };
    if (amt == null) minor.push(`${a.title} (planned activity)`); else { const v = r2(a.perPerson ? amt * ids.length : amt); lines.push({ ...L, status: a.booked ? 'booked' : 'quoted', amount: v, low: v, high: v }); }
  }
  for (const b of ctx.budgetItems || []) {
    const ids = (b.travellerIds?.length ? b.travellerIds : allIds).filter(i => allIds.includes(i)); if (!ids.length) continue;
    const lo = convert(b.low, b.currency, ctx), hi = convert(num(b.high) ?? b.low, b.currency, ctx), L = { category: b.category || 'extras', main: false, label: b.label, weights: Object.fromEntries(ids.map(i => [i, 1])), date: b.date || null, cityId: b.cityId || null };
    lines.push(lo == null || hi == null ? { ...L, status: 'unknown', why: num(b.low) == null ? 'No amount entered' : `No exchange rate for ${b.currency}` } : { ...L, status: b.booked ? 'booked' : lo === hi ? 'quoted' : 'estimate', low: lo, high: hi, amount: r2((lo + hi) / 2) });
  }
  let paid = 0, paidMain = 0; const paidBy = {};
  for (const e of ctx.expenses || []) {
    const amt = expenseAmount(e, ctx); if (amt == null) { minor.push(`Expense ${e.title} (no exchange rate)`); continue; }
    const main = e.category === 'transport' || e.category === 'accommodation'; paid += amt; if (main) paidMain += amt;
    const sh = expenseShares(e, amt, allIds); for (const [i, v] of Object.entries(sh)) paidBy[i] = r2((paidBy[i] || 0) + v);
    if (e.unplanned) lines.push({ category: e.category || 'extras', main, label: e.title, status: 'booked', amount: amt, low: amt, high: amt, fixed: sh, weights: sh, date: e.date, cityId: e.cityId || null });
  }

  const out = { stops, legs, stays: stayRows, conflicts, days, minor };
  Object.assign(out, totals(lines, T, cityOf));
  out.lines = lines.map(({ fixed, ...l }) => l);
  // --- time ---
  const iv2 = T.flatMap(t => who[t.id].intervals).sort((a, b) => a[0] - b[0]); let union = 0, cur = null;
  for (const [a, b] of iv2) { if (!cur || a > cur[1]) { if (cur) union += cur[1] - cur[0]; cur = [a, b]; } else cur[1] = Math.max(cur[1], b); }
  if (cur) union += cur[1] - cur[0];
  let group = union / 60000;
  for (const l of legs) { const est = Math.max(0, ...l.choices.filter(c => ctx.transport.find(o => o.id === c.optionId).flexible).map(c => c.door || 0), l.uncovered.length ? l.estimate?.minutes || 0 : 0); group += est; }
  const person = T.reduce((a, t) => a + who[t.id].minutes, 0), estP = T.reduce((a, t) => a + who[t.id].estMinutes, 0);
  out.time = { group: Math.round(group), person: Math.round(person), estimatedPerson: Math.round(estP), unknown: T.some(t => who[t.id].unknownTime), connections: legs.flatMap(l => l.choices).reduce((a, c) => a + (c.connections || 0), 0), stayChanges: Math.max(0, new Set(stayRows.flatMap(r => r.choices.map(c => c.optionId))).size + stayRows.filter(r => !r.choices.length).length - 1) };
  out.travellers = Object.fromEntries(T.map(t => { const w = who[t.id]; return [t.id, { name: t.name, from: w.from, to: w.to, minutes: Math.round(w.minutes), route: w.route, ...out.byTraveller[t.id], paid: paidBy[t.id] || 0 }]; }));
  out.budget = budget(ctx, out, S, r2(paid), r2(paidMain));
  for (const k of ['main', 'total']) for (const b of [out.budget[k]]) { if (b?.state === 'over') flag('error', 'budget_' + k, `${k === 'main' ? 'Main' : 'Total'} budget exceeded${b.who?.length ? ' for ' + b.who.map(i => nameOf[i]).join(', ') : ''}.`); else if (b?.state === 'risk') flag('warn', 'budget_' + k, `${k === 'main' ? 'Main' : 'Total'} budget is at risk once the upper estimates and contingency are included.`); }
  if (out.budget.nested) flag('warn', 'budget_nested', out.budget.nested);
  for (const t of T) if (num(t.budget) != null && t.budget !== '' && out.travellers[t.id].total.expected > num(t.budget)) flag('warn', 'budget_person', `${t.name} is over their own budget.`, { travellerId: t.id });
  const seen = new Set(); out.conflicts = conflicts.filter(c => !seen.has(c.text) && seen.add(c.text)).sort((a, b) => 'ewi'.indexOf(a.level[0]) - 'ewi'.indexOf(b.level[0]));
  return out;
}
function utcMin(local, add) { return new Date(Date.parse(local + ':00Z') + add * 60000).toISOString().slice(0, 16); }
export function expenseAmount(e, ctx) { const a = num(e.amount); if (a == null) return null; if (!e.currency || e.currency === ctx.trip.currency) return r2(a); if (e.fxTo === ctx.trip.currency && num(e.fxRate)) return r2(a * num(e.fxRate)); return convert(a, e.currency, ctx); }
export function expenseShares(e, amt, allIds) {
  if (e.custom && Object.keys(e.custom).some(k => num(e.custom[k]) > 0)) return allocate(amt, Object.fromEntries(Object.entries(e.custom).map(([k, v]) => [k, num(v) || 0])));
  const ids = (e.travellerIds?.length ? e.travellerIds : allIds).filter(i => allIds.includes(i)); return allocate(amt, Object.fromEntries(ids.map(i => [i, 1])));
}
const zero = () => ({ booked: 0, quoted: 0, estimate: 0, expected: 0, low: 0, high: 0, unknown: 0 });
function add(o, st, a, l, h) { if (st === 'unknown') { o.unknown++; return; } o[st] = r2(o[st] + a); o.expected = r2(o.expected + a); o.low = r2(o.low + l); o.high = r2(o.high + h); }
function totals(lines, T, cityOf) {
  const main = zero(), total = zero(), byCategory = {}, byCity = {}, byDay = {}, byTraveller = Object.fromEntries(T.map(t => [t.id, { main: zero(), total: zero(), byCategory: {} }])), unknown = [];
  for (const l of lines) {
    const st = l.status, { amount = 0, low = 0, high = 0 } = l;
    add(total, st, amount, low, high); if (l.main) add(main, st, amount, low, high);
    add(byCategory[l.category] ??= zero(), st, amount, low, high); add(byCity[l.cityId || ''] ??= zero(), st, amount, low, high);
    if (st === 'unknown') { unknown.push({ label: l.label, why: l.why, category: l.category, optionId: l.optionId, legId: l.legId, cityId: l.cityId }); }
    const A = l.fixed || allocate(amount, l.weights), L = allocate(low, l.weights), H = allocate(high, l.weights);
    l.shares = st === 'unknown' ? {} : A;
    for (const i of Object.keys(l.weights)) { const b = byTraveller[i]; if (!b) continue; const a = A[i] || 0, lo = l.fixed ? a : L[i] || 0, hi = l.fixed ? a : H[i] || 0; add(b.total, st, a, lo, hi); if (l.main) add(b.main, st, a, lo, hi); add(b.byCategory[l.category] ??= zero(), st, a, lo, hi); }
    const ds = l.nights?.length ? l.nights : l.days?.length ? l.days : [l.date || 'No date'];
    if (st === 'unknown') add(byDay[ds[0]] ??= zero(), st, 0, 0, 0);
    else { const w = Object.fromEntries(ds.map(d => [d, 1])), a = allocate(amount, w), lo = allocate(low, w), hi = allocate(high, w); for (const d of ds) add(byDay[d] ??= zero(), st, a[d] || 0, lo[d] || 0, hi[d] || 0); }
  }
  void cityOf;
  return { totals: { main, total }, byCategory, byCity, byDay, byTraveller, unknown };
}
function budget(ctx, ev, S, paid, paidMain) {
  const B = ctx.trip.budget || {}, pct = num(B.contingencyPct) ?? S.contingencyPct, out = { contingencyPct: pct };
  for (const k of ['main', 'total']) {
    const t = ev.totals[k], L = B[k] || {}, cont = r2((t.expected - t.booked) * pct / 100), p = k === 'main' ? paidMain : paid;
    const o = { planned: t.expected, low: t.low, high: t.high, booked: t.booked, paid: p, toPay: r2(t.expected - p), contingency: cont, unknown: t.unknown };
    if (L.on && num(L.amount) != null) {
      o.basis = L.basis === 'person' ? 'person' : 'group'; o.limit = num(L.amount);
      if (o.basis === 'group') { o.remaining = r2(o.limit - t.expected); o.state = t.expected > o.limit ? 'over' : t.high + cont > o.limit ? 'risk' : 'ok'; }
      else {
        const per = Object.entries(ev.byTraveller).map(([i, x]) => ({ i, e: x[k].expected, h: r2(x[k].high + (x[k].expected - x[k].booked) * pct / 100) })), top = Math.max(0, ...per.map(x => x.e));
        o.remaining = r2(o.limit - top); o.who = per.filter(x => x.e > o.limit).map(x => x.i); o.state = o.who.length ? 'over' : per.some(x => x.h > o.limit) ? 'risk' : 'ok';
      }
    }
    out[k] = o;
  }
  const n = Math.max(1, ctx.travellers.length), g = o => (o.limit == null ? null : o.basis === 'person' ? o.limit * n : o.limit);
  if (g(out.main) != null && g(out.total) != null && g(out.main) > g(out.total)) out.nested = 'The main budget is higher than the total budget. The total already includes the main budget, so the total limit will always bite first.';
  return out;
}
export function openCheck(att, date) { return !(att?.openDays?.length && !att.openDays.includes(weekday(date))) && !(att?.closedDates || '').split(/[,\s]+/).includes(date); }
export function settle(ctx) {
  const ids = ctx.travellers.map(t => t.id), net = Object.fromEntries(ids.map(i => [i, 0]));
  for (const e of ctx.expenses || []) { const a = expenseAmount(e, ctx); if (a == null || !(e.paidBy in net)) continue; net[e.paidBy] = r2(net[e.paidBy] + a); for (const [i, v] of Object.entries(expenseShares(e, a, ids))) if (i in net) net[i] = r2(net[i] - v); }
  const plus = ids.filter(i => net[i] > 0).map(i => [i, net[i]]).sort((a, b) => b[1] - a[1]), minus = ids.filter(i => net[i] < 0).map(i => [i, -net[i]]).sort((a, b) => b[1] - a[1]), pay = [];
  while (plus.length && minus.length) { const v = r2(Math.min(plus[0][1], minus[0][1])); if (v > 0) pay.push({ from: minus[0][0], to: plus[0][0], amount: v }); plus[0][1] = r2(plus[0][1] - v); minus[0][1] = r2(minus[0][1] - v); if (plus[0][1] <= 0) plus.shift(); if (minus[0][1] <= 0) minus.shift(); }
  return { net, pay };
}
