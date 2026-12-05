# Wave 5 audit — bugs found and fixed

Branch: `fix/wave5-audit`. Tests: `node --test tests/core.test.mjs` → **36/36 pass** (19 original + 17 new).
Each new test fails on the original code and passes on the fixed code.

## Calculation bugs

1. **Trips into Bangkok used the wrong hour's traffic.** On a trip like Hua Hin → Bangkok, the
   app priced the Bangkok part at the *departure* time, not the time the car actually reaches
   Bangkok. Example: leaving Hua Hin Fri 14:00 (3 h outside) said "Heavy, 13.2 km/h at 14:00,
   arrive 17:45". You actually reach Bangkok at 17:00 rush hour: Severe, 9.4 km/h, arrive about 18:04.
   The same error affected "Go now or wait?", "Arrive by" and the best-time chart.
   *Fix:* `splitRoute` now reports `outLeadMin`, the minutes driven outside before reaching Bangkok.
   `tripEstimate`, `waitAdvice` and a new `leaveByEstimate` start the Bangkok part at
   departure + `outLeadMin`. The "Arrive by" calculation for mixed trips moved from `app.js` into
   tested core code. The UI now says "when you reach Bangkok", "Reach BKK" and "Best time to reach
   Bangkok". A chart bar click works out the departure time that gets you to Bangkok at that hour.
   Trips that start in Bangkok work exactly as before.

2. **Incidents with no end time were hidden.** Feeds often write "no end" as
   `0000-00-00 00:00:00`. `parseBangkokTimestamp` turned that into a date in 1899, so these
   incidents looked expired and never appeared. Impossible dates such as `2026-02-30` also rolled
   over into a different date without any warning. *Fix:* invalid dates now return `null`, and an
   incident with no end time stays active.

## App / UI bugs

3. **Your chosen alternative route kept jumping back to "Recommended".** Every background refresh
   (the 60 s "Now" tick and the 5-minute incident refresh) reset the selection, and so did any
   time change. *Fix:* the selection is kept while the route set is unchanged. Only a new plan
   resets it.
4. **A failed re-plan left the old trip on screen.** If OSRM failed or found no route (or a place
   was missing), the previous trip's answer, cards and map lines stayed visible next to the error.
   *Fix:* results are cleared on failure. An older request that finishes late is now ignored, so it
   can no longer overwrite newer results or leave the Plan button stuck on "Finding routes…".
5. **A typed place name got no map pin, and a cleared place kept its pin.** Typing a saved name
   (e.g. "bts phaya thai") and pressing Plan found the place but did not add the A/B pin. Editing
   the text cleared the place but left the old pin on the map. *Fix:* both cases now update the pin.
6. **Enter in "Name this place" planned the trip instead of saving.** That box sits inside the trip
   form, so Enter (or "Go" on a phone keyboard) submitted the form. *Fix:* Enter saves the place and
   Escape cancels.
7. **Clicking the best-time chart in "Arrive by" mode set the wrong time.** The bars show departure
   hours, but the click set the *arrival* time. Clicking "Best: 05:00" therefore produced "no data".
   *Fix:* a bar click switches to "Leave at". It is now handled by one listener instead of one per bar.
8. **"Arrive by" + "Now" gave stale results.** The time box updated every 60 s but the results were
   only recalculated in "Leave at" mode. *Fix:* switching to "Arrive by" stops the clock. If you pick
   "Now" in that mode anyway, results refresh with it.

## Mobile / CSS glitches

9. **iPhone zoomed in on the "Name this place" box.** Its font was 14.7 px, and iOS Safari zooms into
   any input under 16 px. *Fix:* set to 16 px (`1rem`).
10. **The selected heatmap cell slid over the Day column.** When you scrolled the heatmap sideways
    on a phone, the selected cell (z-index 3) drew on top of the sticky day labels (z-index 2), and
    the "Day" header cell scrolled away. *Fix:* the Day column and its header are both sticky, at
    z-index 4.
