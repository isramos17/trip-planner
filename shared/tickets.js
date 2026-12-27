// One option can hold several tickets, for example a train and then a flight. Segments on the same ticket share one price.
import { haversineKm } from './time.js';
import { num } from './money.js';
import { NS_DEAL, NS_FARES, isNs, allTrain } from './ns.js';
export const separateAt = (o, i) => !!o.separateTickets && i > 0 && !o.segments?.[i]?.sameTicket;
// Lists of segment numbers, one list per ticket.
export const tickets = o => (o.segments || []).reduce((L, s, i) => { if (!i || separateAt(o, i)) L.push([i]); else L.at(-1).push(i); return L; }, []);
export const nsSegment = s => s?.mode === 'train' && s.trainType === 'ns';
// A ticket with only NS trains and a normal fare does not depend on the date.
export const nsTicket = (o, g) => g.every(i => nsSegment(o.segments[i]) && o.segments[i].fareType !== NS_DEAL);
const nm = p => String(p?.code || p?.name || '').trim().toLowerCase().replace(/\s+/g, ' ');
// Tells if a saved ticket price still belongs to the same ticket.
export const ticketKey = (o, g) => { const a = o.segments[g[0]]; return nsTicket(o, g) ? ['ns', nm(a.from), ...g.map(i => nm(o.segments[i].to)), a.fareType || ''].join('|') : g.map(i => { const s = o.segments[i]; return [s.mode, s.operator, s.number, s.dep, nm(s.from), nm(s.to)].join('|'); }).join('||'); };
export const ticketName = (o, g) => { const S = g.map(i => o.segments[i]); return `${S.map(s => s.number || s.operator || s.mode).join(' + ')}, ${S[0].from?.code || S[0].from?.name || '?'} to ${S.at(-1).to?.code || S.at(-1).to?.name || '?'}`; };
// Tickets without a price. A price entered as one amount covers the whole option.
export function missingTickets(o, breakdown) {
  const P = breakdown?.byTicket; if (!Array.isArray(P)) return []; const T = tickets(o);
  return T.length < 2 && P.length < 2 ? [] : P.length !== T.length ? T : T.filter((_, i) => num(P[i]?.base) == null);
}
// Minutes to get from one stop to the next. Uses the distance when both positions are known.
export function transferMinutes(a, b, S, fly) {
  const km = a?.lat != null && b?.lat != null && a.lng != null && b.lng != null ? haversineKm(a, b) : null;
  if (km != null) return km < 0.6 ? 0 : km < 2 ? 15 : Math.round((km * 1.3 / 35 * 60 + 15) / 5) * 5;
  return !nm(a) || !nm(b) || nm(a) === nm(b) ? 0 : num(S.transfer[fly ? 'flight' : 'train']) ?? 0;
}
export const kmBetween = (a, b) => (a?.lat != null && b?.lat != null ? haversineKm(a, b) : null);
// Puts the ticket and train settings in order after segments were added, removed or changed.
export function normaliseSegments(o) {
  if (o.flexible || !o.segments?.length) return o; let x = o;
  if (!allTrain(x) && x.trainType === 'ns') x = { ...x, trainType: '', fareType: '', segments: x.segments.map(s => (s.mode === 'train' && !s.trainType ? { ...s, trainType: 'ns', fareType: s.fareType || o.fareType || NS_FARES[0] } : s)) };
  const fares = new Set(x.segments.map(s => s.fareType || ''));
  if (allTrain(x) && !isNs(x) && fares.size === 1 && x.segments.every(nsSegment)) x = { ...x, trainType: 'ns', fareType: x.segments[0].fareType || NS_FARES[0], separateTickets: false, segments: x.segments.map(({ trainType, fareType, sameTicket, ...s }) => s) };
  if (x.segments[0].sameTicket) x = { ...x, segments: x.segments.map((s, i) => (i ? s : { ...s, sameTicket: false })) };
  if (x.segments.length === 1 && x.separateTickets) x = { ...x, separateTickets: false };
  return x;
}
// ---------- editing helpers ----------
// Turns on separate tickets without breaking up segments that were on one ticket until now.
export const splitTickets = o => (o.separateTickets ? o : { ...o, separateTickets: true, segments: o.segments.map((s, i) => (i ? { ...s, sameTicket: true } : s)) });
export function setSameTicket(o, i, same) {
  const x = splitTickets(o), y = { ...x, segments: x.segments.map((s, n) => (n === i ? { ...s, sameTicket: same } : s)) };
  return tickets(y).length > 1 ? y : { ...y, separateTickets: false };
}
export function changeMode(s, mode) {
  if (s.mode === mode) return s; const fly = mode === 'flight', p = x => (fly ? (x?.code ? x : { tz: x?.tz }) : { name: x?.name || x?.code || '', tz: x?.tz, lat: x?.lat ?? null, lng: x?.lng ?? null, ...(x?.exact || x?.code ? { exact: true } : {}) });
  return { mode, from: p(s.from), to: p(s.to), dep: s.dep || '', arr: s.arr || '', ...(s.sameTicket ? { sameTicket: true } : {}) };
}
// Adds a segment of any transport type before the first or after the last one. The city that was only a placeholder moves along.
export function addSegment(o, mode, { start = false, orig = {}, dest = {} } = {}) {
  let L = o.segments; const fly = mode === 'flight', fit = p => (fly ? (p?.code ? { ...p, terminal: '' } : { tz: p?.tz }) : { name: p?.name || p?.code || '', tz: p?.tz, lat: p?.lat ?? null, lng: p?.lng ?? null, ...(p?.exact || p?.code ? { exact: true } : {}) }), x = splitTickets(o), one = L[start ? 0 : L.length - 1], side = start ? one.from : one.to, goal = start ? orig : dest, rough = !side?.code && (!side?.name || side.name === goal.name); L = x.segments;
  const link = rough ? { tz: goal.tz } : fit(side), far = fit(goal), old = rough ? { ...one, [start ? 'from' : 'to']: { tz: side?.tz } } : one, seg = { mode, from: start ? far : link, to: start ? link : far, dep: '', arr: '', sameTicket: false };
  return normaliseSegments({ ...x, segments: start ? [seg, { ...L[0], ...old, sameTicket: false }, ...L.slice(1)] : [...L.slice(0, -1), { ...L.at(-1), ...old, sameTicket: L.at(-1).sameTicket }, seg] });
}
// Replaces one segment by the segments of a found or looked-up service.
export function replaceSegment(o, i, segs) {
  const inner = segs.some((s, k) => k && !s.sameTicket), x = inner || o.segments.length > 1 ? splitTickets(o) : o, y = { ...x, segments: x.segments.flatMap((s, n) => (n === i ? segs.map((q, k) => (k ? q : { ...q, sameTicket: !!s.sameTicket })) : [s])) };
  return normaliseSegments(tickets(y).length > 1 ? y : { ...y, separateTickets: false });
}
export const quoteOf = s => (s?.quote && s.quote.dep === s.dep && s.quote.number === s.number ? s.quote : null);
