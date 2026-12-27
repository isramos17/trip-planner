// Clearly fictional sample data: invented airlines, hotels and prices. Real city names are used only for coordinates and time zones.
const AP = { AAA: ['Lisboa Test Airport', 'Europe/Lisbon', 38.77, -9.13], BBB: ['Berlin Test Airport', 'Europe/Berlin', 52.36, 13.5], CCC: ['New York Test Airport', 'America/New_York', 40.64, -73.78], IBZ: ['Ibiza Test Airport', 'Europe/Madrid', 38.87, 1.37], BCN: ['Barcelona Test Airport', 'Europe/Madrid', 41.3, 2.08], ROM: ['Rome Test Airport', 'Europe/Rome', 41.8, 12.24], ATH: ['Athens Test Airport', 'Europe/Athens', 37.94, 23.94] };
export const ap = c => ({ code: c, name: AP[c][0], tz: AP[c][1], lat: AP[c][2], lng: AP[c][3] });
export const seg = (number, a, dep, b, arr, x = {}) => ({ mode: 'flight', operator: 'Fictional Air', number, from: ap(a), to: ap(b), dep, arr, ...x });
export function sample(s) {
  const t = s.createTrip({ name: 'Sample Summer (fictional)', startDate: '2027-06-01', endDate: '2027-06-12', currency: 'EUR', status: 'planning' });
  const add = (k, d) => s.insert(t, k, d), P = (name, lat, lng, tz) => ({ name, lat, lng, tz });
  const ana = add('travellers', { name: 'Ana Sample', ageGroup: 'adult', start: P('Lisbon', 38.72, -9.14, 'Europe/Lisbon'), bags: { cabin: 1, checked: 1 } });
  const ben = add('travellers', { name: 'Ben Sample', ageGroup: 'adult', start: P('Berlin', 52.52, 13.4, 'Europe/Berlin'), bags: { cabin: 1 } });
  const cat = add('travellers', { name: 'Cat Sample', ageGroup: 'adult', start: P('New York', 40.71, -74, 'America/New_York'), earliestDeparture: '2027-05-31T12:00', end: P('Berlin', 52.52, 13.4, 'Europe/Berlin'), bags: { cabin: 1 } });
  const city = (name, lat, lng, tz, ideal, x) => add('cities', { name, lat, lng, tz, must: true, min: 1, ideal, max: 6, lodging: { low: 30, high: 50, currency: 'EUR' }, daily: { food: { low: 20, high: 40 }, currency: 'EUR' }, ...x });
  const bcn = city('Barcelona', 41.39, 2.17, 'Europe/Madrid', 3), ibz = city('Ibiza', 38.91, 1.42, 'Europe/Madrid', 3, { tags: ['party', '#beach', 'sunset'] }), rom = city('Rome', 41.9, 12.5, 'Europe/Rome', 3), ath = city('Athens', 37.98, 23.73, 'Europe/Athens', 2);
  const fly = (d, base, extra = {}) => { const id = add('transport', { baggage: { cabin: { qty: 1 }, checked: { qty: 1 } }, ...d }); if (base != null) s.prices.add(t, 'transport', id, { currency: 'EUR', breakdown: { basis: 'person', base, ...extra } }); return id; };
  const inAna = fly({ toCityId: bcn, travellerIds: [ana], segments: [seg('FX101', 'AAA', '2027-06-01T09:00', 'BCN', '2027-06-01T11:55')] }, 80);
  const inBen = fly({ toCityId: bcn, travellerIds: [ben], segments: [seg('FX202', 'BBB', '2027-06-01T10:00', 'BCN', '2027-06-01T12:40')] }, 110);
  const inCat = fly({ toCityId: bcn, travellerIds: [cat], segments: [seg('FX303', 'CCC', '2027-05-31T19:00', 'BCN', '2027-06-01T08:40')] }, 420);
  const all = [ana, ben, cat], bi = fly({ fromCityId: bcn, toCityId: ibz, travellerIds: all, segments: [seg('FX11', 'BCN', '2027-06-04T10:00', 'IBZ', '2027-06-04T11:05')] }, 40);
  const ir = fly({ fromCityId: ibz, toCityId: rom, travellerIds: all, segments: [seg('FX12', 'IBZ', '2027-06-07T10:00', 'ROM', '2027-06-07T11:50')] }, 60);
  const ra = fly({ fromCityId: rom, toCityId: ath, travellerIds: all, segments: [seg('FX13', 'ROM', '2027-06-10T10:00', 'ATH', '2027-06-10T13:00')] }, 70);
  const outAna = fly({ fromCityId: ath, travellerIds: [ana], segments: [seg('FX901', 'ATH', '2027-06-12T14:00', 'AAA', '2027-06-12T16:10')] }, 150);
  const outBC = fly({ fromCityId: ath, travellerIds: [ben, cat], segments: [seg('FX902', 'ATH', '2027-06-12T15:00', 'BBB', '2027-06-12T17:00')] }, 120);
  const stay = add('stays', { name: 'Imaginary Hostel', cityId: ibz, checkIn: '2027-06-04', checkOut: '2027-06-07', roomType: 'Triple', capacity: 3, link: 'https://www.booking.com/hotel/es/imaginary-example.en-gb.html?checkin=2027-06-04&checkout=2027-06-07&group_adults=3&aid=123&label=track' });
  s.prices.add(t, 'stay', stay, { currency: 'EUR', breakdown: { nightly: 100, cleaning: 30, touristTax: { mode: 'person_night', amount: 2 } } });
  for (const o of [inAna, inBen, inCat, bi, ir, ra, outAna, outBC, stay]) s.select(t, o, true);
  const t2 = s.createTrip({ name: 'Sample Weekend (fictional)', startDate: '2027-09-10', endDate: '2027-09-13', currency: 'EUR' });
  s.insert(t2, 'travellers', { name: 'Ana Sample', start: P('Lisbon', 38.72, -9.14, 'Europe/Lisbon') }); s.insert(t2, 'cities', { name: 'Porto', lat: 41.15, lng: -8.62, tz: 'Europe/Lisbon', ideal: 3 });
  return { t, t2, ana, ben, cat, bcn, ibz, rom, ath, inAna, inBen, inCat, bi, ir, ra, outAna, outBC, stay };
}