11. **The bottom of the page was cut off on tablets.** The desktop layout used `100vh`, which on
    iPad/mobile browsers includes the area behind the toolbar. *Fix:* `100dvh`, with `100vh` as a
    fallback for older browsers.
12. **Travel times overflowed the "Go now or wait?" pills on small phones.** At about 320–360 px
    wide, three-digit minutes ("125 min") did not fit and ran past the pill edge. *Fix:* the text can
    now wrap.

## Tests added

- Core: date validation, incidents with no end time, `splitRoute` lead minutes, inbound
  `tripEstimate`, inbound `waitAdvice` (worked out by hand from the CSV), and `leaveByEstimate`
  (outbound matches the old logic; inbound is feasible, with the departure moved earlier by the
  outside minutes).
- App: `tests/app-harness.mjs` runs the real `core.js` + `app.js` in Node with a small fake
  DOM/Leaflet and fake network. It drives the UI for fixes 1 and 3–8.
- CSS: checks on `styles.css` for fixes 9–12. They confirm the CSS rules are in place; they do not
  render the page.

Not changed: the city-wide speed model, band thresholds, buffer rule, and all existing outputs for
trips that start inside Bangkok.

## Round 2 — Friend's 4 Fixes

Tests: `node --test tests/core.test.mjs` → **52/52 pass** (36 before + 16 new). I put each fix's
bug back on purpose and checked that its new tests then fail.

1. **Learn from real trips.** The answer card now has a small **"Log actual trip time"** link.
   You type how many minutes the drive really took. The trip is saved in `localStorage`
   (`bkkdp.calibration`) for that route: the same From and To within 1 km, in the same direction.
   It is filed under an hour band (weekday or weekend, crossed with early / morning rush / midday /
   evening rush / late evening). The app compares your real time with the traffic model and slows
   or speeds up later estimates to match. It moves part of the way, not all at once. Example:
   the model says 45 min and your real drive took 90 → one logged trip shows ≈ 68 min, and three
   trips show ≈ 79 min. With more trips the estimate gets closer to your real 2×. Trips logged in
   the same hour band count first. If there are none, the route's other trips are used with less
   weight. A note reads "Adjusted from N real trip(s) (weekday evening rush) — traffic model alone
   says X", with a one-tap **Reset**. The adjustment applies to the main card, the route cards,
   "Go now or wait?" and "Arrive by". Only the Bangkok traffic part is adjusted. The
   outside-Bangkok empty-road time stays as it was. The model's own minutes are saved, never the
   adjusted ones, so the adjustment can't feed on itself. All the maths is in `core.js`
   (`calibrationFactor`, `logCalibrationTrip`, `resetCalibrationCorridor` and others).
   The best-time chart and the heatmap still show the plain city-wide model.
2. **Open in Google Maps.** The answer card has a button that opens
   `https://www.google.com/maps/dir/?api=1&origin=LAT,LON&destination=LAT,LON&travelmode=driving`
   with the From and To coordinates filled in (`googleMapsDirUrl` in core). It opens in a new tab.
3. **Main card vs "Now" no longer disagree.** There were two causes. (a) With "Now" on, the wait
   card used the exact clock time (e.g. 18:58). The main card used the 5-minute time shown in the
   box (19:00). Near an hour change that made "19 min" vs "20 min". (b) The main card always showed
   the Recommended route, while the wait card showed the route you had selected. *Fix:* both cards
   now use the same route, the same departure time, the same calibration and one shared rounding
   function (`BKK.formatDuration`). Each pill now shows the full door-to-door time, the same number
   as the main card. The answer card follows the route you select.
4. **Duplicate accidents.** The feed sometimes lists the same accident twice: the same ID twice, or
   a re-post under a new ID. The new `dedupeIncidents` treats two reports as one when they share an
   ID, or when they have the same title (ignoring case and spacing), are within 50 m of each other
   and started within 60 min of each other. Duplicates are removed *after* the active/nearby filter,
   so an expired copy can never hide the live one. It applies to the answer card, the route cards,
   the map markers and the "N within 300 m" count.

