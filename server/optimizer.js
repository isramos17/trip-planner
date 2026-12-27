// Route optimizer. Works layer by layer over sets of visited cities and keeps every non-dominated (cost, time) partial plan.
// Two partial plans that visited the same cities, end in the same city and arrive on the same day have the same future,
// so only the non-dominated ones matter. That makes the search exact as long as no list had to be trimmed.
import { evaluate, mergeSettings, optionTimes, connectionIssues, baggageShortfall, estimateLeg, samePlace, convert, travelWindow } from '../shared/engine.js';
import { addDays, diffDays, hm } from '../shared/time.js';
import { r2, num, allocate, fmtMoney } from '../shared/money.js';
import { starterCities } from './adapters/places.js';

const mid = (r, cur, ctx) => { const a = convert(r?.low ?? r?.high, cur, ctx), b = convert(num(r?.high) ?? r?.low, cur, ctx); return a == null || b == null ? null : (a + b) / 2; };

function prepare(ctx, opt = {}) {
  const S = mergeSettings(ctx.settings, ctx.trip.settings), trip = ctx.trip, T = ctx.travellers, tix = new Map(T.map((t, i) => [t.id, i])), relax = opt.relax || {};
  const cities = ctx.cities.filter(c => !(relax.drop || []).includes(c.id)), cix = new Map(cities.map((c, i) => [c.id, i])), nT = T.length, full = (1 << nT) - 1, len = diffDays(trip.startDate, trip.endDate) + (relax.days || 0);
  const booked = o => !!o.booked && !(relax.unbook || []).includes(o.id), P = { ctx, S, T, nT, full, cities, trip, start: trip.startDate, end: addDays(trip.endDate, relax.days || 0), opt, relax, approx: false };
  P.C = cities.map(c => { const lo = Math.max(0, (num(c.min) ?? Math.min(1, num(c.max) ?? 1)) - (relax.min?.[c.id] || 0)), dl = ['food', 'local', 'activities'].reduce((a, k) => a + (mid(c.daily?.[k], c.daily?.currency, ctx) ?? 0), 0); return { c, must: c.must !== false || !!opt.includeOptional, min: lo, max: Math.max(lo, num(c.max) == null || relax.max ? Math.max(len, lo) : num(c.max)), ideal: num(c.ideal), lock: relax.unlock ? null : num(c.lockedPos), fa: relax.dates ? null : c.fixedArrive || null, fd: relax.dates ? null : c.fixedDepart || null, daily: dl, bed: mid(c.lodging, c.lodging?.currency, ctx) }; });
  P.join = T.map(t => (t.joinCityId && cix.has(t.joinCityId) ? cix.get(t.joinCityId) : -1)); P.leave = T.map(t => (t.leaveCityId && cix.has(t.leaveCityId) ? cix.get(t.leaveCityId) : -1));
  // Budget limits that are active. Extra dimensions are tracked only when a limit needs them.
  const B = trip.budget || {}, lim = k => (B[k]?.on && num(B[k].amount) != null && !relax.budget ? { a: num(B[k].amount), person: B[k].basis === 'person' } : null), bm = lim('main'), bt = lim('total'), own = T.map(t => (t.budget !== '' && num(t.budget) != null && !relax.budget ? num(t.budget) : Infinity));
  P.limCost = bt && !bt.person ? bt.a : Infinity; P.limMain = bm && !bm.person ? bm.a : Infinity; P.limP = T.map((_, i) => Math.min(own[i], bt?.person ? bt.a : Infinity)); P.limPM = bm?.person ? bm.a : Infinity;
  // Insurance, extras, planned activities and unplanned expenses use up part of the limits before any route is chosen.
  if (bm || bt || own.some(x => x < Infinity)) { const ev = evaluate(ctx, { startDate: trip.startDate, stops: [], transportIds: [], stayIds: [] }), L = ev.lines.filter(l => !l.optionId && l.status !== 'unknown'), sh = (l, i) => l.shares[T[i].id] || 0; P.other = L.reduce((a, l) => a + l.amount, 0); P.limCost -= P.other; P.limMain -= L.filter(l => l.main).reduce((a, l) => a + l.amount, 0); P.limP = P.limP.map((x, i) => x - L.reduce((a, l) => a + sh(l, i), 0)); if (bm?.person) P.limPM -= Math.max(0, ...T.map((_, i) => L.filter(l => l.main).reduce((a, l) => a + sh(l, i), 0))); }
  P.useP = P.limP.some(x => x < Infinity) || P.limPM < Infinity; P.useM = P.limMain < Infinity;
  // Turn every saved option into a compact move. Impossible ones are dropped here.
  P.moves = new Map(); P.mustUse = [];
  const maskOf = ids => { let m = 0; for (const i of ids) if (tix.has(i)) m |= 1 << tix.get(i); return m; }, per = (v, ids) => { const o = new Array(nT).fill(0); for (const [i, x] of Object.entries(v)) if (tix.has(i)) o[tix.get(i)] += x; void ids; return o; };
  for (const o of ctx.transport) {
    const bk = booked(o); if (!bk && (o.status === 'rejected' || o.price.state === 'unavailable')) continue; const m = maskOf(o.travellerIds); if (!m) continue; const f = o.fromCityId || '', t = o.toCityId || ''; if ((f && !cix.has(f)) || (t && !cix.has(t))) { if (bk) P.impossible = `${o.title} is booked to or from a city that this plan does not visit`; continue; }
    const tm = optionTimes(o, S); if (!o.flexible && (!tm.depDate || !tm.arrDate || tm.door == null)) continue; if (connectionIssues(o, S).some(i => i.level === 'error') && !bk) continue;
    if (!relax.window && !o.flexible && !bk) { let bad = false; for (const x of T) if (o.travellerIds.includes(x.id)) { const [a, b] = travelWindow(x, trip); const rb = relax.days && !x.latestReturn ? addDays(b.slice(0, 10), relax.days) + 'T23:59' : b; if (!f && a && tm.depLocal < a) bad = true; if (!t && rb && tm.arrLocal > rb) bad = true; } if (bad) continue; }
    const ids = o.travellerIds.filter(i => tix.has(i)), ok = o.price.state === 'ok', sh = ok ? allocate(o.price.amount, o.price.shares && Object.keys(o.price.shares).every(k => tix.has(k)) ? o.price.shares : Object.fromEntries(ids.map(i => [i, 1]))) : {}, main = per(sh), tot = [...main];
    let unk = ok ? 0 : 1; if (!o.price.baggagePriced && baggageShortfall(o, T).length) unk++;
    for (const tr of [o.transferFrom, o.transferTo]) { const v = mid({ low: num(tr?.low) ?? num(tr?.cost), high: tr?.high }, o.currency, ctx); if (v != null) for (const [i, x] of Object.entries(allocate(v, Object.fromEntries(ids.map(i => [i, 1]))))) tot[tix.get(i)] += x; }
    const time = tm.door == null ? 0 : tm.door * ids.length, pref = T.reduce((a, x) => a + (ids.includes(x.id) && x.modes?.length && !(o.segments?.length ? o.segments : [{ mode: o.mode }]).every(s => x.modes.includes(s.mode)) ? 1 : 0), 0);
    const mv = { o, id: o.id, mask: m, main, tot, unk, time, conn: tm.connections, pref, dep: tm.depDate, arr: tm.hotelArr, off: tm.offset || 0, flex: !!o.flexible, booked: bk };
    const k = f + '>' + t; if (!P.moves.has(k)) P.moves.set(k, []); P.moves.get(k).push(mv); if (bk) P.mustUse.push({ f: f ? cix.get(f) : -1, t: t ? cix.get(t) : -1, mv });
  }
  for (const u of P.mustUse) { for (const x of [u.f, u.t]) if (x >= 0) P.C[x].must = true; if (u.f < 0) T.forEach((t, i) => { if (u.mv.mask >> i & 1) { if (P.join[i] >= 0 && P.join[i] !== u.t) P.impossible = `${t.name} joins elsewhere than the booked ${u.mv.o.title}`; else if (P.join[i] < 0) P.firstCity = P.firstCity != null && P.firstCity !== u.t ? -2 : u.t; } }); if (u.t < 0) T.forEach((t, i) => { if (u.mv.mask >> i & 1) { if (P.leave[i] >= 0 && P.leave[i] !== u.f) P.impossible = `${t.name} leaves elsewhere than the booked ${u.mv.o.title}`; else if (P.leave[i] < 0) P.lastCity = P.lastCity != null && P.lastCity !== u.f ? -2 : u.f; } }); }
  P.stays = cities.map(() => []); for (const o of ctx.stays) { const bk = booked(o), c = cix.get(o.cityId); if (c == null) { if (bk) P.impossible = `${o.name} is booked in a city that this plan does not visit`; continue; } if (!bk && (o.status === 'rejected' || o.price.state === 'unavailable')) continue; if (!o.checkIn || !o.checkOut) continue; const m = maskOf(o.travellerIds), ids = o.travellerIds.filter(i => tix.has(i)); if (!m || (!bk && num(o.capacity) != null && num(o.capacity) < ids.length)) continue; const ok = o.price.state === 'ok', sh = per(ok ? allocate(o.price.amount, Object.fromEntries(ids.map(i => [i, 1]))) : {}); P.stays[c].push({ id: o.id, o, mask: m, tot: sh, main: sh, unk: ok ? 0 : 1, a: o.checkIn, d: o.checkOut, booked: bk }); if (bk) P.C[c].must = true; }
  P.mustMask = P.C.reduce((a, c, i) => a | (c.must ? 1 << i : 0), 0); P.memo = new Map(); P.sum = v => v.reduce((a, b) => a + b, 0); return P;
}
const plus = (a, b) => a.map((x, i) => x + b[i]);
// Smallest sets of parts whose traveller groups exactly fill `group`. Returns the non-dominated combinations.
function partition(P, group, parts, rest) {
  let labels = [{ mask: 0, cost: 0, mainC: 0, tot: new Array(P.nT).fill(0), main: new Array(P.nT).fill(0), unk: 0, time: 0, conn: 0, pref: 0, off: 0, ids: [] }]; const out = [], must = parts.filter(p => p.booked).reduce((a, p) => a | p.mask, 0);
  const usable = parts.filter(p => (p.mask & ~group) === 0 && (p.booked || !(p.mask & must)));
  for (const p of usable) { const add = []; for (const l of labels) if (!(l.mask & p.mask)) add.push({ mask: l.mask | p.mask, cost: l.cost + P.sum(p.tot), mainC: l.mainC + P.sum(p.main), tot: plus(l.tot, p.tot), main: plus(l.main, p.main), unk: l.unk + p.unk, time: l.time + (p.time || 0), conn: l.conn + (p.conn || 0), pref: l.pref + (p.pref || 0), off: Math.max(l.off, p.off || 0), ids: [...l.ids, p.id] }); labels = p.booked ? add : labels.concat(add); if (labels.length > 4000) { P.trimmed = true; labels = labels.sort((a, b) => a.unk - b.unk || a.cost - b.cost).slice(0, 1500); } }
  for (const l of labels) { const left = group & ~l.mask; if (!left) out.push(l); else { const r = rest(left); if (r) out.push({ ...l, mask: group, cost: l.cost + P.sum(r.tot), mainC: l.mainC + P.sum(r.main), tot: plus(l.tot, r.tot), main: plus(l.main, r.main), unk: l.unk + r.unk, time: l.time + (r.time || 0), ids: l.ids, missing: r.missing }); } }
  return pareto(P, out);
}
const EPS = 1e-6;
function dominates(P, a, b, useOff) { if (a.cost > b.cost + EPS || a.time > b.time + EPS || a.unk > b.unk) return false; if (useOff && a.off !== b.off) return false; if (P.useM && a.mainC > b.mainC + EPS) return false; if (P.useP) for (let i = 0; i < P.nT; i++) if (a.tot[i] > b.tot[i] + EPS || (P.limPM < Infinity && a.main[i] > b.main[i] + EPS)) return false; if (Math.abs(a.cost - b.cost) < EPS && Math.abs(a.time - b.time) < EPS && a.unk === b.unk) return tie(a) <= tie(b); return true; }
const tie = l => (l.conn || 0) * 3 + (l.pref || 0) * 2 + (l.changes || 0) * 2 + (l.dev || 0);
function pareto(P, L, useOff = true) { L.sort((a, b) => a.unk - b.unk || a.cost - b.cost || a.time - b.time || tie(a) - tie(b)); const o = []; for (const x of L) if (!o.some(y => dominates(P, y, x, useOff))) o.push(x); return o; }
const memo = (P, k, f) => { let v = P.memo.get(k); if (v === undefined) P.memo.set(k, v = f()); return v; };
function legCombos(P, kind, i, j, group, date) {
  if (!group) return [{ cost: 0, mainC: 0, tot: new Array(P.nT).fill(0), main: new Array(P.nT).fill(0), unk: 0, time: 0, conn: 0, pref: 0, off: 0, ids: [] }];
  return memo(P, `${kind}|${i}|${j}|${group}|${date}`, () => {
    const all = P.moves.get(`${i >= 0 ? P.cities[i].id : ''}>${j >= 0 ? P.cities[j].id : ''}`) || [], fit = m => m.flex || (kind === 'in' ? m.arr === date : m.dep === date);
    for (const m of all) if (m.booked && m.mask & group) { if ((m.mask & ~group) || !fit(m)) { const near = !m.flex && (kind === 'in' ? m.arr > date : kind === 'out' && m.dep < date) && !(m.mask & ~group); if (!near) return []; P.approx = true; } }
    const parts = all.filter(m => m.booked ? m.mask & group : fit(m)), est = (left) => { let time = 0; const names = []; for (let t = 0; t < P.nT; t++) if (left >> t & 1) { const tr = P.T[t], A = i >= 0 ? P.cities[i] : tr.start, Z = j >= 0 ? P.cities[j] : tr.end?.name ? tr.end : tr.start; if (!A?.name || !Z?.name || ((i < 0 || j < 0) && samePlace(A, Z))) continue; names.push(t); time += estimateLeg(A, Z)?.minutes ?? 0; } return { tot: new Array(P.nT).fill(0), main: new Array(P.nT).fill(0), unk: names.length ? 1 : 0, time, missing: names }; };
    return partition(P, group, parts, est);
  });
}
function stayCombos(P, c, a, d, group) {
  const n = diffDays(a, d); if (!n || !group) return [{ cost: 0, mainC: 0, tot: new Array(P.nT).fill(0), main: new Array(P.nT).fill(0), unk: 0, time: 0, ids: [], changes: 0 }];
  return memo(P, `s|${c}|${a}|${d}|${group}`, () => {
    const L = P.stays[c], C = P.C[c]; for (const s of L) if (s.booked && (s.a < a || s.d > d || (s.mask & ~group))) return [];
    const bed = (left, nights = n) => { const v = new Array(P.nT).fill(0); if (C.bed != null) for (let t = 0; t < P.nT; t++) if (left >> t & 1) v[t] = C.bed * nights; return { tot: v, main: v, unk: C.bed == null ? 1 : 0, missing: [] }; };
    const parts = L.filter(s => s.booked || (s.a === a && s.d === d)).map(s => { const gap = s.booked ? n - diffDays(s.a, s.d) : 0; if (!gap) return s; const g = bed(s.mask, gap); return { ...s, tot: plus(s.tot, g.tot), main: plus(s.main, g.main), unk: s.unk + g.unk }; });
    return partition(P, group, parts, left => bed(left)).map(x => ({ ...x, changes: x.ids.length || 1 }));
  });
}
function groups(P, mask, i, first) { let here = 0, joinNow = 0, leaveNow = 0, stayOn = 0; for (let t = 0; t < P.nT; t++) { const j = P.join[t], l = P.leave[t], joined = j < 0 || mask >> j & 1, left = l >= 0 && l !== i && mask >> l & 1; if (joined && !left) { here |= 1 << t; if (j < 0 ? first : j === i) joinNow |= 1 << t; if (l === i) leaveNow |= 1 << t; else stayOn |= 1 << t; } } return { here, joinNow, leaveNow, stayOn }; }
const within = (P, l) => l.cost <= P.limCost + EPS && l.mainC <= P.limMain + EPS && (!P.useP || l.tot.every((x, i) => x <= P.limP[i] + EPS && l.main[i] <= P.limPM + EPS));
function join(P, l, x, extra) { const n = { cost: l.cost + x.cost, mainC: l.mainC + x.mainC, tot: plus(l.tot, x.tot), main: plus(l.main, x.main), unk: l.unk + x.unk, time: l.time + (x.time || 0), conn: l.conn + (x.conn || 0), pref: l.pref + (x.pref || 0), changes: l.changes + (x.changes || 0), dev: l.dev, prev: l, ids: x.ids, ...extra }; return within(P, n) ? n : null; }

