import { getJson } from './http.js';
import { safeUrl } from '../../shared/links.js';
// Reads the public MediaWiki API of Wikivoyage. Text is CC BY-SA, so the source is always stored with it.
export function listings(w) {
  const out = []; for (const m of w.matchAll(/\{\{\s*(see|do)\s*(?=[|\n])/gi)) {
    let i = m.index, d = 0, e = -1; for (let k = i; k < w.length - 1; k++) { const t = w.substr(k, 2); if (t === '{{' || t === '[[') { d++; k++; } else if (t === '}}' || t === ']]') { d--; k++; if (!d) { e = k + 1; break; } } } if (e < 0) continue;
    const body = w.slice(i + 2, e - 2), P = []; let c = 0, s = ''; for (let k = 0; k < body.length; k++) { const t = body.substr(k, 2); if (t === '{{' || t === '[[') { c++; s += t; k++; } else if (t === '}}' || t === ']]') { c--; s += t; k++; } else if (body[k] === '|' && !c) { P.push(s); s = ''; } else s += body[k]; } P.push(s);
    const o = {}; for (const p of P.slice(1)) { const q = p.indexOf('='); if (q > 0) o[p.slice(0, q).trim().toLowerCase()] = clean(p.slice(q + 1)); } if (o.name) out.push({ name: o.name, url: safeUrl(o.url) || '', lat: num(o.lat), lng: num(o.long), priceText: o.price || '', hoursText: o.hours || '', about: (o.content || '').slice(0, 220), kind: m[1].toLowerCase() }); }
  return out;
}
const num = x => (x && Number.isFinite(+x) ? +x : null), clean = s => s.replace(/<!--[\s\S]*?-->/g, '').replace(/<ref[\s\S]*?(<\/ref>|\/>)/g, '').replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1').replace(/\[https?:\S+\s+([^\]]+)\]/g, '$1').replace(/\{\{[^{}]*\}\}/g, '').replace(/<[^>]+>/g, '').replace(/'{2,}/g, '').replace(/\s+/g, ' ').trim();
const page = t => `https://en.wikivoyage.org/wiki/${encodeURIComponent(t.replace(/ /g, '_')).replace(/%2F/g, '/')}`;
// Large cities keep most sights on pages named "City/District".
export function districts(w, title) {
  const seen = new Map(); for (const m of w.matchAll(/\[\[([^\]|#]+)/g)) { const t = m[1].trim().replace(/_/g, ' '); if (t.startsWith(title + '/') && !seen.has(t)) seen.set(t, { name: t.slice(title.length + 1), url: page(t) }); }
  return [...seen.values()].slice(0, 30);
}
export const wikivoyage = {
  name: 'Wikivoyage',
  async info(name) {
    const u = q => `https://en.wikivoyage.org/w/api.php?${new URLSearchParams({ format: 'json', formatversion: '2', ...q })}`, a = await getJson(u({ action: 'query', prop: 'extracts', exintro: '1', explaintext: '1', redirects: '1', titles: name })), p = a?.query?.pages?.[0]; if (!p || p.missing) return null; let L = [], D = [];
    try { const w = await getJson(u({ action: 'parse', prop: 'wikitext', redirects: '1', page: p.title })); const x = w?.parse?.wikitext || ''; L = listings(x); D = districts(x, p.title); } catch { /* description only */ }
    return { title: p.title, description: (p.extract || '').trim().slice(0, 900), attractions: L.slice(0, 60), districts: D, source: `Wikivoyage: ${p.title} (CC BY-SA)`, url: page(p.title) };
  },
};
