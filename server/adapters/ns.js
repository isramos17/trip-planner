import fs from 'node:fs';
import { haversineKm } from '../../shared/time.js';
// NS fares from the published NS rates. No key and no internet needed. Replace seed/ns-fares.json when NS changes its rates.
let D; const data = () => (D ??= JSON.parse(fs.readFileSync(new URL('../../seed/ns-fares.json', import.meta.url))));
const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\bcs\b|\bcentral( station)?\b/g, 'centraal').replace(/[^a-z0-9]+/g, ' ').trim();
let IX; const index = () => (IX ??= (() => { const m = new Map(); data().stations.forEach(([c, n], i) => { for (const x of [...n, c.length > 2 ? '' : '']) if (x && !m.has(norm(x))) m.set(norm(x), i); }); return m; })());
// "Amsterdam" means its main station, so a plain city name also tries "<name> Centraal".
export const station = name => { const k = norm(name); return k ? index().get(k + ' centraal') ?? index().get(k) ?? null : null; };
export const searchStations = q => { const k = norm(q); return k.length < 2 ? [] : data().stations.filter(s => s[1].some(n => norm(n).startsWith(k) || norm(n).includes(' ' + k))).map(s => ({ kind: 'station', name: s[1][0], detail: 'NS station', lat: s[2] || null, lng: s[3] || null, tz: 'Europe/Amsterdam' })).sort((a, b) => /centraal/i.test(b.name) - /centraal/i.test(a.name) || a.name.length - b.name.length).slice(0, 8); };
export const stationNames = () => data().stations.map(s => s[1][0]).sort();
export function nsFare(from, to) {
  const d = data(), a = station(from), b = station(to), miss = [[from, a], [to, b]].filter(x => x[1] == null).map(x => x[0] || 'empty'); if (miss.length) return { status: 'unknown_station', message: `Not a known NS station: ${miss.join(', ')}` };
  if (a === b) return { status: 'none', message: 'Both stations are the same' };
  const [i, j] = a < b ? [a, b] : [b, a], N = d.stations.length, p = i * N - (i * (i + 1)) / 2 + (j - i - 1), c = d.tri.slice(p * 2, p * 2 + 2), S = x => ({ name: d.stations[x][1][0], lat: d.stations[x][2] || null, lng: d.stations[x][3] || null });
  if (c === 'zz') return { status: 'none', message: 'NS has no fare for these stations. Another company may run this line.' };
  const units = parseInt(c, 36), km = haversineKm(S(a), S(b));
  // A long NS detour means that another company runs the direct line, for example Groningen to Leeuwarden.
  if (units > 40 && km && units > km * 2.5) return { status: 'none', message: 'The direct trains here are probably run by another company, so no NS fare is given.' };
  const [full, off] = d.rows[Math.min(units, d.rows.length - 1)];
  return { status: 'ok', from: S(a).name, to: S(b).name, units, full: full / 100, offPeak: off / 100, version: d.version, validUntil: d.validUntil };
}