function search(P, cap, until, width = Infinity) {
  const N = P.C.length, finals = [], slack = P.opt.fill === false ? Infinity : num(P.S.maxSlackDays) ?? 1; let layer = new Map(), trimmed = false, timedOut = false, count = 0;
  if (P.impossible || P.firstCity === -2 || P.lastCity === -2) return { finals, trimmed, timedOut, count };
  const push = (M, k, l) => { if (!M.has(k)) M.set(k, []); M.get(k).push(l); }, days = diffDays(P.start, P.end), zero = { cost: 0, mainC: 0, tot: new Array(P.nT).fill(0), main: new Array(P.nT).fill(0), unk: 0, time: 0, conn: 0, pref: 0, changes: 0, dev: 0, ids: [], prev: null };
  const posOk = (i, pos) => (P.C[i].lock ? P.C[i].lock === pos : !P.C.some((c, k) => k !== i && c.lock === pos)), bookedMid = P.mustUse.filter(u => u.f >= 0 && u.t >= 0);
  for (let i = 0; i < N; i++) {
    if (!posOk(i, 1) || (P.firstCity != null && P.firstCity !== i) || bookedMid.some(u => u.t === i)) continue; const g = groups(P, 1 << i, i, true);
    for (let s = 0; s <= days; s++) { const A = addDays(P.start, s); if (P.C[i].fa && P.C[i].fa !== A) continue; for (const x of legCombos(P, 'in', -1, i, g.joinNow, A)) { const off = x.ids.length ? x.off : 0; if (s - off > slack) continue; const l = join(P, zero, x, { city: i, a: A }); if (l) push(layer, `${1 << i}|${i}|${A}`, l); } if (s > slack + 2) break; }
  }
  const total = f => P.C.reduce((a, c, k) => a + f(c, k), 0);
  for (let pos = 1; pos <= N && layer.size; pos++) {
    const next = new Map(); if (width < Infinity) { const c = narrow(layer, width); if (c.size < layer.size) trimmed = true; layer = c; }
    for (const [key, raw] of layer) {
      let L = pareto(P, raw, false); if (L.length > cap) { trimmed = true; L = pick(L, cap); }
      const [ms, is, A] = key.split('|'), mask = +ms, i = +is, C = P.C[i], g = groups(P, mask, i, pos === 1), pers = pop(g.here), goTo = bookedMid.find(u => u.f === i);
      for (let n = C.min; n <= C.max; n++) {
        const D = addDays(A, n); if (D > P.end) break; const left = diffDays(D, P.end); if (total((c, k) => (c.must && !(mask >> k & 1) ? c.min : 0)) > left) break; if (total((c, k) => (mask >> k & 1 ? 0 : c.max + 1)) + 1 + slack < left) continue; if (C.fd && C.fd !== D) continue; if (Date.now() > until) { timedOut = true; return { finals, trimmed: true, timedOut, count }; }
        const beds = stayCombos(P, i, A, D, g.here); if (!beds.length) continue; const dev = C.ideal != null ? Math.abs(n - C.ideal) : 0, base = [];
        for (const l of L) for (const b of beds) { const x = join(P, l, b, { dev: l.dev + dev, stay: true, city: i, a: A, d: D, n }); if (x) base.push(x); count++; }
        if (!base.length) continue; // Whoever leaves the group here also spends the departure day here; the others spend it in the next city.
        const day = (l, k, goHome) => { if (!C.daily || !pers) return l; const e = l.tot.map((x, t) => (goHome >> t & 1 ? C.daily * (n + 1) : g.here >> t & 1 ? C.daily * k : 0)), y = { ...l, cost: l.cost + P.sum(e), tot: plus(l.tot, e) }; return within(P, y) ? y : null; };
        if ((mask & P.mustMask) === P.mustMask && !goTo && (P.lastCity == null || P.lastCity === i) && !P.leave.some((x, t) => x >= 0 && !(mask >> x & 1) && (void t, true)) && !P.join.some(x => x >= 0 && !(mask >> x & 1))) {
          for (const x of legCombos(P, 'out', i, -1, g.here, D)) { const off = x.ids.length ? x.off : 0; if (diffDays(D, P.end) - off > slack) continue; for (const b of base) { const y = day(b, n + 1, g.here); if (!y) continue; const f = join(P, y, x, { end: true, prev: b, city: i }); if (f) finals.push(f); } }
        }
        if (pos === N) continue; const leaving = g.leaveNow ? legCombos(P, 'out', i, -1, g.leaveNow, D) : null; if (leaving && !leaving.length) continue;
        for (let j = 0; j < N; j++) {
          if (mask >> j & 1 || !posOk(j, pos + 1) || (goTo && goTo.t !== j) || bookedMid.some(u => u.t === j && u.f !== i)) continue; if (P.leave.some((x, t) => x === j && P.join[t] >= 0 && P.join[t] !== j && !(mask >> P.join[t] & 1))) continue;
          const nm = mask | 1 << j, h = groups(P, nm, j, false), mids = legCombos(P, 'mid', i, j, g.stayOn, D);
          for (const m of mids) { const A2 = addDays(D, m.ids.length ? m.off : 0); if (A2 > P.end || (P.C[j].fa && P.C[j].fa !== A2)) continue; const ins = legCombos(P, 'in', -1, j, h.joinNow, A2); if (!ins.length) continue;
            for (const b of base) { const y = day(b, diffDays(A, A2), g.leaveNow); if (!y) continue; for (const lv of leaving || [null]) for (const q of ins) { let z = join(P, y, m, { prev: b }); if (z && lv) z = join(P, z, lv, { prev: b, ids: [...m.ids, ...lv.ids] }); if (z) z = join(P, z, q, { prev: b, ids: [...(z.ids || []), ...q.ids], city: j, a: A2 }); if (z) push(next, `${nm}|${j}|${A2}`, z); count++; } } }
        }
      }
    }
    layer = next;
  }
  return { finals, trimmed, timedOut, count };
}
// Keep the most promising states for every arrival date, so that short and long partial routes are not compared with each other.
function narrow(layer, width) {
  const by = new Map(); for (const [k, L] of layer) { const d = k.split('|')[2]; if (!by.has(d)) by.set(d, []); by.get(d).push([k, L, Math.min(...L.map(l => l.unk)), Math.min(...L.map(l => l.cost)), Math.min(...L.map(l => l.time))]); }
  const out = new Map(); for (const S of by.values()) { if (S.length > width) { const m = i => Math.min(...S.map(s => s[i])), x = i => Math.max(...S.map(s => s[i])), a = [m(3), x(3), m(4), x(4)], f = s => s[2] * 2 + (s[3] - a[0]) / (a[1] - a[0] || 1) + (s[4] - a[2]) / (a[3] - a[2] || 1); S.sort((p, q) => f(p) - f(q)); S.length = width; } for (const s of S) out.set(s[0], s[1]); } return out;
}
const pop = m => { let c = 0; for (; m; m &= m - 1) c++; return c; };
function pick(L, cap) { const k = Math.ceil(cap / 3), s = new Set(L.slice(0, k)); [...L].sort((a, b) => a.time - b.time).slice(0, k).forEach(x => s.add(x)); const c0 = Math.min(...L.map(l => l.cost)), c1 = Math.max(...L.map(l => l.cost)), t0 = Math.min(...L.map(l => l.time)), t1 = Math.max(...L.map(l => l.time)), f = l => (l.cost - c0) / (c1 - c0 || 1) + (l.time - t0) / (t1 - t0 || 1) + l.unk; [...L].sort((a, b) => f(a) - f(b)).slice(0, k).forEach(x => s.add(x)); return [...s]; }
function planOf(P, f) { const stops = [], tr = [], st = []; for (let l = f; l; l = l.prev) { if (l.stay) { stops.unshift({ cityId: P.cities[l.city].id, nights: l.n, a: l.a }); st.push(...l.ids); } else tr.push(...l.ids); } return { startDate: stops[0].a, stops: stops.map(({ cityId, nights }) => ({ cityId, nights })), transportIds: [...new Set(tr)], stayIds: [...new Set(st)] }; }
function solve(ctx, opt, quick) {
  const P = prepare(ctx, opt), small = P.C.length <= 9; if (quick) { const r = search(P, 4, Date.now() + 1000, 40); return { P, ...r, exact: false }; }
  let r = small ? search(P, 600, Date.now() + 8000) : { timedOut: true, finals: [] }, exact = small && !r.trimmed;
  for (const [cap, width, ms] of [[10, 90, 6000], [4, 20, 4000], [2, 6, 4000]]) { if (!r.timedOut) break; exact = false; const q = search(P, cap, Date.now() + ms, width); r = { ...q, finals: [...r.finals, ...q.finals] }; }
  return { P, ...r, exact: exact && !P.trimmed && !P.approx };
}

