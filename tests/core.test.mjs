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

// ---------- Wave 5 audit: regression tests for every fix (see FIX_SUMMARY.md) ----------

import { bootApp, makeEvent, settle, osrmResponse, osrmRoute, FakeElement, photonFeature, photonResponse } from './app-harness.mjs';

// Comments stripped up front so selector lists parse cleanly
const STYLES = fs
  .readFileSync(path.resolve(__dirname, '../styles.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');

function cssRule(selector) {
  // Return the declaration block of the first rule whose selector list contains `selector`
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(STYLES))) {
    const sels = m[1].split(',').map((s) => s.trim());
    if (sels.includes(selector)) return m[2];
  }
  return null;
}

// Fix 1 — impossible / zero-date timestamps
test('parseBangkokTimestamp rejects impossible dates instead of rolling them over', () => {
  assert.equal(BKK.parseBangkokTimestamp('0000-00-00 00:00:00'), null);
  assert.equal(BKK.parseBangkokTimestamp('2026-02-30 10:00:00'), null);
  assert.equal(BKK.parseBangkokTimestamp('2026-13-01 10:00:00'), null);
  assert.equal(BKK.parseBangkokTimestamp('2026-12-03 24:00:00'), null);
  assert.equal(BKK.parseBangkokTimestamp('2026-12-03 10:60:00'), null);
  // Valid values still parse (leap day included)
  assert.equal(
    BKK.parseBangkokTimestamp('2026-12-03 16:00:00').getTime(),
    new Date('2026-12-03T16:00:00+07:00').getTime()
  );
  assert.equal(
    BKK.parseBangkokTimestamp('2028-02-29').getTime(),
    new Date('2028-02-29T00:00:00+07:00').getTime()
  );
});

test('incident with zero-date stop ("no end time") counts as active and is found near the route', () => {
  const t = new Date('2026-12-03T17:00:00+07:00');
  const openEnded = {
    eid: 'z',
    title: 'Open-ended roadworks',
    latitude: '13.7573',
    longitude: '100.5100',
    start: '2026-12-01 08:00:00',
    stop: '0000-00-00 00:00:00',
  };
  assert.equal(BKK.isIncidentActive(openEnded, t), true);
  assert.equal(BKK.isIncidentActive(Object.assign({}, openEnded, { start: '0000-00-00 00:00:00' }), t), false);
  const near = BKK.incidentsNearRoute([openEnded], [[100.5, 13.7563], [100.52, 13.7563]], t, 200);
  assert.equal(near.length, 1);
});

// Fix 2 — inbound mixed trips (outside part first, e.g. Hua Hin -> Bangkok)
const INBOUND_ROUTE = {
  distance: 160000,
  duration: 11700,
  legs: [
    {
      steps: [
        { distance: 150000, duration: 10800, geometry: { coordinates: [[99.95, 12.57], [100.2, 13.3]] } },
        { distance: 10000, duration: 900, geometry: { coordinates: [[100.45, 13.65], [100.53, 13.75]] } },
      ],
    },
  ],
};

test('splitRoute reports outLeadMin = outside minutes driven before reaching Bangkok', () => {
  const inbound = BKK.splitRoute(INBOUND_ROUTE);
  assert.ok(Math.abs(inbound.bkkKm - 10) < 1e-9);
  assert.ok(Math.abs(inbound.outEmptyMin - 180) < 1e-9);
  assert.ok(Math.abs(inbound.outLeadMin - 180) < 1e-9);

  const outbound = BKK.splitRoute({ legs: [{ steps: INBOUND_ROUTE.legs[0].steps.slice().reverse() }] });
  assert.equal(outbound.outLeadMin, 0);
  assert.equal(BKK.splitRoute({ legs: [{ steps: [INBOUND_ROUTE.legs[0].steps[0]] }] }).outLeadMin, 0);
});

test('tripEstimate times the Bangkok part from when an inbound trip reaches Bangkok', () => {
  // Leave Hua Hin Fri 14:00, 180 min outside -> reach Bangkok Fri 17:00 (9.4 then 8.9 km/h).
  const fri1400 = new Date('2026-10-09T14:00:00+07:00');
  const est = BKK.tripEstimate(BKK.splitRoute(INBOUND_ROUTE), fri1400);
  const expectedBkk = 60 + (0.6 / 8.9) * 60; // same walk as check case 2 (10 km from Fri 17:00)
  assert.equal(est.ok, true);
  assert.equal(est.kind, 'mixed');
  assert.equal(est.bkkStartDate.getTime(), new Date('2026-10-09T17:00:00+07:00').getTime());
  assert.equal(est.segments[0].hour, 17);
  assert.ok(Math.abs(est.bkkMinutes - expectedBkk) < 1e-9);
  assert.ok(Math.abs(est.totalMinutes - (expectedBkk + 180)) < 1e-9);
  // The old (buggy) answer used Fri 14:00 speed 13.2 km/h for the Bangkok part
  assert.ok(Math.abs(est.bkkMinutes - (10 / 13.2) * 60) > 10);

  // Inbound trip leaving at 02:00 reaches Bangkok at 05:00 -> has iTIC data
  const night = BKK.tripEstimate(BKK.splitRoute(INBOUND_ROUTE), new Date('2026-10-09T02:00:00+07:00'));
  assert.equal(night.ok, true);
  assert.equal(night.segments[0].hour, 5);
});

test('waitAdvice for inbound trips evaluates Bangkok traffic at Bangkok entry and says "reach Bangkok"', () => {
  const fri1400 = new Date('2026-10-09T14:00:00+07:00');
  const adv = BKK.waitAdvice(10, fri1400, undefined, { outEmptyMin: 180, outLeadMin: 180 });
  const expected = [
    60 + (0.6 / 8.9) * 60,
    30 + (5.3 / 8.9) * 60,
    60 + (1.1 / 11.2) * 60,
    30 + (5.55 / 11.2) * 60,
    (10 / 11.2) * 60,
  ];
  for (let i = 0; i < 5; i++) {
    assert.ok(Math.abs(adv.options[i].minutes - expected[i]) < 1e-9, 'option ' + i);
  }
  assert.equal(adv.options[0].speedAtDepart, 9.4);
  assert.equal(adv.best, 4);
  assert.equal(adv.verdict, 'wait');
  assert.equal(BKK.formatBangkokHHMM(adv.options[0].enterBkk, true), '17:00');
  assert.equal(
    adv.text,
    'Wait until 16:00 - saves 10 min in Bangkok traffic (reach Bangkok 19:00 instead of 17:00; arrive about 19:54 instead of 18:04).'
  );
  // Lead larger than total outside time is clamped
  const clamped = BKK.waitAdvice(10, fri1400, undefined, { outEmptyMin: 180, outLeadMin: 999 });
  assert.equal(clamped.text, adv.text);
});

test('leaveByEstimate: outbound matches the previous app logic, inbound leaves earlier by the outside lead', () => {
  const fri2000 = new Date('2026-10-09T20:00:00+07:00');

  // Outbound: Bangkok 3.6 km first, then 120 min outside
  const outSplit = { bkkKm: 3.6, outKm: 100, outEmptyMin: 120, outLeadMin: 0 };
  const outLb = BKK.leaveBy(3.6, new Date(fri2000.getTime() - 120 * 60000));
  const outEst = BKK.leaveByEstimate(outSplit, fri2000);
  assert.equal(outEst.ok, true);
  assert.equal(outEst.departDate.getTime(), outLb.departDate.getTime());
  assert.ok(Math.abs(outEst.totalMinutes - (outLb.minutes + 120)) < 1e-9);

  // Inbound: 120 min outside first, then Bangkok 3.6 km must end by 20:00
  const inSplit = { bkkKm: 3.6, outKm: 100, outEmptyMin: 120, outLeadMin: 120 };
  const inLb = BKK.leaveBy(3.6, fri2000);
  const inEst = BKK.leaveByEstimate(inSplit, fri2000);
  assert.equal(inEst.ok, true);
  assert.equal(inEst.bkkStartDate.getTime(), inLb.departDate.getTime());
  assert.equal(inEst.departDate.getTime(), inLb.departDate.getTime() - 120 * 60000);
  assert.equal(inEst.segments[0].hour, BKK.bangkokParts(inLb.departDate).hour);
  // Feasible: depart + outside + Bangkok part + buffer <= arrival
  assert.ok(inEst.departDate.getTime() + (120 + inEst.bkkMinutes + inEst.buffer) * 60000 <= fri2000.getTime() + 1);

  // All-outside and invalid input
  const outside = BKK.leaveByEstimate({ bkkKm: 0, outKm: 80, outEmptyMin: 65 }, fri2000);
  assert.equal(outside.kind, 'outside');
  assert.equal(outside.departDate.getTime(), fri2000.getTime() - 65 * 60000);
  assert.equal(BKK.leaveByEstimate(inSplit, 'not a date').ok, false);
});

test('app: inbound mixed trip answer and wait table describe reaching Bangkok', async () => {
  const app = bootApp({
    fetch: async (url) => (url.includes('router.project-osrm.org')
      ? osrmResponse([osrmRoute(160000, 11700, null, INBOUND_ROUTE.legs[0].steps)])
      : { ok: true, status: 200, json: async () => [] }),
  });
  app.setDay('Fri');
  app.setTime('14:00');
  app.pickSaved('from', 0);
  app.pickSaved('to', 2);
  app.submit();
  await settle();

  assert.equal(app.$('answer-section').classList.contains('hidden'), false);
  assert.match(app.$('answer-osrm').textContent, /9\.4 km\/h when you reach Bangkok ≈ Fri 17:00/);
  assert.match(app.$('wait-table').innerHTML, /Reach BKK/);
  assert.match(app.$('curve-title').textContent, /^Best time to reach Bangkok/);
});

// App fixes (driven through a fake DOM — see tests/app-harness.mjs)
function twoRouteFetch() {
  let failOsrm = false;
  return {
    failNext() { failOsrm = true; },
    fetch: async (url) => {
      if (url.includes('router.project-osrm.org')) {
        if (failOsrm) throw new Error('network down');
        return osrmResponse([osrmRoute(5000, 600, 'Road A'), osrmRoute(6000, 700, 'Road B')]);
      }
      return { ok: true, status: 200, json: async () => [] };
    },
  };
}

