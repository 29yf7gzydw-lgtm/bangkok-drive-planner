import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const BKK = require('../core.js');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CSV_PATH = path.resolve(__dirname, '../data/bangkok-week-speed-data.csv');

test('SPEED matches data/bangkok-week-speed-data.csv cell-for-cell', () => {
  const raw = fs.readFileSync(CSV_PATH, 'utf8').trim();
  const lines = raw.split(/\r?\n/);
  const headers = lines[0].split(',').map((s) => s.trim());
  assert.deepEqual(headers, ['hour', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
  assert.equal(lines.length, 20, 'header + 19 hours (05:00–23:00)');

  for (let r = 1; r < lines.length; r++) {
    const cols = lines[r].split(',').map((s) => s.trim());
    const hour = parseInt(cols[0].split(':')[0], 10);
    assert.equal(hour, 4 + r);
    for (let c = 1; c < cols.length; c++) {
      const day = headers[c];
      const expected = parseFloat(cols[c]);
      assert.equal(
        BKK.SPEED[day][r - 1],
        expected,
        `Mismatch at ${day} ${hour}:00`
      );
      assert.equal(
        BKK.speedAt(day, hour),
        expected,
        `speedAt mismatch at ${day} ${hour}:00`
      );
    }
  }
  assert.equal(BKK.speedAt('Wed', 4), null);
  assert.equal(BKK.speedAt('Wed', 0), null);
  assert.equal(BKK.speedAt('Wed', 24), null);
});

test('band() thresholds match specification', () => {
  assert.equal(BKK.band(25.0).label, 'Light');
  assert.equal(BKK.band(34.1).label, 'Light');
  assert.equal(BKK.band(24.9).label, 'Moderate');
  assert.equal(BKK.band(18.0).label, 'Moderate');
  assert.equal(BKK.band(17.9).label, 'Heavy');
  assert.equal(BKK.band(12.0).label, 'Heavy');
  assert.equal(BKK.band(11.9).label, 'Severe');
  assert.equal(BKK.band(8.9).label, 'Severe');
});

test('Check case: 3.6 km departing Wed 19:00 Bangkok gives 13.1 km/h, ~16.5 min (rounds to 17), total 25 min with buffer', () => {
  // 2026-10-07 is Wednesday; 19:00 Bangkok = 12:00 UTC
  const wed1900 = new Date('2026-10-07T19:00:00+07:00');
  const res = BKK.tripMinutes(3.6, wed1900);
  assert.equal(res.ok, true);
  assert.equal(res.segments.length, 1);
  assert.equal(res.segments[0].hour, 19);
  assert.equal(res.segments[0].speed, 13.1);
  assert.ok(Math.abs(res.minutes - (3.6 / 13.1) * 60) < 1e-9);
  // 3.6 / 13.1 * 60 = 16.4885... (~16.5 min, brief rounds to 17)
  assert.ok(res.minutes > 16.4 && res.minutes < 16.6);
  assert.equal(Math.ceil(res.minutes), 17);
  const totalWithUnrounded = res.minutes + BKK.bufferMinutes(res.minutes);
  assert.ok(Math.abs(totalWithUnrounded - 25) < 1e-9);
});

test('topRoadsFromSteps sums distances per road name and returns top 3', () => {
  const legs = [
    {
      steps: [
        { name: 'ถนนพญาไท', distance: 400 },
        { name: '', distance: 9999 },
        { name: 'ถนนราชวิถี', distance: 1450 },
        { name: 'ถนนพญาไท', distance: 550 },
        { name: 'ถนนสุโขทัย', distance: 440 },
        { name: 'ถนนสุคันธาราม', distance: 200 },
      ],
    },
  ];
  assert.deepEqual(BKK.topRoadsFromSteps(legs, 3), ['ถนนราชวิถี', 'ถนนพญาไท', 'ถนนสุโขทัย']);
});

test('bufferMinutes(17) === 8 (total 25)', () => {
  assert.equal(BKK.bufferMinutes(17), 8);
  assert.equal(17 + BKK.bufferMinutes(17), 25);
});

test('Hour-boundary walk: 10 km departing Fri 17:50 crosses 17 -> 18', () => {
  // 2026-10-09 is Friday; Fri 17:00 = 9.4 km/h, Fri 18:00 = 8.9 km/h
  const fri1750 = new Date('2026-10-09T17:50:00+07:00');
  const res = BKK.tripMinutes(10, fri1750);
  assert.equal(res.ok, true);
  assert.equal(res.segments.length, 2);

  assert.equal(res.segments[0].hour, 17);
  assert.equal(res.segments[0].speed, 9.4);
  const kmIn17 = 9.4 * (10 / 60);
  assert.ok(Math.abs(res.segments[0].km - kmIn17) < 1e-9);

  assert.equal(res.segments[1].hour, 18);
  assert.equal(res.segments[1].speed, 8.9);
  const kmIn18 = 10 - kmIn17;
  assert.ok(Math.abs(res.segments[1].km - kmIn18) < 1e-9);

  const expectedMinutes = 10 + (kmIn18 / 8.9) * 60;
  assert.ok(Math.abs(res.minutes - expectedMinutes) < 1e-9);
});

test('00:00–04:59 window returns ok:false (start in window and crossing midnight)', () => {
  const startInWindow = BKK.tripMinutes(5, new Date('2026-10-07T03:30:00+07:00'));
  assert.equal(startInWindow.ok, false);
  assert.equal(startInWindow.reason, 'No iTIC data for 00:00–04:59');

  const at0459 = BKK.tripMinutes(1, new Date('2026-10-07T04:59:00+07:00'));
  assert.equal(at0459.ok, false);

  // Wed 23:00 speed is 23.5 km/h; 10 km starting 23:45 takes ~25.5 min -> crosses 00:00
  const crossesMidnight = BKK.tripMinutes(10, new Date('2026-10-07T23:45:00+07:00'));
  assert.equal(crossesMidnight.ok, false);
  assert.equal(crossesMidnight.reason, 'No iTIC data for 00:00–04:59');
});

test('leaveBy searches back in 5-min steps for latest feasible departure', () => {
  // 3.6 km arriving Wed 19:30 Bangkok:
  // Leaving 19:05 -> all in 19:00 (13.1 km/h) -> 16.49 min + 8.51 buf = 25 min -> arrives 19:30 <= 19:30
  // Leaving 19:10 -> 19:10 + 25 = 19:35 > 19:30
  const wed1930 = new Date('2026-10-07T19:30:00+07:00');
  const res = BKK.leaveBy(3.6, wed1930);
  assert.equal(res.ok, true);
  assert.equal(res.departDate.getTime(), new Date('2026-10-07T19:05:00+07:00').getTime());
  assert.ok(res.departDate.getTime() + (res.minutes + res.buffer) * 60000 <= wed1930.getTime() + 1);
  assert.ok(Math.abs(res.minutes + res.buffer - 25) < 1e-9);

  // Check next 5-min later step would fail
  const laterTrip = BKK.tripMinutes(3.6, new Date(res.departDate.getTime() + 5 * 60000));
  const laterTotal = laterTrip.minutes + BKK.bufferMinutes(laterTrip.minutes);
  assert.ok(res.departDate.getTime() + (5 + laterTotal) * 60000 > wed1930.getTime());

  // Arriving at 05:05 for a 10 km trip requires leaving before 05:00 -> ok:false
  const tooEarly = BKK.leaveBy(10, new Date('2026-10-07T05:05:00+07:00'));
  assert.equal(tooEarly.ok, false);
});

test('departureCurve computes best/worst hours and null entries past 23:59', () => {
  // 3.6 km on Fri: best at 05:00 (31.9 km/h -> index 0), worst at 18:00 (8.9 km/h -> index 13)
  const shortCurve = BKK.departureCurve(3.6, 'Fri');
  assert.equal(shortCurve.hours.length, 19);
  assert.equal(shortCurve.bestIndex, 0);
  assert.equal(shortCurve.bestHour, 5);
  assert.equal(shortCurve.worstIndex, 13);
  assert.equal(shortCurve.worstHour, 18);
  assert.ok(shortCurve.hours.every((e) => e !== null));

  // 30 km on Wed: Wed 23:00 speed is 23.5 km/h -> 30 km takes > 60 min -> runs past 23:59 -> null!
  const longCurve = BKK.departureCurve(30, 'Wed');
  assert.equal(longCurve.hours[18], null, '23:00 departure for 30 km should run past midnight');
  assert.notEqual(longCurve.hours[0], null, '05:00 departure should succeed');
  assert.equal(longCurve.bestHour, 5);
});

test('incidentsNearRoute filters by active window and equirectangular point-to-segment distance', () => {
  // Straight east-west polyline along lat 13.7563 from lon 100.5000 to 100.5200 (~2.16 km)
  const polyline = [
    [100.5000, 13.7563],
    [100.5200, 13.7563],
  ];
  const depart = new Date('2026-12-03T17:00:00+07:00');

  // 0.001 deg lat ~ 111.2 m (within 200 m of midpoint)
  // 0.003 deg lat ~ 333.6 m (outside 200 m)
  const incidents = [
    {
      eid: '1',
      title: 'Near & active',
      latitude: '13.7573',
      longitude: '100.5100',
      start: '2026-12-03 16:00:00',
      stop: '2026-12-03 18:00:00',
      icon: 'diversion',
    },
    {
      eid: '2',
      title: 'Far & active',
      latitude: '13.7593',
      longitude: '100.5100',
      start: '2026-12-03 16:00:00',
      stop: '2026-12-03 18:00:00',
      icon: 'accident',
    },
    {
      eid: '3',
      title: 'Near & expired',
      latitude: '13.7565',
      longitude: '100.5100',
      start: '2026-12-03 14:00:00',
      stop: '2026-12-03 16:30:00',
      icon: 'flood',
    },
    {
      eid: '4',
      title: 'Past segment end (far)',
      latitude: '13.7563',
      longitude: '100.5250',
      start: '2026-12-03 16:00:00',
      stop: '2026-12-03 18:00:00',
      icon: 'roadclosed',
    },
  ];

  const near = BKK.incidentsNearRoute(incidents, polyline, depart, 200);
  assert.equal(near.length, 1);
  assert.equal(near[0].eid, '1');
  assert.ok(near[0].distanceMeters > 100 && near[0].distanceMeters < 120);
});

test('Asia/Bangkok weekday is used regardless of UTC/host timezone', () => {
  // 2026-10-07T22:00:00Z is Wednesday 22:00 UTC (and Wednesday 18:00 EDT),
  // but Thursday 05:00 in Asia/Bangkok!
  // Thu 05:00 speed is 32.1 km/h (Wed 05:00 is 32.7, Wed 22:00 is 21.8).
  const utcWedLate = new Date('2026-10-07T22:00:00Z');
  const parts = BKK.bangkokParts(utcWedLate);
  assert.equal(parts.dayName, 'Thu');
  assert.equal(parts.hour, 5);

  const res = BKK.tripMinutes(3.21, utcWedLate);
  assert.equal(res.ok, true);
  assert.equal(res.segments[0].day, 'Thu');
  assert.equal(res.segments[0].hour, 5);
  assert.equal(res.segments[0].speed, 32.1);
  assert.ok(Math.abs(res.minutes - 6.0) < 1e-9);

  // 2026-10-07T21:00:00Z is Thursday 04:00 Bangkok -> outside data window
  const bkkThu0400 = new Date('2026-10-07T21:00:00Z');
  assert.equal(BKK.tripMinutes(5, bkkThu0400).ok, false);
});

test('rankRoutes picks fewest incidents first, then lowest iTIC minutes', () => {
  const routes = [
    { id: 'fast-incident', incidents: [{ eid: '1' }], iticMinutes: 12, osrmMinutes: 5 },
    { id: 'clean-slow', incidents: [], iticMinutes: 20, osrmMinutes: 9 },
    { id: 'clean-fast', incidents: [], iticMinutes: 15, osrmMinutes: 7 },
  ];
  const ranked = BKK.rankRoutes(routes);
  assert.deepEqual(
    ranked.map((r) => r.id),
    ['clean-fast', 'clean-slow', 'fast-incident']
  );
  // Original array untouched
  assert.equal(routes[0].id, 'fast-incident');
});

test('PRESETS has 3 Nominatim-sourced entries with coordinates and source notes', () => {
  assert.equal(BKK.PRESETS.length, 3);
  for (const p of BKK.PRESETS) {
    assert.ok(typeof p.name === 'string' && p.name.length > 0);
    assert.ok(Number.isFinite(p.lat) && Number.isFinite(p.lon));
    assert.ok(typeof p.source === 'string' && p.source.length > 0);
  }
});

// ---------- Round 2 tests: Part A ("Go now or wait?") & Part B (upcountry) ----------

test('waitAdvice check case 1: 3.6 km from Fri 17:30 -> best +90 (19:00), saved ~3.69, verdict go', () => {
  // 2026-10-09 is Friday. CSV speeds: Fri 17:00=9.4, 18:00=8.9, 19:00=11.2
  // +0   (17:30): 3.6 / 9.4  * 60 = 22.97872340425532 min (<= 30 min, stays in 17:00)
  // +30  (18:00): 3.6 / 8.9  * 60 = 24.269662921348313 min
  // +60  (18:30): 3.6 / 8.9  * 60 = 24.269662921348313 min (<= 30 min, stays in 18:00)
  // +90  (19:00): 3.6 / 11.2 * 60 = 19.285714285714285 min
  // +120 (19:30): 3.6 / 11.2 * 60 = 19.285714285714285 min (tie -> earliest +90 wins)
  const fri1730 = new Date('2026-10-09T17:30:00+07:00');
  const adv = BKK.waitAdvice(3.6, fri1730);

  assert.equal(adv.options.length, 5);
  assert.ok(adv.options.every((o) => o.ok));

  const expected = [
    (3.6 / 9.4) * 60,
    (3.6 / 8.9) * 60,
    (3.6 / 8.9) * 60,
    (3.6 / 11.2) * 60,
    (3.6 / 11.2) * 60,
  ];
  for (let i = 0; i < 5; i++) {
    assert.ok(
      Math.abs(adv.options[i].minutes - expected[i]) < 1e-9,
      `Option ${i} mismatch: got ${adv.options[i].minutes}, expected ${expected[i]}`
    );
  }

  assert.equal(adv.best, 3, 'Tie between +90 and +120 must pick earliest (+90)');
  assert.equal(adv.options[adv.best].offsetMin, 90);
  assert.equal(BKK.formatBangkokHHMM(adv.options[adv.best].depart, false), '19:00');
  assert.ok(Math.abs(adv.savedMin - (expected[0] - expected[3])) < 1e-9);
  assert.ok(adv.savedMin > 3.68 && adv.savedMin < 3.70);
  assert.equal(adv.verdict, 'go');
  assert.equal(adv.text, 'Go now — waiting saves less than 5 min.');
});

test('waitAdvice check case 2: 10 km from Fri 17:00 -> hand-calculated walk, best +120 (19:00), verdict wait', () => {
  // Hand calculation from CSV (Fri 17:00=9.4, 18:00=8.9, 19:00=11.2 km/h):
  // +0   (17:00): 60 min @ 9.4 covers 9.4 km; remaining 0.6 km @ 8.9 = 0.6/8.9*60 = 4.0449438202 min -> 64.0449438202 min
  // +30  (17:30): 30 min @ 9.4 covers 4.7 km; remaining 5.3 km @ 8.9 = 5.3/8.9*60 = 35.7303370787 min -> 65.7303370787 min
  // +60  (18:00): 60 min @ 8.9 covers 8.9 km; remaining 1.1 km @ 11.2 = 1.1/11.2*60 = 5.8928571429 min -> 65.8928571429 min
  // +90  (18:30): 30 min @ 8.9 covers 4.45 km; remaining 5.55 km @ 11.2 = 5.55/11.2*60 = 29.7321428571 min -> 59.7321428571 min
  // +120 (19:00): 10 km @ 11.2 (max 11.2 km in 60 min) = 10/11.2*60 = 53.5714285714 min
  // Best = index 4 (+120, 19:00); savedMin = 64.0449438202 - 53.5714285714 = 10.4735152488 min >= 5 -> verdict 'wait'
  // Arrive now: 17:00 + 64.04 min = 18:04; arrive +120: 19:00 + 53.57 min = 19:54; rounded saved = 10 min
  const fri1700 = new Date('2026-10-09T17:00:00+07:00');
  const adv = BKK.waitAdvice(10, fri1700);

  const expected = [
    60 + (0.6 / 8.9) * 60,
    30 + (5.3 / 8.9) * 60,
    60 + (1.1 / 11.2) * 60,
    30 + (5.55 / 11.2) * 60,
    (10 / 11.2) * 60,
  ];

  assert.equal(adv.options.length, 5);
  for (let i = 0; i < 5; i++) {
    assert.equal(adv.options[i].ok, true);
    assert.ok(
      Math.abs(adv.options[i].minutes - expected[i]) < 1e-9,
      `Option ${i} mismatch: got ${adv.options[i].minutes}, expected ${expected[i]}`
    );
  }

  assert.equal(adv.best, 4);
  assert.equal(adv.options[4].offsetMin, 120);
  assert.equal(adv.options[0].speedAtDepart, 9.4);
  assert.equal(adv.options[0].band.label, 'Severe');
  assert.equal(adv.options[4].speedAtDepart, 11.2);
  assert.equal(adv.options[4].band.label, 'Severe');

  const expectedSaved = expected[0] - expected[4];
  assert.ok(Math.abs(adv.savedMin - expectedSaved) < 1e-9);
  assert.ok(adv.savedMin >= 5);
  assert.equal(adv.verdict, 'wait');
  assert.equal(adv.text, 'Wait until 19:00 — saves 10 min (arrive 19:54 instead of 18:04).');
});

test('waitAdvice handles 00:00–04:59 nodata and excludes midnight-crossing options from best', () => {
  // Departing at 03:30: option 0 is ok:false -> verdict 'nodata'
  const nodataAdv = BKK.waitAdvice(5, new Date('2026-10-09T03:30:00+07:00'));
  assert.equal(nodataAdv.options[0].ok, false);
  assert.equal(nodataAdv.verdict, 'nodata');
  assert.equal(nodataAdv.text, 'No iTIC data for 00:00–04:59 — check the live map.');
  // +90 (05:00) and +120 (05:30) are inside 05:00-23:00 so they are ok:true
  assert.equal(nodataAdv.options[3].ok, true);
  assert.equal(nodataAdv.options[4].ok, true);

  // Departing at Fri 22:30 for 3.6 km: +0 (22:30), +30 (23:00), +60 (23:30) ok; +90 (00:00) & +120 (00:30) ok:false
  const lateAdv = BKK.waitAdvice(3.6, new Date('2026-10-09T22:30:00+07:00'));
  assert.equal(lateAdv.options[0].ok, true);
  assert.equal(lateAdv.options[1].ok, true);
  assert.equal(lateAdv.options[2].ok, true);
  assert.equal(lateAdv.options[3].ok, false);
  assert.equal(lateAdv.options[4].ok, false);
  assert.ok(lateAdv.best >= 0 && lateAdv.best <= 2, 'best must exclude ok:false options');
});

test('BKK_BOX matches Greater Bangkok bounds (lon 100.30–100.95, lat 13.45–14.10)', () => {
  assert.deepEqual(BKK.BKK_BOX, {
    west: 100.30,
    north: 14.10,
    east: 100.95,
    south: 13.45,
  });
  assert.equal(BKK.isInBkkBox(13.7569, 100.5338), true); // BTS Phaya Thai
  assert.equal(BKK.isInBkkBox(12.5699, 99.9573), false); // Hua Hin
});

test('splitRoute with synthetic 3-step route (inside / inside / outside) and mixed-trip total', () => {
  // Step 1: inside BKK (mid ~13.75, 100.53), 4,000 m, 420 s
  // Step 2: inside BKK (mid ~13.65, 100.45), 6,000 m, 480 s
  // Step 3: outside BKK (mid ~13.00, 100.00), 150,000 m, 7,200 s (120 min)
  const syntheticRoute = {
    distance: 160000,
    duration: 8100,
    legs: [
      {
        steps: [
          {
            distance: 4000,
            duration: 420,
            geometry: {
              type: 'LineString',
              coordinates: [
                [100.53, 13.76],
                [100.53, 13.74],
              ],
            },
          },
          {
            distance: 6000,
            duration: 480,
            geometry: {
              type: 'LineString',
              coordinates: [
                [100.50, 13.70],
                [100.40, 13.60],
              ],
            },
          },
          {
            distance: 150000,
            duration: 7200,
            geometry: {
              type: 'LineString',
              coordinates: [
                [100.20, 13.40],
                [99.80, 12.60],
              ],
            },
          },
        ],
      },
    ],
  };

  const split = BKK.splitRoute(syntheticRoute);
  assert.ok(Math.abs(split.bkkKm - 10) < 1e-9);
  assert.ok(Math.abs(split.outKm - 150) < 1e-9);
  assert.ok(Math.abs(split.outEmptyMin - 120) < 1e-9);

  // Mixed-trip total = iTIC part + OSRM part
  const fri1700 = new Date('2026-10-09T17:00:00+07:00');
  const bkkOnly = BKK.tripMinutes(split.bkkKm, fri1700);
  const mixed = BKK.tripEstimate(split, fri1700);

  assert.equal(mixed.ok, true);
  assert.equal(mixed.kind, 'mixed');
  assert.ok(Math.abs(mixed.bkkMinutes - bkkOnly.minutes) < 1e-9);
  assert.ok(Math.abs(mixed.outMinutes - 120) < 1e-9);
  assert.ok(Math.abs(mixed.totalMinutes - (bkkOnly.minutes + 120)) < 1e-9);

  // All-outside trip returns OSRM empty-road time only
  const outsideOnly = BKK.tripEstimate({ bkkKm: 0, outKm: 80, outEmptyMin: 65 }, fri1700);
  assert.equal(outsideOnly.ok, true);
  assert.equal(outsideOnly.kind, 'outside');
  assert.equal(outsideOnly.totalMinutes, 65);
});

// ---------- Round 3 test: mixed-trip waitAdvice wording ----------

test('waitAdvice mixed trip: states leave Bangkok and arrive about times (exit + outEmptyMin), Bangkok-only unchanged', () => {
  // Synthetic mixed trip: 10 km inside Bangkok + 145 min (2 h 25 min) outside Bangkok, Fri 17:00.
  // From check case 2:
  //   +0   (17:00): BKK = 64.0449 min -> leave Bangkok 18:04; arrive = 18:04 + 145 min = 20:29
  //   +120 (19:00): BKK = 53.5714 min -> leave Bangkok 19:54; arrive = 19:54 + 145 min = 22:19
  //   saved = 10.4735 min -> rounds to 10 min
  const fri1700 = new Date('2026-10-09T17:00:00+07:00');
  const outEmptyMin = 145;

  const mixedAdv = BKK.waitAdvice(10, fri1700, undefined, { outEmptyMin });
  assert.equal(mixedAdv.verdict, 'wait');
  assert.equal(mixedAdv.best, 4);
  assert.equal(BKK.formatBangkokHHMM(mixedAdv.options[0].exitBkk, true), '18:04');
  assert.equal(BKK.formatBangkokHHMM(mixedAdv.options[0].arrive, true), '20:29');
  assert.equal(BKK.formatBangkokHHMM(mixedAdv.options[4].exitBkk, true), '19:54');
  assert.equal(BKK.formatBangkokHHMM(mixedAdv.options[4].arrive, true), '22:19');
  assert.equal(
    mixedAdv.options[0].arrive.getTime() - mixedAdv.options[0].exitBkk.getTime(),
    outEmptyMin * 60000
  );
  assert.equal(
    mixedAdv.options[4].arrive.getTime() - mixedAdv.options[4].exitBkk.getTime(),
    outEmptyMin * 60000
  );
  assert.equal(
    mixedAdv.text,
    'Wait until 19:00 - saves 10 min in Bangkok traffic (leave Bangkok 19:54 instead of 18:04; arrive about 22:19 instead of 20:29).'
  );

  // Shorthand 3rd-arg options object produces identical text
  const mixedShort = BKK.waitAdvice(10, fri1700, { outEmptyMin });
  assert.equal(mixedShort.text, mixedAdv.text);

  // Bangkok-only trip keeps current wording
  const bkkOnly = BKK.waitAdvice(10, fri1700);
  assert.equal(bkkOnly.text, 'Wait until 19:00 — saves 10 min (arrive 19:54 instead of 18:04).');

  // Mixed trip saving < 5 min still gives 'go' verdict and computes arrive = exit + outEmptyMin
  const fri1730 = new Date('2026-10-09T17:30:00+07:00');
  const mixedGo = BKK.waitAdvice(3.6, fri1730, undefined, { outEmptyMin: 120 });
  assert.equal(mixedGo.verdict, 'go');
  assert.equal(mixedGo.text, 'Go now — waiting saves less than 5 min.');
  assert.equal(
    mixedGo.options[0].arrive.getTime() - mixedGo.options[0].exitBkk.getTime(),
    120 * 60000
  );
});