export function optimize(ctx, opt = {}) {
  const need = !ctx.trip.startDate || !ctx.trip.endDate ? 'Set the trip start and end dates first.' : !ctx.cities.length ? 'Add at least one city first.' : !ctx.travellers.length ? 'Add at least one traveller first.' : ctx.cities.length > 24 ? 'The optimizer handles up to 24 cities.' : ctx.travellers.length > 12 ? 'The optimizer handles up to 12 travellers.' : null; if (need) return { error: need };
  const t0 = Date.now(), R = solve(ctx, opt), cur = ctx.trip.currency, money = n => fmtMoney(r2(n), cur);
  if (!R.finals.length) return { infeasible: true, ...diagnose(ctx, opt, R), ms: Date.now() - t0 };
  const minUnk = Math.min(...R.finals.map(f => f.unk)), limited = R.P.limCost < Infinity || R.P.limMain < Infinity || R.P.useP;
  // A plan must not pass a budget limit only because one of its prices is missing.
  if (limited && minUnk) { const f = solve(ctx, { ...opt, relax: { budget: true } }).finals; if (f.length && Math.min(...f.map(x => x.unk)) < minUnk) { const d = diagnose(ctx, opt, R); return { infeasible: true, ...d, facts: [...d.facts, 'Some plans look cheap enough only because prices are missing, so they were not accepted.'], ms: Date.now() - t0 }; } }
  const pool = R.finals.filter(f => f.unk === minUnk); let front = pareto(R.P, pool.map(f => ({ ...f })), false); { const o = []; for (const x of front.sort((a, b) => a.cost - b.cost || a.time - b.time || tie(a) - tie(b))) if (!o.length || x.time < o.at(-1).time - EPS) o.push(x); front = o; }
  const c0 = front[0].cost, c1 = front.at(-1).cost, m0 = front.at(-1).time, m1 = front[0].time, w = Math.min(1, Math.max(0, num(opt.costWeight) ?? 0.5)), vph = num(opt.valuePerHour), score = f => (vph != null ? f.cost + vph * f.time / 60 : w * (f.cost - c0) / (c1 - c0 || 1) + (1 - w) * (f.time - m0) / (m1 - m0 || 1));
  // Scores within one percent of the range count as equal; then fewer connections, fewer stay changes and nights closer to ideal win.
  const best = Math.min(...front.map(score)), tol = vph != null ? Math.abs(best) * 0.01 : 0.01, bal = front.filter(f => score(f) <= best + tol).sort((a, b) => tie(a) - tie(b) || score(a) - score(b))[0];
  const view = f => { const plan = planOf(R.P, f), ev = evaluate(ctx, plan); return { plan, cost: ev.totals.total.expected, low: ev.totals.total.low, high: ev.totals.total.high, unknown: ev.unknown.length, person: ev.time.person, group: ev.time.group, estimatedPerson: ev.time.estimatedPerson, connections: ev.time.connections, stayChanges: ev.time.stayChanges, stops: ev.stops.map(s => ({ name: s.name, arrive: s.arrive, depart: s.depart, nights: s.nights })), confirmed: ev.totals.total.expected ? Math.round((ev.totals.total.booked + ev.totals.total.quoted) / ev.totals.total.expected * 100) : 0, unknownItems: ev.unknown, conflicts: ev.conflicts.filter(c => c.level === 'error').map(c => c.text), searchCost: r2(f.cost), searchTime: f.time }; };
  const steps = front.length > 14 ? front.filter((f, i) => i === 0 || i === front.length - 1 || f === bal || i % Math.ceil(front.length / 12) === 0) : front, points = steps.map(f => ({ ...view(f), isCheapest: f === front[0], isFastest: f === front.at(-1), isBalance: f === bal }));
  points.forEach((p, i) => { if (i) { const h = (points[i - 1].person - p.person) / 60; p.perHour = h > 0 ? r2((p.cost - points[i - 1].cost) / h) : null; } });
  const cheap = points[0], fast = points.at(-1), balance = points.find(p => p.isBalance), notes = [], opt2 = ctx.cities.filter(c => c.must === false);
  if (minUnk) notes.push(`Every feasible plan has at least ${minUnk} unknown price${minUnk > 1 ? 's' : ''}. The totals exclude them, so treat the ranking as provisional until you enter those prices.`); else if (R.finals.some(f => f.unk > 0)) notes.push('Other routes were ranked lower because some of their prices are unknown. Save options for more legs to compare them fairly.');
  if (!R.exact) notes.push(R.P.approx ? 'A booking starts or ends inside a stay, so part of the search was approximate. The result may not be optimal.' : 'This trip is too large for a complete search, so a faster method was used. The result may not be optimal.');
  const why = (p) => { const t = []; if (front.length === 1) t.push('No other plan is cheaper or faster, so this one is all three results.'); else { if (p !== cheap) t.push(`${money(p.cost - cheap.cost)} more than the cheapest plan, and ${hm(cheap.person - p.person)} less travel (person-hours): ${money((p.cost - cheap.cost) / ((cheap.person - p.person) / 60))} per hour saved.`); if (p !== fast) t.push(`${hm(p.person - fast.person)} more travel than the fastest plan, and ${money(fast.cost - p.cost)} cheaper.`); }
    for (const id of p.plan.transportIds) { const o = ctx.transport.find(x => x.id === id), T = optionTimes(o, R.P.S), alt = ctx.transport.filter(x => x.id !== id && !p.plan.transportIds.includes(x.id) && x.status !== 'rejected' && (x.fromCityId || null) === (o.fromCityId || null) && (x.toCityId || null) === (o.toCityId || null) && x.price.state === 'ok' && [...x.travellerIds].sort().join() === [...o.travellerIds].sort().join()); if (o.booked) { t.push(`${o.title} is booked, so it is fixed.`); continue; } if (o.price.state !== 'ok') continue; for (const x of alt.slice(0, 2)) { const X = optionTimes(x, R.P.S), dc = o.price.amount - x.price.amount, dt = (T.door ?? 0) - (X.door ?? 0), sh = baggageShortfall(x, ctx.travellers).length && !x.price.baggagePriced; t.push(`${o.title} instead of ${x.title}: ${dc <= 0 ? money(-dc) + ' cheaper' : money(dc) + ' dearer'}, ${dt <= 0 ? hm(-dt) + ' faster' : hm(dt) + ' slower'}${sh ? `, and ${x.title} lacks a baggage price` : ''}${X.depDate && T.depDate && X.depDate !== T.depDate ? ` (leaves on ${X.depDate})` : ''}.`); } if (o.fromCityId && o.toCityId && (T.offset || 0) > 0) t.push(`${o.title} travels overnight and arrives after ${R.P.S.earlyCutoff}, so it saves a hotel night.`); }
    for (const c of opt2) if (!p.plan.stops.some(s => s.cityId === c.id)) t.push(`${c.name} (optional) is left out, because adding it costs more money or time.`); return t; };
  return { exact: R.exact, notes, points, cheapest: { ...cheap, why: why(cheap) }, fastest: { ...fast, why: why(fast) }, balance: { ...balance, why: why(balance) }, valuePerHour: vph, costWeight: w, considered: R.count, ms: Date.now() - t0 };
}

