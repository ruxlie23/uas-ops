# UAS Ops app

Live airspace, weather and checklists for drone operations. Runs in any modern browser on phone, tablet and desktop, and installs like an app once hosted.

## What it pulls live
- FAA UAS Facility Maps (LAANC ceilings), Class Airspace, Special Use and Prohibited Areas, National Security UAS Flight Restrictions, Stadiums, National Defense Airspace TFRs, FRIAs (FAA ArcGIS services)
- FAA VFR Sectional chart tiles
- National Weather Service: nearest station observation, gridded hourly forecast (wind, gusts, visibility, ceiling, precip), alerts, sunrise/sunset/civil twilight
- NOAA SWPC Kp index
- Address search: OpenStreetMap Nominatim

## Not yet automatic
- General TFRs (tfr.faa.gov) and NOTAMs: linked for manual check. They need a small server proxy (FAA sites block direct browser requests) and FAA NOTAM API approval.

## Privacy and security
- No accounts, keys or secrets. Flight logs, aircraft and saved sites are stored only on the device (browser storage).
- A Content Security Policy only allows connections to the FAA, NWS, NOAA and OpenStreetMap hosts above.

## Files
index.html, styles.css, app.js (all logic), sw.js (offline app shell), manifest.webmanifest, icon.svg, vendor/ (Leaflet 1.9.4 map library)
