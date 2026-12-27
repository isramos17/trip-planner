export const r2 = n => { const x = Math.round((Math.abs(n) + 1e-9) * 100) / 100; return n < 0 ? -x || 0 : x; };
// Reads a typed number with a decimal point or comma: "12.05", "12,05", "1.250,50", "1,250.50".
export function parseNum(t) {
  let s = String(t ?? '').replace(/[\s\u00a0]/g, ''); const c = s.lastIndexOf(','), d = s.lastIndexOf('.');
  if (c >= 0 && d >= 0) s = c > d ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  else if (c >= 0) s = s.replace(',', '.');
  return /^-?(\d+\.?\d*|\.\d+)$/.test(s) ? +s : null;
}
export const num = v => (v === '' || v == null || !Number.isFinite(+v) ? null : +v);
// Split an amount by weights so the shares add up to the cent.
export function allocate(amount, weights) {
  const keys = Object.keys(weights).filter(k => weights[k] > 0);
  const out = {};
  if (!keys.length) return out;
  const cents = Math.round(r2(amount) * 100), sum = keys.reduce((s, k) => s + weights[k], 0);
  let used = 0;
  const parts = keys.map(k => { const raw = cents * weights[k] / sum, f = Math.floor(raw); used += f; return { k, f, rem: raw - f }; });
  parts.sort((a, b) => b.rem - a.rem || (a.k < b.k ? -1 : 1));
  for (let i = 0; i < parts.length; i++) out[parts[i].k] = (parts[i].f + (i < cents - used ? 1 : 0)) / 100;
  return out;
}
const PARTS_T = ['base', 'taxes', 'baggage', 'seats', 'other', 'rental', 'fuel', 'tolls', 'parking', 'oneWay'];
// Transport total. base/taxes/seats/other may be per person; car costs and baggage are totals.
export function transportTotal(b, travellerIds) {
  const n = Math.max(1, travellerIds.length), mult = b.basis === 'person' ? n : 1;
  let bag = num(b.baggage) || 0;
  const by = b.baggageBy || {};
  for (const t of travellerIds) bag += num(by[t]) || 0;
  let total = bag;
  for (const t of Array.isArray(b.byTicket) ? b.byTicket : []) total += (num(t?.base) || 0) * mult;
  for (const p of ['base', 'taxes', 'seats', 'other']) total += (num(b[p]) || 0) * mult;
  for (const p of ['rental', 'fuel', 'tolls', 'parking', 'oneWay']) total += num(b[p]) || 0;
  return r2(total);
}
export function transportShares(b, total, travellerIds) {
  const by = b.baggageBy || {}; let personal = 0; const own = {};
  for (const t of travellerIds) { own[t] = r2(num(by[t]) || 0); personal += own[t]; }
  const rest = allocate(r2(total - personal), Object.fromEntries(travellerIds.map(t => [t, 1])));
  return Object.fromEntries(travellerIds.map(t => [t, r2((rest[t] || 0) + own[t])]));
}
// Tourist tax rules: per person per night (with a night cap and exempt guests), per night, per person, per stay, or percent of the room price.
export function touristTax(rule, { nights, guests, room }) {
  if (!rule || !num(rule.amount)) return 0;
  const a = num(rule.amount), n = num(rule.maxNights) ? Math.min(nights, num(rule.maxNights)) : nights;
  const g = Math.max(0, guests - (num(rule.exempt) || 0));
  switch (rule.mode) {
    case 'person_night': return r2(a * g * n);
    case 'night': return r2(a * n);
    case 'person': return r2(a * g);
    case 'percent': return r2(room * a / 100);
    default: return r2(a);
  }
}
export function stayTotal(b, { nights, guests }) {
  const room = b.roomTotal != null && b.roomTotal !== '' ? num(b.roomTotal) : (num(b.nightly) || 0) * nights;
  const disc = num(b.discount) || 0, tax = touristTax(b.touristTax, { nights, guests, room: Math.max(0, room - disc) });
  return { room: r2(room), tax, total: r2(room + (num(b.cleaning) || 0) + (num(b.service) || 0) + tax + (num(b.other) || 0) - disc) };
}
export const hasAnyPrice = (b, type) => type === 'stay' ? num(b.nightly) != null || num(b.roomTotal) != null : (Array.isArray(b.byTicket) && b.byTicket.some(t => num(t?.base) != null)) || PARTS_T.some(p => p !== 'baggage' && num(b[p]) != null);
export const fmtEach = (n, cur) => fmtMoney(n, cur, true);
export function fmtMoney(n, cur, cents) {
  if (n == null) return 'Unknown';
  try { return new Intl.NumberFormat('en-GB', { style: 'currency', currency: cur, ...(cents ? {} : { minimumFractionDigits: Number.isInteger(r2(n)) ? 0 : 2, maximumFractionDigits: 2 }) }).format(r2(n)); } catch { return `${r2(n)} ${cur}`; }
}
