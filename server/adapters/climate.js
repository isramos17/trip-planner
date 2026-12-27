import { getJson } from './http.js';
import { addDays, diffDays, daylightMin } from '../../shared/time.js';
const avg = a => { const b = (a || []).filter(x => x != null); return b.length ? b.reduce((x, y) => x + y, 0) / b.length : null; }, r1 = x => (x == null ? null : Math.round(x * 10) / 10);
// Climate averages (past years) and forecast (next days) are returned separately and are never mixed.
export const openMeteo = {
  name: 'Open-Meteo',
  async averages(lat, lng, from, to, today) {
    const Y = +today.slice(0, 4), y0 = Y - 5, y1 = Y - 1, md = d => d.slice(5), inWin = d => { const y = d.slice(0, 4); for (const base of [+y, +y - 1]) { const s = addDays(`${base}-${md(from) === '02-29' ? '02-28' : md(from)}`, -7), e = addDays(s, diffDays(from, to) + 14); if (d >= s && d <= e) return true; } return false; };
    const r = await getJson(`https://archive-api.open-meteo.com/v1/archive?${new URLSearchParams({ latitude: lat, longitude: lng, start_date: `${y0}-01-01`, end_date: `${y1}-12-31`, daily: 'temperature_2m_max,temperature_2m_min,precipitation_sum', timezone: 'auto' })}`, { timeout: 30000 }), D = r?.daily || {}, ix = (D.time || []).map((d, i) => (inWin(d) ? i : -1)).filter(i => i >= 0), col = k => ix.map(i => D[k]?.[i]);
    if (!ix.length) throw new Error('No climate data for this place'); const rain = col('precipitation_sum').filter(x => x != null); let sea = null;
    try { const s = addDays(`${y1}-${md(from) === '02-29' ? '02-28' : md(from)}`, 0), m = await getJson(`https://marine-api.open-meteo.com/v1/marine?${new URLSearchParams({ latitude: lat, longitude: lng, hourly: 'sea_surface_temperature', start_date: s, end_date: addDays(s, Math.max(3, diffDays(from, to))), timezone: 'auto' })}`); sea = avg(m?.hourly?.sea_surface_temperature); } catch { /* inland, or not covered */ }
    return { dayTemp: r1(avg(col('temperature_2m_max'))), nightTemp: r1(avg(col('temperature_2m_min'))), rainMonth: rain.length ? Math.round(avg(rain) * 30) : null, rainyDays: rain.length ? Math.round(rain.filter(x => x >= 1).length / rain.length * 100) : null, sea: r1(sea), seaYears: `${y1}`, years: `${y0}–${y1}`, source: 'Open-Meteo (ERA5 reanalysis)' };
  },
  async forecast(lat, lng, from, to, today) {
    if (from > addDays(today, 15) || to < today) return null; const a = from < today ? today : from, b = to > addDays(today, 15) ? addDays(today, 15) : to;
    const r = await getJson(`https://api.open-meteo.com/v1/forecast?${new URLSearchParams({ latitude: lat, longitude: lng, daily: 'temperature_2m_max,temperature_2m_min,precipitation_sum', timezone: 'auto', start_date: a, end_date: b })}`), D = r?.daily; if (!D?.time) return null; return { source: 'Open-Meteo forecast', days: D.time.map((d, i) => ({ date: d, max: D.temperature_2m_max?.[i], min: D.temperature_2m_min?.[i], rain: D.precipitation_sum?.[i] })) };
  },
};
export const daylight = (lat, a, b) => { const m = addDays(a, Math.floor(diffDays(a, b) / 2)); return daylightMin(lat, m); };
