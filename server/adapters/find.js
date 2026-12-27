import { getJson } from './http.js';
import { airport, airportsNear } from './places.js';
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
export const transitous = {
  id: 'transitous', name: 'Transitous (open timetables)', sourcesUrl: 'https://transitous.org/sources/',
  async search({ from, to, date, contact }) {
    const at = new Date(localToUtc(`${date}T05:00`, from.tz)).toISOString(), P = p => `${p.lat},${p.lng}`;
    const r = await getJson(`https://api.transitous.org/api/v6/plan?${new URLSearchParams({ fromPlace: P(from), toPlace: P(to), time: at, searchWindow: String(16 * 3600), timetableView: 'true', numItineraries: '8', detailedLegs: 'false', transitModes: 'HIGHSPEED_RAIL,LONG_DISTANCE,NIGHT_RAIL,REGIONAL_FAST_RAIL,REGIONAL_RAIL,SUBURBAN,COACH,BUS,FERRY,TRAM,SUBWAY' })}`, { timeout: 45000, headers: { 'user-agent': `TripPlanner/1.0 (+${contact})` } });
    const options = []; for (const it of r?.itineraries || []) {
      let L = (it.legs || []).filter(l => l.mode !== 'WALK' && !l.cancelled); if (L.some(l => !LOCAL.has(l.mode))) { while (LOCAL.has(L[0].mode)) L = L.slice(1); while (LOCAL.has(L.at(-1).mode)) L = L.slice(0, -1); }
      if (!L.length || L.some(l => l.mode === 'AIRPLANE')) continue;
      const pl = (p, d) => { const tz = validTz(p.tz) ? p.tz : d.tz; return { name: p.name || '', tz, lat: p.lat ?? null, lng: p.lon ?? null }; };
      options.push({ price: null, currency: null, notes: L.some(l => l.loopedCalendarSince) ? ['The operator has not published this date yet, an older timetable is repeated'] : [], segments: L.map(l => { const a = pl(l.from, from), b = pl(l.to, to); return { mode: RAIL[l.mode] || 'bus', number: String(l.tripShortName || l.displayName || l.routeShortName || '').slice(0, 30), operator: l.agencyName || '', from: a, to: b, dep: utcToLocal(Date.parse(l.scheduledStartTime || l.startTime), a.tz), arr: utcToLocal(Date.parse(l.scheduledEndTime || l.endTime), b.tz) }; }) });
    }
    return { options };
  },
};
export const groundAdapters = { transitous };
const mins = o => { const a = o.segments[0], z = o.segments.at(-1), x = localToUtc(a?.dep, a?.from.tz), y = localToUtc(z?.arr, z?.to.tz); return x != null && y != null ? (y - x) / 60000 : null; };
// Only complete options that move forward in time are shown.
const tidy = (L, date) => { const seen = new Set(); return L.map(o => ({ ...o, minutes: mins(o) })).filter(o => o.segments.length && o.minutes > 0 && o.segments.every(s => s.dep && s.arr) && o.segments[0].dep.slice(0, 10) === date).filter(o => { const k = o.segments.map(s => s.dep + s.arr + s.number).join(); return !seen.has(k) && seen.add(k); }).slice(0, 25); };
export async function findFlights({ adapter, key, from, to, codes = {}, date, currency }) {
  const pick = (c, p) => { const L = String(c || '').toUpperCase().split(/[^A-Z]+/).filter(Boolean); return L.length ? L.slice(0, 5) : airportsNear(p); }, A = pick(codes.from, from), B = pick(codes.to, to), base = { source: adapter.name, date, airports: { from: A.join(', '), to: B.join(', ') } };
  if (!A.length || !B.length) return { ...base, status: 'no_airport', message: 'No airport was found near one of these places. Type the airport codes, for example AMS.' };
  const bad = [...A, ...B].filter(c => !airport(c)); if (bad.length) return { ...base, status: 'no_airport', message: `Unknown airport code: ${bad.join(', ')}` };
  if (A.some(c => B.includes(c))) return { ...base, status: 'no_airport', message: `Both cities use the same airport (${A.filter(c => B.includes(c)).join(', ')}). Remove it on one side, or travel by train or bus.` };
  if (!key) return { ...base, status: 'no_key', message: 'Flight search needs your own SerpApi key. Add it in Settings.' };
  try { const r = await adapter.search({ from: A, to: B, date, currency, key }), options = tidy(r.options, date).sort((a, b) => (a.price ?? 1e12) - (b.price ?? 1e12) || a.minutes - b.minutes); return { ...base, status: options.length ? 'ok' : 'none', options, link: safeUrl(r.link) || '', message: options.length ? '' : 'No flights were found for this date. Airlines usually publish flights about 11 months ahead.' }; } catch (e) { return { ...base, status: 'error', message: e.message }; }
}
export async function findGround({ adapter, contact, from, to, date, today }) {
  const base = { source: adapter.name, sourcesUrl: adapter.sourcesUrl, date };
  if (!contact) return { ...base, status: 'off', message: 'Train and bus search is not switched on yet. It needs a source that allows this app.' };
  if ([from, to].some(p => p.lat == null || !validTz(p.tz))) return { ...base, status: 'no_place', message: 'Add latitude, longitude and time zone to both cities first.' };
  if (haversineKm(from, to) > 2500) return { ...base, status: 'none', message: 'These places are too far apart for a train or bus search.' };
  try {
    // Timetables are published some months ahead. If the date is not out yet, the same weekday in four or one weeks is used and marked.
    const refs = [date]; for (const w of [4, 1]) { const back = Math.ceil((diffDays(today, date) - w * 7) / 7) * 7; if (back > 0) refs.push(addDays(date, -back)); }
    for (const ref of refs) { const r = await adapter.search({ from, to, date: ref, contact }), d = diffDays(ref, date), L = tidy(r.options, ref); if (L.length) return { ...base, status: 'ok', basedOn: d ? ref : null, options: L.map(o => (d ? { ...o, segments: o.segments.map(s => ({ ...s, dep: shiftLocal(s.dep, d), arr: shiftLocal(s.arr, d), basedOn: ref })) } : o)).sort((a, b) => (a.segments[0].dep < b.segments[0].dep ? -1 : 1)) }; }
    return { ...base, status: 'none', message: 'No trains or buses were found. Not every operator publishes its timetable here.' };
  } catch (e) { return { ...base, status: 'error', message: e.message }; }
}
