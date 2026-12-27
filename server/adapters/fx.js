import { getJson } from './http.js';
// Daily reference rates, no key. Replace with any object that has latest(base, quotes) -> {dates, rates, source}. Each currency keeps its own date.
export const frankfurter = {
  async latest(base, quotes) {
    const r = await getJson(`https://api.frankfurter.dev/v2/rates?${new URLSearchParams({ base, quotes: quotes.join(',') })}`, { timeout: 5000 }), rates = {}, dates = {};
    for (const x of r || []) if (x.quote !== base && x.rate > 0) { rates[x.quote] = x.rate; dates[x.quote] = x.date; }
    if (!Object.keys(rates).length) throw new Error('No exchange rate was returned'); return { dates, rates, source: 'Frankfurter (central bank rates)' };
  },
};