async function plannedApp() {
  const net = twoRouteFetch();
  const app = bootApp({ fetch: net.fetch });
  app.setDay('Wed');
  app.setTime('10:00');
  app.pickSaved('from', 0);
  app.pickSaved('to', 2);
  app.submit();
  await settle();
  return { app, net };
}

// Fix 3
test('app: selected alternative route survives recomputes (time change / 60 s Now tick)', async () => {
  const { app } = await plannedApp();
  const cards = () => app.$('route-cards').children;
  assert.equal(cards().length, 2);
  cards()[1].click();
  assert.ok(cards()[1].classList.contains('selected'));

  app.setTime('11:00'); // recompute from cache
  assert.ok(cards()[1].classList.contains('selected'), 'Alternative 2 must stay selected');
  assert.equal(cards()[0].classList.contains('selected'), false);

  app.submit(); // explicit re-plan resets to Recommended
  await settle();
  assert.ok(cards()[0].classList.contains('selected'));
});

// Fix 4
test('app: a failed re-plan hides the previous trip results and route lines', async () => {
  const { app, net } = await plannedApp();
  assert.equal(app.$('answer-section').classList.contains('hidden'), false);
  assert.equal(app.polylines().length, 2);

  net.failNext();
  app.pickSaved('to', 1); // new destination -> re-plan -> OSRM fails
  await settle();

  assert.equal(app.$('form-error').classList.contains('hidden'), false);
  assert.equal(app.$('answer-section').classList.contains('hidden'), true);
  assert.equal(app.$('routes-section').classList.contains('hidden'), true);
  assert.equal(app.$('curve-section').classList.contains('hidden'), true);
  assert.equal(app.$('wait-section').classList.contains('hidden'), true);
  assert.equal(app.polylines().length, 0);
  assert.equal(app.$('plan-btn').disabled, false);
});

// Fix 5
test('app: typed preset name gets a map pin; editing the text removes the stale pin', async () => {
  const net = twoRouteFetch();
  const app = bootApp({ fetch: net.fetch });
  app.setTime('10:00');
  app.$('from-input').value = 'bts phaya thai';
  app.pickSaved('to', 2);
  app.submit();
  await settle();

  assert.equal(app.$('from-input').value, 'BTS Phaya Thai');
  const pinA = () => app.endpointMarkers().find((m) => String(m.tooltip).startsWith('A: '));
  assert.ok(pinA(), 'From marker should be on the map');
  assert.equal(pinA().tooltip, 'A: BTS Phaya Thai');

  app.$('from-input').value = 'BTS Phaya';
  app.$('from-input').dispatchEvent(makeEvent('input'));
  assert.equal(pinA(), undefined, 'cleared place must not leave its pin behind');
});

// Fix 6
test('app: Enter in "Name this place" saves the place instead of submitting the trip form', () => {
  const app = bootApp({ geolocation: { coords: { latitude: 13.75, longitude: 100.5 } } });
  app.$('geo-btn').click();
  assert.equal(app.$('from-save-bar').classList.contains('hidden'), false);
  app.ctx.document.querySelectorAll('.save-trigger').find((b) => b.dataset.field === 'from').click();
  app.$('from-save-name').value = 'Home';

  const enter = makeEvent('keydown', { key: 'Enter' });
  app.$('from-save-name').dispatchEvent(enter);
  assert.equal(enter.defaultPrevented, true, 'must not fall through to form submit');
  assert.deepEqual(JSON.parse(app.store.get('bkkdp.places')).map((p) => p.name), ['Home']);
  assert.equal(app.$('from-input').value, 'Home');

  // Escape closes the inline editor without saving
  app.ctx.document.querySelectorAll('.save-trigger').find((b) => b.dataset.field === 'from').click();
  app.$('from-save-inline').classList.remove('hidden');
  app.$('from-save-name').dispatchEvent(makeEvent('keydown', { key: 'Escape' }));
  assert.equal(app.$('from-save-inline').classList.contains('hidden'), true);
});

// Fix 7
test('app: clicking a best-time bar in Arrive-by mode plans that hour as a DEPARTURE', () => {
  const app = bootApp();
  app.ctx.document.querySelectorAll('.seg-btn').find((b) => b.dataset.mode === 'arrive').click();
  app.setDay('Tue');

  const bar = new FakeElement('rect');
  bar.className = 'curve-bar';
  bar.setAttribute('data-hour', '7');
  app.$('curve-chart').dispatchEvent(makeEvent('click', { target: bar }));

  const seg = (mode) => app.ctx.document.querySelectorAll('.seg-btn').find((b) => b.dataset.mode === mode);
  assert.ok(seg('leave').classList.contains('active'), 'mode switched to Leave at');
  assert.equal(seg('arrive').classList.contains('active'), false);
  assert.equal(app.$('time-input').value, '07:00');
});

// Fix 8
test('app: Arrive-by freezes the "Now" clock; an active Now clock always refreshes results', async () => {
  const { app } = await plannedApp();
  app.$('now-btn').click();
  assert.ok(app.$('now-btn').classList.contains('active'));

  const seg = (mode) => app.ctx.document.querySelectorAll('.seg-btn').find((b) => b.dataset.mode === mode);
  seg('arrive').click();
  assert.equal(app.$('now-btn').classList.contains('active'), false, 'switching to Arrive by stops the ticking clock');

  // If the user explicitly picks Now in Arrive-by mode, the 60 s tick must recompute results
  app.$('now-btn').click();
  app.$('answer-time').textContent = 'stale';
  app.intervals.find((i) => i.ms === 60000).fn();
  assert.notEqual(app.$('answer-time').textContent, 'stale');
});

// Fixes 9–12 (CSS)
test('CSS: save-name input is >= 16px so iOS Safari does not zoom on focus', () => {
  assert.match(cssRule('.compact-input'), /font-size:\s*1rem/);
});

test('CSS: heatmap sticky Day column stays above the selected cell when scrolled', () => {
  const sticky = cssRule('.heatmap-table tbody th');
  assert.ok(sticky, 'sticky rule exists');
  assert.equal(cssRule('.heatmap-table thead th:first-child'), sticky, 'header Day cell is sticky too');
  assert.match(sticky, /position:\s*sticky/);
  const stickyZ = Number(sticky.match(/z-index:\s*(\d+)/)[1]);
  const selectedZ = Number(cssRule('.hm-cell-btn.is-selected').match(/z-index:\s*(\d+)/)[1]);
  assert.ok(stickyZ > selectedZ, `sticky z-index ${stickyZ} must exceed selected cell ${selectedZ}`);
});

test('CSS: desktop/tablet layout uses dynamic viewport height', () => {
  for (const sel of ['.app-shell', '.sidebar', '.map-pane']) {
    const rules = [];
    const re = /([^{}]+)\{([^{}]*)\}/g;
    let m;
    while ((m = re.exec(STYLES))) if (m[1].trim() === sel) rules.push(m[2]);
    assert.ok(rules.some((r) => /height:\s*100dvh/.test(r)), sel + ' should set height: 100dvh');
  }
});

test('CSS: wait-pill minutes may wrap on narrow phones instead of overflowing', () => {
  const rule = cssRule('.wait-pill-min');
  assert.doesNotMatch(rule, /white-space:\s*nowrap/);
  assert.match(rule, /overflow-wrap:\s*anywhere/);
});

// ---------- Round 2 — Friend's 4 fixes ----------

// Upgrade 1 — personal route calibration (pure core)
const PT = { a: { lat: 13.7569644, lon: 100.5338214 }, b: { lat: 13.7803173, lon: 100.5206759 } };
const trip = (band, modelMin, actualMin, outMin) => ({ band, modelMin, actualMin, outMin: outMin || 0, at: 1 });

test('calibrationBand groups departures by weekday/weekend and time of day (Bangkok time)', () => {
  assert.equal(BKK.calibrationBand(new Date('2026-10-09T17:30:00+07:00')), 'wd-pm'); // Fri
  assert.equal(BKK.calibrationBand(new Date('2026-10-07T08:00:00+07:00')), 'wd-am'); // Wed
  assert.equal(BKK.calibrationBand(new Date('2026-10-10T11:00:00+07:00')), 'we-mid'); // Sat
  assert.equal(BKK.calibrationBand(new Date('2026-10-11T21:00:00+07:00')), 'we-eve'); // Sun
  assert.equal(BKK.calibrationBand(new Date('2026-10-07T03:00:00+07:00')), 'wd-night');
  // Uses Bangkok time, not UTC: 2026-10-09T10:30Z is Fri 17:30 in Bangkok
  assert.equal(BKK.calibrationBand(new Date('2026-10-09T10:30:00Z')), 'wd-pm');
  assert.equal(BKK.calibrationBandLabel('wd-pm'), 'weekday evening rush');
  assert.equal(BKK.calibrationBandLabel('we-mid'), 'weekend midday');
});

test('parseActualMinutes accepts whole minutes 1..600 and rejects junk', () => {
  assert.equal(BKK.parseActualMinutes('90'), 90);
  assert.equal(BKK.parseActualMinutes(' 45 '), 45);
  assert.equal(BKK.parseActualMinutes('12.6'), 13);
  assert.equal(BKK.parseActualMinutes(600), 600);
  for (const bad of ['', '0', '601', '-5', 'abc', '1e3', null, undefined, '45 min']) {
    assert.equal(BKK.parseActualMinutes(bad), null, JSON.stringify(bad));
  }
});

