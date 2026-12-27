import { html, useEffect, useRef, useState, api, fmtMoney } from '../ui.js';
const L = window.L; let land;
export const COL = { flight: '#0b5563', train: '#8c4b00', bus: '#1d6438', ferry: '#1f4e8c', car: '#7a2a6b', none: '#777' };
const TC = ['#c0392b', '#2166ac', '#1b7837', '#8e44ad', '#b35806', '#01665e', '#333'];
// Gentle curve so that there-and-back journeys do not hide each other.
function curve(a, b, bend) { const o = [], mx = (a[0] + b[0]) / 2 - (b[1] - a[1]) * bend, my = (a[1] + b[1]) / 2 + (b[0] - a[0]) * bend; for (let i = 0; i <= 24; i++) { const t = i / 24, u = 1 - t; o.push([u * u * a[0] + 2 * u * t * mx + t * t * b[0], u * u * a[1] + 2 * u * t * my + t * t * b[1]]); } return o; }
export function TripMap({ b, offline }) {
  const el = useRef(), map = useRef(), layer = useRef(), fitted = useRef(false), [who, setWho] = useState('');
  useEffect(() => {
    const m = L.map(el.current, { scrollWheelZoom: false }).setView([45, 10], 4); map.current = m; m.createPane('land').style.zIndex = 150;
    (async () => { land ??= await (await fetch('/vendor/countries.json')).json(); if (map.current !== m) return; L.geoJSON(topojson.feature(land, land.objects.countries), { pane: 'land', interactive: false, style: { color: '#b4c3c6', weight: 0.7, fillColor: '#f7f7f2', fillOpacity: 1 } }).addTo(m); })();
    if (!offline) L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap contributors' }).addTo(m); layer.current = L.layerGroup().addTo(m); return () => { map.current = null; m.remove(); };
  }, []);
  useEffect(() => {
    const g = layer.current; g.clearLayers(); const pts = [], C = Object.fromEntries(b.cities.map(c => [c.id, c])), esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`), ok = p => p?.lat != null && p?.lng != null, add = p => { pts.push([p.lat, p.lng]); return [p.lat, p.lng]; };
    const dot = (p, color, r, text) => L.circleMarker(add(p), { radius: r, color: '#fff', weight: 2, fillColor: color, fillOpacity: 1 }).bindTooltip(text).addTo(g);
    for (const l of b.evaluation.legs) { const ids = [...l.choices.flatMap(c => c.ids), ...l.uncovered]; if (who && !ids.includes(who)) continue; const t0 = b.travellers.find(t => ids.includes(t.id)), A = l.fromCityId ? C[l.fromCityId] : t0?.start, Z = l.toCityId ? C[l.toCityId] : t0?.end?.name ? t0.end : t0?.start; if (!ok(A) || !ok(Z)) continue;
      const parts = l.choices.map(c => ({ o: b.transport.find(o => o.id === c.optionId), ids: c.ids })); if (l.uncovered.length) parts.push({ o: null, ids: l.uncovered });
      parts.forEach(({ o, ids: q }, n) => { if (who && !q.includes(who)) return; const mode = o ? o.segments?.[0]?.mode || o.mode || 'none' : 'none', color = who ? TC[b.travellers.findIndex(t => t.id === who) % TC.length] : COL[mode], names = q.map(i => b.travellers.find(t => t.id === i)?.name).join(', '); L.polyline(curve([A.lat, A.lng], [Z.lat, Z.lng], 0.1 + n * 0.06), { color, weight: 3.5, dashArray: o ? { train: '10 5', bus: '3 6', ferry: '1 7', car: '14 6 2 6' }[mode] || null : '4 8', opacity: 0.9 }).bindTooltip(`${esc(l.label)}<br>${o ? esc(o.title) + ', ' + mode : 'No option selected'}<br>${esc(names)}`).addTo(g); });
      if (!l.fromCityId) dot(A, '#55666b', 6, `Start: ${esc(A.name)}`); if (!l.toCityId) dot(Z, '#55666b', 6, `End: ${esc(Z.name)}`); }
    b.evaluation.stops.forEach((s, i) => { const c = C[s.cityId]; if (ok(c)) L.marker(add(c), { icon: L.divIcon({ className: '', html: `<div style="background:#0b5563;color:#fff;border:2px solid #fff;border-radius:50%;width:28px;height:28px;line-height:24px;text-align:center;font-weight:700;box-shadow:0 1px 5px #0006">${i + 1}</div>`, iconSize: [28, 28], iconAnchor: [14, 14] }), alt: c.name }).bindTooltip(`${esc(c.name)}: ${s.arrive} to ${s.depart}`).addTo(g); });
    for (const o of b.stays) if (ok(o) && (o.uiStatus === 'selected' || o.booked)) dot(o, '#e0a526', 7, `Stay: ${esc(o.name)}`);
    for (const c of b.cities) for (const a of c.attractions || []) if (ok(a)) dot(a, '#a3261d', 5, `Attraction: ${esc(a.name)}`);
    if (pts.length && !fitted.current) { map.current.fitBounds(pts, { padding: [40, 40], maxZoom: 11 }); fitted.current = true; }
  }, [b, who]);
  return html`<div class="stack"><div class="row small"><label>Show <select style="width:auto" value=${who} onChange=${e => setWho(e.target.value)}><option value="">everyone</option>${b.travellers.map(t => html`<option value=${t.id}>${t.name}'s path</option>`)}</select></label>${!who && Object.entries(COL).map(([k, c]) => html`<span><i style=${`display:inline-block;width:18px;border-top:4px ${k === 'none' ? 'dotted' : 'solid'} ${c};vertical-align:middle`}/> ${k === 'none' ? 'not selected' : k}</span>`)}<span>🟡 stay</span><span>🔴 attraction</span><span class="sp"/><button class="sm" onClick=${() => { fitted.current = false; setWho(w => w); const p = []; layer.current.eachLayer(l => l.getLatLng && p.push(l.getLatLng())); if (p.length) map.current.fitBounds(p, { padding: [40, 40], maxZoom: 11 }); }}>Fit</button></div><div class="map" ref=${el} role="application" aria-label="Trip map"/></div>`;
}
void api; void fmtMoney;
