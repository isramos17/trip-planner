# Trip Planner

A local travel planner for one person. No account, no cloud. It opens in your browser and only this computer can reach it.

## Start
- **Windows:** extract the zip, then double-click `Start Trip Planner.bat`. Nothing else needs to be installed. Keep the black window open while you use the app.
- **Mac or Linux:** install Node.js 22.13 or newer, then run `./start.sh`.

## Where your data is
`C:\Users\<you>\TripPlannerData` (or `~/TripPlannerData`): the SQLite database, attachments and automatic backups. It is separate from the app folder.

**To update the app:** close the black window, extract the new zip, and start it from there. Your data is found and upgraded automatically, and a copy is saved in `TripPlannerData\backups` before any upgrade.

Use one computer at a time, and keep the data folder out of OneDrive or Dropbox while the app runs. Copy backup files there instead.

## Tests
`npm test` (needs Node.js 22.13 or newer).

## Included third-party work
Preact and htm (MIT, Apache-2.0), Leaflet (BSD-2-Clause), TopoJSON and world-atlas / Natural Earth (ISC, public domain), city-timezones (MIT), airport list from mwgg/Airports (MIT), Node.js runtime (MIT, see `runtime/LICENSE`).

## Online sources
City search, climate, exchange rates, city descriptions and map tiles need no key. Flight-number lookup needs an AeroDataBox key from RapidAPI: paste it in Settings. The key is stored in `TripPlannerData\secrets.json`, never in the browser or in a backup. "Work offline" in Settings turns off all online sources.

## NS trains
Choose Train, then Train type "NS". A normal fare is saved once and stays valid on any date, for the same stations, class and discount. It is marked "Check again" when an NS rate change falls between saving it and travelling. The known change date (1 June 2027) is in `shared/ns.js`; later years assume 1 January. PrijsTijd Deals, group and day tickets stay tied to their date.

## Finding flights, trains and buses
In Transport, press "Find options" on a journey. You pick a result, check its price and record it. Nothing is saved without you.
- **Flights** come from Google Flights through SerpApi and need your own SerpApi key (Settings). Prices are for one adult.
- **Trains and buses** come from [Transitous](https://transitous.org/sources/), with timetables from many operators and map data from OpenStreetMap contributors. It is free for non-commercial apps whose code is published under an open-source licence. Enter the address of the published code in Settings to switch it on. It gives no prices.
- **Several segments:** one option can mix transport types, for example a train and then a flight. Each segment has its own search. Segments on separate tickets get their own price, and the total stays incomplete until every ticket has one. The app checks if you have time to change, including check-in, with the times in your settings.
- **NS fares** are calculated from the published NS rates in `seed/ns-fares.json`, valid until 1 June 2027. Replace that file when NS changes its rates.

## Licence, data sources and third-party parts
The app's own code is under the MIT licence, see `LICENSE`. Licence texts of the parts by others are in `THIRD-PARTY-NOTICES.md`. `seed/ns-fares.json`: NS price list 2026, fare units and stations by Rijden de Treinen (CC0), compiled by ICTSander/ritkosten (MIT). `seed/airport-size.json`: route counts from OpenFlights (Open Database License), used only to rank airports.
