// Shared fetch for all external sources: timeout, plain errors, no personal data in requests.
export async function getJson(url, { headers = {}, timeout = 15000, emptyOk = false } = {}) {
  let r; const host = new URL(url).host;
  try { r = await fetch(url, { headers: { accept: 'application/json', 'user-agent': 'TripPlanner/1.0 (personal, local app)', ...headers }, signal: AbortSignal.timeout(timeout) }); }
  catch (e) { const x = new Error(e.name === 'TimeoutError' ? `${host} did not answer in time` : `Could not reach ${host}`); x.code = 'network'; throw x; }
  if (emptyOk && (r.status === 204 || r.status === 404)) return null;
  if (!r.ok) { const x = new Error(r.status === 401 || r.status === 403 ? `${host} rejected the request (check the API key or plan)` : r.status === 429 ? `${host}: request limit reached, try again later` : `${host} answered with error ${r.status}`); x.code = r.status; x.body = (await r.text().catch(() => '')).slice(0, 500); throw x; }
  const t = await r.text(); if (!t) return null; try { return JSON.parse(t); } catch { throw new Error(`${host} sent an unreadable answer`); }
}