// No plan works: loosen one rule at a time, smallest change first, and report the ones that help.
function diagnose(ctx, opt, R) {
  const T = ctx.trip, C = R.P.C, len = diffDays(T.startDate, T.endDate), must = C.filter(c => c.must), minSum = must.reduce((a, c) => a + c.min, 0), facts = [], fixes = [], stopAt = Date.now() + 15000, works = relax => { if (Date.now() > stopAt) return null; const r = solve(ctx, { ...opt, relax }, true); return r.finals.length ? r : null; }, plural = (n, w) => `${n} ${w}${n > 1 ? 's' : ''}`;
  if (R.P.impossible) facts.push(R.P.impossible + '.'); if (minSum > len) facts.push(`The must-visit cities need at least ${minSum} nights, but the trip has only ${len}.`); const maxSum = C.reduce((a, c) => a + c.max, 0); if (opt.fill !== false && maxSum < len - 1) facts.push(`The cities allow at most ${maxSum} nights, but the trip has ${len}.`);
  const fixedOrder = []; for (const c of ctx.cities) if (c.fixedArrive && (c.fixedArrive < T.startDate || c.fixedArrive > T.endDate)) fixedOrder.push(`${c.name} has a fixed date outside the trip dates.`); facts.push(...fixedOrder);
  const add = (rank, constraint, change) => fixes.push({ rank, constraint, change });
  for (let d = 1; d <= 4; d++) if (works({ days: d })) { add(d, 'Trip dates', `Extend the trip by ${plural(d, 'day')}, to ${addDays(T.endDate, d)}.`); break; }
  for (const c of must) for (let k = 1; k <= Math.min(c.min, 3); k++) if (works({ min: { [c.c.id]: k } })) { add(k, `Minimum nights in ${c.c.name}`, `Lower the minimum in ${c.c.name} from ${c.min} to ${c.min - k}.`); break; }
  if (works({ max: true })) add(1.5, 'Maximum nights', 'Allow more nights in at least one city.'); if (opt.fill !== false && solve(ctx, { ...opt, fill: false }, true).finals.length) add(1.2, 'Use all trip days', 'Allow a shorter trip (untick "Use all trip days").');
  if (ctx.cities.some(c => num(c.lockedPos)) && works({ unlock: true })) add(1.5, 'Locked city positions', `Unlock the position of ${ctx.cities.filter(c => num(c.lockedPos)).map(c => c.name).join(' or ')}.`); if (ctx.cities.some(c => c.fixedArrive || c.fixedDepart) && works({ dates: true })) add(2, 'Fixed dates', `Change the fixed dates of ${ctx.cities.filter(c => c.fixedArrive || c.fixedDepart).map(c => c.name).join(' or ')}.`);
  const nb = works({ budget: true }); if (nb) { const full = solve(ctx, { ...opt, relax: { budget: true } }), m = Math.min(...full.finals.map(f => f.unk)), low = Math.min(...full.finals.filter(f => f.unk === m).map(f => f.cost)); add(1, 'Budget limit', `The cheapest feasible plan costs ${fmtMoney(Math.ceil(low + (R.P.other || 0)), T.currency)}${m ? ' plus unknown prices' : ''}. Raise the limit or save cheaper options.`); }
  if (works({ window: true })) add(2, 'Traveller availability', 'Widen an earliest departure or latest return, or save a journey that fits them.');
  for (const c of must.filter(c => !ctx.transport.some(o => o.booked && (o.fromCityId === c.c.id || o.toCityId === c.c.id)) && !ctx.stays.some(o => o.booked && o.cityId === c.c.id))) if (must.length > 1 && works({ drop: [c.c.id] })) add(4, `${c.c.name} as must-visit`, `Leave out ${c.c.name}.`);
  for (const o of [...ctx.transport, ...ctx.stays].filter(o => o.booked)) if (works({ unbook: [o.id] })) add(5, `Booking ${o.title || o.name}`, `The booking ${o.title || o.name} blocks every plan. Changing it is your decision; the app never does.`);
  fixes.sort((a, b) => a.rank - b.rank); return { facts, fixes: fixes.slice(0, 6), message: fixes.length ? `No plan works. The constraint that fails: ${fixes[0].constraint}.` : 'No plan works, and no single change fixes it. At least two constraints conflict.' };
}

