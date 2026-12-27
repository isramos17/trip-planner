import { html, render, useState, useEffect, api, toast, fmtMoney, Badge, ZONES, CURS, Note } from './ui.js';
import { hm } from '/shared/time.js';
import { Trips, SettingsDialog } from './screens/trips.js';
import { Setup } from './screens/setup.js';
import { Cities } from './screens/cities.js';
import { Transport } from './screens/transport.js';
import { Stays } from './screens/stays.js';
import { MORE } from './screens/more.js';
import { openModal } from './ui.js';

const SCREENS = [['setup', 'Trip setup', Setup], ['cities', 'Cities', Cities], ['transport', 'Transport', Transport], ['stays', 'Accommodation', Stays], ...MORE];
const parse = () => { const [, a, b, c] = location.hash.split('/'); return a === 'trip' ? { trip: b, screen: c || 'setup' } : {}; };
export const totalText = (t, cur, cents) => (t.expected === 0 && t.unknown ? 'Unknown' : t.high > t.low ? `${fmtMoney(t.low, cur, cents)} – ${fmtMoney(t.high, cur, cents)}` : fmtMoney(t.expected, cur, cents));

function Strip({ b }) {
  const e = b.evaluation, t = e.totals.total, cur = b.trip.currency, conf = t.expected ? Math.round((t.booked + t.quoted) / t.expected * 100) : 0, B = ['main', 'total'].map(k => [k, e.budget[k]]).filter(x => x[1].limit != null), errs = e.conflicts.filter(c => c.level === 'error').length;
  return html`<div class="strip" aria-label="Trip summary">
    <div><small>Known cost${t.unknown || !e.stops.length ? '' : e.minor.length ? `, ${e.minor.length} small items missing` : ' (complete)'}</small><b>${totalText(t, cur)}</b></div>
    ${t.unknown > 0 && html`<div><small>Not included</small><${Badge} k="unknown">${t.unknown} unknown price${t.unknown > 1 ? 's' : ''}<//></div>`}
    ${t.expected > 0 && html`<div><small>Confirmed / estimated</small><b>${conf}% / ${100 - conf}%</b></div>`}
    <div><small>Travel time, group</small><b>${hm(e.time.group)}</b></div><div><small>Person-hours</small><b>${hm(e.time.person)}</b></div>
    <div><small>Budget</small>${B.length ? B.map(([k, x]) => html`<${Badge} k=${{ ok: 'ok', risk: 'warn', over: 'err' }[x.state]}>${k === 'main' ? 'Main' : 'Total'}: ${x.state === 'over' ? 'over by ' + fmtMoney(-x.remaining, cur) : (x.state === 'risk' ? 'at risk, ' : '') + fmtMoney(x.remaining, cur) + ' left'}<//> `) : html`<span class="mute">No limit set</span>`}</div>
    ${errs > 0 && html`<a href=${`#/trip/${b.trip.id}/route`}><${Badge} k="err">${errs} conflict${errs > 1 ? 's' : ''}<//></a>`}</div>`;
}
function App() {
  const [st, setSt] = useState(null), [loc, setLoc] = useState(parse()), [b, setB] = useState(null), [err, setErr] = useState('');
  const load = async () => { try { setSt(await api('GET', '/api/state')); setErr(''); } catch (e) { setErr(e.message); } };
  useEffect(() => { load(); const f = () => { setLoc(parse()); scrollTo(0, 0); }; addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, []);
  useEffect(() => { if (loc.trip) { if (b?.trip.id !== loc.trip) setB(null); api('GET', '/api/trips/' + loc.trip).then(setB, e => { toast(e.message, 1); location.hash = ''; }); } else load(); }, [loc.trip]);
  // Every change returns the recalculated trip, so all screens stay in step.
  const act = async (method, path, body, msg) => { try { const r = await api(method, `/api/trips/${b.trip.id}${path}`, body); setB(r); if (msg) toast(msg); return r; } catch (e) { if (!e.needsForce && !e.exists) toast(e.message, 1); throw e; } };
  if (err) return html`<main><${Note} k="error">${err}<//><p><button onClick=${load}>Try again</button></p></main>`; if (!st) return html`<p class="boot">Loading…</p>`;
  const Scr = SCREENS.find(s => s[0] === loc.screen) || SCREENS[0], P = { b, act, st, reload: load, trip: b?.trip, cur: b?.trip.currency };
  return html`<datalist id="zones">${ZONES.map(z => html`<option value=${z}/>`)}</datalist><datalist id="curs">${CURS.map(z => html`<option value=${z}/>`)}</datalist>
  <header class="top"><a class="logo" href="#/">Trip Planner</a>${loc.trip && b && html`<span>${b.trip.name}</span><${Badge} k=${b.trip.status}/>`}<span class="sp"/><a class="btn sm" href="/api/backup" download>Back up now</a><button class="sm" onClick=${async () => { await openModal(SettingsDialog, { st }); load(); }}>Settings & restore</button></header>
  ${!loc.trip ? html`<main><${Trips} st=${st} reload=${load}/></main>` : !b ? html`<p class="boot">Loading trip…</p>` : html`<${Strip} b=${b}/><div class="trip"><nav class="side" aria-label="Trip screens"><a href="#/">← My trips</a>${SCREENS.map(([k, n]) => html`<a href=${`#/trip/${loc.trip}/${k}`} aria-current=${k === Scr[0] ? 'page' : null}>${n}</a>`)}</nav><main key=${Scr[0]}><${Scr[2]} ...${P}/></main></div>`}`;
}
render(html`<${App}/>`, document.getElementById('app'));
document.querySelector('.boot')?.remove();
