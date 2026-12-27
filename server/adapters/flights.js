import { getJson } from './http.js';
import { airport } from './places.js';
import { addDays, diffDays, shiftLocal, validTz } from '../../shared/time.js';
import { fail } from '../util.js';
// Adapter contract: legs(number, date, key) -> [] or a list of
// { number, airline, aircraft, codeshare, from:{code,name,tz,lat,lng,terminal}, to:{...}, dep, arr } with local times.
export const aeroDataBox = {
  id: 'aerodatabox', name: 'AeroDataBox (RapidAPI)',
  async legs(number, date, key) {
    const r = await getJson(`https://aerodatabox.p.rapidapi.com/flights/number/${encodeURIComponent(number)}/${date}?${new URLSearchParams({ dateLocalRole: 'Departure', withAircraftImage: 'false', withLocation: 'false' })}`, { headers: { 'x-rapidapi-key': key, 'x-rapidapi-host': 'aerodatabox.p.rapidapi.com' }, emptyOk: true });
    const time = t => (t?.local ? t.local.slice(0, 16).replace(' ', 'T') : ''), end = m => { const a = m?.airport || {}, k = airport(a.iata); return { code: a.iata || '', name: a.name || k?.name || '', tz: validTz(a.timeZone) ? a.timeZone : k?.tz || '', lat: a.location?.lat ?? k?.lat ?? null, lng: a.location?.lon ?? k?.lng ?? null, terminal: m?.terminal || '' }; };
    return (Array.isArray(r) ? r : []).filter(f => !f.isCargo).map(f => ({ number: String(f.number || '').replace(/\s+/g, ''), airline: f.airline?.name || '', aircraft: f.aircraft?.model || '', codeshare: f.codeshareStatus === 'IsCodeshared', from: end(f.departure), to: end(f.arrival), dep: time(f.departure?.scheduledTime), arr: time(f.arrival?.scheduledTime) }));
  },
};
export const normNumber = n => String(n || '').toUpperCase().replace(/[\s-]+/g, '');
// Keeps the flights that leave on the date, plus later legs of the same through flight.
function chain(L, date) {
  const seen = new Set(), all = L.filter(l => l.dep && !seen.has(l.from.code + l.dep) && seen.add(l.from.code + l.dep)).sort((a, b) => (a.dep < b.dep ? -1 : 1)), out = all.filter(l => l.dep.slice(0, 10) === date);
  for (const l of all) { const p = out.at(-1); if (!out.includes(l) && p?.arr && l.from.code === p.to.code && l.dep > p.arr && diffDays(p.arr.slice(0, 10), l.dep.slice(0, 10)) <= 1) out.push(l); } return out;
}
export async function findFlight({ adapter, key, number, date, today }) {
  const n = normNumber(number); if (!/^([A-Z]\d|\d[A-Z]|[A-Z]{2,3})\d{1,4}[A-Z]?$/.test(n)) fail('That does not look like a flight number, for example TP1234'); if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) fail('Enter the departure date');
  if (!key) return { status: 'no_key', message: 'No flight source is set up. What you typed is kept, so you can go on by hand. To use the lookup, add an AeroDataBox key in Settings.' };
  const meta = b => ({ provider: adapter.id, source: adapter.name, number: n, date, basedOn: b || null }), deco = (L, b) => L.map(l => ({ ...l, asked: n, operatedAs: l.number && l.number !== n ? l.number : null, basedOn: b || null }));
  try {
    let L = chain(await adapter.legs(n, date, key), date); if (L.length) return { status: 'ok', legs: deco(L), ...meta() };
    if (date > today) {
      // Not published yet: take the latest past date with the same weekday, then earlier weeks, then the last few days.
      const back = Math.ceil(diffDays(today, date) / 7) * 7, refs = [0, 7, 14].map(x => addDays(date, -back - x)); for (const x of [1, 2]) refs.push(addDays(today, -x));
      for (const ref of [...new Set(refs)]) { L = chain(await adapter.legs(n, ref, key), ref); if (L.length) { const d = diffDays(ref, date); return { status: 'unpublished', legs: deco(L.map(l => ({ ...l, dep: shiftLocal(l.dep, d), arr: shiftLocal(l.arr, d) })), ref), ...meta(ref), sameWeekday: d % 7 === 0, message: `Based on ${ref} - schedule may change` }; } }
    }
    return { status: 'not_found', message: `No flight ${n} was found for ${date}. What you typed is kept, so you can go on by hand.` };
  } catch (e) { return { status: 'error', message: `${e.message}. What you typed is kept, so you can go on by hand.` }; }
}