test('calibrationFactor: the 45-min-model / 90-min-real example moves the estimate smoothly toward 2x', () => {
  assert.equal(BKK.calibrationFactor([], 'wd-pm'), null);
  assert.equal(BKK.calibrationFactor(undefined, 'wd-pm'), null);

  // One real trip at 2x: mean ratio 2 shrunk toward 1 with prior weight 1 -> (2 + 1) / 2 = 1.5
  const one = BKK.calibrationFactor([trip('wd-pm', 45, 90)], 'wd-pm');
  assert.deepEqual(one, { factor: 1.5, count: 1, scope: 'band', band: 'wd-pm' });
  // Three trips at 2x -> (6 + 1) / 4 = 1.75 ; ten -> (20 + 1) / 11 -> approaches 2
  const three = Array.from({ length: 3 }, () => trip('wd-pm', 45, 90));
  assert.equal(BKK.calibrationFactor(three, 'wd-pm').factor, 1.75);
  const ten = Array.from({ length: 10 }, () => trip('wd-pm', 45, 90));
  assert.ok(Math.abs(BKK.calibrationFactor(ten, 'wd-pm').factor - 21 / 11) < 1e-12);

  // No trip in this band -> route-wide fallback with a stronger pull to 1: (2 + 2) / 3
  const other = BKK.calibrationFactor([trip('wd-pm', 45, 90)], 'we-mid');
  assert.equal(other.scope, 'route');
  assert.ok(Math.abs(other.factor - 4 / 3) < 1e-12);

  // Same-band trips win over other bands
  const mixedBands = BKK.calibrationFactor([trip('wd-am', 45, 45), trip('wd-pm', 45, 90)], 'wd-pm');
  assert.equal(mixedBands.count, 1);
  assert.equal(mixedBands.factor, 1.5);

  // Outside-Bangkok empty-road minutes are subtracted: (180 - 120) / 30 = 2
  assert.equal(BKK.calibrationFactor([trip('wd-pm', 30, 180, 120)], 'wd-pm').factor, 1.5);
  // Absurd ratios are clamped to [0.5, 4]
  assert.equal(BKK.calibrationFactor([trip('wd-pm', 10, 500)], 'wd-pm').factor, (4 + 1) / 2);
  assert.equal(BKK.calibrationFactor([trip('wd-pm', 100, 1)], 'wd-pm').factor, (0.5 + 1) / 2);
  // Only the 10 most recent trips count
  const old = Array.from({ length: 5 }, () => trip('wd-pm', 45, 180));
  assert.equal(BKK.calibrationFactor(old.concat(ten), 'wd-pm').factor, BKK.calibrationFactor(ten, 'wd-pm').factor);
});

test('calibration store: corridor matching (1 km, one direction), immutability, cap, reset, junk input', () => {
  const empty = BKK.parseCalibrationStore(null);
  assert.deepEqual(empty, { v: 1, corridors: [] });
  assert.deepEqual(BKK.parseCalibrationStore('{not json'), empty);
  assert.deepEqual(BKK.parseCalibrationStore({ corridors: [{ from: {}, to: PT.b, trips: [trip('wd-pm', 1, 2)] }] }), empty);

  const r1 = BKK.logCalibrationTrip(empty, PT.a, PT.b, trip('wd-pm', 45, 90));
  assert.equal(r1.ok, true);
  assert.equal(empty.corridors.length, 0, 'input store untouched');

  // ~330 m away from both endpoints -> same corridor
  const nearA = { lat: PT.a.lat + 0.003, lon: PT.a.lon };
  const nearB = { lat: PT.b.lat, lon: PT.b.lon + 0.003 };
  const r2 = BKK.logCalibrationTrip(r1.store, nearA, nearB, trip('wd-pm', 45, 80));
  assert.equal(r2.store.corridors.length, 1);
  assert.equal(BKK.calibrationTripsFor(r2.store, PT.a, PT.b).length, 2);
  assert.equal(r1.store.corridors[0].trips.length, 1, 'earlier store untouched');

  // Reverse direction and a far-away destination are different corridors
  assert.equal(BKK.calibrationTripsFor(r2.store, PT.b, PT.a).length, 0);
  const farB = { lat: PT.b.lat + 0.02, lon: PT.b.lon }; // ~2.2 km
  assert.equal(BKK.calibrationTripsFor(r2.store, PT.a, farB).length, 0);

  // JSON round trip (what localStorage does)
  assert.deepEqual(BKK.parseCalibrationStore(JSON.stringify(r2.store)), r2.store);

  // Invalid trips and places are rejected without changing anything
  assert.equal(BKK.logCalibrationTrip(r2.store, PT.a, PT.b, trip('wd-pm', 45, 0)).ok, false);
  assert.equal(BKK.logCalibrationTrip(r2.store, PT.a, PT.b, trip('wd-pm', 45, 601)).ok, false);
  assert.equal(BKK.logCalibrationTrip(r2.store, PT.a, PT.b, trip('wd-pm', 0, 50)).ok, false);
  assert.equal(BKK.logCalibrationTrip(r2.store, null, PT.b, trip('wd-pm', 45, 50)).ok, false);

  // At most 30 trips per corridor are kept (oldest dropped)
  let s = r2.store;
  for (let i = 0; i < 40; i++) s = BKK.logCalibrationTrip(s, PT.a, PT.b, trip('wd-am', 45, 50 + i)).store;
  const kept = BKK.calibrationTripsFor(s, PT.a, PT.b);
  assert.equal(kept.length, 30);
  assert.equal(kept[29].actualMin, 89);

  // Reset clears only this corridor
  const other = BKK.logCalibrationTrip(s, PT.b, PT.a, trip('wd-pm', 45, 60)).store;
  const reset = BKK.resetCalibrationCorridor(other, nearA, nearB);
  assert.equal(BKK.calibrationTripsFor(reset, PT.a, PT.b).length, 0);
  assert.equal(BKK.calibrationTripsFor(reset, PT.b, PT.a).length, 1);
});

test('tripEstimate / leaveBy / waitAdvice apply the learned factor to the Bangkok part only', () => {
  const fri1700 = new Date('2026-10-09T17:00:00+07:00');
  const model = 60 + (0.6 / 8.9) * 60; // 10 km from Fri 17:00 (check case 2)
  const cal = [trip('wd-pm', 45, 90)]; // factor 1.5 in the weekday evening rush

  const bkk = BKK.tripEstimate({ bkkKm: 10, outKm: 0, outEmptyMin: 0 }, fri1700, { calibration: cal });
  assert.ok(Math.abs(bkk.modelBkkMinutes - model) < 1e-9);
  assert.ok(Math.abs(bkk.bkkMinutes - model * 1.5) < 1e-9);
  assert.ok(Math.abs(bkk.totalMinutes - model * 1.5) < 1e-9);
  assert.deepEqual(bkk.calibration, { factor: 1.5, count: 1, scope: 'band', band: 'wd-pm' });

  // Mixed outbound trip: only the Bangkok part is scaled; 120 min outside stays as is
  const mixed = BKK.tripEstimate({ bkkKm: 10, outKm: 100, outEmptyMin: 120 }, fri1700, { calibration: cal });
  assert.ok(Math.abs(mixed.totalMinutes - (model * 1.5 + 120)) < 1e-9);

  // No logged trips -> identical to the plain model
  const plain = BKK.tripEstimate({ bkkKm: 10, outKm: 0, outEmptyMin: 0 }, fri1700, { calibration: [] });
  assert.equal(plain.calibration, null);
  assert.ok(Math.abs(plain.totalMinutes - model) < 1e-9);

  // Arrive by: the adjusted (longer) time makes you leave earlier, and is still feasible
  const arrive = new Date('2026-10-09T19:30:00+07:00');
  const lbPlain = BKK.leaveBy(3.6, arrive);
  const lbCal = BKK.leaveBy(3.6, arrive, { calibration: cal });
  assert.ok(lbCal.departDate < lbPlain.departDate);
  assert.ok(Math.abs(lbCal.minutes - lbCal.modelMinutes * lbCal.calibration.factor) < 1e-9);
  assert.equal(lbCal.buffer, BKK.bufferMinutes(lbCal.minutes));
  assert.ok(lbCal.departDate.getTime() + (lbCal.minutes + lbCal.buffer) * 60000 <= arrive.getTime() + 1);
  const lbeCal = BKK.leaveByEstimate({ bkkKm: 3.6, outKm: 0, outEmptyMin: 0 }, arrive, { calibration: cal });
  assert.equal(lbeCal.departDate.getTime(), lbCal.departDate.getTime());
  assert.equal(lbeCal.modelBkkMinutes, lbCal.modelMinutes);

  // Go now or wait: each option uses the factor of ITS hour band (15:30 is midday -> route fallback)
  const fri1530 = new Date('2026-10-09T15:30:00+07:00');
  const adv = BKK.waitAdvice(3.6, fri1530, undefined, { calibration: cal });
  assert.equal(adv.options[0].calibration.scope, 'route'); // 15:30 midday: no midday trips yet
  assert.equal(adv.options[1].calibration.scope, 'band'); // 16:00 evening rush
  for (const o of adv.options) {
    assert.ok(Math.abs(o.minutes - o.modelMinutes * o.calibration.factor) < 1e-9);
    assert.equal(o.totalMinutes, o.minutes);
  }
  // Best option and savings use the adjusted minutes
  const bestAdj = Math.min(...adv.options.map((o) => o.minutes));
  assert.equal(adv.options[adv.best].minutes, bestAdj);
  assert.ok(Math.abs(adv.savedMin - (adv.options[0].minutes - bestAdj)) < 1e-9);
});

// Upgrade 2 — Open in Google Maps
test('googleMapsDirUrl pre-fills origin and destination coordinates for driving', () => {
  assert.equal(
    BKK.googleMapsDirUrl(PT.a, PT.b),
    'https://www.google.com/maps/dir/?api=1&origin=13.756964,100.533821&destination=13.780317,100.520676&travelmode=driving'
  );
  assert.equal(BKK.googleMapsDirUrl(null, PT.b), null);
  assert.equal(BKK.googleMapsDirUrl(PT.a, { lat: NaN, lon: 100 }), null);
});

