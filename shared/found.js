import { normaliseSegments } from './tickets.js';
// "FlixBus-eu" and "FlixBus-de" are the same company for the person who filters.
export const company = s => { const n = String(s || '').trim(); return /^Nederlandse Spoorwegen$/i.test(n) ? 'NS' : /^flix/i.test(n) ? n.replace(/-[a-z]{2}$/i, '') : n; };
// Segments as they are saved. Trains and buses in one journey are sold separately, so they get their own ticket.
export function foundSegments(x) {
  const S = x.segments.map(({ ns, ...s }, i, L) => ({ ...s, ...(ns || (x.kind === 'ground' && x.ns) ? { trainType: 'ns', fareType: 'Full fare, 2nd class' } : {}), ...(i ? { sameTicket: (s.mode === 'bus') === (L[i - 1].mode === 'bus') } : {}) }));
  return S.map((s, i) => (i || x.price == null ? s : { ...s, quote: { price: x.price, currency: x.currency, source: x.source, at: x.at, dep: s.dep, number: s.number } }));
}
export const foundNote = x => [`Found with ${x.source} on ${(x.at || '').slice(0, 10)}. Check the times, the price and the baggage with the seller.`, ...(x.notes || [])].join('\n');
// Turns a found option into the fields of a saved transport option. Baggage is unknown until the person checks it.
export const toOption = (x, { fromCityId, toCityId, travellerIds, currency }) => { const segments = foundSegments(x), split = segments.some((s, i) => i && !s.sameTicket); return normaliseSegments({ fromCityId: fromCityId || null, toCityId: toCityId || null, travellerIds, currency: x.currency || currency, status: 'idea', separateTickets: split, segments, baggage: { personal: { qty: null }, cabin: { qty: x.bags?.cabin ?? null }, checked: { qty: x.bags?.checked ?? null } }, notes: foundNote(x) }); };
