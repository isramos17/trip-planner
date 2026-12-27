import { start, openBrowser } from './http.js';
import path from 'node:path';
import os from 'node:os';
const dir = process.env.TRIP_DATA || path.join(os.homedir(), 'TripPlannerData'), open = process.argv.includes('--open'), first = +process.env.PORT || 4321;
const isOurs = async port => { try { return !!(await (await fetch(`http://127.0.0.1:${port}/api/ping`, { signal: AbortSignal.timeout(1500) })).json()).tripPlanner; } catch { return false; } };
for (let port = first; ; port++) {
  // One running copy per computer: a second start only opens the browser again.
  if (await isOurs(port)) { console.log(`\n  Trip Planner is already running at http://localhost:${port}\n`); if (open) openBrowser(`http://localhost:${port}`); setTimeout(() => process.exit(0), 1500); break; }
  try { await start({ dir, port, open }); break; } catch (e) {
    if (e.code === 'EADDRINUSE' && port < first + 10) continue;
    console.error(`\n  Trip Planner could not start: ${e.message}\n`); process.exit(1);
  }
}
