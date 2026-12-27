import { html, render, useState, useEffect, useRef, useMemo, useCallback } from '/vendor/preact.js';
import { fmtMoney, fmtEach, parseNum, r2, num } from '/shared/money.js';
import { toHhmm, parseHhmm } from '/shared/time.js';
export { html, render, useState, useEffect, useRef, useMemo, useCallback, fmtMoney, fmtEach, r2, num };
export async function api(method, url, body, opt = {}) {
  const raw = body instanceof Blob; let r;
  try { r = await fetch(url, { method, headers: { 'x-trip-planner': '1', ...(body && !raw ? { 'content-type': 'application/json' } : {}) }, body: raw ? body : body ? JSON.stringify(body) : undefined }); }
  catch { throw new Error('The app is not answering. Check that the Trip Planner window is still open.'); }
  const j = await r.json().catch(() => ({})); if (!r.ok) { const e = new Error(j.error || `Error ${r.status}`); Object.assign(e, j); throw e; } void opt; return j;
}
let tt; export function toast(m, err) { const d = document.querySelector('.toast') || document.body.appendChild(document.createElement('div')); d.className = 'toast' + (err ? ' err' : ''); d.setAttribute('role', err ? 'alert' : 'status'); d.textContent = m; clearTimeout(tt); tt = setTimeout(() => d.remove(), err ? 7000 : 3000); const top = [...document.querySelectorAll('dialog[open]')].at(-1); (top || document.body).appendChild(d); }
export const get = (o, k) => k.split('.').reduce((a, x) => a?.[x], o);
export function set(o, k, v) { const [h, ...t] = k.split('.'), c = Array.isArray(o) ? [...o] : { ...o }; c[h] = t.length ? set(c[h] ?? {}, t.join('.'), v) : v; return c; }
const M = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'], W = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const day = (d, y) => { if (!d) return '–'; const x = new Date(d.slice(0, 10) + 'T00:00Z'); return `${W[x.getUTCDay()]} ${x.getUTCDate()} ${M[x.getUTCMonth()]}${y ? ' ' + x.getUTCFullYear() : ''}`; };
export const dt = l => (l ? `${day(l)} ${l.slice(11, 16)}` : '–');
export const when = iso => { if (!iso) return ''; const x = new Date(iso); return `${x.getDate()} ${M[x.getMonth()]} ${x.getFullYear()}, ${String(x.getHours()).padStart(2, '0')}:${String(x.getMinutes()).padStart(2, '0')}`; };
export const Badge = ({ k, children }) => html`<span class=${'badge b-' + String(k).toLowerCase()}>${children || k}</span>`;
export const Note = ({ k = '', children }) => html`<div class=${'note ' + k} role=${k === 'error' ? 'alert' : null}>${children}</div>`;
export const Empty = ({ title, children }) => html`<div class="empty"><h3>${title}</h3>${children}</div>`;
export function Modal({ title, onClose, children, footer, narrow }) {
  const r = useRef(); useEffect(() => { const d = r.current; d.showModal(); const f = e => { e.preventDefault(); onClose(); }; d.addEventListener('cancel', f); return () => { d.removeEventListener('cancel', f); d.close(); }; }, []);
  return html`<dialog ref=${r} class=${narrow ? 'nar' : ''} aria-label=${title}><div class="dh"><h2>${title}</h2><span class="sp"/><button class="sm" onClick=${onClose} aria-label="Close">✕</button></div><div class="db">${children}</div>${footer && html`<div class="df">${footer}</div>`}</dialog>`;
}
// Imperative dialogs: ask('Delete?') resolves to true or false.
export function openModal(Comp, props = {}) { return new Promise(ok => { const el = document.body.appendChild(document.createElement('div')), done = v => { render(null, el); el.remove(); ok(v); }; render(html`<${Comp} ...${props} done=${done}/>`, el); }); }
const Confirm = ({ done, title, text, yes = 'Yes', danger }) => html`<${Modal} narrow title=${title} onClose=${() => done(false)} footer=${html`<button onClick=${() => done(false)}>Cancel</button><button class=${danger ? 'dng' : 'pri'} onClick=${() => done(true)}>${yes}</button>`}><p>${text}</p><//>`;
export const ask = (title, text, yes, danger) => openModal(Confirm, { title, text, yes, danger });
const Prompt = ({ done, title, fields, value, yes = 'Save' }) => { const [v, s] = useState(value || {}); return html`<${Modal} narrow title=${title} onClose=${() => done(null)} footer=${html`<button onClick=${() => done(null)}>Cancel</button><button class="pri" onClick=${() => done(v)}>${yes}</button>`}><form onSubmit=${e => { e.preventDefault(); done(v); }}><${Form} fields=${fields} v=${v} set=${s}/><button hidden/></form><//>`; };
export const prompt = (title, fields, value, yes) => openModal(Prompt, { title, fields, value, yes });
export const ZONES = (() => { try { return Intl.supportedValuesOf('timeZone'); } catch { return []; } })();
export function Search({ url, suggest, value, onPick, onText, placeholder, show, id, label }) {
  const [q, setQ] = useState(value || ''), [res, setR] = useState(null), [i, setI] = useState(-1), [msg, setMsg] = useState(''), t = useRef(), seq = useRef(0); useEffect(() => setQ(value || ''), [value]);
  const box = useRef(), load = (v, wait) => { clearTimeout(t.current); t.current = setTimeout(async () => { const n = ++seq.current; try { const r = await api('GET', url + encodeURIComponent(v)); if (n === seq.current && box.current?.contains(document.activeElement)) { setR(v || r.results.length ? r.results : null); setI(-1); setMsg(r.error ? 'Online search unavailable, showing the built-in list.' : ''); } } catch (e) { toast(e.message, 1); } }, wait); };
  // With suggestions, the places of the trip are offered before anything is typed.
  const go = v => { setQ(v); onText?.(v); clearTimeout(t.current); seq.current++; if (v.trim().length < 2) return suggest && !v.trim() ? load('', 0) : setR(null); load(v, 220); };
  const pick = r => { setR(null); clearTimeout(t.current); seq.current++; onPick(r); };
  return html`<div class="sr" ref=${box} onFocusOut=${e => { if (!e.currentTarget.contains(e.relatedTarget)) { clearTimeout(t.current); seq.current++; setR(null); } }}><input id=${id} onFocus=${() => suggest && load('', 0)} onClick=${() => suggest && !res && load('', 0)} aria-label=${label} autocomplete="off" value=${q} placeholder=${placeholder} onInput=${e => go(e.target.value)} onKeyDown=${e => { if (!res?.length) return; if (e.key === 'ArrowDown') { e.preventDefault(); setI(Math.min(res.length - 1, i + 1)); } if (e.key === 'ArrowUp') { e.preventDefault(); setI(Math.max(0, i - 1)); } if (e.key === 'Enter') { e.preventDefault(); pick(res[Math.max(0, i)]); } if (e.key === 'Escape') { e.stopPropagation(); setR(null); } }}/>
  ${res && html`<ul role="listbox">${res.map((r, n) => html`<li tabindex="-1" role="option" class=${n === i ? 'on' : ''} onMouseDown=${e => { e.preventDefault(); pick(r); }}>${show(r)}</li>`)}${!res.length && html`<li class="mute">No match. You can keep what you typed.</li>`}${msg && html`<li class="mute small">${msg}</li>`}</ul>`}</div>`;
}
const cityShow = r => html`<b>${r.name}</b> <span class="mute small">${[r.region, r.country].filter(Boolean).join(', ')}</span>`;
export const CitySearch = p => html`<${Search} url="/api/search/cities?q=" show=${cityShow} ...${p}/>`;
const KIND = { trip: 'In this trip', station: 'Station', airport: 'Airport', city: 'City' };
// Places for one end of a segment: trip cities, stations, airports and towns. Free text stays possible.
export const PlaceSearch = ({ trip, mode, city, at, ...p }) => html`<${Search} suggest url=${`/api/trips/${trip}/places?${new URLSearchParams({ mode, ...(city ? { city } : {}), ...(at ? { at } : {}) })}&q=`} show=${r => html`<b>${r.code || r.name}</b> ${r.code ? r.name : ''} <span class="mute small">${[r.kind !== 'airport' && KIND[r.kind], r.kind !== 'trip' && r.detail].filter(Boolean).join(', ')}</span>`} ...${p}/>`;
export const AirportSearch = p => html`<${Search} url="/api/search/airports?q=" show=${r => html`<b>${r.code}</b> ${r.name} <span class="mute small">${r.city}, ${r.country}</span>`} ...${p}/>`;
// Keeps the typed text while the number is unfinished. Writing the parsed number back would turn "12.0" into "12" and "12.05" into 125.
export function NumIn({ value, onNum, ...p }) {
  const [t, setT] = useState(value ?? ''), shown = parseNum(t) === num(value) ? t : value ?? '';
  return html`<input ...${p} type="text" inputmode="decimal" autocomplete="off" value=${shown} onInput=${e => { const x = e.target.value.replace(/[^\d.,-]/g, ''); if (x !== e.target.value) e.target.value = x; setT(x); onNum(parseNum(x)); }}/>`;
}
function TimeIn({ value, onMin, ...p }) {
  const [t, setT] = useState(typeof value === 'number' ? toHhmm(value) : value ?? ''), bad = t && parseHhmm(t) == null;
  return html`<input ...${p} type="text" inputmode="numeric" autocomplete="off" placeholder="hh:mm" aria-invalid=${!!bad} value=${t} onInput=${e => { const x = e.target.value; setT(x); onMin(x.trim() ? parseHhmm(x) ?? x : null); }} onBlur=${() => { const m = parseHhmm(t); if (m != null) setT(toHhmm(m)); }}/>`;
}
let uid = 0;
export function Field({ f, v, set: S, ctx }) {
  const id = useMemo(() => 'f' + ++uid, []), val = f.k ? get(v, f.k) : undefined, on = x => S(set(v, f.k, x)), lab = html`<label for=${id}>${f.label}${f.req ? ' *' : ''}</label>`; let c;
  const base = { id, placeholder: f.ph, required: f.req, list: f.list };
  switch (f.type) {
    case 'section': return html`<div class="sec"><h3>${f.label}</h3>${f.hint && html`<div class="mute small">${f.hint}</div>`}</div>`;
    case 'select': c = html`<select ...${base} value=${val ?? ''} onChange=${e => on(e.target.value || null)}>${f.opts.map(o => { const [a, b] = Array.isArray(o) ? o : [o, o]; return html`<option value=${a} selected=${(val ?? '') === a}>${b}</option>`; })}</select>`; break;
    case 'check': return html`<div class=${'f w' + (f.w || 4)}><div class="lb"> </div><label><input type="checkbox" checked=${!!val} onChange=${e => on(e.target.checked)}/> ${f.label}</label>${f.hint && html`<div class="hint">${f.hint}</div>`}</div>`;
    case 'textarea': c = html`<textarea ...${base} value=${val ?? ''} onInput=${e => on(e.target.value)}/>`; break;
    case 'tags': c = html`<input ...${base} value=${Array.isArray(val) ? val.map(t => '#' + t).join(' ') : val ?? ''} onChange=${e => on(e.target.value.split(/[\s,]+/).map(x => x.replace(/^#+/, '')).filter(Boolean))}/>`; break;
    case 'range': c = html`<div class="pair"><${NumIn} id=${id} aria-label=${f.label + ' low'} placeholder="low" value=${val?.low} onNum=${n => on({ ...val, low: n })}/>–<${NumIn} aria-label=${f.label + ' high'} placeholder="high" value=${val?.high} onNum=${n => on({ ...val, high: n })}/></div>`; break;
    case 'multi': c = html`<div class="chips">${f.opts.map(o => { const [a, b] = Array.isArray(o) ? o : [o, o], s = (val || []).includes(a); return html`<label class=${s ? 'on' : ''}><input type="checkbox" checked=${s} onChange=${() => on(s ? val.filter(x => x !== a) : [...(val || []), a])}/>${b}</label>`; })}</div>`; break;
    case 'place': c = html`<${CitySearch} id=${id} value=${val?.name} placeholder="City or town" onText=${t => on(t ? { name: t } : null)} onPick=${r => on({ name: r.name, country: r.country, lat: r.lat, lng: r.lng, tz: r.tz })}/>`; break;
    case 'zone': c = html`<input ...${base} list="zones" value=${val ?? ''} onInput=${e => on(e.target.value)}/>`; break;
    case 'number': c = html`<${NumIn} ...${base} value=${val} onNum=${on}/>`; break;
    case 'hhmm': c = html`<${TimeIn} ...${base} value=${val} onMin=${on}/>`; break;
    case 'custom': c = f.render(val, on, v, S); break;
    default: c = html`<input ...${base} type=${{ datetime: 'datetime-local', cur: 'text' }[f.type] || f.type || 'text'} maxlength=${f.type === 'cur' ? 3 : null} value=${val ?? ''} onInput=${e => on(f.type === 'cur' ? e.target.value.toUpperCase() : f.type === 'datetime' ? e.target.value.slice(0, 16) : e.target.value)}/>`;
  }
  void ctx; return html`<div class=${'f w' + (f.w || 4)}>${lab}${c}${f.hint && html`<div class="hint">${f.hint}</div>`}</div>`;
}
export const Form = ({ fields, v, set: S }) => html`<div class="form">${fields.filter(f => f && (!f.if || f.if(v))).map(f => html`<${Field} key=${f.k || f.label} f=${f} v=${v} set=${S}/>`)}</div>`;
export function Editor({ title, fields, value, save, done, extra, narrow }) {
  const [v, s] = useState(value), [busy, b] = useState(false), F = typeof fields === 'function' ? fields(v) : fields;
  const go = async () => { b(true); try { const r = await save(v); done(r || v); } catch (e) { toast(e.message, 1); b(false); } };
  return html`<${Modal} title=${title} narrow=${narrow} onClose=${async () => { if (JSON.stringify(v) === JSON.stringify(value) || await ask('Discard changes?', 'What you typed has not been saved.', 'Discard', true)) done(null); }} footer=${html`${extra?.(v, s)}<span class="sp"/><button onClick=${() => done(null)}>Cancel</button><button class="pri" disabled=${busy} onClick=${go}>Save</button>`}><${Form} fields=${F} v=${v} set=${s}/><//>`;
}
export const edit = p => openModal(Editor, p);
export const Stars = ({ n }) => html`<span class="stars" aria-label=${`${n || 0} of 5`}>${'★'.repeat(n || 0)}${'☆'.repeat(5 - (n || 0))}</span>`;
export const CURS = ['EUR', 'USD', 'GBP', 'CHF', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK', 'HUF', 'RON', 'TRY', 'MAD', 'BRL', 'JPY', 'CAD', 'AUD'];
export const curField = (k = 'currency', w = 2, label = 'Currency') => ({ k, label, type: 'cur', w, ph: 'EUR' });
export const travField = (T, w = 12, label = 'Travellers', hint) => ({ k: 'travellerIds', label, type: 'multi', w, hint, opts: T.map(t => [t.id, t.name]) });