UI: the new buttons wrap on narrow phones (no sideways scrolling), and the minutes box is 16 px so
iOS doesn't zoom. The test harness gained a frozen-clock option (`now`) and pre-filled storage
(`storage`) so the app tests give the same result whatever the time of day.

## Wave 6 — Tested in a real Firefox

The app was driven in headless Firefox 161 (`tests/firefox-e2e.mjs`, through Firefox's built-in
WebDriver BiDi agent). That found problems the Node fake-DOM tests could not see.
Tests: `node --test` → **63/63 pass** (52 before + 11 new; the new ones fail on the old code).
`node tests/firefox-e2e.mjs` → **12/12** Firefox checks pass.

### Reliability

1. **The map was blank when the app was opened from disk.** Opening `index.html` by double-click
   (the README's main instruction) loads it over `file://`. That sends no `Referer`, and
   tile.openstreetmap.org then serves only "Access blocked" tiles. *Fix:* the tile server now
   depends on how the page is opened. Over `file://` the map uses OpenStreetMap France's HOT
   tiles, and over http(s) the standard OSM tiles. If one set keeps failing, the other is used.
   CARTO was tried and rejected: it watermarks every tile "API KEY REQUIRED".
2. **A slow routing server left "Finding routes…" stuck forever.** No request had a timeout.
   *Fix:* timeouts of 15 s for OSRM, 10 s for search and 15 s for incidents. Each failure gets
   a specific message (timeout, busy, offline, server error) and a Retry button. A busy OSRM
   answer (HTTP 429/5xx) is retried once automatically.
3. **Changing From/To while a plan was loading lost the click.** The Plan button stays disabled
   during a request, so a new choice was ignored, and the old answer could arrive for places
   no longer in the boxes. Firefox showed this on reload, where the restored trip is already
   loading. *Fix:* changing a place cancels the request still in flight.
4. **Incidents.** A failed refresh now keeps the last good data and says how old it is. Data
   older than 15 minutes is marked "(old)". The feed refreshes when you return to the tab
   (phones freeze background timers) and when the connection comes back.
5. **Leaflet CDN fallback.** If unpkg fails, the same files load from jsDelivr, with the same
   integrity hashes (checked).

### Relevant data

6. **English incident text.** The feed has `title_en` / `description_en`, but the app only
   showed the Thai `title`. English is now shown when the feed has it, with Thai as the
   second line in the map popup.
7. **Fire incidents** were labelled "Incident". They now have their own type and marker.
8. **Duplicate reports.** The live feed listed one Bang Chalong crash 4 times under different
   Thai titles. Reports within 50 m of each other that started within 60 min of each other
   are now merged if they have the same type. The English report is kept when there is one.
9. **Thai public holidays.** The day chips show dates, and holidays are marked. On a weekday
   holiday the answer card warns that the weekday averages likely overstate traffic and
   shows the estimate with Sunday traffic. The holiday table comes from the Bank of Thailand
   2026/2027 lists and is valid through 2027.
10. **End dates now show the year when it is not this year.** "Until 30 Apr" for the
    Ratchathewi overpass closure meant 2028.
11. **English place names in search.** Search now sends `accept-language=en,th`, so places
    show English names when OSM has them.

### UX / UI

12. **Readable chart.** The best-time chart's labels rendered at about 6 px. They are now about
    10–11 px.
13. **Map legend** for route colours and incident markers. It is collapsed on phones.
14. **Route warnings** show the distance from the route and have a "Show on map" button. The
    repeated "Road closed: Road Closed at …" prefix is dropped.
15. **The last trip is restored** when you reopen the page. On phones the page scrolls to
    the answer after the first plan.
16. **Debugging in VS Code:** `.vscode/launch.json` has configurations for "Debugger for
    Firefox", one for the file and one for localhost via `tests/static-server.mjs`.

Not changed: the speed model, the band thresholds, the buffer rule and the calibration maths.
