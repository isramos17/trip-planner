// Date/time helpers. Local times are 'YYYY-MM-DDTHH:mm' plus an IANA zone.
// All durations are computed from UTC instants, so time zones and clock changes are correct.
const DAY = 86400000;
const fmtCache = new Map();
function fmt(tz) {
  if (!fmtCache.has(tz)) {
    fmtCache.set(tz, new Intl.DateTimeFormat('en-GB', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }));
  }
  return fmtCache.get(tz);
}
export function validTz(tz) { if (!tz) return false; try { fmt(tz); return true; } catch { return false; } }
export function tzOffsetMin(utcMs, tz) {
  const p = {};
  for (const x of fmt(tz).formatToParts(new Date(utcMs))) p[x.type] = +x.value;
  return Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(utcMs / 1000) * 1000) / 60000);
}
export const isDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s + 'T00:00Z')) && new Date(s + 'T00:00Z').toISOString().slice(0, 10) === s;
export const isLocal = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/.test(s) && isDate(s.slice(0, 10));
export function localToUtc(local, tz) {
  if (!isLocal(local)) return null;
  const naive = Date.parse(local + ':00Z');
  if (!validTz(tz)) return null;
  // Two passes settle the offset around clock changes. In a skipped hour we land just after the gap.
  let guess = naive - tzOffsetMin(naive, tz) * 60000;
  guess = naive - tzOffsetMin(guess, tz) * 60000;
  return guess;
}
export function utcToLocal(ms, tz) { return new Date(ms + tzOffsetMin(ms, tz) * 60000).toISOString().slice(0, 16); }
export const addDays = (d, n) => new Date(Date.parse(d + 'T00:00Z') + n * DAY).toISOString().slice(0, 10);
export const diffDays = (a, b) => Math.round((Date.parse(b + 'T00:00Z') - Date.parse(a + 'T00:00Z')) / DAY);
export const weekday = d => new Date(d + 'T00:00Z').getUTCDay();
export const dateRange = (a, b) => { const o = []; for (let d = a; d < b && o.length < 1000; d = addDays(d, 1)) o.push(d); return o; };
export const minDate = (a, b) => (a < b ? a : b);
export const maxDate = (a, b) => (a > b ? a : b);
export const shiftLocal = (l, days) => (l ? addDays(l.slice(0, 10), days) + l.slice(10) : l);
// The night a person needs a bed for: arriving at 01:30 still uses the previous night.
export function hotelDate(local, cutoff = '05:00') {
  return local.slice(11, 16) < cutoff ? addDays(local.slice(0, 10), -1) : local.slice(0, 10);
}
// Journey times are stored in minutes and typed as hh:mm.
export const toHhmm = m => (Number.isFinite(m) ? `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(Math.round(m) % 60).padStart(2, '0')}` : '');
export const parseHhmm = t => { const x = /^(\d{1,3}):([0-5]\d)$/.exec(String(t ?? '').trim()); return x ? +x[1] * 60 + +x[2] : null; };
export const hm = min => { if (min == null) return '?'; const m = Math.round(min), a = Math.abs(m); return `${m < 0 ? '-' : ''}${Math.floor(a / 60)}h${a % 60 ? ' ' + String(a % 60).padStart(2, '0') + 'm' : ''}`; };
export function haversineKm(a, b) {
  if (!a || !b || a.lat == null || b.lat == null || a.lng == null || b.lng == null) return null;
  const r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}
// Astronomical daylight in minutes (NOAA approximation); no data source needed.
export function daylightMin(lat, date) {
  const doy = diffDays(date.slice(0, 4) + '-01-01', date) + 1, r = Math.PI / 180, g = 2 * Math.PI / 365 * (doy - 1 + 0.5);
  const dec = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
  const c = Math.cos(90.833 * r) / (Math.cos(lat * r) * Math.cos(dec)) - Math.tan(lat * r) * Math.tan(dec);
  if (c <= -1) return 1440; if (c >= 1) return 0;
  return Math.round(Math.acos(c) / r * 8);
}
