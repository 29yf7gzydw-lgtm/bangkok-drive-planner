# Bangkok Drive Planner

A static, zero-build web app that helps Bangkok drivers answer:

> *"I'm driving from A to B on `<day>` at `<time>`. How long will it take, how bad is traffic then, when is the best time to leave, and is there anything on the way I should avoid?"*

## How to open

Double-click `index.html` in your file explorer (works directly over `file://`, no server, no build step, no API keys).

To run the unit tests (requires Node.js 18+):

```bash
node --test
# or explicitly:
node --test tests/core.test.mjs
```

*(Note: on Node.js 24, passing a trailing slash like `node --test tests/` fails because Node treats it as a module specifier; use `node --test` or `node --test tests/core.test.mjs`.)*

## What each number means

- **iTIC travel time (`≈ X min`)**: Calculated by walking the OSRM route distance through hourly Bangkok speed buckets (step function, no interpolation) in `Asia/Bangkok` (UTC+7) time.
  - Basis: **iTIC October 2026 monthly average, city-wide mean across 1,498 segments. Not live, not road-specific.**
- **Congestion band** *(distinct colours in both light and dark mode, WCAG ≥ 4.5:1 text contrast)*:
  - **Light** (green `#16a34a`): `≥ 25 km/h`
  - **Moderate** (yellow `#ca8a04`): `18–<25 km/h`
  - **Heavy** (orange `#ea580c`): `12–<18 km/h`
  - **Severe** (red `#b91c1c`): `< 12 km/h`
- **Turn-by-turn navigation**: Directly under the answer card's time and congestion chip are a primary **Navigate in Google Maps** button (pre-filled origin & destination) and a secondary **Waze** button (destination navigation).
- **Phone map layout**: Below `900px` wide, the map sits directly under the answer card (`280px` tall, with a **⤢ Bigger map** toggle to `70vh`) and fits route bounds after planning. Desktop (`≥ 900px`) keeps the sidebar + right-hand map layout.
- **Door-to-door buffer**: `ceil(predicted × 1.3 / 5) × 5` minutes (e.g. a 17-minute predicted trip advises allowing 25 minutes). Used in both **Leave at** advice and **Arrive by** back-calculation (5-minute steps).
- **Go now or wait?** *(Leave at mode)*: Compares leaving at `Now`, `+30`, `+60`, `+90`, and `+120` minutes using the same hourly step-function walk. Recommends waiting only if the earliest best option saves at least 5 minutes; otherwise advises `"Go now — waiting saves less than 5 min."` When the time is set to **Now**, it refreshes automatically every 60 seconds. Tapping any pill re-plans from cached OSRM routes without making a new OSRM call, and a compact table beneath the pills shows exact depart, minutes, and arrival times.
- **Upcountry & mixed trips**: iTIC speeds cover Greater Bangkok only (`lon 100.30–100.95, lat 13.45–14.10`, `BKK_BOX`). Each route step is classified by its geometry midpoint:
  - **All inside Bangkok**: Uses iTIC average speeds as above.
  - **Mixed (e.g., Bangkok → Hua Hin)**: Uses iTIC average speeds for the Bangkok leg plus OSRM empty-road time for the outside-Bangkok leg, showing both parts separately. **Go now or wait?**, **Best time to leave**, and the **Week at a glance** heatmap apply to the Bangkok part only.
  - **All outside Bangkok**: Shows OSRM empty-road time only with no congestion band and hides the Bangkok-only cards (wait advisor, departure curve, and heatmap).
- **Empty-road time (OSRM)**: Free-flow driving time estimated by OpenStreetMap Routing Machine (OSRM), without congestion. Because iTIC speeds are city-wide means, alternative routes inside Bangkok differ only by distance and active incidents.
- **Avoid warnings**: Active nationwide incidents from the live Longdo / iTIC event feed (`start ≤ departure ≤ stop`) within 300 m of the full route polyline. Before a route is planned, the map shows active Greater Bangkok incidents only.
- **Best time to leave**: Predicted trip duration for every departure hour `05:00–23:00` on the chosen weekday, with the full numeric table directly below the chart.
- **Week at a glance**: Full 7-day × 19-hour iTIC speed table (`km/h`), with Saturday's `11:00–16:00` midday crunch highlighted. Click any cell to re-plan immediately without a new OSRM request.