// Where should the group meet? Uses saved options where they exist, otherwise distance-based time only.
export function meetingPoints(ctx) {
  const S = mergeSettings(ctx.settings, ctx.trip.settings), T = ctx.travellers.filter(t => t.start?.lat != null), cur = ctx.trip.currency; void cur; if (T.length < 2) return { error: 'Add start locations for at least two travellers.' };
  const inTrip = ctx.cities.filter(c => c.lat != null).map(c => {
    const O = ctx.transport.filter(o => !o.fromCityId && o.toCityId === c.id && o.status !== 'rejected' && o.price.state === 'ok').map(o => ({ o, t: optionTimes(o, S), gap: baggageShortfall(o, ctx.travellers).length && !o.price.baggagePriced })).filter(x => x.t.door != null && !x.gap), dates = [...new Set(O.filter(x => !x.o.flexible).map(x => x.t.hotelArr))]; if (!dates.length) dates.push(null);
    const per = d => T.map(t => { if (samePlace(t.start, c)) return { name: t.name, cost: 0, minutes: 0, local: true }; const tr = o => [o.transferFrom, o.transferTo].reduce((a, x) => a + (convert(num(x?.low), o.currency, ctx) || 0), 0), L = O.filter(x => x.o.travellerIds.includes(t.id) && (x.o.flexible || x.t.hotelArr === d)).map(x => ({ name: t.name, cost: r2((x.o.price.shares?.[t.id] != null ? allocate(x.o.price.amount, x.o.price.shares)[t.id] ?? 0 : x.o.price.amount / x.o.travellerIds.length) + tr(x.o) / x.o.travellerIds.length), minutes: x.t.door, option: x.o.title, arr: x.t.end, arrLocal: x.t.arrLocal })).sort((a, b) => a.cost - b.cost || a.minutes - b.minutes); return L[0] || { name: t.name, cost: null, minutes: estimateLeg(t.start, c)?.minutes ?? null, estimate: true }; });
    return dates.map(d => { const p = per(d), known = p.filter(x => x.cost != null), A = p.filter(x => x.arr).map(x => x.arr); return { cityId: c.id, name: c.name, date: d, people: p, unknown: p.length - known.length, cost: r2(known.reduce((a, x) => a + x.cost, 0)), minutes: p.reduce((a, x) => a + (x.minutes || 0), 0), wait: A.length > 1 ? (Math.max(...A) - Math.min(...A)) / 60000 : null, lastArrival: p.filter(x => x.arr).sort((a, b) => b.arr - a.arr)[0]?.arrLocal || null }; }).sort(rank)[0];
  }).sort(rank);
  const other = starterCities().filter(c => !ctx.cities.some(x => samePlace(x, c))).map(c => { const m = T.map(t => estimateLeg(t.start, c)?.minutes ?? 9999); return { name: c.name, country: c.country, total: m.reduce((a, b) => a + b, 0), longest: Math.max(...m) }; }).sort((a, b) => a.total + a.longest - b.total - b.longest).slice(0, 5); return { cities: inTrip, other };
}
const rank = (a, b) => a.unknown - b.unknown || a.cost - b.cost || a.minutes - b.minutes;
