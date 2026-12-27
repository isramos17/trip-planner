import { getJson } from './http.js';
import { airport, airportsNear } from './places.js';
import { station } from './ns.js';
import { addDays, diffDays, haversineKm, localToUtc, shiftLocal, utcToLocal, validTz } from '../../shared/time.js';
import { safeUrl } from '../../shared/links.js';
// Finds travel options between two places on a date. Adapter contracts:
//   flights.search({from:[codes], to:[codes], date, currency, key}) and ground.search({from:{lat,lng,tz}, to, date, contact})
//   both return { options: [{ segments, price, notes }], link }. Prices are for one adult and are never filled in when the source gives none.
const end = a => { const k = airport(a?.id); return { code: a?.id || '', name: k?.name || a?.name || '', tz: k?.tz || '', lat: k?.lat ?? null, lng: k?.lng ?? null }; }, time = t => (/^\d{4}-\d\d-\d\d \d\d?:\d\d$/.test(t || '') ? `${t.slice(0, 10)}T${t.slice(11).padStart(5, '0')}` : '');
export const serpApiFlights = {
  id: 'serpapi', name: 'Google Flights, through SerpApi',
  async search({ from, to, date, currency, key }) {
    const r = await getJson(`https://serpapi.com/search.json?${new URLSearchParams({ engine: 'google_flights', type: '2', departure_id: from.join(','), arrival_id: to.join(','), outbound_date: date, adults: '1', currency, hl: 'en', api_key: key })}`, { timeout: 60000 });
    if (r?.error) { if (/hasn't returned any results|no results/i.test(r.error)) return { options: [] }; throw new Error(`SerpApi: ${String(r.error).replaceAll(key, '…').slice(0, 200)}`); }
    // The price is only used when the answer confirms the currency that was asked for.
    const cur = r?.search_parameters?.currency || currency, link = /^https:\/\/www\.google\.[a-z.]+\/travel\/flights/.test(r?.search_metadata?.google_flights_url || '') ? r.search_metadata.google_flights_url : '';
    const options = [...(r?.best_flights || []), ...(r?.other_flights || [])].map(o => ({ price: Number(o.price) > 0 ? Number(o.price) : null, currency: cur, notes: [...new Set([...(o.extensions || []), ...(o.flights || []).flatMap(f => [f.often_delayed_by_over_30_min && `${f.flight_number} is often more than 30 minutes late`, ...(f.extensions || []).filter(x => /bag|separate|self.transfer/i.test(x))])].filter(Boolean))], segments: (o.flights || []).map(f => ({ mode: 'flight', number: String(f.flight_number || '').replace(/\s+/g, ''), operator: f.airline || '', vehicle: f.airplane || '', from: end(f.departure_airport), to: end(f.arrival_airport), dep: time(f.departure_airport?.time), arr: time(f.arrival_airport?.time) })) }));
    return { options, link };
  },
};
const RAIL = { HIGHSPEED_RAIL: 'train', LONG_DISTANCE: 'train', NIGHT_RAIL: 'train', REGIONAL_FAST_RAIL: 'train', REGIONAL_RAIL: 'train', RAIL: 'train', SUBURBAN: 'train', COACH: 'bus', BUS: 'bus', FERRY: 'ferry' }, LOCAL = new Set(['BUS', 'TRAM', 'SUBWAY', 'METRO', 'SUBURBAN', 'FUNICULAR', 'CABLE_CAR', 'AERIAL_LIFT', 'AREAL_LIFT', 'OTHER']);
const STOPS = { train: /RAIL|LONG_DISTANCE|SUBURBAN/, bus: /COACH|BUS/, ferry: /FERRY/ };
export const transitous = {
  id: 'transitous', name: 'Transitous (open timetables)', sourcesUrl: 'https://transitous.org/sources/',
  // Stations and stops by name, most important first. Only what was typed is sent.
  async stops({ q, mode, contact }) {
    const r = await getJson(`https://api.transitous.org/api/v1/geocode?${new URLSearchParams({ text: q, type: 'STOP', language: 'en' })}`, { timeout: 6000, headers: { 'user-agent': `TripPlanner/1.0 (+${contact})` } }), out = [], nm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(), k = nm(q), first = x => (nm(x.name).startsWith(k) ? 1 : 0);
    for (const x of (Array.isArray(r) ? r : []).filter(x => validTz(x.tz) && Math.abs(x.lat) <= 90 && x.modes?.some(m => (STOPS[mode] || STOPS.train).test(m))).sort((a, b) => first(b) - first(a) || (b.importance || 0) - (a.importance || 0))) { const p = { kind: 'station', name: x.name, detail: [...new Set([(x.areas || []).filter(a => a.default)[0]?.name || (x.areas || [])[1]?.name, x.country])].filter(Boolean).join(', '), lat: x.lat, lng: x.lon, tz: x.tz }; if (!out.some(o => haversineKm(o, p) < 0.5)) out.push(p); }
    return out.slice(0, 8);
  },
  async search({ from, to, date, contact }) {
    const at = new Date(localToUtc(`${date}T00:00`, from.tz)).toISOString(), P = p => `${p.lat},${p.lng}`, ask = more => getJson(`https://api.transitous.org/api/v6/plan?${new URLSearchParams({ fromPlace: P(from), toPlace: P(to), time: at, searchWindow: String(24 * 3600), timetableView: 'true', numItineraries: '8', detailedLegs: 'false', ...more })}`, { timeout: 45000, headers: { 'user-agent': `TripPlanner/1.0 (+${contact})` } });
    // Long-distance buses are asked for separately: next to a faster train the source leaves them out, and their stops are often far from the centre.
    const [main, coach] = await Promise.allSettled([ask({ transitModes: 'HIGHSPEED_RAIL,LONG_DISTANCE,NIGHT_RAIL,REGIONAL_FAST_RAIL,REGIONAL_RAIL,SUBURBAN,COACH,BUS,FERRY,TRAM,SUBWAY' }), ask({ transitModes: 'COACH', preTransitModes: 'CAR', postTransitModes: 'CAR', maxPreTransitTime: '1500', maxPostTransitTime: '1500' })]);
    if (main.status === 'rejected') { if (main.reason.code === 400 && /outside of loaded timetable/i.test(main.reason.body || '')) return { options: [] }; throw main.reason; }
    const options = []; for (const it of [...(main.value?.itineraries || []), ...(coach.value?.itineraries || [])]) {
      let L = (it.legs || []).filter(l => l.mode !== 'WALK' && l.mode !== 'CAR' && !l.cancelled); if (L.some(l => !LOCAL.has(l.mode))) { while (LOCAL.has(L[0].mode)) L = L.slice(1); while (LOCAL.has(L.at(-1).mode)) L = L.slice(0, -1); }
      if (!L.length || L.some(l => l.mode === 'AIRPLANE')) continue;
      const pl = (p, d) => { const tz = validTz(p.tz) ? p.tz : d.tz; return { name: p.name || '', tz, lat: p.lat ?? null, lng: p.lon ?? null }; };
      options.push({ price: null, currency: null, notes: L.some(l => l.loopedCalendarSince) ? ['The operator has not published this date yet, an older timetable is repeated'] : [], segments: L.map(l => { const a = pl(l.from, from), b = pl(l.to, to); return { mode: RAIL[l.mode] || 'bus', number: String((/~/.test(l.tripShortName || '') ? '' : l.tripShortName) || l.displayName || l.routeShortName || '').slice(0, 30), operator: l.agencyName || '', from: a, to: b, dep: utcToLocal(Date.parse(l.scheduledStartTime || l.startTime), a.tz), arr: utcToLocal(Date.parse(l.scheduledEndTime || l.endTime), b.tz) }; }) });
    }
    return { options, warning: coach.status === 'rejected' ? 'Long-distance buses could not be searched this time.' : '' };
  },
};
export const groundAdapters = { transitous };
const mins = o => { const a = o.segments[0], z = o.segments.at(-1), x = localToUtc(a?.dep, a?.from.tz), y = localToUtc(z?.arr, z?.to.tz); return x != null && y != null ? (y - x) / 60000 : null; };
// Only complete options that move forward in time are shown.
const tidy = (L, date, max = 25) => { const seen = new Set(); return L.map(o => ({ ...o, minutes: mins(o) })).filter(o => o.segments.length && o.minutes > 0 && o.segments.every(s => s.dep && s.arr) && o.segments[0].dep.slice(0, 10) === date).filter(o => { const k = o.segments.map(s => s.dep + s.arr + s.number).join(); return !seen.has(k) && seen.add(k); }).slice(0, max); };
// Leaves out a trip with changes when another one of the same kind leaves no earlier, arrives no later and has no more changes. Direct trips always stay.
const busOnly = o => o.segments.every(s => s.mode === 'bus'), utc = o => [localToUtc(o.segments[0].dep, o.segments[0].from.tz), localToUtc(o.segments.at(-1).arr, o.segments.at(-1).to.tz)];
const useful = L => L.filter(o => { const n = o.segments.length, [a, z] = utc(o); return n === 1 || !L.some(p => { const m = p.segments.length, [b, y] = utc(p); return p !== o && busOnly(p) === busOnly(o) && b >= a && y <= z && m <= n && (b > a || y < z || m < n); }); });
export async function findFlights({ adapter, key, from, to, codes = {}, date, currency }) {
  const pick = (c, p) => { const L = String(c || '').toUpperCase().split(/[^A-Z]+/).filter(Boolean); return L.length ? L.slice(0, 5) : airportsNear(p); }, A = pick(codes.from, from), B = pick(codes.to, to), base = { source: adapter.name, date, airports: { from: A.join(', '), to: B.join(', ') } };
  if (!A.length || !B.length) return { ...base, status: 'no_airport', message: 'No airport was found near one of these places. Type the airport codes, for example AMS.' };
  const bad = [...A, ...B].filter(c => !airport(c)); if (bad.length) return { ...base, status: 'no_airport', message: `Unknown airport code: ${bad.join(', ')}` };
  if (A.some(c => B.includes(c))) return { ...base, status: 'no_airport', message: `Both cities use the same airport (${A.filter(c => B.includes(c)).join(', ')}). Remove it on one side, or travel by train or bus.` };
  if (!key) return { ...base, status: 'no_key', message: 'Flight search needs your own SerpApi key. Add it in Settings.' };
  try { const r = await adapter.search({ from: A, to: B, date, currency, key }), options = tidy(r.options, date).sort((a, b) => (a.price ?? 1e12) - (b.price ?? 1e12) || a.minutes - b.minutes); return { ...base, status: options.length ? 'ok' : 'none', options, link: safeUrl(r.link) || '', message: options.length ? '' : 'No flights were found for this date. Airlines usually publish flights about 11 months ahead.' }; } catch (e) { return { ...base, status: 'error', message: e.message }; }
}
// The fixed NS fares apply only to NS trains between stations in the NS fare table, not to ICE or cross-border trains.
export const isNsTrip = o => o.segments.every(s => s.mode === 'train' && /^(NS|Nederlandse Spoorwegen)$/i.test(s.operator) && !/^(ICE|EST)/i.test(s.number || '') && station(s.from.name) != null && station(s.to.name) != null);
export async function findGround({ adapter, contact, from, to, date, today }) {
  const base = { source: adapter.name, sourcesUrl: adapter.sourcesUrl, date };
  if (!contact) return { ...base, status: 'off', message: 'Train and bus search is not switched on yet. It needs a source that allows this app.' };
  if ([from, to].some(p => p.lat == null || !validTz(p.tz))) return { ...base, status: 'no_place', message: 'Add latitude, longitude and time zone to both cities first.' };
  if (haversineKm(from, to) < 1) return { ...base, status: 'none', message: 'The start and the end of this search are the same place. Choose another place for one of them.' };
  if (haversineKm(from, to) > 2500) return { ...base, status: 'none', message: 'These places are too far apart for a train or bus search.' };
  try {
    // Timetables are published some months ahead. If the date is not out yet, the same weekday in four or one weeks is used and marked.
    const refs = [date]; for (const w of [4, 1]) { const back = Math.ceil((diffDays(today, date) - w * 7) / 7) * 7; if (back > 0) refs.push(addDays(date, -back)); }
    for (const ref of refs) { const r = await adapter.search({ from, to, date: ref, contact }), d = diffDays(ref, date), near = (s, c) => s.lat == null || s.lng == null || haversineKm(s, c) <= (c.exact ? 5 : 30), L = useful(tidy(r.options.filter(o => near(o.segments[0].from, from) && near(o.segments.at(-1).to, to)), ref, 500)).map(o => ({ ...o, ...(isNsTrip(o) ? { ns: true } : {}), segments: o.segments.map(s => (isNsTrip({ segments: [s] }) ? { ...s, ns: true } : s)) })); if (L.length) return { ...base, status: 'ok', warning: r.warning || '', basedOn: d ? ref : null, options: L.map(o => (d ? { ...o, segments: o.segments.map(s => ({ ...s, dep: shiftLocal(s.dep, d), arr: shiftLocal(s.arr, d), basedOn: ref })) } : o)).sort((a, b) => (a.segments[0].dep < b.segments[0].dep ? -1 : 1)) }; }
    return { ...base, status: 'none', message: 'No trains or buses were found. Not every operator publishes its timetable here.' };
  } catch (e) { return { ...base, status: 'error', message: e.message }; }
}
