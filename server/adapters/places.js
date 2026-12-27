import fs from 'node:fs';
import { haversineKm, validTz } from '../../shared/time.js';
import { getJson } from './http.js';
import { searchStations } from './ns.js';
const load = f => JSON.parse(fs.readFileSync(new URL('../../seed/' + f, import.meta.url)));
const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
let C, A, S;
const starter = () => (S ??= load('starter.json').map(x => ({ ...x, key: norm(x.name) })));
const cities = () => (C ??= [
  ...starter().map(x => ({ key: x.key, name: x.name, country: x.country, region: '', lat: x.lat, lng: x.lng, tz: x.tz, pop: 1e7, starter: true })),
  ...load('cities.json').filter(c => validTz(c[8])).map(c => ({ key: norm(c[1]), alt: norm(c[0]), name: c[0], lat: c[2], lng: c[3], pop: c[4], country: c[5], region: c[7], tz: c[8] })).filter(c => !starter().some(s => s.key === c.key && haversineKm(s, c) < 60)),
]);
const airports = () => (A ??= load('airports.json').filter(a => validTz(a[6])).map(a => ({ code: a[0], name: a[1], city: a[2], country: a[3], lat: a[4], lng: a[5], tz: a[6], key: norm(`${a[1]} ${a[2]}`) })));
export const airport = code => airports().find(a => a.code === String(code || '').toUpperCase()) || null;
export function searchAirports(q) {
  const k = norm(q); if (k.length < 2) return [];
  return airports().map(a => ({ a, s: a.code.toLowerCase() === k ? 0 : norm(a.city) === k ? 1 : norm(a.city).startsWith(k) ? 2 : a.key.includes(k) ? 3 : 9 })).filter(x => x.s < 9).sort((x, y) => x.s - y.s || x.a.name.length - y.a.name.length).slice(0, 12).map(({ a: { key, ...a } }) => a);
}
// Airports with scheduled flights near a place, busiest and closest first. The sizes only rank them.
let Z; export function airportsNear(p, km = 100) {
  if (p?.lat == null) return []; Z ??= load('airport-size.json'); const L = airports().filter(a => Z[a.code]).map(a => ({ code: a.code, d: haversineKm(p, a), n: Z[a.code] })).filter(a => a.d <= km * 2.5), near = L.filter(a => a.d <= km);
  return near.length ? near.sort((a, b) => b.n / (20 + b.d) - a.n / (20 + a.d)).slice(0, 3).map(a => a.code) : L.sort((a, b) => a.d - b.d).slice(0, 1).map(a => a.code);
}
export const offlineCities = q => { const k = norm(q); if (k.length < 2) return []; return cities().filter(c => c.key.startsWith(k) || c.alt?.startsWith(k)).sort((a, b) => (b.key === k) - (a.key === k) || b.pop - a.pop).slice(0, 12).map(({ key, alt, ...c }) => ({ ...c, source: 'offline list' })); };
// Online search finds smaller towns too. Any provider with the same result shape can replace it.
export const openMeteoGeocoder = {
  async search(q) { const r = await getJson(`https://geocoding-api.open-meteo.com/v1/search?${new URLSearchParams({ name: q, count: 10, language: 'en', format: 'json' })}`); return (r?.results || []).filter(x => validTz(x.timezone)).map(x => ({ name: x.name, country: x.country || '', region: x.admin1 || '', lat: x.latitude, lng: x.longitude, tz: x.timezone, pop: x.population || 0, source: 'Open-Meteo / GeoNames' })); },
};
export async function searchCities(q, online, adapter = openMeteoGeocoder) {
  const off = offlineCities(q); if (!online) return { results: off, online: false };
  try { const on = await adapter.search(q); return { results: [...off, ...on.filter(x => !off.some(o => haversineKm(o, x) < 15 && norm(o.name) === norm(x.name)))].slice(0, 15), online: true }; } catch (e) { return { results: off, online: false, error: e.message }; }
}
// Suggestions for one end of a segment: places of this trip first, then stations, airports and cities.
export async function searchPlaces({ q, mode, trip = [], near, stops }) {
  const k = norm(q), air = a => ({ kind: 'airport', code: a.code, name: a.name, detail: `${a.city}, ${a.country}`, lat: a.lat, lng: a.lng, tz: a.tz });
  if (mode === 'flight') { if (k.length >= 2) return { results: searchAirports(q).map(air) }; const seen = new Set(); return { results: [near, ...trip].filter(p => p?.lat != null).flatMap(p => airportsNear(p)).filter(c => !seen.has(c) && seen.add(c)).slice(0, 12).map(c => air(airport(c))) }; }
  if (near) trip = [...trip].sort((a, b) => (haversineKm(near, a) ?? 1e6) - (haversineKm(near, b) ?? 1e6));
  const mine = trip.filter(p => !k || norm(p.name).includes(k)).map(p => ({ kind: 'trip', name: p.name, detail: 'in this trip', lat: p.lat ?? null, lng: p.lng ?? null, tz: p.tz })); if (k.length < 2) return { results: mine };
  let error; const st = mode === 'train' ? searchStations(q) : [], far = (x, L) => !L.some(y => haversineKm(x, y) < 0.6); if (stops && k.length >= 3) try { st.push(...(await stops(q)).filter(x => far(x, st))); } catch (e) { error = e.message; }
  const own = new Set(mine.map(x => norm(x.name))), towns = offlineCities(q).filter(c => !own.has(norm(c.name))).slice(0, 5).map(c => ({ kind: 'city', name: c.name, detail: [c.region, c.country].filter(Boolean).join(', '), lat: c.lat, lng: c.lng, tz: c.tz }));
  return { results: [...mine, ...st.slice(0, 8), ...searchAirports(q).slice(0, 3).map(air), ...towns].slice(0, 16), error };
}
export const starterCities = () => starter();
export const starterInfo = (name, at) => { const s = starter().find(x => x.key === norm(name) && (!at?.lat || haversineKm(x, at) < 80)); if (!s) return null; const { key, ...r } = s; return r; };
export function nearby(points, { km = 220, exclude = [] } = {}) {
  const ex = new Set(exclude.map(norm)), out = [];
  for (const c of cities()) { if (ex.has(c.key) || (!c.starter && c.pop < 150000)) continue; let best = null; for (const p of points) { const d = haversineKm(p, c); if (d != null && d > 15 && d <= km && (!best || d < best.d || (d === best.d && p.name < best.near))) best = { d, near: p.name }; } if (best) out.push({ name: c.name, country: c.country, region: c.region, lat: c.lat, lng: c.lng, tz: c.tz, starter: !!c.starter, km: Math.round(best.d), near: best.near }); }
  return out.sort((a, b) => b.starter - a.starter || a.km - b.km).slice(0, 14);
}