// Upgrade 3 — "Now" in Go now or wait? always equals the main answer card
test('waitAdvice "Now" option equals tripEstimate for the same departure (every trip type, with/without calibration)', () => {
  const splits = [
    { bkkKm: 3.6, outKm: 0, outEmptyMin: 0, outLeadMin: 0 }, // Bangkok only
    { bkkKm: 17.3, outKm: 0, outEmptyMin: 0, outLeadMin: 0 },
    { bkkKm: 10, outKm: 150, outEmptyMin: 125.4, outLeadMin: 0 }, // outbound
    { bkkKm: 10, outKm: 150, outEmptyMin: 180, outLeadMin: 180 }, // inbound
  ];
  const cals = [[], [trip('wd-pm', 45, 90), trip('we-mid', 30, 41)]];
  let compared = 0;
  // Every 7 min 13 s through Fri and Sat so departures land on odd minutes/seconds and hour edges
  for (let ms = Date.parse('2026-10-09T05:00:00+07:00'); ms < Date.parse('2026-10-11T00:00:00+07:00'); ms += 433000) {
    const depart = new Date(ms);
    for (const split of splits) {
      for (const calibration of cals) {
        const est = BKK.tripEstimate(split, depart, { calibration });
        const adv = BKK.waitAdvice(split.bkkKm, depart, undefined, {
          outEmptyMin: split.outEmptyMin, outLeadMin: split.outLeadMin, calibration,
        });
        const now = adv.options[0];
        assert.equal(now.ok, est.ok);
        if (!est.ok) continue;
        assert.equal(now.totalMinutes, est.totalMinutes);
        assert.equal(BKK.formatDuration(now.totalMinutes), BKK.formatDuration(est.totalMinutes));
        compared++;
      }
    }
  }
  assert.ok(compared > 2000, 'compared ' + compared + ' departures');
});

test('formatDuration is the single shared rounding rule', () => {
  assert.equal(BKK.formatDuration(19.29), '19 min');
  assert.equal(BKK.formatDuration(19.5), '20 min');
  assert.equal(BKK.formatDuration(0.2), '1 min');
  assert.equal(BKK.formatDuration(60), '1 h');
  assert.equal(BKK.formatDuration(64.04), '1 h 4 min');
  assert.equal(BKK.formatDuration(184.4), '3 h 4 min');
});

// Upgrade 4 — duplicate incidents
const DUP_BASE = {
  eid: 'a1',
  title: 'Accident on Phaya Thai Rd',
  icon: 'accident',
  latitude: '13.7686',
  longitude: '100.5272',
  start: '2026-10-07 08:00:00',
  stop: '0000-00-00 00:00:00',
};
const dup = (over) => Object.assign({}, DUP_BASE, over);

test('dedupeIncidents drops repeats by eid and by same title + same place + similar start time', () => {
  // Same eid twice
  assert.deepEqual(BKK.dedupeIncidents([dup(), dup()]).map((i) => i.eid), ['a1']);

  // Different eid, same title (case/spacing differ), ~3 m apart, started 10 min later -> one
  const repost = dup({ eid: 'a2', title: '  accident on  PHAYA THAI rd ', latitude: '13.76862', longitude: '100.52721', start: '2026-10-07 08:10:00' });
  assert.deepEqual(BKK.dedupeIncidents([dup(), repost]).map((i) => i.eid), ['a1'], 'first copy kept');

  // A dropped copy's eid is remembered: a later repeat of a2 is dropped too
  assert.deepEqual(BKK.dedupeIncidents([dup(), repost, repost]).map((i) => i.eid), ['a1']);

  // Missing start time on one copy does not block the match
  assert.equal(BKK.dedupeIncidents([dup(), dup({ eid: 'a3', start: '' })]).length, 1);
  // No eid at all, identical report twice -> one
  assert.equal(BKK.dedupeIncidents([dup({ eid: undefined }), dup({ eid: undefined })]).length, 1);

  // NOT duplicates: different place (~550 m), different title, or same spot hours apart
  assert.equal(BKK.dedupeIncidents([dup(), dup({ eid: 'b', latitude: '13.7736' })]).length, 2);
  assert.equal(BKK.dedupeIncidents([dup(), dup({ eid: 'c', title: 'Flood on Phaya Thai Rd', icon: 'flood' })]).length, 2);
  assert.equal(BKK.dedupeIncidents([dup(), dup({ eid: 'd', start: '2026-10-07 13:00:00' })]).length, 2);
  // Untitled reports of the same type at the same spot and time are one incident (type match);
  // without a type they are only merged by eid
  assert.equal(BKK.dedupeIncidents([dup({ eid: 'e', title: '' }), dup({ eid: 'f', title: '' })]).length, 1);
  assert.equal(BKK.dedupeIncidents([dup({ eid: 'e', title: '', icon: '' }), dup({ eid: 'f', title: '', icon: '' })]).length, 2);

  assert.deepEqual(BKK.dedupeIncidents(null), []);
  assert.deepEqual(BKK.dedupeIncidents([null, dup()]).map((i) => i.eid), ['a1']);
});

test('incidentsNearRoute never lists the same accident twice, and keeps the active copy', () => {
  const route = [[100.5338, 13.7569], [100.5206, 13.7803]];
  const t = new Date('2026-10-07T10:00:00+07:00');
  const repost = dup({ eid: 'a2', latitude: '13.76862', longitude: '100.52721' });
  const near = BKK.incidentsNearRoute([dup(), repost, dup()], route, t, 300);
  assert.equal(near.length, 1);

  // First copy expired, re-posted copy active -> the active one is reported (dedupe runs after filtering)
  const expired = dup({ stop: '2026-10-07 09:00:00' });
  const onlyActive = BKK.incidentsNearRoute([expired, repost], route, t, 300);
  assert.deepEqual(onlyActive.map((i) => i.eid), ['a2']);
});

// ---------- Round 2 app tests (fake DOM, frozen clock) ----------

