/* Bangkok Drive Planner — Pure Core Logic (no DOM)
 * Works in browser (window.BKK) and Node (module.exports).
 *
 * Data basis: iTIC October 2026 monthly average, city-wide mean across 1,498 segments.
 * Not live, not road-specific. Data window: 05:00–23:00 (hours 5..23).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (typeof root !== 'undefined' && root) {
    root.BKK = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const BASIS_TEXT =
    'Basis: iTIC October 2026 monthly average, city-wide mean across 1,498 segments. Not live, not road-specific.';

  const OUTSIDE_BASIS_TEXT =
    'Outside Bangkok: OSRM empty-road time, no traffic data.';

  const NO_DATA_OUTSIDE_TEXT =
    'No iTIC speed data outside Bangkok — empty-road time from OSRM, real traffic will be slower.';

  const NO_DATA_REASON = 'No iTIC data for 00:00–04:59';

  const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const HOURS = [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23];

  // Greater Bangkok bounding box (same viewbox as Nominatim): lon 100.30–100.95, lat 13.45–14.10
  const BKK_BOX = {
    west: 100.30,
    north: 14.10,
    east: 100.95,
    south: 13.45,
  };
  const VIEWBOX = BKK_BOX;

  // Copied verbatim from data/bangkok-week-speed-data.csv (hours 05:00–23:00, km/h)
  const SPEED = {
    Mon: [31.2, 23.5, 17.7, 16.5, 17.9, 17.6, 17.9, 17.4, 17.9, 17.6, 17.3, 15.1, 11.6, 10.3, 13.0, 18.2, 22.9, 21.5, 25.4],
    Tue: [32.8, 24.7, 16.4, 16.0, 15.8, 15.0, 14.7, 14.8, 15.1, 14.5, 15.5, 13.3, 11.1, 10.7, 13.5, 18.8, 21.3, 21.8, 24.2],
    Wed: [32.7, 24.2, 17.4, 15.5, 16.3, 15.7, 16.5, 16.7, 16.8, 16.5, 14.2, 11.9, 9.6, 9.8, 13.1, 16.9, 21.0, 21.8, 23.5],
    Thu: [32.1, 23.9, 16.9, 15.5, 15.9, 14.2, 14.7, 15.2, 16.2, 15.5, 14.0, 11.4, 9.7, 9.7, 12.5, 15.3, 18.6, 20.2, 22.5],
    Fri: [31.9, 25.3, 17.7, 16.6, 17.4, 16.2, 16.3, 15.9, 15.0, 13.2, 11.9, 11.0, 9.4, 8.9, 11.2, 13.5, 17.2, 18.4, 22.4],
    Sat: [34.1, 29.9, 27.4, 24.0, 20.5, 15.8, 13.8, 14.0, 14.4, 14.8, 15.0, 14.0, 12.6, 13.8, 17.9, 20.4, 20.8, 20.4, 22.5],
    Sun: [33.9, 30.8, 26.1, 23.2, 21.5, 19.1, 17.2, 17.4, 16.9, 16.2, 16.1, 14.7, 14.5, 15.3, 17.4, 20.5, 21.8, 21.0, 23.2],
  };

  // Resolved via Nominatim on 3 Dec 2026 (no guessed coordinates)
  const PRESETS = [
    {
      id: 'preset-phaya-thai',
      name: 'BTS Phaya Thai',
      lat: 13.7569644,
      lon: 100.5338214,
      preset: true,
      source: 'Nominatim q="Phaya Thai station" -> OSM node/5388610344 (BTS N2, Phaya Thai Rd)',
    },
    {
      id: 'preset-ran-mon',
      name: 'ร้านมล (Ran Mon) (street-level)',
      lat: 13.7757059,
      lon: 100.5242598,
      preset: true,
      source: 'Nominatim q="40 Sukhantharam Rd Dusit Bangkok" -> OSM way/626322077 (Sukhantharam Rd, Dusit; shop not in OSM)',
    },
    {
      id: 'preset-big-su',
      name: 'Big Su Beef Noodle',
      lat: 13.7803173,
      lon: 100.5206759,
      preset: true,
      source: 'Nominatim q="Big Su" -> OSM node/13279414101 (ก๋วยเตี๋ยวเนื้อราชวัตรบิ๊กสุ, 1236 Nakhon Chaisi Rd, Dusit)',
    },
  ];

  const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000;

  // Intl formatter for Asia/Bangkok — independent of host OS/JS timezone
  const bkkFormatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Bangkok',
    weekday: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });

  function bangkokParts(date) {
    const d = date instanceof Date ? date : new Date(date);
    const parts = bkkFormatter.formatToParts(d);
    const map = {};
    for (let i = 0; i < parts.length; i++) {
      map[parts[i].type] = parts[i].value;
    }
    let hour = parseInt(map.hour, 10);
    if (hour === 24) hour = 0;
    return {
      year: parseInt(map.year, 10),
      month: parseInt(map.month, 10),
      day: parseInt(map.day, 10),
      dayName: map.weekday,
      hour,
      minute: parseInt(map.minute, 10),
      second: parseInt(map.second, 10),
    };
  }

  /**
   * Parse "YYYY-MM-DD HH:MM:SS" (Bangkok UTC+7) into a Date object.
   * Returns null if invalid.
   */
  function parseBangkokTimestamp(str) {
    if (!str || typeof str !== 'string') return null;
    const m = str.trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/);
    if (!m) return null;
    const year = parseInt(m[1], 10);
    const month = parseInt(m[2], 10);
    const day = parseInt(m[3], 10);
    const hour = m[4] ? parseInt(m[4], 10) : 0;
    const minute = m[5] ? parseInt(m[5], 10) : 0;
    const second = m[6] ? parseInt(m[6], 10) : 0;
    return new Date(Date.UTC(year, month - 1, day, hour - 7, minute, second));
  }

  /**
   * Construct a Date in Asia/Bangkok matching the requested weekday + HH:MM
   * on or after baseDate's Bangkok calendar date (within the next 0..6 days).
   */
  function bangkokDateForDayTime(dayName, hour, minute, baseDate) {
    const targetIdx = DAYS.indexOf(dayName);
    if (targetIdx === -1) return null;
    const ref = bangkokParts(baseDate || new Date());
    const refIdx = DAYS.indexOf(ref.dayName);
    const deltaDays = (targetIdx - refIdx + 7) % 7;
    return new Date(Date.UTC(ref.year, ref.month - 1, ref.day + deltaDays, hour - 7, minute || 0, 0));
  }

  /**
   * Mean city-wide speed (km/h) for dayName ('Mon'..'Sun') and hour (5..23).
   * Returns null outside 5..23 or for invalid dayName.
   */
  function speedAt(dayName, hour) {
    const row = SPEED[dayName];
    if (!row) return null;
    if (!Number.isInteger(hour) || hour < 5 || hour > 23) return null;
    return row[hour - 5];
  }

  /**
   * Congestion band label and colour from speed (km/h).
   * >= 25: Light (green)
   * 18–<25: Moderate (amber)
   * 12–<18: Heavy (orange)
   * < 12: Severe (red)
   */
  function band(speedKmh) {
    if (speedKmh == null || !Number.isFinite(speedKmh)) {
      return { key: 'nodata', label: 'No data', color: '#6b7280' };
    }
    if (speedKmh >= 25) {
      return { key: 'light', label: 'Light', color: '#16a34a' };
    }
    if (speedKmh >= 18) {
      return { key: 'moderate', label: 'Moderate', color: '#d97706' };
    }
    if (speedKmh >= 12) {
      return { key: 'heavy', label: 'Heavy', color: '#ea580c' };
    }
    return { key: 'severe', label: 'Severe', color: '#dc2626' };
  }

  /**
   * Walk distanceKm through hourly Bangkok speed buckets (step function, no interpolation).
   * Returns { ok: true, minutes, segments: [{ day, hour, speed, km, minutes }] }
   * or { ok: false, reason } if any part of the trip falls in 00:00–04:59.
   */
  function tripMinutes(distanceKm, departDate) {
    if (!Number.isFinite(distanceKm) || distanceKm < 0) {
      return { ok: false, reason: 'Invalid distance' };
    }
    const startDate = departDate instanceof Date ? departDate : new Date(departDate);
    if (Number.isNaN(startDate.getTime())) {
      return { ok: false, reason: 'Invalid departure time' };
    }

    let tMs = startDate.getTime();
    let remainingKm = distanceKm;
    let totalMin = 0;
    const segments = [];

    // Zero-distance check: still validate data window at departure
    if (remainingKm === 0) {
      const p = bangkokParts(new Date(tMs));
      const spd = speedAt(p.dayName, p.hour);
      if (spd === null) return { ok: false, reason: NO_DATA_REASON };
      return { ok: true, minutes: 0, segments: [] };
    }

    // Safety cap: max 48 buckets so malformed huge distances cannot loop forever
    for (let guard = 0; guard < 48 && remainingKm > 1e-9; guard++) {
      const p = bangkokParts(new Date(tMs));
      const speed = speedAt(p.dayName, p.hour);
      if (speed === null) {
        return { ok: false, reason: NO_DATA_REASON };
      }

      // Exact milliseconds into current Bangkok hour (Thailand is fixed UTC+7, no DST)
      const msIntoHour = (((tMs + BANGKOK_OFFSET_MS) % 3600000) + 3600000) % 3600000;
      const msToNextHour = 3600000 - msIntoHour;
      const minToNextHour = msToNextHour / 60000;
      const maxKm = speed * (minToNextHour / 60);

      if (remainingKm <= maxKm + 1e-12) {
        const mins = (remainingKm / speed) * 60;
        segments.push({
          day: p.dayName,
          hour: p.hour,
          speed,
          km: remainingKm,
          minutes: mins,
        });
        totalMin += mins;
        remainingKm = 0;
      } else {
        segments.push({
          day: p.dayName,
          hour: p.hour,
          speed,
          km: maxKm,
          minutes: minToNextHour,
        });
        totalMin += minToNextHour;
        remainingKm -= maxKm;
        tMs += msToNextHour;
      }
    }

    if (remainingKm > 1e-9) {
      return { ok: false, reason: NO_DATA_REASON };
    }

    return { ok: true, minutes: totalMin, segments };
  }

  /**
   * Buffer minutes: ceil(predicted * 1.3 / 5) * 5 - predicted.
   * For predicted = 17 min, returns 8 (total 25 min).
   */
  function bufferMinutes(predicted) {
    if (!Number.isFinite(predicted) || predicted <= 0) return 0;
    const total = Math.ceil((predicted * 1.3) / 5 - 1e-12) * 5;
    return total - predicted;
  }

  /**
   * Search back from arriveDate in 5-minute steps for the latest departure
   * where departure + tripMinutes + buffer <= arriveDate.
   */
  function leaveBy(distanceKm, arriveDate) {
    const arrDate = arriveDate instanceof Date ? arriveDate : new Date(arriveDate);
    if (Number.isNaN(arrDate.getTime())) {
      return { ok: false, reason: 'Invalid arrival time' };
    }
    const arrParts = bangkokParts(arrDate);
    if (arrParts.hour < 5) {
      return { ok: false, reason: NO_DATA_REASON };
    }

    const arriveMs = arrDate.getTime();
    const startStep = distanceKm === 0 ? 0 : 1;
    const maxSteps = 19 * 12; // 19 hours max within 05:00–23:59

    for (let step = startStep; step <= maxSteps; step++) {
      const departMs = arriveMs - step * 5 * 60000;
      const depDate = new Date(departMs);
      const depParts = bangkokParts(depDate);
      if (depParts.hour < 5) {
        return { ok: false, reason: NO_DATA_REASON };
      }

      const trip = tripMinutes(distanceKm, depDate);
      if (!trip.ok) {
        continue;
      }

      const buf = bufferMinutes(trip.minutes);
      const totalMin = trip.minutes + buf;
      if (departMs + totalMin * 60000 <= arriveMs + 1e-6) {
        return {
          ok: true,
          departDate: depDate,
          minutes: trip.minutes,
          buffer: buf,
          totalMinutes: totalMin,
          segments: trip.segments,
        };
      }
    }

    return { ok: false, reason: NO_DATA_REASON };
  }

  // Fixed Monday 2026-10-05 reference week in Bangkok for deterministic departureCurve
  const REF_MON_DAY = 5;

  /**
   * For each hour 5..23 on dayName, compute tripMinutes departing at HH:00.
   * Returns { day, hours: [...], bestIndex, worstIndex, bestHour, worstHour }.
   * Entries where the trip runs past 23:59 (into 00:00–04:59) are null.
   */
  function departureCurve(distanceKm, dayName) {
    const dayIdx = DAYS.indexOf(dayName);
    if (dayIdx === -1) {
      throw new Error('Invalid dayName: ' + dayName);
    }

    const entries = [];
    let bestIndex = -1;
    let worstIndex = -1;
    let bestMin = Infinity;
    let worstMin = -Infinity;

    for (let i = 0; i < HOURS.length; i++) {
      const hour = HOURS[i];
      // 2026-10-05 is Monday; UTC hour = hour - 7 for Asia/Bangkok
      const departDate = new Date(Date.UTC(2026, 9, REF_MON_DAY + dayIdx, hour - 7, 0, 0));
      const res = tripMinutes(distanceKm, departDate);
      if (!res.ok) {
        entries.push(null);
      } else {
        const spd = speedAt(dayName, hour);
        entries.push({
          hour,
          speed: spd,
          minutes: res.minutes,
          band: band(spd),
        });
        if (res.minutes < bestMin) {
          bestMin = res.minutes;
          bestIndex = i;
        }
        if (res.minutes > worstMin) {
          worstMin = res.minutes;
          worstIndex = i;
        }
      }
    }

    return {
      day: dayName,
      hours: entries,
      bestIndex,
      worstIndex,
      bestHour: bestIndex >= 0 ? HOURS[bestIndex] : null,
      worstHour: worstIndex >= 0 ? HOURS[worstIndex] : null,
    };
  }

  function formatBangkokHHMM(date, roundToMinute) {
    const d0 = date instanceof Date ? date : new Date(date);
    const d = roundToMinute ? new Date(Math.round(d0.getTime() / 60000) * 60000) : d0;
    const p = bangkokParts(d);
    return String(p.hour).padStart(2, '0') + ':' + String(p.minute).padStart(2, '0');
  }

  /**
   * "Go now or wait?" advisor.
   * Evaluates tripMinutes(distanceKm, fromDate + offset) for each offset (in minutes).
   * Options falling in 00:00–04:59 get ok:false and are excluded from best.
   * Ties in lowest minutes pick the earliest option.
   * Optional opts: { outEmptyMin } for mixed trips (Bangkok part + outside-Bangkok empty-road minutes).
   */
  function waitAdvice(distanceKm, fromDate, offsets, opts) {
    let offs = [0, 30, 60, 90, 120];
    let optionsObj = opts || null;
    if (Array.isArray(offsets) && offsets.length > 0) {
      offs = offsets;
    } else if (offsets && typeof offsets === 'object' && !Array.isArray(offsets)) {
      optionsObj = offsets;
    }

    const outEmptyMin =
      optionsObj && Number.isFinite(optionsObj.outEmptyMin) && optionsObj.outEmptyMin > 0
        ? optionsObj.outEmptyMin
        : 0;
    const isMixed = outEmptyMin > 0;

    const baseDate = fromDate instanceof Date ? fromDate : new Date(fromDate);
    const baseMs = baseDate.getTime();

    const options = [];
    let best = -1;

    for (let i = 0; i < offs.length; i++) {
      const offsetMin = offs[i];
      const depart = new Date(baseMs + offsetMin * 60000);
      const depParts = bangkokParts(depart);
      const spd = speedAt(depParts.dayName, depParts.hour);
      const b = band(spd);
      const trip = tripMinutes(distanceKm, depart);

      if (trip.ok) {
        const exitBkk = new Date(depart.getTime() + trip.minutes * 60000);
        const arrive = isMixed ? new Date(exitBkk.getTime() + outEmptyMin * 60000) : exitBkk;
        const entry = {
          offsetMin,
          depart,
          minutes: trip.minutes,
          arrive,
          speedAtDepart: spd,
          band: b,
          ok: true,
        };
        if (isMixed) {
          entry.exitBkk = exitBkk;
        }
        options.push(entry);
        if (best === -1 || trip.minutes < options[best].minutes - 1e-12) {
          best = i;
        }
      } else {
        const entry = {
          offsetMin,
          depart,
          minutes: null,
          arrive: null,
          speedAtDepart: spd,
          band: spd == null ? band(null) : b,
          ok: false,
        };
        if (isMixed) {
          entry.exitBkk = null;
        }
        options.push(entry);
      }
    }

    if (!options[0] || !options[0].ok) {
      return {
        options,
        best,
        savedMin: 0,
        verdict: 'nodata',
        text: 'No iTIC data for 00:00–04:59 — check the live map.',
      };
    }

    const savedMin = options[0].minutes - options[best].minutes;
    if (savedMin < 5) {
      return {
        options,
        best,
        savedMin,
        verdict: 'go',
        text: 'Go now — waiting saves less than 5 min.',
      };
    }

    const waitUntil = formatBangkokHHMM(options[best].depart, false);
    const savedWhole = Math.round(savedMin);
    const arrBest = formatBangkokHHMM(options[best].arrive, true);
    const arrNow = formatBangkokHHMM(options[0].arrive, true);

    let text;
    if (isMixed) {
      const exitBest = formatBangkokHHMM(options[best].exitBkk, true);
      const exitNow = formatBangkokHHMM(options[0].exitBkk, true);
      text =
        'Wait until ' + waitUntil + ' - saves ' + savedWhole + ' min in Bangkok traffic (leave Bangkok ' +
        exitBest + ' instead of ' + exitNow + '; arrive about ' + arrBest + ' instead of ' + arrNow + ').';
    } else {
      text =
        'Wait until ' + waitUntil + ' — saves ' + savedWhole + ' min (arrive ' +
        arrBest + ' instead of ' + arrNow + ').';
    }

    return {
      options,
      best,
      savedMin,
      verdict: 'wait',
      text,
    };
  }

  /**
   * Check whether a (lat, lon) point lies inside BKK_BOX (or a custom box).
   */
  function isInBkkBox(lat, lon, box) {
    const b = box || BKK_BOX;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
    return lat >= b.south && lat <= b.north && lon >= b.west && lon <= b.east;
  }

  /**
   * Compute the geometric midpoint along an OSRM step's GeoJSON LineString.
   * Falls back to maneuver.location if geometry is absent.
   */
  function stepMidpoint(step) {
    const coords =
      step && step.geometry && Array.isArray(step.geometry.coordinates)
        ? step.geometry.coordinates
        : null;

    if (coords && coords.length === 1) {
      return { lon: coords[0][0], lat: coords[0][1] };
    }

    if (coords && coords.length >= 2) {
      const segLens = [];
      let totalLen = 0;
      const rad = Math.PI / 180;
      for (let i = 0; i < coords.length - 1; i++) {
        const lonA = coords[i][0];
        const latA = coords[i][1];
        const lonB = coords[i + 1][0];
        const latB = coords[i + 1][1];
        const cosLat = Math.cos(((latA + latB) / 2) * rad);
        const len = Math.hypot((lonB - lonA) * cosLat, latB - latA);
        segLens.push(len);
        totalLen += len;
      }
      if (totalLen <= 0) {
        return { lon: coords[0][0], lat: coords[0][1] };
      }
      const half = totalLen / 2;
      let acc = 0;
      for (let i = 0; i < segLens.length; i++) {
        if (acc + segLens[i] >= half && segLens[i] > 0) {
          const t = (half - acc) / segLens[i];
          return {
            lon: coords[i][0] + t * (coords[i + 1][0] - coords[i][0]),
            lat: coords[i][1] + t * (coords[i + 1][1] - coords[i][1]),
          };
        }
        acc += segLens[i];
      }
      const last = coords[coords.length - 1];
      return { lon: last[0], lat: last[1] };
    }

    if (step && step.maneuver && Array.isArray(step.maneuver.location) && step.maneuver.location.length >= 2) {
      return { lon: step.maneuver.location[0], lat: step.maneuver.location[1] };
    }
    return null;
  }

  /**
   * Split an OSRM route into Greater Bangkok vs outside-Bangkok portions.
   * Walks legs[].steps[]; a step counts as Bangkok if its geometry midpoint is inside BKK_BOX.
   * Returns { bkkKm, outKm, outEmptyMin } where outEmptyMin is sum of OSRM duration for outside steps (minutes).
   */
  function splitRoute(osrmRoute) {
    let bkkMeters = 0;
    let outMeters = 0;
    let outSeconds = 0;

    const legs = osrmRoute && Array.isArray(osrmRoute.legs) ? osrmRoute.legs : [];
    for (let i = 0; i < legs.length; i++) {
      const steps = Array.isArray(legs[i].steps) ? legs[i].steps : [];
      for (let j = 0; j < steps.length; j++) {
        const step = steps[j];
        const dist = Number.isFinite(step.distance) ? step.distance : 0;
        const dur = Number.isFinite(step.duration) ? step.duration : 0;
        const mid = stepMidpoint(step);
        if (mid && isInBkkBox(mid.lat, mid.lon, BKK_BOX)) {
          bkkMeters += dist;
        } else {
          outMeters += dist;
          outSeconds += dur;
        }
      }
    }

    return {
      bkkKm: bkkMeters / 1000,
      outKm: outMeters / 1000,
      outEmptyMin: outSeconds / 60,
    };
  }

  /**
   * Estimate trip duration from a splitRoute() result at departDate.
   * - All inside Bangkok: iTIC tripMinutes(bkkKm, departDate)
   * - Mixed: iTIC tripMinutes(bkkKm, departDate) + outEmptyMin
   * - All outside Bangkok: outEmptyMin only (no iTIC speed data)
   */
  function tripEstimate(split, departDate) {
    const bkkKm = split && Number.isFinite(split.bkkKm) ? split.bkkKm : 0;
    const outKm = split && Number.isFinite(split.outKm) ? split.outKm : 0;
    const outEmptyMin = split && Number.isFinite(split.outEmptyMin) ? split.outEmptyMin : 0;

    if (bkkKm <= 1e-6) {
      return {
        kind: 'outside',
        ok: true,
        bkkMinutes: 0,
        outMinutes: outEmptyMin,
        totalMinutes: outEmptyMin,
        minutes: outEmptyMin,
        segments: [],
      };
    }

    const kind = outKm <= 1e-6 ? 'bangkok' : 'mixed';
    const bkkRes = tripMinutes(bkkKm, departDate);
    if (!bkkRes.ok) {
      return {
        kind,
        ok: false,
        reason: bkkRes.reason,
        bkkMinutes: null,
        outMinutes: outEmptyMin,
        totalMinutes: null,
        minutes: null,
        segments: [],
      };
    }

    const totalMinutes = bkkRes.minutes + (kind === 'mixed' ? outEmptyMin : 0);
    return {
      kind,
      ok: true,
      bkkMinutes: bkkRes.minutes,
      outMinutes: kind === 'mixed' ? outEmptyMin : 0,
      totalMinutes,
      minutes: totalMinutes,
      segments: bkkRes.segments,
    };
  }

  /**
   * Distance in meters from point (latP, lonP) to segment (latA, lonA)-(latB, lonB)
   * using local equirectangular projection.
   */
  function pointToSegmentMeters(latP, lonP, latA, lonA, latB, lonB) {
    const R = 6371000;
    const rad = Math.PI / 180;
    const cosLat = Math.cos(latP * rad);

    const ax = (lonA - lonP) * rad * R * cosLat;
    const ay = (latA - latP) * rad * R;
    const bx = (lonB - lonP) * rad * R * cosLat;
    const by = (latB - latP) * rad * R;

    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;

    let u = 0;
    if (lenSq > 0) {
      u = -(ax * dx + ay * dy) / lenSq;
      if (u < 0) u = 0;
      else if (u > 1) u = 1;
    }

    const cx = ax + u * dx;
    const cy = ay + u * dy;
    return Math.hypot(cx, cy);
  }

  /**
   * Check whether an incident is active at date (start <= t <= stop).
   */
  function isIncidentActive(incident, date) {
    const tMs = (date instanceof Date ? date : new Date(date)).getTime();
    if (Number.isNaN(tMs)) return false;
    const start = parseBangkokTimestamp(incident.start);
    const stop = parseBangkokTimestamp(incident.stop);
    if (!start) return false;
    if (tMs < start.getTime()) return false;
    if (stop && tMs > stop.getTime()) return false;
    return true;
  }

  /**
   * Check whether an incident falls within the Bangkok viewbox.
   */
  function isIncidentInViewbox(incident, viewbox) {
    const vb = viewbox || VIEWBOX;
    const lat = parseFloat(incident.latitude);
    const lon = parseFloat(incident.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
    return lat >= vb.south && lat <= vb.north && lon >= vb.west && lon <= vb.east;
  }

  /**
   * Filter incidents active at departDate within maxMeters of routeCoords.
   * routeCoords: array of GeoJSON [lon, lat] pairs (OSRM format) or { lat, lon } objects.
   */
  function incidentsNearRoute(incidents, routeCoords, departDate, maxMeters) {
    const threshold = maxMeters == null ? 200 : maxMeters;
    if (!Array.isArray(incidents) || !Array.isArray(routeCoords) || routeCoords.length === 0) {
      return [];
    }

    const pts = routeCoords.map(function (c) {
      if (Array.isArray(c)) return { lon: c[0], lat: c[1] };
      return { lon: c.lon, lat: c.lat };
    });

    const matches = [];
    for (let i = 0; i < incidents.length; i++) {
      const inc = incidents[i];
      if (!isIncidentActive(inc, departDate)) continue;

      const latP = parseFloat(inc.latitude);
      const lonP = parseFloat(inc.longitude);
      if (!Number.isFinite(latP) || !Number.isFinite(lonP)) continue;

      let minDist = Infinity;
      if (pts.length === 1) {
        minDist = pointToSegmentMeters(latP, lonP, pts[0].lat, pts[0].lon, pts[0].lat, pts[0].lon);
      } else {
        for (let j = 0; j < pts.length - 1; j++) {
          const d = pointToSegmentMeters(latP, lonP, pts[j].lat, pts[j].lon, pts[j + 1].lat, pts[j + 1].lon);
          if (d < minDist) minDist = d;
        }
      }

      if (minDist <= threshold) {
        matches.push(Object.assign({}, inc, { distanceMeters: Math.round(minDist) }));
      }
    }

    matches.sort(function (a, b) {
      return a.distanceMeters - b.distanceMeters;
    });
    return matches;
  }

  /**
   * Rank routes: fewest active incidents first, then lowest iTIC minutes
   * (falling back to empty-road OSRM minutes / distance if iTIC minutes are null).
   * Returns a new sorted array.
   */
  function rankRoutes(routes) {
    if (!Array.isArray(routes)) return [];
    return routes.slice().sort(function (a, b) {
      const incA = Array.isArray(a.incidents) ? a.incidents.length : (a.incidentCount || 0);
      const incB = Array.isArray(b.incidents) ? b.incidents.length : (b.incidentCount || 0);
      if (incA !== incB) return incA - incB;

      const minA = Number.isFinite(a.iticMinutes) ? a.iticMinutes : Infinity;
      const minB = Number.isFinite(b.iticMinutes) ? b.iticMinutes : Infinity;
      if (minA !== minB) return minA - minB;

      const osrmA = Number.isFinite(a.osrmMinutes) ? a.osrmMinutes : (a.distanceKm || Infinity);
      const osrmB = Number.isFinite(b.osrmMinutes) ? b.osrmMinutes : (b.distanceKm || Infinity);
      return osrmA - osrmB;
    });
  }

  /**
   * Extract the N longest named roads from OSRM legs/steps, summed by distance.
   */
  function topRoadsFromSteps(legs, count) {
    const limit = count == null ? 3 : count;
    const totals = new Map();
    if (Array.isArray(legs)) {
      for (let i = 0; i < legs.length; i++) {
        const steps = legs[i].steps || [];
        for (let j = 0; j < steps.length; j++) {
          const name = (steps[j].name || '').trim();
          if (!name) continue;
          totals.set(name, (totals.get(name) || 0) + (steps[j].distance || 0));
        }
      }
    }
    return Array.from(totals.entries())
      .sort(function (a, b) {
        return b[1] - a[1];
      })
      .slice(0, limit)
      .map(function (entry) {
        return entry[0];
      });
  }

  return {
    BASIS_TEXT,
    OUTSIDE_BASIS_TEXT,
    NO_DATA_OUTSIDE_TEXT,
    NO_DATA_REASON,
    DAYS,
    HOURS,
    BKK_BOX,
    VIEWBOX,
    SPEED,
    PRESETS,
    bangkokParts,
    formatBangkokHHMM,
    parseBangkokTimestamp,
    bangkokDateForDayTime,
    speedAt,
    band,
    tripMinutes,
    bufferMinutes,
    leaveBy,
    departureCurve,
    waitAdvice,
    isInBkkBox,
    stepMidpoint,
    splitRoute,
    tripEstimate,
    pointToSegmentMeters,
    isIncidentActive,
    isIncidentInViewbox,
    incidentsNearRoute,
    rankRoutes,
    topRoadsFromSteps,
  };
});
