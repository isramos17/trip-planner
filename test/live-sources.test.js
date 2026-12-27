import test from 'node:test'; import assert from 'node:assert/strict';
import { frankfurter } from '../server/adapters/fx.js'; import { districts } from '../server/adapters/cityinfo.js';
test('Each exchange rate keeps its own publication date', async () => {
  const old = globalThis.fetch; globalThis.fetch = async () => new Response(JSON.stringify([{ date: '2026-12-27', base: 'EUR', quote: 'ARS', rate: 1700 }, { date: '2026-12-28', base: 'EUR', quote: 'USD', rate: 1.07 }]));
  try { const r = await frankfurter.latest('EUR', ['ARS', 'USD']); assert.deepEqual(r.dates, { ARS: '2026-12-27', USD: '2026-12-28' }); assert.equal(r.rates.ARS, 1700); } finally { globalThis.fetch = old; }
});
test('District pages of a large city are found once, other links are ignored', () => {
  assert.deepEqual(districts('[[Lisbon/Baixa|Baixa]] [[Lisbon/Baixa]] [[Porto]] [[Lisbon/Belém#See|x]]', 'Lisbon').map(d => d.name), ['Baixa', 'Belém']);
});
