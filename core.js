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

  // Thai public holidays (Bank of Thailand financial-institution holidays, which follow the
  // official public-holiday list incl. substitution days). On a weekday holiday Bangkok traffic
  // behaves much more like a weekend, so the weekday iTIC averages overstate congestion.
  // Sources: Bank of Thailand 2026 / 2027 holiday announcements (2027 list: 18 days).
  // Coverage ends HOLIDAYS_UNTIL — extend the table each year.
  const HOLIDAYS_UNTIL = '2027-12-31';
  const PUBLIC_HOLIDAYS = {
    '2026-12-05': "King Bhumibol's Birthday, National Day & Father's Day",
    '2026-12-07': "Substitute for King Bhumibol's Birthday (5 Dec)",
    '2026-12-10': 'Constitution Day',
    '2026-12-31': "New Year's Eve",
    '2027-01-01': "New Year's Day",
    '2027-02-22': 'Substitute for Makha Bucha Day (21 Feb)',
    '2027-04-06': 'Chakri Memorial Day',
    '2027-04-13': 'Songkran',
    '2027-04-14': 'Songkran',
    '2027-04-15': 'Songkran',
    '2027-05-03': 'Substitute for Labour Day (1 May)',
    '2027-05-04': 'Coronation Day',
    '2027-05-20': 'Visakha Bucha Day',
    '2027-06-03': "Queen Suthida's Birthday",
    '2027-07-19': 'Substitute for Asalha Bucha Day (18 Jul)',
    '2027-07-28': "King's Birthday",
    '2027-08-12': "Queen Mother's Birthday & Mother's Day",
    '2027-10-13': 'King Bhumibol Memorial Day',
    '2027-10-25': 'Substitute for Chulalongkorn Day (23 Oct)',
    '2027-12-06': "Substitute for King Bhumibol's Birthday (5 Dec)",
    '2027-12-10': 'Constitution Day',
    '2027-12-31': "New Year's Eve",
  };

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
   * Returns null if invalid, including impossible calendar values such as the
   * MySQL-style zero date "0000-00-00 00:00:00" or "2026-02-30" (which Date.UTC
   * would otherwise silently roll over into a different, wrong date).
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
    if (year < 1000 || month < 1 || month > 12 || day < 1) return null;
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    if (day > daysInMonth || hour > 23 || minute > 59 || second > 59) return null;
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

  /** 'YYYY-MM-DD' of a date's Bangkok calendar day. */
  function bangkokDateKey(date) {
    const p = bangkokParts(date instanceof Date ? date : new Date(date));
    return p.year + '-' + String(p.month).padStart(2, '0') + '-' + String(p.day).padStart(2, '0');
  }

  /**
   * Thai public holiday on date's Bangkok calendar day, or null.
   * Returns { key, name, weekday } where weekday is true for Mon–Fri (the case where the
   * weekday iTIC averages are misleading).
   */
  function publicHolidayOn(date) {
    const d = date instanceof Date ? date : new Date(date);
    if (Number.isNaN(d.getTime())) return null;
    const key = bangkokDateKey(d);
    const name = PUBLIC_HOLIDAYS[key];
    if (!name) return null;
    const dayName = bangkokParts(d).dayName;
    return { key, name, weekday: dayName !== 'Sat' && dayName !== 'Sun' };
  }

  /**
   * Display text for a Longdo/iTIC incident: English when the feed provides it, Thai otherwise.
   * Returns { title, titleTh, description } (titleTh only when it differs from title).
   */
  function incidentText(inc) {
    const clean = function (s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); };
    const th = clean(inc && inc.title);
    const en = clean(inc && inc.title_en);
    const descEn = clean(inc && inc.description_en);
    const descTh = clean(inc && inc.description);
    const title = en || th;
    return {
      title,
      titleTh: en && th && th !== en ? th : '',
      description: descEn || descTh,
    };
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

  // Distinct traffic-band colours used in both light and dark modes.
  // White on #ea580c is only 3.56:1 (WCAG AA requires >= 4.5:1), so Light, Moderate
  // and Heavy use #000000 text (5.90–7.15:1) and Severe uses #ffffff (6.47:1).
  const BANDS = {
    light: { key: 'light', label: 'Light', color: '#16a34a', textColor: '#000000' },
    moderate: { key: 'moderate', label: 'Moderate', color: '#ca8a04', textColor: '#000000' },
    heavy: { key: 'heavy', label: 'Heavy', color: '#ea580c', textColor: '#000000' },
    severe: { key: 'severe', label: 'Severe', color: '#b91c1c', textColor: '#ffffff' },
    nodata: { key: 'nodata', label: 'No data', color: '#6b7280', textColor: '#ffffff' },
  };

  function relativeLuminance(hex) {
    const clean = String(hex || '').trim().replace(/^#/, '');
    if (!/^[0-9a-fA-F]{6}$/.test(clean)) return null;
    const vals = [0, 2, 4].map(function (i) {
      const s = parseInt(clean.slice(i, i + 2), 16) / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * vals[0] + 0.7152 * vals[1] + 0.0722 * vals[2];
  }

  /** WCAG 2.1 contrast ratio between two 6-digit hex colours (1..21), or null if invalid. */
  function contrastRatio(hexA, hexB) {
    const l1 = relativeLuminance(hexA);
    const l2 = relativeLuminance(hexB);
    if (l1 == null || l2 == null) return null;
    const hi = Math.max(l1, l2);
    const lo = Math.min(l1, l2);
    return (hi + 0.05) / (lo + 0.05);
  }

  /**
   * Congestion band label and colour from speed (km/h).
   * >= 25: Light (green)
   * 18–<25: Moderate (yellow)
   * 12–<18: Heavy (orange)
   * < 12: Severe (red)
   */
  function band(speedKmh) {
    if (speedKmh == null || !Number.isFinite(speedKmh)) {
      return Object.assign({}, BANDS.nodata);
    }
    if (speedKmh >= 25) {
      return Object.assign({}, BANDS.light);
    }
    if (speedKmh >= 18) {
      return Object.assign({}, BANDS.moderate);
    }
    if (speedKmh >= 12) {
      return Object.assign({}, BANDS.heavy);
    }
    return Object.assign({}, BANDS.severe);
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
   * opts.calibration: logged trips (see calibrationFactor); when given, minutes are the
   * model minutes x the learned factor and the buffer is computed on the adjusted minutes.
   */
  function leaveBy(distanceKm, arriveDate, opts) {
    const calTrips = opts && opts.calibration;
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

      const cal = calibrationAt(calTrips, depDate);
      const minutes = trip.minutes * (cal ? cal.factor : 1);
      const buf = bufferMinutes(minutes);
      const totalMin = minutes + buf;
      if (departMs + totalMin * 60000 <= arriveMs + 1e-6) {
        return {
          ok: true,
          departDate: depDate,
          minutes,
          modelMinutes: trip.minutes,
          calibration: cal,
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
   * The ONE duration formatter used for every displayed trip time (answer card, route cards,
   * "Go now or wait?" pills), so the same minutes can never be shown as two different numbers.
   */
  function formatDuration(mins) {
    const total = Math.max(1, Math.round(mins));
    if (total < 60) return total + ' min';
    const h = Math.floor(total / 60);
    const m = total % 60;
    return m > 0 ? h + ' h ' + m + ' min' : h + ' h';
  }

  // ---------- Personal route calibration ("learn from real trips") ----------
  //
  // The user logs how long a real drive took. Each logged trip stores the model's Bangkok
  // (iTIC) minutes, the outside-Bangkok empty-road minutes and the real minutes. The ratio
  //   (actual - outside) / model
  // says how much slower (or faster) the user's real traffic is than the city-wide model.
  // Trips are grouped by corridor (same From and To within CALIB_MATCH_METERS, direction
  // matters) and by hour band (weekday/weekend x time of day).

  const CALIB_MATCH_METERS = 1000;
  const CALIB_MAX_TRIPS = 30; // stored per corridor
  const CALIB_WINDOW = 10; // most recent trips used for the factor
  const CALIB_RATIO_MIN = 0.5;
  const CALIB_RATIO_MAX = 4;
  const CALIB_MAX_ACTUAL_MIN = 600;

  const CALIB_PERIODS = [
    { lo: 5, hi: 6, key: 'early', label: 'early morning' },
    { lo: 7, hi: 9, key: 'am', label: 'morning rush' },
    { lo: 10, hi: 15, key: 'mid', label: 'midday' },
    { lo: 16, hi: 19, key: 'pm', label: 'evening rush' },
    { lo: 20, hi: 23, key: 'eve', label: 'late evening' },
  ];

  /** Hour band of a date in Bangkok, e.g. 'wd-pm' (weekday evening rush) or 'we-mid'. */
  function calibrationBand(date) {
    const p = bangkokParts(date instanceof Date ? date : new Date(date));
    const dayType = p.dayName === 'Sat' || p.dayName === 'Sun' ? 'we' : 'wd';
    const period = CALIB_PERIODS.find(function (x) { return p.hour >= x.lo && p.hour <= x.hi; });
    return dayType + '-' + (period ? period.key : 'night');
  }

  function calibrationBandLabel(bandKey) {
    const parts = String(bandKey || '').split('-');
    const day = parts[0] === 'we' ? 'weekend' : 'weekday';
    const period = CALIB_PERIODS.find(function (x) { return x.key === parts[1]; });
    return day + ' ' + (period ? period.label : 'night');
  }

  function isValidPoint(p) {
    return Boolean(p) && Number.isFinite(p.lat) && Number.isFinite(p.lon);
  }

  function metersBetween(a, b) {
    return pointToSegmentMeters(a.lat, a.lon, b.lat, b.lon, b.lat, b.lon);
  }

  /** Parse what the user typed as real trip minutes. Whole minutes 1..600, else null. */
  function parseActualMinutes(input) {
    const s = String(input == null ? '' : input).trim();
    if (!/^\d+(\.\d+)?$/.test(s)) return null;
    const n = Math.round(parseFloat(s));
    return n >= 1 && n <= CALIB_MAX_ACTUAL_MIN ? n : null;
  }

  function sanitizeCalibrationTrip(t) {
    if (!t || typeof t.band !== 'string') return null;
    const modelMin = Number(t.modelMin);
    const outMin = t.outMin == null ? 0 : Number(t.outMin);
    const actualMin = Number(t.actualMin);
    if (!Number.isFinite(modelMin) || modelMin <= 0) return null;
    if (!Number.isFinite(outMin) || outMin < 0) return null;
    if (!Number.isFinite(actualMin) || actualMin <= 0) return null;
    return { band: t.band, modelMin, outMin, actualMin, at: Number.isFinite(t.at) ? t.at : 0 };
  }

  /** Sanitised deep copy of a calibration store (accepts the JSON string from localStorage). */
  function parseCalibrationStore(raw) {
    let data = raw;
    if (typeof raw === 'string') {
      try {
        data = JSON.parse(raw);
      } catch (_) {
        data = null;
      }
    }
    const out = { v: 1, corridors: [] };
    if (!data || !Array.isArray(data.corridors)) return out;
    data.corridors.forEach(function (c) {
      if (!c || !isValidPoint(c.from) || !isValidPoint(c.to) || !Array.isArray(c.trips)) return;
      const trips = c.trips.map(sanitizeCalibrationTrip).filter(Boolean).slice(-CALIB_MAX_TRIPS);
      if (trips.length === 0) return;
      out.corridors.push({
        from: { lat: c.from.lat, lon: c.from.lon },
        to: { lat: c.to.lat, lon: c.to.lon },
        trips,
      });
    });
    return out;
  }

  /** Closest stored corridor whose From AND To are both within maxMeters (same direction). */
  function findCalibrationCorridor(store, from, to, maxMeters) {
    const limit = maxMeters == null ? CALIB_MATCH_METERS : maxMeters;
    if (!store || !Array.isArray(store.corridors) || !isValidPoint(from) || !isValidPoint(to)) return null;
    let best = null;
    let bestD = Infinity;
    store.corridors.forEach(function (c) {
      if (!isValidPoint(c.from) || !isValidPoint(c.to)) return;
      const dFrom = metersBetween(from, c.from);
      const dTo = metersBetween(to, c.to);
      if (dFrom <= limit && dTo <= limit && dFrom + dTo < bestD) {
        best = c;
        bestD = dFrom + dTo;
      }
    });
    return best;
  }

  /** Logged trips for the corridor matching from -> to ([] when none). */
  function calibrationTripsFor(store, from, to) {
    const c = findCalibrationCorridor(store, from, to);
    return c ? c.trips.slice() : [];
  }

  /**
   * Add one real trip. trip = { band, modelMin, outMin, actualMin, at }.
   * Returns { ok, store } with a NEW store (input untouched), or { ok: false, reason, store }.
   */
  function logCalibrationTrip(store, from, to, trip) {
    const next = parseCalibrationStore(store);
    const clean = sanitizeCalibrationTrip(trip);
    if (!clean || clean.actualMin > CALIB_MAX_ACTUAL_MIN) {
      return { ok: false, reason: 'Invalid trip', store: next };
    }
    if (!isValidPoint(from) || !isValidPoint(to)) {
      return { ok: false, reason: 'Invalid places', store: next };
    }
    const hit = findCalibrationCorridor(next, from, to);
    if (hit) {
      hit.trips = hit.trips.concat([clean]).slice(-CALIB_MAX_TRIPS);
    } else {
      next.corridors.push({ from: { lat: from.lat, lon: from.lon }, to: { lat: to.lat, lon: to.lon }, trips: [clean] });
    }
    return { ok: true, store: next };
  }

  /** Forget every logged trip for the corridor matching from -> to. Returns a NEW store. */
  function resetCalibrationCorridor(store, from, to) {
    const next = parseCalibrationStore(store);
    const hit = findCalibrationCorridor(next, from, to);
    if (hit) {
      next.corridors = next.corridors.filter(function (c) { return c !== hit; });
    }
    return next;
  }

  /**
   * Multiplier for the model's Bangkok (iTIC) minutes, learned from logged trips.
   * Uses trips in the same hour band when there are any (scope 'band'), otherwise all trips on
   * the corridor (scope 'route'). The mean ratio is shrunk toward 1 (prior weight 1 for a band
   * match, 2 for the route-wide fallback) so one odd trip only moves the estimate part way.
   * Returns { factor, count, scope, band } or null when nothing is logged.
   */
  function calibrationFactor(trips, bandKey) {
    const valid = (Array.isArray(trips) ? trips : []).map(sanitizeCalibrationTrip).filter(Boolean);
    if (valid.length === 0) return null;
    const inBand = valid.filter(function (t) { return t.band === bandKey; });
    const scope = inBand.length > 0 ? 'band' : 'route';
    const use = (scope === 'band' ? inBand : valid).slice(-CALIB_WINDOW);
    const prior = scope === 'band' ? 1 : 2;
    let sum = 0;
    use.forEach(function (t) {
      const r = (t.actualMin - t.outMin) / t.modelMin;
      sum += Math.min(CALIB_RATIO_MAX, Math.max(CALIB_RATIO_MIN, r));
    });
    return { factor: (sum + prior) / (use.length + prior), count: use.length, scope, band: bandKey };
  }

  // Calibration for the Bangkok part starting at `date` (null when no trips were passed).
  function calibrationAt(trips, date) {
    if (!Array.isArray(trips) || trips.length === 0) return null;
    return calibrationFactor(trips, calibrationBand(date));
  }

  /** Google Maps driving directions URL with both endpoints as coordinates (null if invalid). */
  function googleMapsDirUrl(from, to) {
    if (!isValidPoint(from) || !isValidPoint(to)) return null;
    const ll = function (p) { return p.lat.toFixed(6) + ',' + p.lon.toFixed(6); };
    return 'https://www.google.com/maps/dir/?api=1&origin=' + ll(from) +
      '&destination=' + ll(to) + '&travelmode=driving';
  }

  /** Waze navigation URL for destination coordinates (null if invalid). */
  function wazeUrl(to) {
    if (!isValidPoint(to)) return null;
    return 'https://waze.com/ul?ll=' + to.lat.toFixed(6) + ',' + to.lon.toFixed(6) + '&navigate=yes';
  }

  // ---------- Search query parsing, Photon formatting, and recent places ----------

  // Longest prefixes first so สถานีรถไฟฟ้า matches before สถานีรถไฟ before สถานี.
  const STATION_PREFIX_RE = /^(?:สถานีรถไฟฟ้า|สถานีรถไฟ|สถานี|รถไฟฟ้า|airport\s*link|bts|mrt|arl|srt)\s*/i;
  const COORDS_RE = /^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/;

  /**
   * Parse a place search input into { kind, q, coords? }:
   * - 'station': starts with BTS/MRT/ARL/SRT/Airport Link/รถไฟฟ้า/สถานี/สถานีรถไฟฟ้า/สถานีรถไฟ
   *   (case-insensitive, optional space after). Returns remaining text as q, or kind:'empty' if none.
   * - 'coords': "lat, lon" inside Thailand (lat 5..21, lon 97..106).
   * - 'place': anything else, trimmed with whitespace collapsed.
   * - 'empty': blank input or station prefix with nothing after it.
   */
  function parseQuery(text) {
    const cleaned = String(text == null ? '' : text)
      .replace(/[\u200B\uFEFF]/g, '')
      .trim()
      .replace(/\s+/g, ' ');
    if (!cleaned) return { kind: 'empty', q: '' };

    const cm = cleaned.match(COORDS_RE);
    if (cm) {
      const lat = parseFloat(cm[1]);
      const lon = parseFloat(cm[2]);
      if (Number.isFinite(lat) && Number.isFinite(lon) && lat >= 5 && lat <= 21 && lon >= 97 && lon <= 106) {
        return { kind: 'coords', q: cleaned, coords: { lat, lon } };
      }
      return { kind: 'place', q: cleaned };
    }

    if (STATION_PREFIX_RE.test(cleaned)) {
      let rest = cleaned;
      while (STATION_PREFIX_RE.test(rest)) {
        rest = rest.replace(STATION_PREFIX_RE, '').trim();
      }
      if (!rest) return { kind: 'empty', q: '' };
      return { kind: 'station', q: rest };
    }

    return { kind: 'place', q: cleaned };
  }

  /** Build a Photon API URL biased to Greater Bangkok, optionally filtered to rail stations. */
  function photonUrl(q, opts) {
    const station = Boolean(opts && opts.station);
    return (
      'https://photon.komoot.io/api/?q=' + encodeURIComponent(String(q || '')) +
      (station ? '&osm_tag=railway:station' : '') +
      '&limit=10&lat=13.75&lon=100.52&bbox=100.30,13.45,100.95,14.10'
    );
  }

  /** Map OSM key/value to suggestion icon and short label. */
  function photonPlaceType(osmKey, osmValue) {
    const k = String(osmKey || '').toLowerCase();
    const v = String(osmValue || '').toLowerCase();
    if (k === 'railway' || k === 'public_transport' || v === 'train_station' || v === 'station') {
      return { icon: '🚆', label: 'Station' };
    }
    if (v === 'mall' || v === 'department_store' || v === 'shopping_centre') {
      return { icon: '🛍', label: 'Mall' };
    }
    if (v === 'hospital' || v === 'clinic' || v === 'doctors') {
      return { icon: '🏥', label: 'Hospital' };
    }
    if (
      v === 'restaurant' || v === 'cafe' || v === 'fast_food' ||
      v === 'food_court' || v === 'bar' || v === 'pub' || v === 'bakery'
    ) {
      return { icon: '🍜', label: 'Food' };
    }
    return { icon: '📍', label: 'Place' };
  }

  /** Normalize one GeoJSON feature from Photon into a suggestion item, or null if malformed. */
  /**
   * Collapse duplicate place suggestions: OSM often has several features for one place
   * (a mall's building + its shop node, a BTS station's two platforms). Two items are one
   * when they share a name (case/space-insensitive) and type label and sit within maxMeters.
   * Keeps the first (highest-ranked) occurrence. Pure.
   */
  function dedupePlaces(items, maxMeters) {
    const radius = maxMeters == null ? 300 : maxMeters;
    const kept = [];
    (Array.isArray(items) ? items : []).forEach(function (it) {
      if (!it) return;
      const key = String(it.name || '').toLowerCase().replace(/\s+/g, ' ').trim() + '|' + (it.typeLabel || '');
      const dup = kept.some(function (k) {
        const kKey = String(k.name || '').toLowerCase().replace(/\s+/g, ' ').trim() + '|' + (k.typeLabel || '');
        return kKey === key && metersBetween(k, it) <= radius;
      });
      if (!dup) kept.push(it);
    });
    return kept;
  }

  function formatPhotonFeature(feature) {
    const coords = feature && feature.geometry && Array.isArray(feature.geometry.coordinates)
      ? feature.geometry.coordinates
      : null;
    if (!coords || coords.length < 2) return null;
    const lon = Number(coords[0]);
    const lat = Number(coords[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;

    const props = (feature && feature.properties) || {};
    const name = String(props.name || props.street || props.district || props.city || '').trim() ||
      (lat.toFixed(4) + ', ' + lon.toFixed(4));
    const type = photonPlaceType(props.osm_key, props.osm_value);

    const subParts = [];
    [props.street, props.district, props.city].forEach(function (part) {
      const s = String(part || '').trim();
      if (s && s !== name && subParts.indexOf(s) === -1) subParts.push(s);
    });
    const sub = subParts.length > 0
      ? subParts.join(', ')
      : (String(props.county || props.state || '').trim() || (lat.toFixed(4) + ', ' + lon.toFixed(4)));

    return {
      name,
      lat,
      lon,
      icon: type.icon,
      typeLabel: type.label,
      sub,
      outside: !isInBkkBox(lat, lon),
    };
  }

  /** Parse recent places JSON from localStorage (bkkdp.recent). */
  function parseRecentPlaces(raw) {
    let data = raw;
    if (typeof raw === 'string') {
      try {
        data = JSON.parse(raw);
      } catch (_) {
        data = null;
      }
    }
    if (!Array.isArray(data)) return [];
    const out = [];
    for (let i = 0; i < data.length && out.length < 5; i++) {
      const p = data[i];
      if (p && typeof p.name === 'string' && p.name.trim() && isValidPoint(p)) {
        out.push({ name: p.name.trim(), lat: p.lat, lon: p.lon });
      }
    }
    return out;
  }

  /**
   * Prepend a place to the recent list, de-duplicating entries within dedupeMeters (default 50 m)
   * and keeping at most maxItems (default 5). Returns a new array.
   */
  function addRecentPlace(list, place, maxItems, dedupeMeters) {
    const limit = maxItems == null ? 5 : maxItems;
    const radius = dedupeMeters == null ? 50 : dedupeMeters;
    const base = parseRecentPlaces(list);
    if (!place || typeof place.name !== 'string' || !place.name.trim() || !isValidPoint(place)) {
      return base;
    }
    const entry = { name: place.name.trim(), lat: place.lat, lon: place.lon };
    const filtered = base.filter(function (p) {
      return metersBetween(p, entry) > radius;
    });
    return [entry].concat(filtered).slice(0, limit);
  }

  /**
   * "Go now or wait?" advisor.
   * Evaluates tripMinutes(distanceKm, fromDate + offset) for each offset (in minutes).
   * Options falling in 00:00–04:59 get ok:false and are excluded from best.
   * Ties in lowest minutes pick the earliest option.
   * Optional opts: { outEmptyMin, outLeadMin } for mixed trips (Bangkok part + outside-Bangkok
   * empty-road minutes). outLeadMin is the part of outEmptyMin driven BEFORE reaching Bangkok
   * (inbound trips, e.g. Hua Hin -> Bangkok); the Bangkok part is then timed from depart + outLeadMin.
   * speedAtDepart / band describe the Bangkok traffic the trip actually meets (at Bangkok entry).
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
    const outLeadMin = isMixed ? clampLead(optionsObj.outLeadMin, outEmptyMin) : 0;
    const isInbound = outLeadMin > 0;
    const calTrips = optionsObj && optionsObj.calibration;

    const baseDate = fromDate instanceof Date ? fromDate : new Date(fromDate);
    const baseMs = baseDate.getTime();

    const options = [];
    let best = -1;

    for (let i = 0; i < offs.length; i++) {
      const offsetMin = offs[i];
      const depart = new Date(baseMs + offsetMin * 60000);
      const enterBkk = new Date(depart.getTime() + outLeadMin * 60000);
      const bkkParts = bangkokParts(enterBkk);
      const spd = speedAt(bkkParts.dayName, bkkParts.hour);
      const b = band(spd);
      const trip = tripMinutes(distanceKm, enterBkk);

      if (trip.ok) {
        // Same calibration path as tripEstimate(), so "Now" equals the answer card exactly
        const cal = calibrationAt(calTrips, enterBkk);
        const minutes = trip.minutes * (cal ? cal.factor : 1);
        const exitBkk = new Date(enterBkk.getTime() + minutes * 60000);
        // Outside minutes still to drive after leaving Bangkok (all of them for outbound trips)
        const arrive = isMixed ? new Date(exitBkk.getTime() + (outEmptyMin - outLeadMin) * 60000) : exitBkk;
        const entry = {
          offsetMin,
          depart,
          minutes, // Bangkok (iTIC) minutes, calibrated when trips are logged
          modelMinutes: trip.minutes,
          totalMinutes: minutes + outEmptyMin, // door to door, same quantity as the answer card
          calibration: cal,
          arrive,
          speedAtDepart: spd,
          band: b,
          ok: true,
        };
        if (isMixed) {
          entry.exitBkk = exitBkk;
          entry.enterBkk = enterBkk;
        }
        options.push(entry);
        if (best === -1 || minutes < options[best].minutes - 1e-12) {
          best = i;
        }
      } else {
        const entry = {
          offsetMin,
          depart,
          minutes: null,
          modelMinutes: null,
          totalMinutes: null,
          calibration: null,
          arrive: null,
          speedAtDepart: spd,
          band: spd == null ? band(null) : b,
          ok: false,
        };
        if (isMixed) {
          entry.exitBkk = null;
          entry.enterBkk = enterBkk;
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
    if (isInbound) {
      const enterBest = formatBangkokHHMM(options[best].enterBkk, true);
      const enterNow = formatBangkokHHMM(options[0].enterBkk, true);
      text =
        'Wait until ' + waitUntil + ' - saves ' + savedWhole + ' min in Bangkok traffic (reach Bangkok ' +
        enterBest + ' instead of ' + enterNow + '; arrive about ' + arrBest + ' instead of ' + arrNow + ').';
    } else if (isMixed) {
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
    let outLeadSeconds = 0; // outside-Bangkok driving before the first Bangkok step (inbound trips)
    let seenBkk = false;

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
          seenBkk = true;
        } else {
          outMeters += dist;
          outSeconds += dur;
          if (!seenBkk) outLeadSeconds += dur;
        }
      }
    }

    return {
      bkkKm: bkkMeters / 1000,
      outKm: outMeters / 1000,
      outEmptyMin: outSeconds / 60,
      outLeadMin: seenBkk ? outLeadSeconds / 60 : 0,
    };
  }

  // Outside minutes driven before reaching Bangkok, clamped to [0, outEmptyMin].
  function clampLead(outLeadMin, outEmptyMin) {
    if (!Number.isFinite(outLeadMin) || outLeadMin <= 0) return 0;
    return Math.min(outLeadMin, outEmptyMin);
  }

  /**
   * Estimate trip duration from a splitRoute() result at departDate.
   * - All inside Bangkok: iTIC tripMinutes(bkkKm, departDate)
   * - Mixed: iTIC tripMinutes(bkkKm, departDate) + outEmptyMin
   * - All outside Bangkok: outEmptyMin only (no iTIC speed data)
   * For inbound mixed trips (split.outLeadMin > 0) the Bangkok part starts at
   * departDate + outLeadMin, i.e. when the car actually reaches Bangkok.
   * opts.calibration: logged trips; scales the Bangkok part by the learned factor for the hour
   * band in which the Bangkok part starts (modelBkkMinutes keeps the unadjusted value).
   */
  function tripEstimate(split, departDate, opts) {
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
    const outLeadMin = kind === 'mixed' ? clampLead(split.outLeadMin, outEmptyMin) : 0;
    const departMs = (departDate instanceof Date ? departDate : new Date(departDate)).getTime();
    const bkkStartDate = new Date(departMs + outLeadMin * 60000);
    const bkkRes = tripMinutes(bkkKm, bkkStartDate);
    if (!bkkRes.ok) {
      return {
        kind,
        ok: false,
        reason: bkkRes.reason,
        bkkMinutes: null,
        outMinutes: outEmptyMin,
        outLeadMin,
        totalMinutes: null,
        minutes: null,
        segments: [],
      };
    }

    const cal = calibrationAt(opts && opts.calibration, bkkStartDate);
    const bkkMinutes = bkkRes.minutes * (cal ? cal.factor : 1);
    const totalMinutes = bkkMinutes + (kind === 'mixed' ? outEmptyMin : 0);
    return {
      kind,
      ok: true,
      bkkMinutes,
      modelBkkMinutes: bkkRes.minutes,
      calibration: cal,
      outMinutes: kind === 'mixed' ? outEmptyMin : 0,
      outLeadMin,
      bkkStartDate,
      totalMinutes,
      minutes: totalMinutes,
      segments: bkkRes.segments,
    };
  }

  /**
   * "Arrive by" counterpart of tripEstimate for a splitRoute() result.
   * The 30% buffer applies to the Bangkok (iTIC) part only. Outbound trips drive the
   * Bangkok part first; inbound trips (outLeadMin > 0) drive outLeadMin outside first.
   * Returns tripEstimate-shaped object plus { departDate, bkkStartDate, buffer }.
   * opts.calibration is passed through to leaveBy().
   */
  function leaveByEstimate(split, arriveDate, opts) {
    const arr = arriveDate instanceof Date ? arriveDate : new Date(arriveDate);
    if (Number.isNaN(arr.getTime())) {
      return { ok: false, reason: 'Invalid arrival time', bkkMinutes: null, totalMinutes: null, minutes: null, segments: [] };
    }
    const bkkKm = split && Number.isFinite(split.bkkKm) ? split.bkkKm : 0;
    const outKm = split && Number.isFinite(split.outKm) ? split.outKm : 0;
    const outEmptyMin = split && Number.isFinite(split.outEmptyMin) ? split.outEmptyMin : 0;

    if (bkkKm <= 1e-6) {
      const departDate = new Date(arr.getTime() - outEmptyMin * 60000);
      return {
        kind: 'outside',
        ok: true,
        departDate,
        bkkMinutes: 0,
        outMinutes: outEmptyMin,
        outLeadMin: 0,
        buffer: 0,
        totalMinutes: outEmptyMin,
        minutes: outEmptyMin,
        segments: [],
      };
    }

    const kind = outKm <= 1e-6 ? 'bangkok' : 'mixed';
    const outMinutes = kind === 'mixed' ? outEmptyMin : 0;
    const outLeadMin = kind === 'mixed' ? clampLead(split.outLeadMin, outEmptyMin) : 0;
    const outTrailMin = outMinutes - outLeadMin;

    const lb = leaveBy(bkkKm, new Date(arr.getTime() - outTrailMin * 60000), opts);
    if (!lb.ok) {
      return {
        kind,
        ok: false,
        reason: lb.reason,
        bkkMinutes: null,
        outMinutes,
        outLeadMin,
        totalMinutes: null,
        minutes: null,
        segments: [],
      };
    }

    return {
      kind,
      ok: true,
      departDate: new Date(lb.departDate.getTime() - outLeadMin * 60000),
      bkkStartDate: lb.departDate,
      bkkMinutes: lb.minutes,
      modelBkkMinutes: lb.modelMinutes,
      calibration: lb.calibration,
      outMinutes,
      outLeadMin,
      buffer: lb.buffer,
      totalMinutes: lb.minutes + outMinutes,
      minutes: lb.minutes + outMinutes,
      segments: lb.segments,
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
    // Dedupe AFTER filtering so an expired/far copy can never hide the active, nearby one
    return dedupeIncidents(matches);
  }

  function normalizeIncidentTitle(title) {
    return String(title == null ? '' : title).toLowerCase().replace(/\s+/g, ' ').trim();
  }

  function hasEnglishTitle(inc) {
    return Boolean(inc && String(inc.title_en == null ? '' : inc.title_en).trim());
  }

  /**
   * Remove repeated reports of the same incident (order preserved). Two entries are the same
   * incident when they share an eid, OR they lie within opts.maxMeters (default 50 m) of each
   * other and EITHER
   *   - have the same title (case/whitespace-insensitive) and started within
   *     opts.maxStartDiffMin (default 60 min) — a missing start time does not block this match, or
   *   - have the same type (icon, e.g. 'accident') and both start times are known and within
   *     opts.maxStartDiffMin (the live feed re-posts one crash under several Thai titles).
   * The first copy keeps its place in the list; if a later copy has an English title and the
   * kept one does not, the later copy replaces it in that place (opts.preferEnglish: false keeps
   * the first copy object as is, for callers that rely on object identity). Dropped eids are
   * remembered.
   */
  function dedupeIncidents(incidents, opts) {
    if (!Array.isArray(incidents)) return [];
    const maxMeters = opts && Number.isFinite(opts.maxMeters) ? opts.maxMeters : 50;
    const maxStartMs = (opts && Number.isFinite(opts.maxStartDiffMin) ? opts.maxStartDiffMin : 60) * 60000;
    const preferEnglish = !(opts && opts.preferEnglish === false);
    const seenIds = new Set();
    const seen = []; // { idx, title, icon, lat, lon, startMs } for every kept or merged report
    const kept = [];

    for (let i = 0; i < incidents.length; i++) {
      const inc = incidents[i];
      if (!inc) continue;
      const id = inc.eid != null && String(inc.eid) !== '' ? String(inc.eid) : null;
      if (id && seenIds.has(id)) continue;
      if (id) seenIds.add(id);

      const title = normalizeIncidentTitle(inc.title);
      const icon = String(inc.icon == null ? '' : inc.icon).toLowerCase().trim();
      const lat = parseFloat(inc.latitude);
      const lon = parseFloat(inc.longitude);
      const start = parseBangkokTimestamp(inc.start);
      const startMs = start ? start.getTime() : null;
      const hasPos = Number.isFinite(lat) && Number.isFinite(lon);

      let match = null;
      if (hasPos) {
        match = seen.find(function (k) {
          if (metersBetween({ lat, lon }, k) > maxMeters) return false;
          const startsKnown = startMs != null && k.startMs != null;
          const startsClose = !startsKnown || Math.abs(startMs - k.startMs) <= maxStartMs;
          if (title && k.title === title && startsClose) return true;
          return Boolean(icon) && k.icon === icon && startsKnown && startsClose;
        }) || null;
      }

      const meta = { title, icon, lat, lon, startMs };
      if (match) {
        // Prefer the report with an English title, keeping the original position
        if (preferEnglish && hasEnglishTitle(inc) && !hasEnglishTitle(kept[match.idx])) kept[match.idx] = inc;
        seen.push(Object.assign(meta, { idx: match.idx }));
        continue;
      }
      kept.push(inc);
      if (hasPos) seen.push(Object.assign(meta, { idx: kept.length - 1 }));
    }
    return kept;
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
    PUBLIC_HOLIDAYS,
    HOLIDAYS_UNTIL,
    BANDS,
    CALIB_MATCH_METERS,
    bangkokParts,
    bangkokDateKey,
    publicHolidayOn,
    incidentText,
    formatBangkokHHMM,
    formatDuration,
    contrastRatio,
    calibrationBand,
    calibrationBandLabel,
    parseActualMinutes,
    parseCalibrationStore,
    findCalibrationCorridor,
    calibrationTripsFor,
    logCalibrationTrip,
    resetCalibrationCorridor,
    calibrationFactor,
    googleMapsDirUrl,
    wazeUrl,
    parseQuery,
    photonUrl,
    photonPlaceType,
    formatPhotonFeature,
    dedupePlaces,
    parseRecentPlaces,
    addRecentPlace,
    dedupeIncidents,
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
    leaveByEstimate,
    pointToSegmentMeters,
    isIncidentActive,
    isIncidentInViewbox,
    incidentsNearRoute,
    rankRoutes,
    topRoadsFromSteps,
  };
});
