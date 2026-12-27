import { isDate } from './time.js';
const PLATFORMS = [
  { id: 'booking', name: 'Booking.com', re: /(^|\.)booking\.com$/i, keep: /^(checkin|checkout|checkin_(year|month|monthday)|checkout_(year|month|monthday)|group_adults|group_children|no_rooms|age|req_adults|req_children|req_age)$/i },
  { id: 'airbnb', name: 'Airbnb', re: /(^|\.)airbnb\.[a-z.]{2,6}$/i, keep: /^(check_in|check_out|checkin|checkout|adults|children|infants|pets|guests)$/i },
  { id: 'vrbo', name: 'Vrbo', re: /(^|\.)(vrbo|abritel|fewo-direkt)\.[a-z.]{2,6}$/i }, { id: 'hostelworld', name: 'Hostelworld', re: /(^|\.)hostelworld\.com$/i },
  { id: 'agoda', name: 'Agoda', re: /(^|\.)agoda\.com$/i }, { id: 'expedia', name: 'Expedia', re: /(^|\.)expedia\.[a-z.]{2,6}$/i }, { id: 'hotels', name: 'Hotels.com', re: /(^|\.)hotels\.com$/i },
];
const TRACK = /^(utm_.*|gclid|gclsrc|gbraid|wbraid|dclid|fbclid|msclkid|mc_[ce]id|igshid|yclid|ttclid|_ga|_gl|aid|label|sid|srpvid|srepoch|ucfs|affid|affiliate.*|aff_.*|clickid|irclickid|ref|ref_src|referrer|partner|campaign.*|source_impression_id|previous_page.*|federated_search_id|tracking.*|cid|mcid|semcid|semdtl)$/i;
const int = v => (v != null && /^\d+$/.test(v) ? +v : null);
export function parseListing(raw) {
  let s = String(raw || '').trim();
  if (!s) return { error: 'Empty link' };
  if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) s = 'https://' + s;
  let u; try { u = new URL(s); } catch { return { error: 'This is not a valid link' }; }
  if (!/^https?:$/.test(u.protocol)) return { error: 'Only http and https links are allowed' };
  if (!u.hostname.includes('.')) return { error: 'This is not a valid link' };
  u.username = ''; u.password = '';
  const p = PLATFORMS.find(x => x.re.test(u.hostname));
  const q = u.searchParams, all = new URLSearchParams(q);
  for (const k of [...new Set(q.keys())]) if (p?.keep ? !p.keep.test(k) : TRACK.test(k)) q.delete(k);
  u.hash = '';
  const g = (...ks) => { for (const k of ks) if (all.get(k)) return all.get(k); return null; };
  const ymd = pre => { const y = all.get(pre + '_year'), m = all.get(pre + '_month'), d = all.get(pre + '_monthday'); return y && m && d ? `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}` : null; };
  let ci = g('checkin', 'check_in', 'checkIn', 'chkin', 'startDate') || ymd('checkin'), co = g('checkout', 'check_out', 'checkOut', 'chkout', 'endDate') || ymd('checkout');
  ci = isDate(ci) ? ci : null; co = isDate(co) ? co : null;
  const adults = int(g('group_adults', 'req_adults', 'adults')), children = int(g('group_children', 'req_children', 'children'));
  const guests = adults != null || children != null ? (adults || 0) + (children || 0) : int(g('guests'));
  let path = decodeURIComponentSafe(u.pathname).replace(/\/+$/, '').toLowerCase();
  let host = u.hostname.toLowerCase().replace(/^(www|m)\./, '');
  if (p?.id === 'booking') path = path.replace(/\.[a-z]{2}(-[a-z]{2})?\.html$/, '.html');
  if (p?.id === 'airbnb') { host = 'airbnb'; path = path.replace(/^\/[a-z]{2}(-[a-z]{2})?\//, '/'); }
  let key = host + path;
  if (!p) { const id = [...q.entries()].filter(([k]) => !/date|check|adult|child|guest|room|curr|lang/i.test(k)).map(x => x.join('=')).sort().join('&'); if (id) key += '?' + id; }
  return { url: u.toString(), platform: p?.id || 'other', platformName: p?.name || host, checkIn: ci, checkOut: co, adults, children, guests: guests || null, rooms: int(g('no_rooms')), key };
}
function decodeURIComponentSafe(s) { try { return decodeURIComponent(s); } catch { return s; } }
export const safeUrl = s => { try { const u = new URL(s); return /^https?:$/.test(u.protocol) ? u.toString() : null; } catch { return null; } };
