// NS (Dutch railways) tickets. A normal fare depends on the route, class and discount, not on the travel date,
// so one saved fare is valid for every date until NS changes its rates.
export const NS_DEAL = 'Tied to a day or train (PrijsTijd Deal, group or day ticket)';
export const NS_FARES = ['Full fare, 2nd class', 'Full fare, 1st class', 'Off-peak discount, 2nd class', 'Off-peak discount, 1st class', NS_DEAL];
const modes = o => (o.segments?.length ? o.segments.map(s => s.mode) : [o.mode]);
export const allTrain = o => modes(o).every(m => m === 'train');
export const isNs = o => o.trainType === 'ns' && allTrain(o);
export const nsFixed = o => isNs(o) && o.fareType !== NS_DEAL;
export const nsStations = o => (o.flexible ? [o.fromStation, o.toStation] : [...(o.segments || []).map(s => s.from?.name), o.segments?.at(-1)?.to?.name]).map(x => String(x || '').trim().toLowerCase().replace(/\s+/g, ' ')).join(' > ');
// NS moved its 2027 increase from 1 January to 1 June 2027. Later years assume the usual 1 January.
export function nsRateChange(priceDate, travelDate) {
  if (!priceDate || !travelDate) return null;
  const all = ['2027-06-01']; for (let y = 2028; y <= +travelDate.slice(0, 4); y++) all.push(`${y}-01-01`);
  return all.find(d => d > priceDate && d <= travelDate) || null;
}