const pillMin = (pill) => (pill.innerHTML.match(/wait-pill-min">([^<]*)</) || [])[1];
const answerMin = (app) => app.$('answer-time').textContent.replace(/^≈ /, '');

function routesFetch(routes, incidents) {
  return async (url) => (url.includes('router.project-osrm.org')
    ? osrmResponse(routes)
    : { ok: true, status: 200, json: async () => incidents || [] });
}

async function plannedAt(nowIso, opts) {
  const o = opts || {};
  const app = bootApp({
    now: new Date(nowIso),
    storage: o.storage,
    fetch: routesFetch(o.routes || [osrmRoute(5000, 600, 'Road A'), osrmRoute(6000, 700, 'Road B')], o.incidents),
  });
  await settle(); // incident feed
  if (o.day) app.setDay(o.day);
  if (o.time) app.setTime(o.time);
  app.pickSaved('from', 0);
  app.pickSaved('to', 2);
  app.submit();
  await settle();
  return app;
}

// Upgrade 3 (app): with "Now" active at 18:58 the input shows 19:00 (rounded). Both cards must use 19:00.
test('app: "Now" pill equals the answer card even when the real clock is between 5-minute steps', async () => {
  const app = await plannedAt('2026-10-09T18:58:00+07:00', {
    routes: [osrmRoute(3600, 500, 'Road A'), osrmRoute(4400, 560, 'Road B')],
  });
  assert.equal(app.$('time-input').value, '19:00');
  assert.ok(app.$('now-btn').classList.contains('active'));
  // 3.6 km from 19:00 at 11.2 km/h = 19.29 min. The old code started the pill at the real 18:58
  // (2 min at 8.9 km/h first) = 19.70 min -> showed "20 min" next to "≈ 19 min".
  assert.equal(BKK.formatDuration(BKK.waitAdvice(3.6, new Date('2026-10-09T18:58:00+07:00')).options[0].minutes), '20 min');
  assert.equal(answerMin(app), '19 min');
  assert.equal(pillMin(app.$('wait-pills').children[0]), '19 min');

  // Picking the alternative route updates BOTH cards to that route
  app.$('route-cards').children[1].click();
  const alt = BKK.formatDuration((4.4 / 11.2) * 60); // 24 min
  assert.equal(answerMin(app), alt);
  assert.equal(pillMin(app.$('wait-pills').children[0]), alt);

  // The 60 s tick keeps them in step (clock still frozen -> same answer)
  app.intervals.find((i) => i.ms === 60000).fn();
  assert.equal(pillMin(app.$('wait-pills').children[0]), answerMin(app));
});

// Upgrade 4 (app): the same accident (re-posted under a new eid, plus an exact repeat) shows once
test('app: duplicate accident reports appear once in the answer card, route cards and status line', async () => {
  const feed = [
    dup(),
    dup({ eid: 'a2', title: 'accident on phaya thai rd', latitude: '13.76862', longitude: '100.52721', start: '2026-10-07 08:05:00' }),
    dup(),
  ];
  const app = await plannedAt('2026-10-07T09:00:00+07:00', { day: 'Wed', time: '10:00', incidents: feed });
  assert.equal(app.$('answer-avoid').children.length, 1);
  // Title already says "Accident", so no "Accident: Accident on …" prefix
  assert.match(app.$('answer-avoid').children[0].textContent, /^⚠ Accident on Phaya Thai Rd · /);
  for (const card of app.$('route-cards').children) {
    assert.equal((card.innerHTML.match(/incident-badge/g) || []).length, 1);
  }
  assert.match(app.$('incident-status').textContent, /1 active in Bangkok · 1 within 300 m of route/);
});

// Upgrade 2 (app)
test('app: "Open in Google Maps" link carries the From/To coordinates and follows a swap', async () => {
  const app = await plannedAt('2026-10-07T09:00:00+07:00', { day: 'Wed', time: '10:00' });
  const [a, , c] = BKK.PRESETS;
  assert.equal(app.$('answer-gmaps').href, BKK.googleMapsDirUrl(a, c));
  assert.match(app.$('answer-gmaps').href, /origin=13\.756964,100\.533821&destination=13\.780317,100\.520676&travelmode=driving$/);
  assert.equal(app.$('answer-gmaps').getAttribute('target'), '_blank');
  assert.match(app.$('answer-gmaps').getAttribute('rel'), /noopener/);

  app.$('swap-btn').click();
  await settle();
  assert.equal(app.$('answer-gmaps').href, BKK.googleMapsDirUrl(c, a));
});

// Upgrade 1 (app)
test('app: logging a real trip adjusts the answer and the "Go now" pills; Reset restores the model', async () => {
  // Wed 10:00, 5 km at 15.7 km/h -> model 19.11 min ("19 min")
  const app = await plannedAt('2026-10-07T09:00:00+07:00', { day: 'Wed', time: '10:00' });
  const model = (5 / 15.7) * 60;
  assert.equal(answerMin(app), '19 min');
  assert.ok(app.$('calib-note').classList.contains('hidden'));
  assert.equal(app.$('log-trip-btn').classList.contains('hidden'), false);

  // Junk input is refused and nothing is stored
  app.$('log-trip-btn').click();
  assert.equal(app.$('log-trip-form').classList.contains('hidden'), false);
  app.$('log-trip-min').value = 'abc';
  app.$('log-trip-save').click();
  assert.ok(app.$('log-trip-msg').classList.contains('is-error'));
  assert.equal(app.store.get('bkkdp.calibration'), undefined);

  // The real drive took 40 min. Enter saves (the box is outside the trip form, but be explicit).
  app.$('log-trip-min').value = '40';
  const enter = makeEvent('keydown', { key: 'Enter' });
  app.$('log-trip-min').dispatchEvent(enter);
  assert.equal(enter.defaultPrevented, true);
  assert.ok(app.$('log-trip-form').classList.contains('hidden'));

  const saved = JSON.parse(app.store.get('bkkdp.calibration'));
  assert.equal(saved.corridors.length, 1);
  const t0 = saved.corridors[0].trips[0];
  assert.equal(t0.band, 'wd-mid');
  assert.equal(t0.actualMin, 40);
  assert.ok(Math.abs(t0.modelMin - model) < 1e-9, 'stores the MODEL minutes, not adjusted ones');

  // factor = (40 / model + 1) / 2 -> adjusted = (40 + model) / 2 = 29.55 -> "30 min"
  assert.equal(answerMin(app), '30 min');
  assert.equal(pillMin(app.$('wait-pills').children[0]), '30 min');
  assert.equal(app.$('calib-note').classList.contains('hidden'), false);
  assert.equal(app.$('calib-text').textContent,
    'Adjusted from 1 real trip (weekday midday) — traffic model alone says 19 min.');
  assert.match(app.$('wait-basis').textContent, /adjusted from your 1 real trip/);

  // Logging the same model trip again from the stored model value never compounds the factor
  app.$('log-trip-btn').click();
  app.$('log-trip-min').value = '40';
  app.$('log-trip-save').click();
  const trips = JSON.parse(app.store.get('bkkdp.calibration')).corridors[0].trips;
  assert.ok(Math.abs(trips[1].modelMin - model) < 1e-9);
  // two trips at 40/model -> (2 * 40 / model + 1) / 3 * model = (80 + model) / 3 = 33.04 -> "33 min"
  assert.equal(answerMin(app), '33 min');
  assert.match(app.$('calib-text').textContent, /^Adjusted from 2 real trips/);

  // Reset -> back to the plain model
  app.$('calib-reset').click();
  assert.equal(answerMin(app), '19 min');
  assert.ok(app.$('calib-note').classList.contains('hidden'));
  assert.equal(JSON.parse(app.store.get('bkkdp.calibration')).corridors.length, 0);
});

test('app: saved calibration applies on the next visit, at other times (route fallback) and in Arrive-by mode', async () => {
  const [a, , c] = BKK.PRESETS;
  const store = BKK.logCalibrationTrip(null, a, c, { band: 'wd-mid', modelMin: 19.1, outMin: 0, actualMin: 38.2, at: 1 }).store;
  const app = await plannedAt('2026-10-07T09:00:00+07:00', {
    day: 'Wed', time: '10:00', storage: { 'bkkdp.calibration': JSON.stringify(store) },
  });
  assert.match(app.$('calib-text').textContent, /^Adjusted from 1 real trip \(weekday midday\)/);
  const model = (5 / 15.7) * 60;
  assert.equal(answerMin(app), BKK.formatDuration(model * 1.5));

  // 17:00 is the evening rush: no trip there yet, so the route-wide fallback (weaker) is used
  app.setTime('17:00');
  assert.match(app.$('calib-text').textContent, /on this route \(other times of day\)/);

  // Arrive by also uses it
  app.ctx.document.querySelectorAll('.seg-btn').find((b) => b.dataset.mode === 'arrive').click();
  assert.equal(app.$('calib-note').classList.contains('hidden'), false);

  // Reversed trip (C -> A) is a different corridor: no adjustment
  app.$('swap-btn').click();
  await settle();
  assert.ok(app.$('calib-note').classList.contains('hidden'));
});

test('CSS/HTML: new answer-card controls wrap on phones and the minutes box is >= 16px', () => {
  const html = fs.readFileSync(path.resolve(__dirname, '../index.html'), 'utf8');
  assert.match(html, /<input[^>]*class="[^"]*compact-input[^"]*"[^>]*id="log-trip-min"/);
  assert.match(cssRule('.compact-input'), /font-size:\s*1rem/);
  assert.match(cssRule('.answer-actions'), /flex-wrap:\s*wrap/);
  assert.match(cssRule('.log-trip-row'), /flex-wrap:\s*wrap/);
  assert.match(cssRule('.gmaps-btn'), /max-width:\s*100%/);
  assert.doesNotMatch(cssRule('.gmaps-btn'), /white-space:\s*nowrap/);
  assert.match(cssRule('.calib-note'), /overflow-wrap:\s*anywhere/);
});

// ---------- Wave 6: reliability, relevant data, UX (found by driving the app in real Firefox) ----------

test('dedupeIncidents merges one crash re-posted under several Thai titles, preferring the English report', () => {
  // Shape copied from the live Longdo feed (4 Dec 2026): one Bang Chalong crash, 4 reports
  const at = (eid, title, start, over) => Object.assign({
    eid, title, title_en: '', icon: 'accident', latitude: '13.6230007', longitude: '100.7495185', start,
    stop: '2026-12-04 16:23:00',
  }, over);
  const feed = [
    at('995811', 'อุบัติเหตุ ', '2026-12-04 15:23:00'),
    at('995810', 'อุบัติเหตุ บางบ่อ', '2026-12-04 15:17:00'),
    at('995809', 'อุบัติเหตุ บางบ่อ', '2026-12-04 15:17:00', { title_en: 'Accident at Bang Chalong', latitude: '13.623000315525', longitude: '100.74951857328' }),
    at('995808', 'อุบัติเหตุ คลองนิยมยาตรา', '2026-12-04 15:15:00', { title_en: 'Accident at Bang Chalong' }),
  ];
  const out = BKK.dedupeIncidents(feed);
  assert.equal(out.length, 1);
  assert.equal(out[0].eid, '995809', 'the first report with an English title takes the first slot');

  // Identity-preserving mode keeps the first object
  assert.equal(BKK.dedupeIncidents(feed, { preferEnglish: false })[0].eid, '995811');

  // NOT merged: different type at the same spot, or same type with an unknown start time
  assert.equal(BKK.dedupeIncidents([feed[0], at('x1', 'เพลิงไหม้', '2026-12-04 15:20:00', { icon: 'fire' })]).length, 2);
  assert.equal(BKK.dedupeIncidents([feed[0], at('x2', 'อุบัติเหตุ อื่น', '')]).length, 2);
});

test('incidentText prefers the feed\'s English title/description and keeps the Thai title as secondary', () => {
  const t = BKK.incidentText({ title: 'ถนนปิด  สะพานข้ามแยกราชเทวี', title_en: 'Road Closed at Ratchathewi Overpass', description: 'ไทย', description_en: ' Closed\r\n until 2028 ' });
  assert.deepEqual(t, { title: 'Road Closed at Ratchathewi Overpass', titleTh: 'ถนนปิด สะพานข้ามแยกราชเทวี', description: 'Closed until 2028' });
  assert.deepEqual(BKK.incidentText({ title: 'อุบัติเหตุ บางบ่อ', title_en: '', description: 'รถชน' }), { title: 'อุบัติเหตุ บางบ่อ', titleTh: '', description: 'รถชน' });
  assert.deepEqual(BKK.incidentText(null), { title: '', titleTh: '', description: '' });
});

test('publicHolidayOn uses the Bangkok calendar day and flags weekday holidays', () => {
  const mon7 = BKK.publicHolidayOn(new Date('2026-12-07T10:00:00+07:00'));
  assert.equal(mon7.key, '2026-12-07');
  assert.equal(mon7.weekday, true);
  assert.match(mon7.name, /Substitute/);
  assert.equal(BKK.publicHolidayOn(new Date('2026-12-05T10:00:00+07:00')).weekday, false, 'Sat 5 Dec');
  assert.equal(BKK.publicHolidayOn(new Date('2026-12-08T10:00:00+07:00')), null);
  // 17:30 UTC on 6 Dec is already 00:30 on Mon 7 Dec in Bangkok
  assert.equal(BKK.publicHolidayOn(new Date('2026-12-06T17:30:00Z')).key, '2026-12-07');
  assert.equal(BKK.publicHolidayOn('not a date'), null);
  // Table sanity: real calendar dates, none past the stated coverage, weekday holidays are Mon–Fri
  Object.keys(BKK.PUBLIC_HOLIDAYS).forEach((k) => {
    const d = BKK.parseBangkokTimestamp(k + ' 12:00:00');
    assert.ok(d, k);
    assert.ok(k <= BKK.HOLIDAYS_UNTIL, k);
  });
  assert.equal(BKK.publicHolidayOn(new Date('2027-07-19T12:00:00+07:00')).weekday, true, 'Asalha Bucha substitute Mon');
});

test('app: a weekday public holiday shows a note with the Sunday-traffic estimate and a marked day chip', async () => {
  // Today Sat 5 Dec 2026 -> "Mon" chip is Mon 7 Dec (substitute holiday)
  const app = await plannedAt('2026-12-05T09:00:00+07:00', { day: 'Mon', time: '08:00' });
  const note = app.$('holiday-note');
  assert.equal(note.classList.contains('hidden'), false);
  assert.match(note.textContent, /^Mon 7 Dec is a public holiday: Substitute for King Bhumibol's Birthday \(5 Dec\)\./);
  // 5 km Sunday 08:00 at 23.2 km/h = 12.9 min
  assert.match(note.textContent, /With Sunday traffic at the same time: ≈ 13 min\./);
  const mon = app.$('day-chips').children.find((c) => c.dataset.day === 'Mon');
  assert.ok(mon.classList.contains('is-holiday'));
  assert.match(mon.title, /Mon 7 Dec — public holiday/);
  assert.ok(!app.$('day-chips').children.find((c) => c.dataset.day === 'Tue').classList.contains('is-holiday'));

  app.setDay('Tue');
  assert.ok(note.classList.contains('hidden'));
});

test('app: a hung OSRM server times out with a clear message and a working Retry (button never stuck)', async () => {
  let hang = true;
  const app = bootApp({
    timeScale: 0.001, // 15 s timeout -> 15 ms
    fetch: async (url) => {
      if (url.includes('router.project-osrm.org')) {
        if (hang) return new Promise(() => {});
        return osrmResponse([osrmRoute(5000, 600, 'Road A')]);
      }
      return { ok: true, status: 200, json: async () => [] };
    },
  });
  app.pickSaved('from', 0);
  app.pickSaved('to', 2);
  app.submit();
  assert.equal(app.$('plan-btn').disabled, true);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(app.$('plan-btn').disabled, false);
  assert.equal(app.$('plan-btn').textContent, 'Plan drive');
  assert.match(app.$('form-error').textContent, /did not answer within 15 s/);

  hang = false;
  app.$('form-error').children.find((c) => c.textContent === 'Retry').click();
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(app.$('form-error').classList.contains('hidden'));
  assert.equal(app.$('answer-section').classList.contains('hidden'), false);
});

test('app: OSRM "busy" (HTTP 429) is retried once automatically; offline gets its own message', async () => {
  let calls = 0;
  const app = bootApp({
    timeScale: 0.001,
    fetch: async (url) => {
      if (url.includes('router.project-osrm.org')) {
        calls++;
        if (calls === 1) return { ok: false, status: 429, json: async () => ({}) };
        return osrmResponse([osrmRoute(5000, 600, 'Road A')]);
      }
      return { ok: true, status: 200, json: async () => [] };
    },
  });
  app.pickSaved('from', 0);
  app.pickSaved('to', 2);
  app.submit();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(calls, 2);
  assert.equal(app.$('answer-section').classList.contains('hidden'), false);

  const offline = bootApp({ online: false, fetch: async () => { throw new TypeError('NetworkError'); } });
  offline.pickSaved('from', 0);
  offline.pickSaved('to', 2);
  offline.submit();
  await settle();
  assert.match(offline.$('form-error').textContent, /You are offline/);
});

test('app: a failed incident refresh keeps the last good feed and says how old it is', async () => {
  let fail = false;
  const feed = [dup({ title_en: 'Accident on Phaya Thai Rd (EN)' })];
  const app = bootApp({
    now: new Date('2026-10-07T09:00:00+07:00'),
    fetch: async (url) => {
      if (url.includes('router.project-osrm.org')) return osrmResponse([osrmRoute(5000, 600, 'Road A')]);
      if (fail) throw new TypeError('NetworkError');
      return { ok: true, status: 200, json: async () => feed };
    },
  });
  await settle();
  assert.match(app.$('incident-status').textContent, /1 active in Bangkok/);
  fail = true;
  app.intervals.find((i) => i.ms === 5 * 60 * 1000).fn();
  await settle();
  assert.match(app.$('incident-status').textContent, /Could not refresh incidents \(feed unavailable\) — showing 09:00 data/);

  // Coming back to the tab refreshes again; success clears the error
  fail = false;
  app.ctx.Date.now = () => new Date('2026-10-07T09:10:00+07:00').getTime();
  app.fireDocument('visibilitychange');
  await settle();
  assert.match(app.$('incident-status').textContent, /^Incidents updated 09:00 · 1 active in Bangkok/);
});

test('app: route warnings use the English title, show distance from the route, and the last trip is restored', async () => {
  const feed = [dup({ title: 'อุบัติเหตุ ถนนพญาไท', title_en: 'Accident on Phaya Thai Rd (EN)' })];
  const app = await plannedAt('2026-10-07T09:00:00+07:00', { day: 'Wed', time: '10:00', incidents: feed });
  const line = app.$('answer-avoid').children[0];
  assert.match(line.textContent, /^⚠ Accident on Phaya Thai Rd \(EN\) · \d+ m from route/);
  assert.ok(line.children.some((c) => c.textContent === 'Show on map'));
  for (const card of app.$('route-cards').children) assert.match(card.innerHTML, /⚠ Accident on Phaya Thai Rd \(EN\)/);
  // A Thai-only title that does not start with the type keeps the type label
  const thai = await plannedAt('2026-10-07T09:00:00+07:00', { day: 'Wed', time: '10:00', incidents: [dup({ title: 'อุบัติเหตุ ถนนพญาไท' })] });
  assert.match(thai.$('answer-avoid').children[0].textContent, /^⚠ Accident: อุบัติเหตุ ถนนพญาไท · /);

  // Saved for the next visit, and a new visit re-plans it without any input
  const saved = JSON.parse(app.store.get('bkkdp.lastTrip'));
  assert.equal(saved.from.name, BKK.PRESETS[0].name);
  assert.equal(saved.to.name, BKK.PRESETS[2].name);
  const next = bootApp({
    now: new Date('2026-10-07T09:00:00+07:00'),
    storage: { 'bkkdp.lastTrip': app.store.get('bkkdp.lastTrip') },
    fetch: routesFetch([osrmRoute(5000, 600, 'Road A')]),
  });
  await settle();
  assert.equal(next.$('from-input').value, BKK.PRESETS[0].name);
  assert.equal(next.$('answer-section').classList.contains('hidden'), false);

  // Corrupt storage is ignored
  const junk = bootApp({ storage: { 'bkkdp.lastTrip': '{"from":1}' } });
  await settle();
  assert.equal(junk.$('from-input').value, '');
});

test('app: map tiles are chosen by protocol (OSM refuses file:// pages; CARTO needs a key)', () => {
  const tileUrl = (protocol) => bootApp({ protocol }).tileLayers().map((l) => l.url);
  assert.deepEqual(tileUrl('file:'), ['https://{s}.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png']);
  assert.deepEqual(tileUrl('https:'), ['https://tile.openstreetmap.org/{z}/{x}/{y}.png']);
  assert.deepEqual(tileUrl('http:'), ['https://tile.openstreetmap.org/{z}/{x}/{y}.png']);
  const app = fs.readFileSync(path.resolve(__dirname, '../app.js'), 'utf8');
  assert.doesNotMatch(app, /cartocdn/);
});

test('CSS/HTML: Leaflet has a CDN fallback, chart text is readable', () => {
  const app = fs.readFileSync(path.resolve(__dirname, '../app.js'), 'utf8');
  const html = fs.readFileSync(path.resolve(__dirname, '../index.html'), 'utf8');
  assert.match(html, /window\.L \|\| document\.write\('<script src="https:\/\/cdn\.jsdelivr\.net\/npm\/leaflet@1\.9\.4\/dist\/leaflet\.js" integrity="sha384-cxOPjt7s7Iz04uaHJceBmS\+qpjv2JkIHNVcuOrM\+YHwZOmJGBXI00mdUXEq65HTH"/);
  assert.match(app, /const W = 420;/);
  assert.doesNotMatch(app, /font-size="10"/);
});

test('app: changing a place while OSRM is still answering cancels the old plan (found in Firefox)', async () => {
  // Reopening restores the last trip and plans it; picking new places during that request used to
  // hit a disabled "Plan drive" button (click lost) and the old answer arrived for stale places.
  let release;
  const slow = new Promise((r) => { release = r; });
  const urls = [];
  const app = bootApp({
    storage: { 'bkkdp.lastTrip': JSON.stringify({ from: BKK.PRESETS[0], to: BKK.PRESETS[2] }) },
    fetch: async (url) => {
      if (!url.includes('router.project-osrm.org')) return { ok: true, status: 200, json: async () => [] };
      urls.push(url);
      if (urls.length === 1) { await slow; }
      return osrmResponse([osrmRoute(5000, 600, 'Road A')]);
    },
  });
  await settle();
  assert.equal(app.$('plan-btn').disabled, true, 'restored trip is being planned');

  app.pickSaved('from', 1); // Ran Mon
  assert.equal(app.$('plan-btn').disabled, false, 'button usable again');
  app.submit();
  await settle();
  assert.equal(urls.length, 2);
  assert.ok(urls[1].includes('/driving/' + BKK.PRESETS[1].lon + ','), urls[1]);
  assert.equal(app.$('answer-section').classList.contains('hidden'), false);
  const answer = app.$('answer-time').textContent;

  release(); // the stale first request finally answers
  await settle();
  assert.equal(app.$('from-input').value, BKK.PRESETS[1].name);
  assert.equal(app.$('answer-time').textContent, answer);
  assert.equal(app.$('plan-btn').disabled, false);
});

// ---------- Round 4 tests: Thai/station search, Waze/GMaps, mobile map, distinct band colours ----------

test('parseQuery: EN and TH station prefixes (with and without space), prefix-only, coords, and plain place', () => {
  // English prefixes (case-insensitive, with & without space)
  assert.deepEqual(BKK.parseQuery('BTS สะพานตากสิน'), { kind: 'station', q: 'สะพานตากสิน' });
  assert.deepEqual(BKK.parseQuery('BTSสะพานตากสิน'), { kind: 'station', q: 'สะพานตากสิน' });
  assert.deepEqual(BKK.parseQuery('bts asok'), { kind: 'station', q: 'asok' });
  assert.deepEqual(BKK.parseQuery('MRT สุขุมวิท'), { kind: 'station', q: 'สุขุมวิท' });
  assert.deepEqual(BKK.parseQuery('mrtสุขุมวิท'), { kind: 'station', q: 'สุขุมวิท' });
  assert.deepEqual(BKK.parseQuery('ARL พญาไท'), { kind: 'station', q: 'พญาไท' });
  assert.deepEqual(BKK.parseQuery('SRT บางซื่อ'), { kind: 'station', q: 'บางซื่อ' });
  assert.deepEqual(BKK.parseQuery('Airport Link มักกะสัน'), { kind: 'station', q: 'มักกะสัน' });
  assert.deepEqual(BKK.parseQuery('airport link   Suvarnabhumi'), { kind: 'station', q: 'Suvarnabhumi' });

  // Thai prefixes (with & without space, longest prefix first, stacked prefix)
  assert.deepEqual(BKK.parseQuery('รถไฟฟ้า อโศก'), { kind: 'station', q: 'อโศก' });
  assert.deepEqual(BKK.parseQuery('รถไฟฟ้าอโศก'), { kind: 'station', q: 'อโศก' });
  assert.deepEqual(BKK.parseQuery('สถานี สยาม'), { kind: 'station', q: 'สยาม' });
  assert.deepEqual(BKK.parseQuery('สถานีสยาม'), { kind: 'station', q: 'สยาม' });
  assert.deepEqual(BKK.parseQuery('สถานีรถไฟฟ้า สยาม'), { kind: 'station', q: 'สยาม' });
  assert.deepEqual(BKK.parseQuery('สถานีรถไฟฟ้าสยาม'), { kind: 'station', q: 'สยาม' });
  assert.deepEqual(BKK.parseQuery('สถานีรถไฟหัวลำโพง'), { kind: 'station', q: 'หัวลำโพง' });
  assert.deepEqual(BKK.parseQuery('สถานีรถไฟฟ้า BTS สะพานตากสิน'), { kind: 'station', q: 'สะพานตากสิน' });

  // Prefix-only or blank -> empty
  for (const blank of ['', '   ', 'BTS', 'MRT  ', 'ARL', 'SRT', 'Airport Link', 'รถไฟฟ้า', 'สถานี', 'สถานีรถไฟ', 'สถานีรถไฟฟ้า']) {
    assert.deepEqual(BKK.parseQuery(blank), { kind: 'empty', q: '' }, JSON.stringify(blank));
  }

  // Coords inside Thailand (lat 5..21, lon 97..106)
  assert.deepEqual(BKK.parseQuery('13.7188, 100.5142'), {
    kind: 'coords',
    q: '13.7188, 100.5142',
    coords: { lat: 13.7188, lon: 100.5142 },
  });
  assert.deepEqual(BKK.parseQuery('5,97'), { kind: 'coords', q: '5,97', coords: { lat: 5, lon: 97 } });
  assert.deepEqual(BKK.parseQuery('21, 106'), { kind: 'coords', q: '21, 106', coords: { lat: 21, lon: 106 } });

  // Coords outside Thailand -> plain place (not coords)
  for (const outside of ['51.5074, -0.1278', '4.9, 100.5', '21.1, 100.5', '13.7, 96.9', '13.7, 106.1']) {
    const res = BKK.parseQuery(outside);
    assert.equal(res.kind, 'place', outside);
    assert.equal(res.coords, undefined);
  }

  // Plain places: trimmed and whitespace collapsed
  assert.deepEqual(BKK.parseQuery('  central   world  '), { kind: 'place', q: 'central world' });
  assert.deepEqual(BKK.parseQuery('ไอคอ'), { kind: 'place', q: 'ไอคอ' });
  assert.deepEqual(BKK.parseQuery('Mo Chit'), { kind: 'place', q: 'Mo Chit' });
});

test('wazeUrl builds destination-only navigation link and rejects invalid points', () => {
  assert.equal(
    BKK.wazeUrl({ lat: 13.7187781, lon: 100.5142128 }),
    'https://waze.com/ul?ll=13.718778,100.514213&navigate=yes'
  );
  assert.equal(BKK.wazeUrl(null), null);
  assert.equal(BKK.wazeUrl({ lat: NaN, lon: 100.5 }), null);
  assert.equal(BKK.wazeUrl({}), null);
});

test('formatPhotonFeature maps OSM types to icons/labels and formats street/district second line', () => {
  const st = BKK.formatPhotonFeature(
    photonFeature('สะพานตากสิน', 13.7187781, 100.5142128, {
      osm_key: 'railway',
      osm_value: 'station',
      street: 'ถนนกรุงธนบุรี',
      district: 'สาทร',
      city: 'กรุงเทพมหานคร',
    })
  );
  assert.equal(st.icon, '🚆');
  assert.equal(st.typeLabel, 'Station');
  assert.equal(st.sub, 'ถนนกรุงธนบุรี, สาทร, กรุงเทพมหานคร');
  assert.equal(st.outside, false);

  assert.equal(BKK.photonPlaceType('shop', 'mall').icon, '🛍');
  assert.equal(BKK.photonPlaceType('amenity', 'hospital').icon, '🏥');
  assert.equal(BKK.photonPlaceType('amenity', 'restaurant').icon, '🍜');
  assert.equal(BKK.photonPlaceType('building', 'yes').icon, '📍');
});

test('addRecentPlace keeps at most 5 places and de-duplicates within 50 m', () => {
  let list = [];
  list = BKK.addRecentPlace(list, { name: 'A', lat: 13.70, lon: 100.50 });
  list = BKK.addRecentPlace(list, { name: 'B', lat: 13.71, lon: 100.51 });
  // Within ~11 m of A -> replaces A and moves to front
  list = BKK.addRecentPlace(list, { name: 'A updated', lat: 13.7001, lon: 100.50 });
  assert.deepEqual(list.map((p) => p.name), ['A updated', 'B']);

  for (let i = 0; i < 6; i++) {
    list = BKK.addRecentPlace(list, { name: 'P' + i, lat: 13.72 + i * 0.01, lon: 100.52 });
  }
  assert.equal(list.length, 5);
  assert.equal(list[0].name, 'P5');
});

test('band colours are pairwise distinct and every text/fill pair passes WCAG >= 4.5:1 (core & CSS light/dark)', () => {
  const keys = ['light', 'moderate', 'heavy', 'severe'];
  const expectedColors = {
    light: '#16a34a',
    moderate: '#ca8a04',
    heavy: '#ea580c',
    severe: '#b91c1c',
  };
  const bands = keys.map((k) => BKK.BANDS[k]);

  // Pairwise distinct fills and exact palette
  const uniqueFills = new Set(bands.map((b) => b.color.toLowerCase()));
  assert.equal(uniqueFills.size, 4, 'all 4 band colours must be pairwise different');
  for (const b of bands) {
    assert.equal(b.color.toLowerCase(), expectedColors[b.key]);
    const cr = BKK.contrastRatio(b.color, b.textColor);
    assert.ok(cr >= 4.5, `${b.key} (${b.textColor} on ${b.color}) contrast ${cr.toFixed(2)} must be >= 4.5`);
  }

  // Verify styles.css light & dark themes keep all 4 distinct colours (no brown dark-mode collapse)
  const rootBlocks = [];
  const rootRe = /:root\s*\{([^}]*)\}/g;
  let rm;
  while ((rm = rootRe.exec(STYLES))) rootBlocks.push(rm[1]);
  assert.ok(rootBlocks.length >= 2, 'styles.css must define light and dark :root variables');

  for (const [idx, block] of rootBlocks.slice(0, 2).entries()) {
    const theme = idx === 0 ? 'light' : 'dark';
    const fills = new Set();
    for (const k of keys) {
      const bg = (block.match(new RegExp(`--band-${k}-bg:\\s*(#[0-9a-fA-F]{6})`)) || [])[1];
      const fg = (block.match(new RegExp(`--band-${k}-fg:\\s*(#[0-9a-fA-F]{6})`)) || [])[1];
      const bar = (block.match(new RegExp(`--band-${k}-bar:\\s*(#[0-9a-fA-F]{6})`)) || [])[1];
      assert.equal(bg?.toLowerCase(), expectedColors[k], `${theme} --band-${k}-bg`);
      assert.equal(bar?.toLowerCase(), expectedColors[k], `${theme} --band-${k}-bar`);
      const cr = BKK.contrastRatio(bg, fg);
      assert.ok(cr >= 4.5, `${theme} ${k} contrast ${cr?.toFixed(2)} must be >= 4.5`);
      fills.add(bg.toLowerCase());
    }
    assert.equal(fills.size, 4, `${theme} mode must have 4 distinct band fills`);
  }
});

test('app (mocked Photon): typing "BTS สะพานตากสิน" queries Photon with railway:station and picking sets place + pin', async () => {
  const photonUrls = [];
  const signals = [];
  const taksin = photonFeature('สะพานตากสิน', 13.7187781, 100.5142128, {
    osm_key: 'railway',
    osm_value: 'station',
    street: 'ถนนกรุงธนบุรี',
    district: 'สาทร',
    city: 'กรุงเทพมหานคร',
  });

  const app = bootApp({
    fetch: async (url, init) => {
      if (url.includes('photon.komoot.io')) {
        photonUrls.push(url);
        if (init && init.signal) signals.push(init.signal);
        return photonResponse([taksin]);
      }
      if (url.includes('router.project-osrm.org')) {
        return osrmResponse([osrmRoute(4500, 500, 'Charoen Krung Rd')]);
      }
      return { ok: true, status: 200, json: async () => [] };
    },
  });
  await settle();

  // Typing triggers 350 ms debounce (no immediate request)
  app.typeInput('from', 'BTS สะพานตากสิน');
  assert.equal(photonUrls.length, 0, 'must debounce before calling Photon');
  assert.equal(app.pendingTimers().length, 1);
  assert.ok(app.pendingTimers()[0].ms >= 350);

  // Flush debounce -> sends exact q=สะพานตากสิน&osm_tag=railway:station
  app.flushTimers();
  await settle();

  assert.equal(photonUrls.length, 1);
  const parsedUrl = new URL(photonUrls[0]);
  assert.equal(parsedUrl.searchParams.get('q'), 'สะพานตากสิน');
  assert.equal(parsedUrl.searchParams.get('osm_tag'), 'railway:station');
  assert.match(photonUrls[0], new RegExp('q=' + encodeURIComponent('สะพานตากสิน') + '&osm_tag=railway:station'));

  // Dropdown shows suggestion with Station icon/label + second line + Search all of Thailand
  assert.equal(app.$('from-dropdown').classList.contains('hidden'), false);
  assert.equal(app.$('from-input').getAttribute('aria-expanded'), 'true');
  const picks = app.$('from-dropdown').querySelectorAll('.dropdown-pick');
  assert.ok(picks.length >= 2, 'suggestion + Search all of Thailand row');
  assert.match(picks[0].innerHTML, /🚆 สะพานตากสิน/);
  assert.match(picks[0].innerHTML, /ถนนกรุงธนบุรี, สาทร/);
  assert.equal(picks[picks.length - 1].textContent, 'Not here? Search all of Thailand');

  // Keyboard ↑/↓ moves highlight and updates aria-activedescendant; Enter picks it
  app.$('from-input').dispatchEvent(makeEvent('keydown', { key: 'ArrowDown' }));
  assert.equal(app.$('from-input').getAttribute('aria-activedescendant'), picks[0].id);
  assert.equal(picks[0].getAttribute('aria-selected'), 'true');
  app.$('from-input').dispatchEvent(makeEvent('keydown', { key: 'Enter' }));

  assert.equal(app.$('from-input').value, 'สะพานตากสิน');
  assert.equal(app.$('from-dropdown').classList.contains('hidden'), true);
  const pinA = app.endpointMarkers().find((m) => String(m.tooltip).startsWith('A: '));
  assert.ok(pinA, 'picking suggestion must place pin A');
  assert.equal(pinA.tooltip, 'A: สะพานตากสิน');
  assert.ok(Math.abs(pinA.latlng[0] - 13.7187781) < 1e-6);
  assert.ok(Math.abs(pinA.latlng[1] - 100.5142128) < 1e-6);

  // Typing again aborts an in-flight Photon request via AbortController
  app.typeInput('to', 'ไอคอ');
  app.flushTimers();
  await Promise.resolve();
  assert.equal(signals.length, 2);
  assert.equal(signals[1].aborted, false);
  app.typeInput('to', 'ไอคอน');
  assert.equal(signals[1].aborted, true, 'typing must abort previous in-flight Photon request');

  // Coordinates need no network request
  const beforeCoords = photonUrls.length;
  app.typeInput('to', '13.7268, 100.5103');
  assert.equal(app.pendingTimers().length, 0);
  assert.equal(photonUrls.length, beforeCoords);
  assert.equal(app.$('to-dropdown').classList.contains('hidden'), false);
  app.$('to-input').dispatchEvent(makeEvent('keydown', { key: 'Enter' }));
  assert.equal(app.$('to-input').value, '13.7268, 100.5103');

  // Plan -> recent list fills in localStorage (bkkdp.recent)
  app.submit();
  await settle();
  const recent = JSON.parse(app.store.get('bkkdp.recent'));
  assert.equal(recent.length, 2);
  assert.equal(recent[0].name, '13.7268, 100.5103');
  assert.equal(recent[1].name, 'สะพานตากสิน');

  // Focusing an empty field shows Saved places + Recent
  app.$('from-input').value = '';
  app.$('from-input').dispatchEvent(makeEvent('focus'));
  assert.equal(app.$('from-dropdown').classList.contains('hidden'), false);
  assert.match(app.$('from-dropdown').textContent, /Saved places/);
  assert.match(app.$('from-dropdown').textContent, /Recent/);
  assert.ok(
    app.$('from-dropdown').querySelectorAll('.dropdown-pick').some((p) => p.innerHTML.includes('สะพานตากสิน')),
    'Recent section lists the planned station'
  );
});

test('app (mocked Photon): 0 station results retries once without osm_tag; Enter falls back to Nominatim with stripped q', async () => {
  const urls = [];
  const fallbackPlace = photonFeature('Saphan Taksin Pier', 13.7185, 100.5135, {
    osm_key: 'amenity',
    osm_value: 'ferry_terminal',
    district: 'สาทร',
  });
  const app = bootApp({
    fetch: async (url) => {
      urls.push(url);
      if (url.includes('photon.komoot.io') && url.includes('osm_tag=railway:station')) {
        return photonResponse([]);
      }
      if (url.includes('photon.komoot.io')) {
        return photonResponse([fallbackPlace]);
      }
      if (url.includes('nominatim.openstreetmap.org')) {
        return {
          ok: true,
          status: 200,
          json: async () => [{ name: 'สะพานตากสิน', display_name: 'สะพานตากสิน, สาทร', lat: '13.7188', lon: '100.5142' }],
        };
      }
      return { ok: true, status: 200, json: async () => [] };
    },
  });
  await settle();

  app.typeInput('from', 'BTS สะพานตากสิน');
  app.flushTimers();
  await settle();
  const photonCalls = urls.filter((u) => u.includes('photon.komoot.io'));
  assert.equal(photonCalls.length, 2, 'station query with 0 results retries once without filter');
  assert.ok(photonCalls[0].includes('osm_tag=railway:station'));
  assert.ok(!photonCalls[1].includes('osm_tag=railway:station'));
  assert.match(app.$('from-dropdown').querySelectorAll('.dropdown-pick')[0].innerHTML, /Saphan Taksin Pier/);

  // Escape closes dropdown; pressing Enter while closed falls back to Nominatim with stripped q
  app.$('from-input').dispatchEvent(makeEvent('keydown', { key: 'Escape' }));
  assert.equal(app.$('from-dropdown').classList.contains('hidden'), true);
  app.$('from-input').dispatchEvent(makeEvent('keydown', { key: 'Enter' }));
  await settle();
  const nomCalls = urls.filter((u) => u.includes('nominatim.openstreetmap.org'));
  assert.equal(nomCalls.length, 1);
  assert.equal(new URL(nomCalls[0]).searchParams.get('q'), 'สะพานตากสิน');
});

test('app: Navigate in Google Maps & Waze buttons sit at top of answer card, carry valid URLs, and follow swap', async () => {
  const html = fs.readFileSync(path.resolve(__dirname, '../index.html'), 'utf8');
  assert.equal((html.match(/id="answer-gmaps"/g) || []).length, 1, 'only one Google Maps link');
  assert.ok(
    html.indexOf('id="answer-nav"') > html.indexOf('id="answer-band"') &&
    html.indexOf('id="answer-nav"') < html.indexOf('id="answer-verdict"'),
    'Navigate buttons sit directly under the big number & band'
  );
  assert.match(html, /Navigate in Google Maps/);
  assert.match(html, /Search:\s*<a[^>]*>Photon \(komoot\)<\/a>[\s\S]*<a[^>]*>Nominatim<\/a>/);

  const app = await plannedAt('2026-10-07T09:00:00+07:00', { day: 'Wed', time: '10:00' });
  const [a, , c] = BKK.PRESETS;
  assert.equal(app.$('answer-gmaps').href, BKK.googleMapsDirUrl(a, c));
  assert.equal(app.$('answer-waze').href, BKK.wazeUrl(c));
  assert.equal(app.$('answer-waze').getAttribute('target'), '_blank');
  assert.match(app.$('answer-waze').getAttribute('rel'), /noopener/);

  app.$('swap-btn').click();
  await settle();
  assert.equal(app.$('answer-waze').href, BKK.wazeUrl(a));
});

test('app: below 900px map mounts directly under answer card, supports Bigger map toggle, and calls invalidateSize', async () => {
  const html = fs.readFileSync(path.resolve(__dirname, '../index.html'), 'utf8');
  assert.ok(
    html.indexOf('id="mobile-map-slot"') > html.indexOf('id="answer-section"') &&
    html.indexOf('id="mobile-map-slot"') < html.indexOf('id="wait-section"'),
    'mobile-map-slot sits directly after answer card and before Go now or wait'
  );

  const app = bootApp({
    innerWidth: 390,
    fetch: routesFetch([osrmRoute(4000, 480, 'Ratchawithi Rd')]),
  });
  await settle();

  assert.equal(app.$('map-pane').parentNode, app.$('mobile-map-slot'), 'map mounts in mobile slot below 900px');
  const beforeToggle = app.mapObj.invalidateSizeCalls;
  app.$('map-expand-btn').click();
  assert.equal(app.$('map-pane').classList.contains('is-expanded'), true);
  assert.equal(app.$('map-expand-btn').getAttribute('aria-pressed'), 'true');
  assert.ok(app.mapObj.invalidateSizeCalls > beforeToggle, 'expand toggle calls invalidateSize()');

  // Plan fits bounds on mobile
  const beforeFit = app.mapObj.fitBoundsCalls;
  app.pickSaved('from', 0);
  app.pickSaved('to', 2);
  app.submit();
  await settle();
  assert.ok(app.mapObj.fitBoundsCalls > beforeFit, 'planning fits route bounds');

  // Resize to desktop (>= 900px) -> moves map back to app-shell, resets expanded, calls invalidateSize
  const beforeResize = app.mapObj.invalidateSizeCalls;
  app.resize(1280);
  assert.equal(app.$('map-pane').parentNode, app.$('app-shell'));
  assert.equal(app.$('map-pane').classList.contains('is-expanded'), false);
  assert.ok(app.mapObj.invalidateSizeCalls > beforeResize);
});

test('dedupePlaces collapses same-name same-type places within 300 m, keeps distinct ones', () => {
  const B = require('../core.js');
  const items = [
    { name: 'ICONSIAM', typeLabel: 'Mall', lat: 13.7268, lon: 100.5103 },
    { name: 'iconsiam ', typeLabel: 'Mall', lat: 13.7270, lon: 100.5105 },   // same mall, ~30 m
    { name: 'Asok', typeLabel: 'Station', lat: 13.7370, lon: 100.5604 },
    { name: 'Asok', typeLabel: 'Station', lat: 13.7372, lon: 100.5606 },     // second platform
    { name: 'Asok', typeLabel: 'Station', lat: 13.7600, lon: 100.5604 },     // ~2.5 km away: keep
    { name: 'ICONSIAM', typeLabel: 'Place', lat: 13.7268, lon: 100.5103 },   // different type: keep
  ];
  const out = B.dedupePlaces(items);
  assert.deepEqual(out.map(i => i.name + '/' + i.typeLabel + '/' + i.lat), [
    'ICONSIAM/Mall/13.7268', 'Asok/Station/13.737', 'Asok/Station/13.76', 'ICONSIAM/Place/13.7268',
  ]);
  assert.deepEqual(B.dedupePlaces(null), []);
});