## Data limits & caveats

- **Not live speeds, not road-specific**: Speeds come from the October 2026 iTIC monthly average across 1,498 Bangkok segments. Live speed feeds (`traffic.longdo.com/api/feed/*`) require membership and are not used. Use the **Live traffic map ↗** button to check real-time road conditions on Longdo Traffic.
- **Data window is 05:00–23:00 only**: Hours `00:00–04:59` have no iTIC data. Trips starting in or crossing into `00:00–04:59` display `"No iTIC data for 00:00–04:59"` and show only the OSRM empty-road time—never extrapolated.
- **Place & rail-station search**:
  - **Search-as-you-type (Photon)**: Starts at 2+ characters (debounced `350 ms`, max 1 request per `350 ms` per field, aborts superseded requests with `AbortController`), showing up to 6 suggestions with type icons (🚆 Station, 🛍 Mall, 🏥 Hospital, 🍜 Food, 📍 Place) and street/district details.
  - **Station prefixes**: Queries starting with `BTS`, `MRT`, `ARL`, `SRT`, `Airport Link`, `รถไฟฟ้า`, `สถานี`, `สถานีรถไฟฟ้า`, or `สถานีรถไฟ` (with or without a space) strip the prefix and filter Photon to `osm_tag=railway:station` (retrying once without the filter if 0 results return).
  - **Coordinates**: Typing `lat, lon` inside Thailand (`lat 5–21`, `lon 97–106`) offers an instant pick without a network request.
  - **Nominatim fallback**: Pressing `Enter` or 🔍 picks the active/first suggestion if shown; otherwise falls back to Nominatim (using the stripped station query, ≤ 1 req/s, Bangkok-first with Thailand-wide fallback and `"Not here? Search all of Thailand"`).
  - **Quick picks & keyboard**: Focusing an empty field opens **Saved places** and **Recent** (last 5 used places, stored in `localStorage` under `bkkdp.recent`, de-duplicated within 50 m). Arrow keys (`↑`/`↓`), `Enter`, and `Esc` navigate the ARIA listbox.
- **Saved places & calibration**: Stored locally in browser `localStorage` under keys `bkkdp.places`, `bkkdp.recent`, and `bkkdp.calibration`. Only the three verified presets from the brief are built in.

## Preset coordinates & sources

| Preset | Latitude | Longitude | Source |
|---|---:|---:|---|
| BTS Phaya Thai | `13.7569644` | `100.5338214` | Nominatim `q="Phaya Thai station"` → OSM `node/5388610344` (BTS N2) |
| ร้านมล (Ran Mon) (street-level) | `13.7757059` | `100.5242598` | Nominatim `q="40 Sukhantharam Rd Dusit Bangkok"` → OSM `way/626322077` (shop not in OSM) |
| Big Su Beef Noodle | `13.7803173` | `100.5206759` | Nominatim `q="Big Su"` → OSM `node/13279414101` (1236 Nakhon Chaisi Rd, Dusit) |

## Sources

- **iTIC Foundation**: [iticfoundation.org](https://iticfoundation.org) (October 2026 Panel A weekly speed averages, `data/bangkok-week-speed-data.csv`)
- **Longdo / iTIC Live Incidents**: [event.longdo.com/feed/json](https://event.longdo.com/feed/json)
- **Live Traffic Map**: [traffic.longdo.com](https://traffic.longdo.com)
- **Routing**: [OSRM](https://project-osrm.org) (`router.project-osrm.org`)
- **Map Tiles & Search**: [OpenStreetMap](https://www.openstreetmap.org/copyright), [Photon (komoot)](https://photon.komoot.io), and [Nominatim](https://nominatim.openstreetmap.org), rendered with [Leaflet 1.9.4](https://leafletjs.com)
