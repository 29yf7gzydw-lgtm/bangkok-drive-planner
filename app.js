/* Bangkok Drive Planner — UI, Leaflet Map, Nominatim / OSRM / Longdo Fetches */
(function () {
  'use strict';

  const BKK = window.BKK;
  if (!BKK) {
    throw new Error('core.js must be loaded before app.js');
  }

  const STORAGE_KEY = 'bkkdp.places';
  const RECENT_STORAGE_KEY = 'bkkdp.recent';
  const CALIB_STORAGE_KEY = 'bkkdp.calibration';
  const LAST_TRIP_KEY = 'bkkdp.lastTrip';
  const PHOTON_DEBOUNCE_MS = 350;
  const MOBILE_BREAKPOINT_PX = 900;
  // accept-language=en: English names where OSM has them (UI is English); Thai otherwise
  const NOMINATIM_BKK_URL =
    'https://nominatim.openstreetmap.org/search?format=jsonv2&accept-language=en,th&countrycodes=th&viewbox=100.30,14.10,100.95,13.45&bounded=1&limit=5&q=';
  const NOMINATIM_TH_URL =
    'https://nominatim.openstreetmap.org/search?format=jsonv2&accept-language=en,th&countrycodes=th&limit=5&q=';
  const OSRM_BASE = 'https://router.project-osrm.org/route/v1/driving/';
  const LONGDO_EVENTS_URL = 'https://event.longdo.com/feed/json';
  const ROUTE_INCIDENT_RADIUS_M = 300;

  // Network timeouts: the public OSRM demo server sometimes never answers, which used to leave
  // the Plan button stuck on "Finding routes…" forever.
  const OSRM_TIMEOUT_MS = 15000;
  const NOMINATIM_TIMEOUT_MS = 10000;
  const INCIDENTS_TIMEOUT_MS = 15000;
  const OSRM_RETRY_DELAY_MS = 1200;
  const INCIDENTS_STALE_MS = 15 * 60 * 1000;

  // Map tiles, chosen by how the page is opened (checked in real Firefox):
  //  - tile.openstreetmap.org needs a Referer, so it serves only "Access blocked" tiles to pages
  //    opened from disk (file://, which sends none). Over http(s) it is the standard choice.
  //  - CARTO basemaps now watermark every tile "API KEY REQUIRED" (file:// and http alike).
  //  - OpenStreetMap France's Humanitarian (HOT) tiles render from file:// and http(s).
  // If the first set keeps failing to load, the next one is used.
  const TILE_ATTRIBUTION =
    '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
  const TILE_SETS = {
    osm: {
      url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      attribution: TILE_ATTRIBUTION,
      subdomains: 'abc',
      maxZoom: 19,
    },
    hot: {
      url: 'https://{s}.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png',
      attribution: TILE_ATTRIBUTION +
        ', tiles style by <a href="https://www.hotosm.org/">Humanitarian OpenStreetMap Team</a>' +
        ' hosted by <a href="https://openstreetmap.fr/">OpenStreetMap France</a>',
      subdomains: 'abc',
      maxZoom: 19,
    },
  };
  const TILE_FAIL_LIMIT = 8; // tile errors before any tile loads -> switch to the next set

  function tileSetOrder() {
    const proto = typeof location !== 'undefined' && location ? location.protocol : 'file:';
    return proto === 'http:' || proto === 'https:' ? ['osm', 'hot'] : ['hot', 'osm'];
  }

  const INCIDENT_TYPES = {
    accident: { label: 'Accident', code: '!', cls: 'inc-accident' },
    fire: { label: 'Fire', code: 'F', cls: 'inc-fire' },
    flood: { label: 'Flood', code: '~', cls: 'inc-flood' },
    diversion: { label: 'Diversion', code: 'D', cls: 'inc-diversion' },
    roadclosed: { label: 'Road closed', code: 'X', cls: 'inc-roadclosed' },
    carbreakdown: { label: 'Breakdown', code: 'B', cls: 'inc-other' },
    other: { label: 'Incident', code: 'i', cls: 'inc-other' },
  };

  // App state
  const state = {
    from: null, // { name, lat, lon, preset? }
    to: null,
    mode: 'leave', // 'leave' | 'arrive'
    day: 'Mon',
    time: '08:00',
    isNowTime: true,
    pickMode: null, // null | 'from' | 'to'
    hasPlanned: false,
    routeCache: new Map(), // key -> OSRM routes array
    currentRoutes: [], // enriched & ranked routes
    currentRouteKey: null, // routeCacheKey of currentRoutes
    selectedRouteIndex: 0,
    incidents: [],
    incidentsUpdatedAt: null,
    incidentsError: null,
    lastNominatimAt: 0,
  };

  // DOM refs
  const els = {
    appShell: document.getElementById('app-shell'),
    mobileMapSlot: document.getElementById('mobile-map-slot'),
    mapPane: document.getElementById('map-pane'),
    mapExpandBtn: document.getElementById('map-expand-btn'),
    form: document.getElementById('trip-form'),
    fromInput: document.getElementById('from-input'),
    toInput: document.getElementById('to-input'),
    fromSearchBtn: document.getElementById('from-search-btn'),
    toSearchBtn: document.getElementById('to-search-btn'),
    fromSavedBtn: document.getElementById('from-saved-btn'),
    toSavedBtn: document.getElementById('to-saved-btn'),
    fromPickBtn: document.getElementById('from-pick-btn'),
    toPickBtn: document.getElementById('to-pick-btn'),
    fromDropdown: document.getElementById('from-dropdown'),
    toDropdown: document.getElementById('to-dropdown'),
    fromMsg: document.getElementById('from-msg'),
    toMsg: document.getElementById('to-msg'),
    fromSaveBar: document.getElementById('from-save-bar'),
    toSaveBar: document.getElementById('to-save-bar'),
    fromSaveInline: document.getElementById('from-save-inline'),
    toSaveInline: document.getElementById('to-save-inline'),
    fromSaveName: document.getElementById('from-save-name'),
    toSaveName: document.getElementById('to-save-name'),
    fromSaveConfirm: document.getElementById('from-save-confirm'),
    toSaveConfirm: document.getElementById('to-save-confirm'),
    fromSaveCancel: document.getElementById('from-save-cancel'),
    toSaveCancel: document.getElementById('to-save-cancel'),
    geoBtn: document.getElementById('geo-btn'),
    swapBtn: document.getElementById('swap-btn'),
    modeBtns: document.querySelectorAll('.seg-btn'),
    timeInput: document.getElementById('time-input'),
    nowBtn: document.getElementById('now-btn'),
    dayChips: document.getElementById('day-chips'),
    formError: document.getElementById('form-error'),
    planBtn: document.getElementById('plan-btn'),

    answerSection: document.getElementById('answer-section'),
    answerTime: document.getElementById('answer-time'),
    answerBand: document.getElementById('answer-band'),
    answerVerdict: document.getElementById('answer-verdict'),
    answerOsrm: document.getElementById('answer-osrm'),
    answerAvoid: document.getElementById('answer-avoid'),
    holidayNote: document.getElementById('holiday-note'),
    answerBasis: document.getElementById('answer-basis'),
    answerNav: document.getElementById('answer-nav'),
    answerGmaps: document.getElementById('answer-gmaps'),
    answerWaze: document.getElementById('answer-waze'),
    calibNote: document.getElementById('calib-note'),
    calibText: document.getElementById('calib-text'),
    calibReset: document.getElementById('calib-reset'),
    logTripBtn: document.getElementById('log-trip-btn'),
    logTripForm: document.getElementById('log-trip-form'),
    logTripMin: document.getElementById('log-trip-min'),
    logTripSave: document.getElementById('log-trip-save'),
    logTripCancel: document.getElementById('log-trip-cancel'),
    logTripMsg: document.getElementById('log-trip-msg'),

    waitSection: document.getElementById('wait-section'),
    waitTitle: document.getElementById('wait-title'),
    waitVerdict: document.getElementById('wait-verdict'),
    waitMixedNote: document.getElementById('wait-mixed-note'),
    waitPills: document.getElementById('wait-pills'),
    waitTable: document.getElementById('wait-table'),
    waitBasis: document.getElementById('wait-basis'),

    routesSection: document.getElementById('routes-section'),
    routeCards: document.getElementById('route-cards'),

    curveSection: document.getElementById('curve-section'),
    curveTitle: document.getElementById('curve-title'),
    curveSummary: document.getElementById('curve-summary'),
    curveChart: document.getElementById('curve-chart'),
    curveTable: document.getElementById('curve-table'),
    curveBasis: document.getElementById('curve-basis'),

    heatmapSection: document.getElementById('heatmap-section'),
    heatmapTable: document.getElementById('heatmap-table'),
    footerBasis: document.getElementById('footer-basis'),

    incidentStatus: document.getElementById('incident-status'),
    pickBanner: document.getElementById('pick-banner'),
    map: document.getElementById('map'),
  };

  // Per-field search debounce, AbortController, and listbox highlight state
  const fieldSearch = {
    from: { timer: null, controller: null, lastPhotonAt: 0, activeIndex: -1 },
    to: { timer: null, controller: null, lastPhotonAt: 0, activeIndex: -1 },
  };

  // Leaflet map objects
  let map = null;
  let fromMarker = null;
  let toMarker = null;
  let routeLayers = [];
  let incidentLayer = null;

  // ---------- Helpers ----------

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function delay(ms) {
    return new Promise(function (r) { setTimeout(r, ms); });
  }

  /**
   * fetch() that gives up after timeoutMs. Rejects with err.isTimeout = true on timeout and
   * err.status = N for an HTTP error; resolves with the parsed JSON body.
   */
  function fetchJson(url, timeoutMs, init) {
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const opts = Object.assign({}, init || {});
    if (ctrl) opts.signal = ctrl.signal;
    let timer = null;
    const timeout = new Promise(function (_, reject) {
      timer = setTimeout(function () {
        if (ctrl) ctrl.abort();
        const err = new Error('Timed out after ' + Math.round(timeoutMs / 1000) + ' s');
        err.isTimeout = true;
        reject(err);
      }, timeoutMs);
    });
    const request = fetch(url, opts).then(function (res) {
      if (!res.ok) {
        const err = new Error('HTTP ' + res.status);
        err.status = res.status;
        throw err;
      }
      return res.json();
    });
    return Promise.race([request, timeout]).finally(function () { clearTimeout(timer); });
  }

  // Busy / overloaded server answers worth one quick automatic retry. Not timeouts (the user
  // already waited 15 s; they get a Retry button) and not offline errors.
  function isRetryable(err) {
    return Boolean(err) && (err.status === 429 || err.status === 502 ||
      err.status === 503 || err.status === 504);
  }

  function isOnline() {
    return !(typeof navigator !== 'undefined' && navigator && navigator.onLine === false);
  }

  function fmtHHMM(partsOrDate, roundToMinute) {
    if (partsOrDate instanceof Date) {
      return BKK.formatBangkokHHMM(partsOrDate, Boolean(roundToMinute));
    }
    return pad2(partsOrDate.hour) + ':' + pad2(partsOrDate.minute);
  }

  // Single shared formatter (core.js) so every card rounds minutes identically
  const formatDuration = BKK.formatDuration;

  function fmtKm(km) {
    return km >= 10 ? String(Math.round(km)) : km.toFixed(1);
  }

  function parseTimeInput(str) {
    const m = String(str || '').match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return { hour: 8, minute: 0 };
    return {
      hour: Math.max(0, Math.min(23, parseInt(m[1], 10))),
      minute: Math.max(0, Math.min(59, parseInt(m[2], 10))),
    };
  }

  function formatUntil(stopStr) {
    const d = BKK.parseBangkokTimestamp(stopStr);
    if (!d) return '';
    const p = BKK.bangkokParts(d);
    const nowP = BKK.bangkokParts(new Date());
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    if (p.year === nowP.year && p.month === nowP.month && p.day === nowP.day) {
      return 'until ' + pad2(p.hour) + ':' + pad2(p.minute);
    }
    // Long road works run for years ("until 30 Apr" hid that it means 2028)
    return 'until ' + p.day + ' ' + months[p.month - 1] + (p.year !== nowP.year ? ' ' + p.year : '');
  }

  function fmtMeters(m) {
    return m >= 1000 ? (m / 1000).toFixed(1) + ' km' : Math.round(m / 10) * 10 + ' m';
  }

  // "Road closed: Road Closed at X" -> "Road Closed at X"; "Accident: Bang Na" stays as is
  function incidentHeadline(inc) {
    const label = incidentMeta(inc).label;
    const title = BKK.incidentText(inc).title;
    if (!title) return label;
    return title.toLowerCase().indexOf(label.toLowerCase()) === 0 ? title : label + ': ' + title;
  }

  function incidentPopupHtml(inc) {
    const txt = BKK.incidentText(inc);
    const until = formatUntil(inc.stop);
    return (
      '<div class="inc-popup">' +
      '<div class="inc-popup-title">' + escapeHtml(incidentHeadline(inc)) + '</div>' +
      (txt.titleTh ? '<div class="inc-popup-th" lang="th">' + escapeHtml(txt.titleTh) + '</div>' : '') +
      (txt.description ? '<div>' + escapeHtml(txt.description) + '</div>' : '') +
      '<div class="inc-popup-meta">' +
      'Since ' + escapeHtml(String(inc.start || '').slice(0, 16)) + (until ? ' · ' + escapeHtml(until) : ' · no end time') +
      '<br>from iTIC / Longdo events' +
      '</div></div>'
    );
  }

  function incidentMeta(inc) {
    const key = String(inc.icon || '').toLowerCase();
    return INCIDENT_TYPES[key] || INCIDENT_TYPES.other;
  }

  function routeCacheKey(from, to) {
    return (
      from.lat.toFixed(5) + ',' + from.lon.toFixed(5) + '->' +
      to.lat.toFixed(5) + ',' + to.lon.toFixed(5)
    );
  }

  // ---------- Saved Places (localStorage) ----------

  function loadUserPlaces() {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(
        (p) => p && typeof p.name === 'string' && Number.isFinite(p.lat) && Number.isFinite(p.lon)
      );
    } catch (_) {
      return [];
    }
  }

  function saveUserPlaces(list) {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
    } catch (_) {
      // Ignore storage quota / private mode errors
    }
  }

  // ---------- Recent Places (localStorage: bkkdp.recent) ----------

  function loadRecentPlaces() {
    try {
      return BKK.parseRecentPlaces(window.localStorage.getItem(RECENT_STORAGE_KEY));
    } catch (_) {
      return [];
    }
  }

  function saveRecentPlaces(list) {
    try {
      window.localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(list));
    } catch (_) {
      // Ignore storage quota / private mode errors
    }
  }

  function recordRecentTrip(from, to) {
    let recent = loadRecentPlaces();
    recent = BKK.addRecentPlace(recent, from);
    recent = BKK.addRecentPlace(recent, to);
    saveRecentPlaces(recent);
  }

  // ---------- Personal route calibration (localStorage) ----------

  function loadCalibration() {
    try {
      return BKK.parseCalibrationStore(window.localStorage.getItem(CALIB_STORAGE_KEY));
    } catch (_) {
      return BKK.parseCalibrationStore(null);
    }
  }

  function saveCalibration(store) {
    try {
      window.localStorage.setItem(CALIB_STORAGE_KEY, JSON.stringify(store));
    } catch (_) {
      // Ignore storage quota / private mode errors
    }
  }

  function currentCalibrationTrips() {
    if (!state.from || !state.to) return [];
    return BKK.calibrationTripsFor(loadCalibration(), state.from, state.to);
  }

  function getAllSavedPlaces() {
    return BKK.PRESETS.concat(loadUserPlaces());
  }

  function isAlreadySaved(place) {
    if (!place) return true;
    const all = getAllSavedPlaces();
    return all.some(
      (p) =>
        Math.abs(p.lat - place.lat) < 1e-5 &&
        Math.abs(p.lon - place.lon) < 1e-5 &&
        p.name === place.name
    );
  }

  // ---------- Field Helpers ----------

  function fieldEls(field) {
    if (field === 'from') {
      return {
        input: els.fromInput,
        dropdown: els.fromDropdown,
        msg: els.fromMsg,
        savedBtn: els.fromSavedBtn,
        pickBtn: els.fromPickBtn,
        saveBar: els.fromSaveBar,
        saveInline: els.fromSaveInline,
        saveName: els.fromSaveName,
      };
    }
    return {
      input: els.toInput,
      dropdown: els.toDropdown,
      msg: els.toMsg,
      savedBtn: els.toSavedBtn,
      pickBtn: els.toPickBtn,
      saveBar: els.toSaveBar,
      saveInline: els.toSaveInline,
      saveName: els.toSaveName,
    };
  }

  function setFieldMsg(field, text, isError) {
    const f = fieldEls(field);
    if (!text) {
      f.msg.textContent = '';
      f.msg.classList.add('hidden');
      f.msg.classList.remove('is-error');
    } else {
      f.msg.textContent = text;
      f.msg.classList.remove('hidden');
      f.msg.classList.toggle('is-error', Boolean(isError));
    }
  }

  function closeDropdowns() {
    ['from', 'to'].forEach(function (field) {
      const f = fieldEls(field);
      f.dropdown.classList.add('hidden');
      f.savedBtn.setAttribute('aria-expanded', 'false');
      f.input.setAttribute('aria-expanded', 'false');
      if (typeof f.input.removeAttribute === 'function') {
        f.input.removeAttribute('aria-activedescendant');
      } else {
        f.input.setAttribute('aria-activedescendant', '');
      }
      fieldSearch[field].activeIndex = -1;
    });
  }

  function showFormError(msg, retryFn) {
    els.formError.innerHTML = '';
    if (!msg) {
      els.formError.classList.add('hidden');
      return;
    }
    const span = document.createElement('span');
    span.textContent = msg;
    els.formError.appendChild(span);
    if (typeof retryFn === 'function') {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn-secondary compact-btn';
      btn.textContent = 'Retry';
      btn.addEventListener('click', retryFn);
      els.formError.appendChild(btn);
    }
    els.formError.classList.remove('hidden');
  }

  function updateSaveBar(field) {
    const place = state[field];
    const f = fieldEls(field);
    f.saveInline.classList.add('hidden');
    if (place && !isAlreadySaved(place)) {
      f.saveBar.classList.remove('hidden');
    } else {
      f.saveBar.classList.add('hidden');
    }
  }

  function setPlace(field, place, opts) {
    const options = opts || {};
    cancelPendingPlan();
    cancelPendingSearch(field);
    state[field] = place;
    const f = fieldEls(field);
    f.input.value = place ? place.name : '';
    setFieldMsg(field, '');
    closeDropdowns();
    updateSaveBar(field);
    updateEndpointMarker(field);

    if (options.replan && state.from && state.to && state.hasPlanned) {
      planDrive();
    }
  }

  // ---------- Responsive Map Placement & Expand Toggle ----------

  function setMapExpanded(expanded) {
    if (!els.mapPane || !els.mapExpandBtn) return;
    const on = Boolean(expanded);
    els.mapPane.classList.toggle('is-expanded', on);
    els.mapExpandBtn.setAttribute('aria-pressed', String(on));
    els.mapExpandBtn.textContent = on ? '⤡ Smaller map' : '⤢ Bigger map';
    if (map) map.invalidateSize();
  }

  function placeMapForViewport() {
    if (!els.mapPane || !els.mobileMapSlot || !els.appShell) return;
    const isMobile = window.innerWidth < MOBILE_BREAKPOINT_PX;
    const target = isMobile ? els.mobileMapSlot : els.appShell;
    if (els.mapPane.parentNode !== target) {
      target.appendChild(els.mapPane);
      if (!isMobile && els.mapPane.classList.contains('is-expanded')) {
        setMapExpanded(false);
      } else if (map) {
        map.invalidateSize();
      }
    }
  }

  // ---------- Map Setup ----------

  function makeEndpointIcon(letter, cls) {
    return L.divIcon({
      className: '',
      html: '<div class="pin-badge ' + cls + '">' + letter + '</div>',
      iconSize: [30, 30],
      iconAnchor: [15, 15],
    });
  }

  function initMap() {
    if (typeof L === 'undefined') {
      els.incidentStatus.textContent = 'Map library failed to load (offline?). Route times still work.';
      return;
    }

    map = L.map('map', { zoomControl: true }).setView([13.7563, 100.5018], 12);

    tileOrder = tileSetOrder();
    setTileSet(0);

    incidentLayer = L.layerGroup().addTo(map);
    addMapLegend();

    map.on('click', function (ev) {
      if (!state.pickMode) return;
      const field = state.pickMode;
      const lat = ev.latlng.lat;
      const lon = ev.latlng.lng;
      const label = 'Picked (' + lat.toFixed(4) + ', ' + lon.toFixed(4) + ')';
      setPickMode(null);
      setPlace(field, { name: label, lat, lon }, { replan: true });
    });
  }

  let tileLayer = null;
  let tileOrder = [];

  function setTileSet(index) {
    if (!map) return;
    const set = TILE_SETS[tileOrder[index]];
    if (tileLayer) map.removeLayer(tileLayer);
    let loaded = false;
    let failures = 0;
    tileLayer = L.tileLayer(set.url, {
      maxZoom: set.maxZoom,
      subdomains: set.subdomains,
      attribution: set.attribution,
    });
    tileLayer.tileSet = tileOrder[index];
    tileLayer.on('tileload', function () { loaded = true; });
    tileLayer.on('tileerror', function () {
      failures++;
      if (!loaded && failures === TILE_FAIL_LIMIT && index + 1 < tileOrder.length) {
        setTileSet(index + 1);
      }
    });
    tileLayer.addTo(map);
    if (els.map) els.map.dataset.tiles = tileOrder[index]; // for debugging / e2e checks
  }

  function addMapLegend() {
    if (!L.control) return;
    // Top-right: on phones the attribution bar spans the bottom and covered a bottom-left legend
    const legend = L.control({ position: 'topright' });
    legend.onAdd = function () {
      const div = L.DomUtil.create('div', 'map-legend');
      const types = ['accident', 'fire', 'flood', 'diversion', 'roadclosed', 'other'];
      // Collapsible so it never covers much of the small phone map; open on desktop
      div.innerHTML =
        '<details' + (window.innerWidth >= MOBILE_BREAKPOINT_PX ? ' open' : '') + '><summary>Legend</summary>' +
        '<div class="map-legend-row"><span class="legend-line legend-line-rec"></span>Recommended</div>' +
        '<div class="map-legend-row"><span class="legend-line legend-line-alt"></span>Alternative</div>' +
        types.map(function (k) {
          const t = INCIDENT_TYPES[k];
          return '<div class="map-legend-row"><span class="inc-marker inc-mini ' + t.cls + '">' +
            t.code + '</span>' + escapeHtml(t.label) + '</div>';
        }).join('') +
        '</details>';
      L.DomEvent.disableClickPropagation(div);
      return div;
    };
    legend.addTo(map);
  }

  function updateEndpointMarker(field) {
    if (!map || typeof L === 'undefined') return;
    const place = state[field];
    const isFrom = field === 'from';
    const existing = isFrom ? fromMarker : toMarker;

    if (!place) {
      if (existing) {
        map.removeLayer(existing);
        if (isFrom) fromMarker = null;
        else toMarker = null;
      }
      return;
    }

    if (existing) {
      existing.setLatLng([place.lat, place.lon]);
      existing.bindTooltip((isFrom ? 'A: ' : 'B: ') + place.name);
      return;
    }

    const marker = L.marker([place.lat, place.lon], {
      draggable: true,
      icon: makeEndpointIcon(isFrom ? 'A' : 'B', isFrom ? 'pin-a' : 'pin-b'),
      zIndexOffset: 1000,
    }).addTo(map);

    marker.bindTooltip((isFrom ? 'A: ' : 'B: ') + place.name);
    marker.on('dragend', function () {
      const ll = marker.getLatLng();
      const label = 'Moved (' + ll.lat.toFixed(4) + ', ' + ll.lng.toFixed(4) + ')';
      cancelPendingPlan();
      state[field] = { name: label, lat: ll.lat, lon: ll.lng };
      fieldEls(field).input.value = label;
      marker.bindTooltip((isFrom ? 'A: ' : 'B: ') + label);
      updateSaveBar(field);
      if (state.from && state.to) {
        planDrive();
      }
    });

    if (isFrom) fromMarker = marker;
    else toMarker = marker;
  }

  function setPickMode(field) {
    state.pickMode = field;
    els.fromPickBtn.classList.toggle('active', field === 'from');
    els.toPickBtn.classList.toggle('active', field === 'to');
    els.fromPickBtn.setAttribute('aria-pressed', String(field === 'from'));
    els.toPickBtn.setAttribute('aria-pressed', String(field === 'to'));

    if (!field) {
      els.pickBanner.classList.add('hidden');
      els.pickBanner.innerHTML = '';
      if (map) map.getContainer().style.cursor = '';
      return;
    }

    if (map) map.getContainer().style.cursor = 'crosshair';
    els.pickBanner.innerHTML = '';
    const msg = document.createElement('span');
    msg.textContent = 'Tap or click the map to set ' + (field === 'from' ? 'From (A)' : 'To (B)');
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = 'Cancel';
    cancel.addEventListener('click', function () {
      setPickMode(null);
    });
    els.pickBanner.appendChild(msg);
    els.pickBanner.appendChild(cancel);
    els.pickBanner.classList.remove('hidden');

    // On mobile, bring the map into view so user can tap it immediately
    if (window.innerWidth < MOBILE_BREAKPOINT_PX) {
      document.getElementById('map').scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }

  // ---------- Place Search: Photon Typeahead + Nominatim Fallback + Listbox Navigation ----------

  let nominatimQueue = Promise.resolve();
  const searchSeq = { from: 0, to: 0 };

  function cancelPendingSearch(field) {
    const fs = fieldSearch[field];
    if (fs.timer != null) {
      window.clearTimeout(fs.timer);
      fs.timer = null;
    }
    if (fs.abortTimer != null) {
      window.clearTimeout(fs.abortTimer);
      fs.abortTimer = null;
    }
    if (fs.controller) {
      try { fs.controller.abort(); } catch (_) {}
      fs.controller = null;
    }
  }

  function getDropdownOptions(field) {
    return fieldEls(field).dropdown.querySelectorAll('.dropdown-pick');
  }

  function setActiveOption(field, index) {
    const f = fieldEls(field);
    const fs = fieldSearch[field];
    const options = getDropdownOptions(field);
    const valid = index >= 0 && index < options.length;
    fs.activeIndex = valid ? index : -1;

    options.forEach(function (opt, i) {
      const active = valid && i === index;
      opt.classList.toggle('is-active', active);
      opt.setAttribute('aria-selected', String(active));
    });

    if (valid && options[index].id) {
      f.input.setAttribute('aria-activedescendant', options[index].id);
    } else if (typeof f.input.removeAttribute === 'function') {
      f.input.removeAttribute('aria-activedescendant');
    } else {
      f.input.setAttribute('aria-activedescendant', '');
    }
  }

  function finalizeListbox(field) {
    const f = fieldEls(field);
    const options = getDropdownOptions(field);
    options.forEach(function (opt, idx) {
      opt.id = field + '-opt-' + idx;
      opt.setAttribute('role', 'option');
      opt.setAttribute('aria-selected', 'false');
    });
    setActiveOption(field, -1);
    f.dropdown.classList.remove('hidden');
    f.input.setAttribute('aria-expanded', 'true');
  }

  function makeThailandActionRow(field, query) {
    const moreRow = document.createElement('div');
    moreRow.className = 'dropdown-item dropdown-action';
    const moreBtn = document.createElement('button');
    moreBtn.type = 'button';
    moreBtn.className = 'dropdown-pick dropdown-th-btn';
    moreBtn.textContent = 'Not here? Search all of Thailand';
    moreBtn.addEventListener('click', function (ev) {
      ev.stopPropagation();
      moreBtn.disabled = true;
      moreBtn.textContent = 'Searching all of Thailand…';
      searchNominatimThailand(field, query);
    });
    moreRow.appendChild(moreBtn);
    return moreRow;
  }

  function renderCoordsSuggestion(field, parsed) {
    closeDropdowns();
    const dd = fieldEls(field).dropdown;
    dd.innerHTML = '';
    dd.dataset.kind = 'coords';

    const hdr = document.createElement('div');
    hdr.className = 'dropdown-header';
    hdr.textContent = 'Coordinates';
    dd.appendChild(hdr);

    const row = document.createElement('div');
    row.className = 'dropdown-item';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'dropdown-pick';
    btn.dataset.placeOption = 'true';
    const outside = !BKK.isInBkkBox(parsed.coords.lat, parsed.coords.lon);
    btn.innerHTML =
      '<span class="dropdown-title-row">' +
        '<span class="dropdown-main">📍 ' + escapeHtml(parsed.q) +
          (outside ? ' <span class="outside-tag">outside Bangkok</span>' : '') +
        '</span>' +
        '<span class="dropdown-type">Coords</span>' +
      '</span>' +
      '<span class="dropdown-sub">Use these coordinates</span>';
    btn.addEventListener('click', function () {
      setPlace(field, { name: parsed.q, lat: parsed.coords.lat, lon: parsed.coords.lon }, { replan: true });
    });
    row.appendChild(btn);
    dd.appendChild(row);
    finalizeListbox(field);
  }

  function renderPhotonResults(field, items, query, isStation) {
    closeDropdowns();
    const dd = fieldEls(field).dropdown;
    dd.innerHTML = '';
    dd.dataset.kind = 'photon';

    const hdr = document.createElement('div');
    hdr.className = 'dropdown-header';
    hdr.textContent = isStation ? 'Rail stations' : 'Suggestions';
    dd.appendChild(hdr);

    if (!Array.isArray(items) || items.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'dropdown-empty';
      empty.textContent = 'No quick matches — press Enter or 🔍 for full search.';
      dd.appendChild(empty);
      dd.appendChild(makeThailandActionRow(field, query));
      finalizeListbox(field);
      return;
    }

    items.slice(0, 6).forEach(function (item) {
      const row = document.createElement('div');
      row.className = 'dropdown-item';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'dropdown-pick';
      btn.dataset.placeOption = 'true';
      btn.innerHTML =
        '<span class="dropdown-title-row">' +
          '<span class="dropdown-main">' + escapeHtml(item.icon + ' ' + item.name) +
            (item.outside ? ' <span class="outside-tag">outside Bangkok</span>' : '') +
          '</span>' +
          '<span class="dropdown-type">' + escapeHtml(item.typeLabel) + '</span>' +
        '</span>' +
        '<span class="dropdown-sub">' + escapeHtml(item.sub) + '</span>';
      btn.addEventListener('click', function () {
        setPlace(field, { name: item.name, lat: item.lat, lon: item.lon }, { replan: true });
      });
      row.appendChild(btn);
      dd.appendChild(row);
    });

    dd.appendChild(makeThailandActionRow(field, query));
    finalizeListbox(field);
  }

  async function runPhotonSearch(field, parsed) {
    const fs = fieldSearch[field];
    fs.timer = null;
    const seq = ++searchSeq[field];
    const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
    fs.controller = ac;
    fs.lastPhotonAt = Date.now();
    const fetchOpts = ac
      ? { signal: ac.signal, headers: { Accept: 'application/json' } }
      : { headers: { Accept: 'application/json' } };
    // A hung typeahead request just shows no suggestions (Enter still searches Nominatim)
    const abortTimer = ac ? window.setTimeout(function () { ac.abort(); }, NOMINATIM_TIMEOUT_MS) : null;
    fs.abortTimer = abortTimer;

    try {
      const res = await fetch(BKK.photonUrl(parsed.q, { station: parsed.kind === 'station' }), fetchOpts);
      if (searchSeq[field] !== seq || (ac && ac.signal.aborted)) return;
      if (!res.ok) return;
      let data = await res.json();
      if (searchSeq[field] !== seq || (ac && ac.signal.aborted)) return;
      let features = data && Array.isArray(data.features) ? data.features : [];
      let usedStationFilter = parsed.kind === 'station';

      // If a station-filtered query returns 0, retry once without the filter
      if (parsed.kind === 'station' && features.length === 0) {
        const res2 = await fetch(BKK.photonUrl(parsed.q, { station: false }), fetchOpts);
        if (searchSeq[field] !== seq || (ac && ac.signal.aborted)) return;
        if (res2.ok) {
          data = await res2.json();
          if (searchSeq[field] !== seq || (ac && ac.signal.aborted)) return;
          features = data && Array.isArray(data.features) ? data.features : [];
          usedStationFilter = false;
        }
      }

      const items = BKK.dedupePlaces(features.map(BKK.formatPhotonFeature).filter(Boolean)).slice(0, 6);
      renderPhotonResults(field, items, parsed.q, usedStationFilter);
    } catch (_) {
      // Aborted or network issue during typeahead: stay quiet; Enter falls back to Nominatim
    } finally {
      if (abortTimer != null) window.clearTimeout(abortTimer);
      if (fs.abortTimer === abortTimer) fs.abortTimer = null;
      if (fs.controller === ac) fs.controller = null;
    }
  }

  function schedulePhotonSearch(field) {
    cancelPendingSearch(field);
    const f = fieldEls(field);
    const raw = f.input.value;
    if (!raw.trim()) {
      setFieldMsg(field, '');
      openQuickPick(field);
      return;
    }

    const parsed = BKK.parseQuery(raw);
    if (parsed.kind === 'empty') {
      closeDropdowns();
      setFieldMsg(field, '');
      return;
    }
    if (parsed.kind === 'coords') {
      setFieldMsg(field, '');
      renderCoordsSuggestion(field, parsed);
      return;
    }
    if (parsed.q.length < 2) {
      closeDropdowns();
      setFieldMsg(field, '');
      return;
    }

    const fs = fieldSearch[field];
    const since = Date.now() - fs.lastPhotonAt;
    const waitMs = Math.max(PHOTON_DEBOUNCE_MS, PHOTON_DEBOUNCE_MS - since);
    fs.timer = window.setTimeout(function () {
      runPhotonSearch(field, parsed);
    }, waitMs);
  }

  function openQuickPick(field) {
    closeDropdowns();
    const dd = fieldEls(field).dropdown;
    dd.innerHTML = '';
    dd.dataset.kind = 'quick';

    const savedPlaces = getAllSavedPlaces();
    const savedHdr = document.createElement('div');
    savedHdr.className = 'dropdown-header';
    savedHdr.textContent = 'Saved places';
    dd.appendChild(savedHdr);

    savedPlaces.forEach(function (p) {
      const row = document.createElement('div');
      row.className = 'dropdown-item';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'dropdown-pick';
      btn.dataset.placeOption = 'true';
      btn.innerHTML =
        '<span class="dropdown-main">⭐ ' + escapeHtml(p.name) + '</span>' +
        '<span class="dropdown-sub">' + p.lat.toFixed(4) + ', ' + p.lon.toFixed(4) + '</span>';
      btn.addEventListener('click', function () {
        setPlace(field, { name: p.name, lat: p.lat, lon: p.lon, preset: Boolean(p.preset) }, { replan: true });
      });
      row.appendChild(btn);
      dd.appendChild(row);
    });

    const recent = loadRecentPlaces();
    if (recent.length > 0) {
      const recHdr = document.createElement('div');
      recHdr.className = 'dropdown-header';
      recHdr.textContent = 'Recent';
      dd.appendChild(recHdr);

      recent.forEach(function (p) {
        const row = document.createElement('div');
        row.className = 'dropdown-item';
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'dropdown-pick';
        btn.dataset.placeOption = 'true';
        btn.innerHTML =
          '<span class="dropdown-main">🕒 ' + escapeHtml(p.name) + '</span>' +
          '<span class="dropdown-sub">' + p.lat.toFixed(4) + ', ' + p.lon.toFixed(4) + '</span>';
        btn.addEventListener('click', function () {
          setPlace(field, { name: p.name, lat: p.lat, lon: p.lon }, { replan: true });
        });
        row.appendChild(btn);
        dd.appendChild(row);
      });
    }

    finalizeListbox(field);
  }

  function submitSearchField(field) {
    const f = fieldEls(field);
    const dd = f.dropdown;
    const fs = fieldSearch[field];
    const isOpen = !dd.classList.contains('hidden');

    if (isOpen) {
      const options = getDropdownOptions(field);
      if (fs.activeIndex >= 0 && options[fs.activeIndex]) {
        options[fs.activeIndex].click();
        return;
      }
      if (dd.dataset.kind === 'photon' || dd.dataset.kind === 'coords' || dd.dataset.kind === 'search') {
        const firstPlace = options.find(function (o) { return o.dataset.placeOption === 'true'; });
        if (firstPlace) {
          firstPlace.click();
          return;
        }
      }
    }

    cancelPendingSearch(field);
    const parsed = BKK.parseQuery(f.input.value);
    if (parsed.kind === 'coords') {
      setPlace(field, { name: parsed.q, lat: parsed.coords.lat, lon: parsed.coords.lon }, { replan: true });
      return;
    }
    if (parsed.kind === 'empty') {
      setFieldMsg(field, 'Type a place or road name to search, or pick ⭐ / 📍.');
      return;
    }
    searchNominatim(field, parsed.q);
  }

  function throttledNominatimFetch(url) {
    const task = nominatimQueue.then(async function () {
      const now = Date.now();
      const waitMs = Math.max(0, 1100 - (now - state.lastNominatimAt));
      if (waitMs > 0) {
        await new Promise((r) => window.setTimeout(r, waitMs));
      }
      state.lastNominatimAt = Date.now();
      return fetchJson(url, NOMINATIM_TIMEOUT_MS, { headers: { Accept: 'application/json' } });
    });
    nominatimQueue = task.catch(function () {});
    return task;
  }

  function searchErrorText(err) {
    if (!isOnline()) return 'You are offline. Pick ⭐ a saved place or 📍 on the map.';
    if (err && err.isTimeout) return 'Place search did not answer in time. Try again, or pick 📍 on the map.';
    if (err && err.status === 429) return 'Place search is busy (too many requests). Wait a few seconds and try again.';
    return 'Search failed. Check connection or pick on map.';
  }

  async function searchNominatim(field, overrideQuery) {
    const f = fieldEls(field);
    const parsed = BKK.parseQuery(overrideQuery != null ? overrideQuery : f.input.value);
    const query = parsed.q;
    if (!query) {
      setFieldMsg(field, 'Type a place or road name to search, or pick ⭐ / 📍.');
      return;
    }

    const seq = ++searchSeq[field];
    setFieldMsg(field, 'Searching Bangkok…');

    try {
      let items = await throttledNominatimFetch(NOMINATIM_BKK_URL + encodeURIComponent(query));
      if (searchSeq[field] !== seq) return;
      let isThailandWide = false;

      if (!Array.isArray(items) || items.length === 0) {
        setFieldMsg(field, 'Not found in Bangkok — searching Thailand-wide…');
        items = await throttledNominatimFetch(NOMINATIM_TH_URL + encodeURIComponent(query));
        if (searchSeq[field] !== seq) return;
        isThailandWide = true;
      }

      setFieldMsg(field, '');
      renderSearchResults(field, items, isThailandWide, query);
    } catch (err) {
      if (searchSeq[field] !== seq) return;
      setFieldMsg(field, searchErrorText(err), true);
    }
  }

  async function searchNominatimThailand(field, query) {
    const raw = query != null ? query : fieldEls(field).input.value;
    const parsed = BKK.parseQuery(raw);
    const q = parsed.q || String(raw).trim();
    if (!q) return;

    const seq = ++searchSeq[field];
    setFieldMsg(field, 'Searching all of Thailand…');

    try {
      const items = await throttledNominatimFetch(NOMINATIM_TH_URL + encodeURIComponent(q));
      if (searchSeq[field] !== seq) return;
      setFieldMsg(field, '');
      renderSearchResults(field, items, true, q);
    } catch (err) {
      if (searchSeq[field] !== seq) return;
      setFieldMsg(field, searchErrorText(err), true);
    }
  }

  function renderSearchResults(field, items, isThailandWide, query) {
    closeDropdowns();
    const dd = fieldEls(field).dropdown;
    dd.innerHTML = '';
    dd.dataset.kind = 'search';

    const hdr = document.createElement('div');
    hdr.className = 'dropdown-header';
    hdr.textContent = isThailandWide
      ? 'Search results (All of Thailand)'
      : 'Search results (Bangkok)';
    dd.appendChild(hdr);

    if (!Array.isArray(items) || items.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'dropdown-empty';
      empty.textContent = 'Nothing found. Try a road name or pick on map.';
      dd.appendChild(empty);
      finalizeListbox(field);
      return;
    }

    items.slice(0, 5).forEach(function (item) {
      const lat = parseFloat(item.lat);
      const lon = parseFloat(item.lon);
      const outside = !BKK.isInBkkBox(lat, lon);
      const row = document.createElement('div');
      row.className = 'dropdown-item';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'dropdown-pick';
      btn.dataset.placeOption = 'true';
      const shortName = item.name || item.display_name.split(',')[0];
      btn.innerHTML =
        '<span>' + escapeHtml(shortName) +
        (outside ? ' <span class="outside-tag">outside Bangkok</span>' : '') +
        '</span>' +
        '<span class="dropdown-sub">' + escapeHtml(item.display_name) + '</span>';
      btn.addEventListener('click', function () {
        setPlace(
          field,
          {
            name: shortName,
            lat,
            lon,
          },
          { replan: true }
        );
      });
      row.appendChild(btn);
      dd.appendChild(row);
    });

    if (!isThailandWide) {
      dd.appendChild(makeThailandActionRow(field, query));
    }

    finalizeListbox(field);
  }

  function toggleSavedMenu(field) {
    const dd = fieldEls(field).dropdown;
    const wasOpen = !dd.classList.contains('hidden') && dd.dataset.kind === 'saved';
    closeDropdowns();
    if (wasOpen) return;

    dd.innerHTML = '';
    dd.dataset.kind = 'saved';

    const presetHdr = document.createElement('div');
    presetHdr.className = 'dropdown-header';
    presetHdr.textContent = 'Presets';
    dd.appendChild(presetHdr);

    BKK.PRESETS.forEach(function (p) {
      const row = document.createElement('div');
      row.className = 'dropdown-item';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'dropdown-pick';
      btn.dataset.placeOption = 'true';
      btn.innerHTML =
        '<span>' + escapeHtml(p.name) + '</span>' +
        '<span class="dropdown-sub">' + p.lat.toFixed(4) + ', ' + p.lon.toFixed(4) + '</span>';
      btn.addEventListener('click', function () {
        setPlace(field, { name: p.name, lat: p.lat, lon: p.lon, preset: true }, { replan: true });
      });
      row.appendChild(btn);
      dd.appendChild(row);
    });

    const userPlaces = loadUserPlaces();
    const userHdr = document.createElement('div');
    userHdr.className = 'dropdown-header';
    userHdr.textContent = 'Your saved places';
    dd.appendChild(userHdr);

    if (userPlaces.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'dropdown-empty';
      empty.textContent = 'No saved places yet. Pick a place and tap "☆ Save as…".';
      dd.appendChild(empty);
    } else {
      userPlaces.forEach(function (p, idx) {
        const row = document.createElement('div');
        row.className = 'dropdown-item';

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'dropdown-pick';
        btn.dataset.placeOption = 'true';
        btn.innerHTML =
          '<span>' + escapeHtml(p.name) + '</span>' +
          '<span class="dropdown-sub">' + p.lat.toFixed(4) + ', ' + p.lon.toFixed(4) + '</span>';
        btn.addEventListener('click', function () {
          setPlace(field, { name: p.name, lat: p.lat, lon: p.lon }, { replan: true });
        });

        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'dropdown-del';
        del.title = 'Delete ' + p.name;
        del.setAttribute('aria-label', 'Delete ' + p.name);
        del.textContent = '×';
        del.addEventListener('click', function (ev) {
          ev.stopPropagation();
          const next = loadUserPlaces();
          next.splice(idx, 1);
          saveUserPlaces(next);
          updateSaveBar('from');
          updateSaveBar('to');
          toggleSavedMenu(field); // re-open refreshed
          toggleSavedMenu(field);
        });

        row.appendChild(btn);
        row.appendChild(del);
        dd.appendChild(row);
      });
    }

    finalizeListbox(field);
    fieldEls(field).savedBtn.setAttribute('aria-expanded', 'true');
  }

  // ---------- Geolocation ----------

  function useMyLocation() {
    if (!navigator.geolocation) {
      setFieldMsg('from', 'Geolocation is not available in this browser.', true);
      return;
    }
    setFieldMsg('from', 'Getting your location…');
    navigator.geolocation.getCurrentPosition(
      function (pos) {
        const lat = pos.coords.latitude;
        const lon = pos.coords.longitude;
        setPlace(
          'from',
          { name: 'My location (' + lat.toFixed(4) + ', ' + lon.toFixed(4) + ')', lat, lon },
          { replan: true }
        );
      },
      function (err) {
        if (err && err.code === 1) {
          setFieldMsg('from', 'Location access denied. Search a place or pick on map.', true);
        } else {
          setFieldMsg('from', 'Could not determine location. Search a place or pick on map.', true);
        }
      },
      { enableHighAccuracy: false, timeout: 10000 }
    );
  }

  // ---------- Longdo Incidents ----------

  let incidentsInFlight = null;

  // Single-flight: the 5-min timer, "back online" and "tab visible again" can all fire together
  function fetchIncidents() {
    if (incidentsInFlight) return incidentsInFlight;
    incidentsInFlight = loadIncidents().finally(function () { incidentsInFlight = null; });
    return incidentsInFlight;
  }

  async function loadIncidents() {
    try {
      const data = await fetchJson(LONGDO_EVENTS_URL, INCIDENTS_TIMEOUT_MS);
      if (!Array.isArray(data)) throw new Error('Unexpected feed format');
      state.incidents = data;
      state.incidentsUpdatedAt = new Date();
      state.incidentsError = null;
      renderIncidentLayer();
      renderIncidentStatus();
      if (state.hasPlanned && state.from && state.to) {
        recomputeFromCache();
      }
    } catch (err) {
      // Keep showing the last good feed (if any); the status line says how old it is
      const why = !isOnline() ? 'you are offline' : err && err.isTimeout ? 'no answer' : 'feed unavailable';
      state.incidentsError = state.incidentsUpdatedAt
        ? 'Could not refresh incidents (' + why + ') — showing ' + fmtHHMM(state.incidentsUpdatedAt) + ' data.'
        : 'Could not load Longdo incident feed (' + why + ').';
      renderIncidentStatus();
    }
  }

  function incidentsAreStale() {
    return Boolean(state.incidentsUpdatedAt) &&
      Date.now() - state.incidentsUpdatedAt.getTime() > INCIDENTS_STALE_MS;
  }

  function getActiveBangkokIncidents() {
    const now = new Date();
    return BKK.dedupeIncidents(
      state.incidents.filter((inc) => BKK.isIncidentInViewbox(inc) && BKK.isIncidentActive(inc, now))
    );
  }

  // Union of every route's incidents; the same accident reported on two alternatives (even
  // under different eids) is listed once.
  function getPlannedRouteIncidents() {
    const all = [];
    state.currentRoutes.forEach(function (r) {
      (r.incidents || []).forEach(function (inc) { all.push(inc); });
    });
    return BKK.dedupeIncidents(all);
  }

  function renderIncidentStatus() {
    els.incidentStatus.innerHTML = '';
    if (state.incidentsError) {
      const span = document.createElement('span');
      span.textContent = state.incidentsError;
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'btn-secondary compact-btn';
      retry.textContent = 'Retry';
      retry.addEventListener('click', fetchIncidents);
      els.incidentStatus.appendChild(span);
      els.incidentStatus.appendChild(retry);
      return;
    }

    const updatedStr = state.incidentsUpdatedAt ? fmtHHMM(state.incidentsUpdatedAt) : '--:--';
    const activeBkk = getActiveBangkokIncidents();
    let text = 'Incidents updated ' + updatedStr + (incidentsAreStale() ? ' (old)' : '') +
      ' · ' + activeBkk.length + ' active in Bangkok';
    if (state.hasPlanned && state.currentRoutes.length > 0) {
      text += ' · ' + getPlannedRouteIncidents().length + ' within 300 m of route';
    }
    els.incidentStatus.textContent = text;
    els.incidentStatus.classList.toggle('is-stale', incidentsAreStale());
  }

  let incidentMarkers = new Map(); // eid -> Leaflet marker (for "Show on map")

  function addIncidentMarker(inc, opacity, zIndexOffset) {
    const lat = parseFloat(inc.latitude);
    const lon = parseFloat(inc.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
    const meta = incidentMeta(inc);
    const icon = L.divIcon({
      className: '',
      html: '<div class="inc-marker ' + meta.cls + '" title="' + escapeHtml(meta.label) + '">' + meta.code + '</div>',
      iconSize: [26, 26],
      iconAnchor: [13, 13],
    });

    const marker = L.marker([lat, lon], { icon, opacity, zIndexOffset, title: meta.label + ': ' + BKK.incidentText(inc).title })
      .bindPopup(incidentPopupHtml(inc))
      .addTo(incidentLayer);
    if (inc.eid != null) incidentMarkers.set(String(inc.eid), marker);
  }

  // Centre the map on an incident and open its popup (from the answer card's warning list)
  function showIncidentOnMap(inc) {
    if (!map) return;
    const lat = parseFloat(inc.latitude);
    const lon = parseFloat(inc.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
    if (window.innerWidth < MOBILE_BREAKPOINT_PX) {
      document.getElementById('map').scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    map.setView([lat, lon], Math.max(map.getZoom ? map.getZoom() : 15, 15));
    const marker = inc.eid != null ? incidentMarkers.get(String(inc.eid)) : null;
    if (marker && marker.openPopup) {
      marker.openPopup();
    } else if (L.popup) {
      L.popup().setLatLng([lat, lon]).setContent(incidentPopupHtml(inc)).openOn(map);
    }
  }

  function renderIncidentLayer() {
    if (!map || !incidentLayer || typeof L === 'undefined') return;
    incidentLayer.clearLayers();
    incidentMarkers = new Map();

    const activeBkk = getActiveBangkokIncidents();

    if (state.hasPlanned && state.currentRoutes.length > 0) {
      // Keep every active Bangkok-area incident visible at 0.45 opacity,
      // and show incidents within 300 m of the route at full opacity on top.
      // Route copies come first, so a background duplicate of an on-route incident is dropped
      // (preferEnglish: false so the route copy object itself is kept for the identity check).
      const routeIncs = getPlannedRouteIncidents();
      const onRoute = new Set(routeIncs);
      BKK.dedupeIncidents(routeIncs.concat(activeBkk), { preferEnglish: false }).forEach(function (inc) {
        if (onRoute.has(inc)) addIncidentMarker(inc, 1, 600);
        else addIncidentMarker(inc, 0.45, 0);
      });
    } else {
      // No route yet: show active Bangkok incidents at full opacity
      activeBkk.forEach(function (inc) {
        addIncidentMarker(inc, 1, 0);
      });
    }
  }

  // ---------- OSRM Routing & Planning ----------

  // Hide every result card and route line so a failed (re-)plan never leaves the
  // previous trip's answer on screen next to the error.
  function clearResults() {
    state.currentRoutes = [];
    state.currentRouteKey = null;
    state.selectedRouteIndex = 0;
    els.answerSection.classList.add('hidden');
    closeLogTrip();
    showLogTripMsg('');
    els.waitSection.classList.add('hidden');
    els.routesSection.classList.add('hidden');
    els.curveSection.classList.add('hidden');
    els.heatmapSection.classList.remove('hidden');
    els.footerBasis.textContent = BKK.BASIS_TEXT;
    renderRoutesOnMap(false);
    renderIncidentLayer();
    renderIncidentStatus();
  }

  let planSeq = 0;
  let quietPlan = false; // the automatic re-plan of the last trip on page load: don't scroll

  // From/To changed while OSRM is still answering for the old places: drop that request so its
  // late answer can't be shown for places no longer in the inputs, and re-enable "Plan drive"
  // (a disabled button silently swallowed the user's click).
  function cancelPendingPlan() {
    if (!els.planBtn.disabled) return;
    planSeq++;
    quietPlan = false;
    setPlanBusy(false);
  }

  function setPlanBusy(busy) {
    els.planBtn.disabled = busy;
    els.planBtn.textContent = busy ? 'Finding routes…' : 'Plan drive';
  }

  async function planDrive() {
    const seq = ++planSeq;
    setPlanBusy(false); // a superseded in-flight request must not leave the button stuck
    showFormError('');

    // If user typed an exact saved/preset name without clicking dropdown, resolve it
    // (via setPlace so the map marker and save bar are updated too)
    ['from', 'to'].forEach(function (field) {
      if (!state[field]) {
        const val = fieldEls(field).input.value.trim().toLowerCase();
        if (val) {
          const match = getAllSavedPlaces().find((p) => p.name.toLowerCase() === val);
          if (match) setPlace(field, { name: match.name, lat: match.lat, lon: match.lon, preset: match.preset });
        }
      }
    });

    if (!state.from || !state.to) {
      clearResults();
      showFormError('Choose both From and To places (press Enter / 🔍, use ⭐ saved places, or 📍 pick on map).');
      return;
    }

    const key = routeCacheKey(state.from, state.to);
    if (state.routeCache.has(key)) {
      state.hasPlanned = true;
      recordRecentTrip(state.from, state.to);
      recomputeFromCache(true);
      return;
    }

    setPlanBusy(true);

    try {
      const url =
        OSRM_BASE +
        state.from.lon + ',' + state.from.lat + ';' +
        state.to.lon + ',' + state.to.lat +
        '?alternatives=3&overview=full&geometries=geojson&steps=true';
      let data;
      try {
        data = await fetchJson(url, OSRM_TIMEOUT_MS);
      } catch (err) {
        // The public OSRM demo server rate-limits / overloads: one quick automatic retry
        if (!isRetryable(err) || seq !== planSeq) throw err;
        await delay(OSRM_RETRY_DELAY_MS);
        if (seq !== planSeq) return;
        data = await fetchJson(url, OSRM_TIMEOUT_MS);
      }

      if (!data || data.code !== 'Ok' || !Array.isArray(data.routes) || data.routes.length === 0) {
        if (seq !== planSeq) return; // a newer plan superseded this one
        clearResults();
        showFormError(
          data && data.code === 'NoSegment'
            ? 'One of the points is too far from any road. Move the pin closer to a road.'
            : 'No driving route found between these two points.'
        );
        return;
      }

      state.routeCache.set(key, data.routes.slice(0, 3));
      if (seq !== planSeq) return;
      if (!state.from || !state.to || routeCacheKey(state.from, state.to) !== key) return;
      const isFirstPlan = !state.hasPlanned;
      state.hasPlanned = true;
      saveLastTrip();
      recordRecentTrip(state.from, state.to);
      recomputeFromCache(true);
      revealAnswerOnPhone(isFirstPlan && !quietPlan);
    } catch (err) {
      if (seq !== planSeq) return;
      clearResults();
      showFormError(osrmErrorText(err), planDrive);
    } finally {
      if (seq === planSeq) {
        setPlanBusy(false);
        quietPlan = false;
      }
    }
  }

  function osrmErrorText(err) {
    if (!isOnline()) return 'You are offline — routes need a connection. Reconnect and tap Retry.';
    if (err && err.isTimeout) return 'The routing server (OSRM) did not answer within 15 s. It is a free public server and is sometimes slow — tap Retry.';
    if (err && err.status === 429) return 'The routing server (OSRM) is busy (too many requests). Wait a moment and tap Retry.';
    if (err && err.status >= 500) return 'The routing server (OSRM) is having problems (HTTP ' + err.status + '). Tap Retry in a minute.';
    return 'Could not fetch routes from OSRM. Please try again.';
  }

  // Phones show the form above the results: after the first plan, bring the answer into view
  function revealAnswerOnPhone(isFirstPlan) {
    if (!isFirstPlan || window.innerWidth >= MOBILE_BREAKPOINT_PX) return;
    if (els.answerSection.scrollIntoView) {
      els.answerSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  // ---------- Last trip (restored on the next visit) ----------

  function placeForStorage(p) {
    return p ? { name: p.name, lat: p.lat, lon: p.lon, preset: p.preset ? true : undefined } : null;
  }

  function saveLastTrip() {
    try {
      window.localStorage.setItem(LAST_TRIP_KEY, JSON.stringify({
        from: placeForStorage(state.from),
        to: placeForStorage(state.to),
      }));
    } catch (_) {
      // Ignore storage quota / private mode errors
    }
  }

  function loadLastTrip() {
    try {
      const t = JSON.parse(window.localStorage.getItem(LAST_TRIP_KEY) || 'null');
      const ok = function (p) {
        return p && typeof p.name === 'string' && Number.isFinite(p.lat) && Number.isFinite(p.lon);
      };
      if (!t || !ok(t.from) || !ok(t.to)) return null;
      return { from: t.from, to: t.to };
    } catch (_) {
      return null;
    }
  }

  function recomputeFromCache(fitMap) {
    if (!state.from || !state.to) return;
    const key = routeCacheKey(state.from, state.to);
    const rawRoutes = state.routeCache.get(key);
    if (!rawRoutes) return;

    const { hour, minute } = parseTimeInput(state.time);
    const chosenDate = BKK.bangkokDateForDayTime(state.day, hour, minute, new Date());
    // Real trips the user logged on this corridor (same From/To within 1 km)
    const calOpts = { calibration: currentCalibrationTrips() };

    const enriched = rawRoutes.map(function (r, idx) {
      const distanceKm = r.distance / 1000;
      const osrmMinutes = r.duration / 60;
      const coords = r.geometry && r.geometry.coordinates ? r.geometry.coordinates : [];
      const roads = BKK.topRoadsFromSteps(r.legs, 3);
      const split = BKK.splitRoute(r);

      let tripKind = 'bangkok';
      if (split.bkkKm <= 1e-6) {
        tripKind = 'outside';
      } else if (split.outKm > 1e-6) {
        tripKind = 'mixed';
      }

      let calc;
      let departDateForIncidents = chosenDate;

      if (tripKind === 'outside') {
        if (state.mode === 'arrive') {
          departDateForIncidents = new Date(chosenDate.getTime() - osrmMinutes * 60000);
        }
        calc = {
          ok: true,
          kind: 'outside',
          bkkMinutes: 0,
          outMinutes: osrmMinutes,
          totalMinutes: osrmMinutes,
          minutes: osrmMinutes,
          departDate: departDateForIncidents,
          segments: [],
        };
      } else if (tripKind === 'mixed') {
        if (state.mode === 'arrive') {
          // Handles both outbound (Bangkok part first) and inbound (outside part first) trips
          calc = BKK.leaveByEstimate(split, chosenDate, calOpts);
          if (calc.ok) {
            departDateForIncidents = calc.departDate;
          }
        } else {
          calc = BKK.tripEstimate(split, chosenDate, calOpts);
        }
      } else {
        // All inside Bangkok (whole OSRM distance)
        if (state.mode === 'arrive') {
          const lb = BKK.leaveBy(distanceKm, chosenDate, calOpts);
          if (lb.ok) {
            departDateForIncidents = lb.departDate;
            calc = Object.assign({}, lb, {
              kind: 'bangkok',
              bkkMinutes: lb.minutes,
              modelBkkMinutes: lb.modelMinutes,
              outMinutes: 0,
              totalMinutes: lb.minutes,
            });
          } else {
            calc = Object.assign({}, lb, { kind: 'bangkok' });
          }
        } else {
          // Same core path (and same calibration) the "Go now or wait?" card uses
          calc = BKK.tripEstimate({ bkkKm: distanceKm, outKm: 0, outEmptyMin: 0 }, chosenDate, calOpts);
        }
      }

      // Nationwide active incidents within 300 m of the full route
      const incidents = BKK.incidentsNearRoute(state.incidents, coords, departDateForIncidents, ROUTE_INCIDENT_RADIUS_M);

      return {
        rawIndex: idx,
        distanceKm,
        osrmMinutes,
        split,
        tripKind,
        coords,
        roads,
        calc,
        iticMinutes: tripKind === 'outside' ? null : (calc.ok ? calc.totalMinutes : null),
        departDate: departDateForIncidents,
        chosenDate,
        calTrips: calOpts.calibration,
        incidents,
      };
    });

    // Keep the user's selected alternative across background recomputes (60 s "Now" tick,
    // 5-min incident refresh, day/time/mode changes). Only a fresh plan resets to Recommended.
    const prevSelected = state.currentRoutes[state.selectedRouteIndex];
    const keepRawIndex =
      !fitMap && state.currentRouteKey === key && prevSelected ? prevSelected.rawIndex : null;

    state.currentRoutes = BKK.rankRoutes(enriched);
    state.currentRouteKey = key;
    const keptIndex = state.currentRoutes.findIndex(function (r) { return r.rawIndex === keepRawIndex; });
    state.selectedRouteIndex = keptIndex >= 0 ? keptIndex : 0;
    if (fitMap) {
      closeLogTrip();
      showLogTripMsg('');
    }

    renderAnswerCard();
    renderWaitAdvice();
    renderRouteCards();
    renderDepartureCurve();
    renderRoutesOnMap(Boolean(fitMap));
    renderIncidentLayer();
    renderIncidentStatus();
    updateHeatmapHighlight();
  }

  // ---------- Rendering: Answer Card ----------

  function basisTextForTrip(tripKind) {
    if (tripKind === 'outside') {
      return 'Basis: ' + BKK.OUTSIDE_BASIS_TEXT;
    }
    if (tripKind === 'mixed') {
      return BKK.BASIS_TEXT + ' ' + BKK.OUTSIDE_BASIS_TEXT;
    }
    return BKK.BASIS_TEXT;
  }

  // The route every result card describes: the one selected on the map / in Route options
  function selectedRoute() {
    return state.currentRoutes[state.selectedRouteIndex] || state.currentRoutes[0];
  }

  function selectRoute(idx) {
    state.selectedRouteIndex = idx;
    renderAnswerCard();
    renderWaitAdvice();
    renderRouteCards();
    renderDepartureCurve();
    renderRoutesOnMap(false);
  }

  function pluralTrips(n) {
    return n + ' real trip' + (n === 1 ? '' : 's');
  }

  // Google Maps + Waze navigation links, "Adjusted from N real trips" note + Reset, and "Log actual trip time"
  function renderAnswerExtras(rec) {
    const gmapsUrl = BKK.googleMapsDirUrl(state.from, state.to);
    const wazeLink = BKK.wazeUrl(state.to);
    if (gmapsUrl) {
      els.answerGmaps.href = gmapsUrl;
      els.answerGmaps.classList.remove('hidden');
    } else {
      els.answerGmaps.classList.add('hidden');
    }
    if (els.answerWaze) {
      if (wazeLink) {
        els.answerWaze.href = wazeLink;
        els.answerWaze.classList.remove('hidden');
      } else {
        els.answerWaze.classList.add('hidden');
      }
    }
    if (els.answerNav) {
      els.answerNav.classList.toggle('hidden', !gmapsUrl && !wazeLink);
    }

    // Calibration scales the Bangkok (iTIC) part, so it needs a successful iTIC estimate
    const canCalibrate = rec.tripKind !== 'outside' && rec.calc.ok;
    els.logTripBtn.classList.toggle('hidden', !canCalibrate);
    if (!canCalibrate) closeLogTrip();

    const cal = canCalibrate ? rec.calc.calibration : null;
    if (cal) {
      const modelTotal = rec.calc.modelBkkMinutes + (rec.calc.outMinutes || 0);
      const where = cal.scope === 'band'
        ? ' (' + BKK.calibrationBandLabel(cal.band) + ')'
        : ' on this route (other times of day)';
      els.calibText.textContent =
        'Adjusted from ' + pluralTrips(cal.count) + where + ' — traffic model alone says ' +
        formatDuration(modelTotal) + '.';
      els.calibNote.classList.remove('hidden');
    } else {
      els.calibText.textContent = '';
      els.calibNote.classList.add('hidden');
    }
  }

  function openLogTrip() {
    els.logTripForm.classList.remove('hidden');
    els.logTripBtn.setAttribute('aria-expanded', 'true');
    els.logTripMin.value = '';
    els.logTripMin.focus();
  }

  function closeLogTrip() {
    els.logTripForm.classList.add('hidden');
    els.logTripBtn.setAttribute('aria-expanded', 'false');
  }

  function showLogTripMsg(text, isError) {
    els.logTripMsg.textContent = text || '';
    els.logTripMsg.classList.toggle('hidden', !text);
    els.logTripMsg.classList.toggle('is-error', Boolean(isError));
  }

  function saveLoggedTrip() {
    const rec = selectedRoute();
    const actual = BKK.parseActualMinutes(els.logTripMin.value);
    if (!rec || !rec.calc.ok || rec.tripKind === 'outside') return;
    if (actual == null) {
      showLogTripMsg('Enter the real drive time in whole minutes (1–600).', true);
      return;
    }
    // Store the MODEL minutes (never already-adjusted ones) so the learned ratio cannot drift
    const bkkStart = rec.calc.bkkStartDate || rec.departDate;
    const res = BKK.logCalibrationTrip(loadCalibration(), state.from, state.to, {
      band: BKK.calibrationBand(bkkStart),
      modelMin: rec.calc.modelBkkMinutes,
      outMin: rec.calc.outMinutes || 0,
      actualMin: actual,
      at: Date.now(),
    });
    if (!res.ok) {
      showLogTripMsg('Could not save this trip.', true);
      return;
    }
    saveCalibration(res.store);
    closeLogTrip();
    const n = BKK.calibrationTripsFor(res.store, state.from, state.to).length;
    showLogTripMsg('Saved — ' + pluralTrips(n) + ' logged for this route. Estimates updated.');
    recomputeFromCache(false);
  }

  function resetCalibration() {
    if (!state.from || !state.to) return;
    saveCalibration(BKK.resetCalibrationCorridor(loadCalibration(), state.from, state.to));
    showLogTripMsg('Reset — back to the traffic model for this route.');
    recomputeFromCache(false);
  }

  function renderAnswerCard() {
    const rec = selectedRoute();
    if (!rec) return;
    renderAnswerExtras(rec);

    els.answerSection.classList.remove('hidden');
    const basis = basisTextForTrip(rec.tripKind);
    els.answerBasis.textContent = basis;
    els.footerBasis.textContent = basis;

    const osrmRounded = Math.max(1, Math.round(rec.osrmMinutes));

    if (rec.tripKind === 'outside') {
      // All outside Bangkok: OSRM empty-road time only, no congestion band
      els.answerTime.textContent = '≈ ' + formatDuration(rec.osrmMinutes);
      els.answerBand.textContent = '';
      els.answerBand.className = 'band-chip hidden';
      els.answerVerdict.textContent = BKK.NO_DATA_OUTSIDE_TEXT;

      if (state.mode === 'arrive') {
        els.answerOsrm.textContent =
          'Empty-road time (OSRM): ' + formatDuration(rec.osrmMinutes) +
          ' · ' + rec.distanceKm.toFixed(1) + ' km. Leave by ' +
          fmtHHMM(rec.departDate, true) + ' (empty-road).';
      } else {
        const arrDate = new Date(rec.departDate.getTime() + rec.osrmMinutes * 60000);
        els.answerOsrm.textContent =
          'Empty-road time (OSRM): ' + formatDuration(rec.osrmMinutes) +
          ' · ' + rec.distanceKm.toFixed(1) + ' km. Arrive ≈ ' +
          fmtHHMM(arrDate, true) + ' (empty-road).';
      }
    } else if (!rec.calc.ok) {
      // Rule 1: 00:00–04:59 window — never extrapolate
      els.answerTime.textContent = 'No iTIC data';
      els.answerBand.textContent = '00:00–04:59';
      els.answerBand.className = 'band-chip band-nodata';
      els.answerVerdict.textContent = BKK.NO_DATA_REASON + '.';
      els.answerOsrm.textContent =
        'Empty-road time (OSRM): ' + formatDuration(rec.osrmMinutes) +
        ' (free-flow only; no iTIC traffic data for 00:00–04:59).';
    } else if (rec.tripKind === 'mixed') {
      // Mixed trip: Bangkok iTIC part + outside Bangkok OSRM empty-road part
      const firstSeg = rec.calc.segments[0];
      const depParts = BKK.bangkokParts(rec.departDate);
      // Inbound trips reach Bangkok after the outside part — describe traffic at that time
      const isInbound = rec.calc.outLeadMin > 0 && rec.calc.bkkStartDate;
      const bkkParts = isInbound ? BKK.bangkokParts(rec.calc.bkkStartDate) : depParts;
      const spd = firstSeg ? firstSeg.speed : BKK.speedAt(bkkParts.dayName, bkkParts.hour);
      const b = BKK.band(spd);
      const trafficStr = isInbound
        ? b.label + ' Bangkok traffic (' + spd.toFixed(1) + ' km/h when you reach Bangkok ≈ ' +
          bkkParts.dayName + ' ' + fmtHHMM(rec.calc.bkkStartDate, true) + '). '
        : b.label + ' Bangkok traffic (' + spd.toFixed(1) + ' km/h at ' +
          depParts.dayName + ' ' + fmtHHMM(depParts) + '). ';

      els.answerTime.textContent = '≈ ' + formatDuration(rec.calc.totalMinutes);
      els.answerBand.textContent = b.label + ' (BKK)';
      els.answerBand.className = 'band-chip band-' + b.key;

      els.answerVerdict.textContent =
        'Bangkok part ' + fmtKm(rec.split.bkkKm) + ' km ≈ ' + formatDuration(rec.calc.bkkMinutes) +
        ' (iTIC average) + outside Bangkok ' + fmtKm(rec.split.outKm) + ' km ≈ ' +
        formatDuration(rec.split.outEmptyMin) + ' (empty-road time, no traffic data).';

      if (state.mode === 'arrive') {
        els.answerOsrm.textContent =
          trafficStr +
          'Leave by ' + fmtHHMM(depParts) + ' to arrive ' + fmtHHMM(rec.chosenDate) +
          '. Empty-road total (OSRM): ' + formatDuration(rec.osrmMinutes) + '.';
      } else {
        const arrDate = new Date(rec.departDate.getTime() + rec.calc.totalMinutes * 60000);
        els.answerOsrm.textContent =
          trafficStr +
          'Arrive ≈ ' + fmtHHMM(arrDate, true) +
          '. Empty-road total (OSRM): ' + formatDuration(rec.osrmMinutes) + '.';
      }
    } else {
      // All inside Bangkok — unchanged
      const iticRounded = Math.round(rec.calc.minutes);
      const firstSeg = rec.calc.segments[0];
      const depParts = BKK.bangkokParts(rec.departDate);
      const spd = firstSeg ? firstSeg.speed : BKK.speedAt(depParts.dayName, depParts.hour);
      const b = BKK.band(spd);

      els.answerTime.textContent = '≈ ' + formatDuration(rec.calc.minutes);
      els.answerBand.textContent = b.label;
      els.answerBand.className = 'band-chip band-' + b.key;

      const buf = state.mode === 'arrive' ? rec.calc.buffer : BKK.bufferMinutes(rec.calc.minutes);
      const totalDoorToDoor = Math.round(rec.calc.minutes + buf);

      if (state.mode === 'arrive') {
        els.answerVerdict.textContent =
          b.label + ' traffic (' + spd.toFixed(1) + ' km/h city-wide at ' +
          depParts.dayName + ' ' + fmtHHMM(depParts) + '). ' +
          'Leave by ' + fmtHHMM(depParts) + ' to arrive ' + fmtHHMM(rec.chosenDate) +
          ' (allow ' + totalDoorToDoor + ' min door to door).';
      } else {
        const arrDate = new Date(rec.departDate.getTime() + rec.calc.minutes * 60000);
        els.answerVerdict.textContent =
          b.label + ' traffic (' + spd.toFixed(1) + ' km/h city-wide at ' +
          depParts.dayName + ' ' + fmtHHMM(depParts) + '). ' +
          'Arrive ≈ ' + fmtHHMM(arrDate, true) + '. Allow ' + totalDoorToDoor + ' min door to door.';
      }

      const added = Math.max(0, iticRounded - osrmRounded);
      els.answerOsrm.textContent =
        'Empty-road time (OSRM): ' + formatDuration(rec.osrmMinutes) + '. Traffic adds ≈ ' + added + ' min.';
    }

    renderHolidayNote(rec);

    // Active incidents on the selected route (covers the whole route)
    if (rec.incidents.length > 0) {
      els.answerAvoid.innerHTML = '';
      rec.incidents.forEach(function (inc) {
        const meta = incidentMeta(inc);
        const until = formatUntil(inc.stop);
        const line = document.createElement('div');
        line.className = 'avoid-item';
        const text = document.createElement('span');
        text.className = 'avoid-text';
        text.textContent =
          '⚠ ' + incidentHeadline(inc) +
          (Number.isFinite(inc.distanceMeters) ? ' · ' + fmtMeters(inc.distanceMeters) + ' from route' : '') +
          (until ? ' · ' + until : '');
        line.appendChild(text);
        if (map) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'text-btn avoid-show';
          btn.textContent = 'Show on map';
          btn.setAttribute('aria-label', 'Show ' + meta.label + ' on map');
          btn.addEventListener('click', function () { showIncidentOnMap(inc); });
          line.appendChild(btn);
        }
        els.answerAvoid.appendChild(line);
      });
      els.answerAvoid.classList.remove('hidden');
    } else {
      els.answerAvoid.innerHTML = '';
      els.answerAvoid.classList.add('hidden');
    }
  }

  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  function fmtDayDate(date) {
    const p = BKK.bangkokParts(date);
    return p.dayName + ' ' + p.day + ' ' + MONTHS[p.month - 1];
  }

  // Thai public holiday on the travel day: the weekday iTIC averages overstate traffic
  function renderHolidayNote(rec) {
    const hol = rec.departDate ? BKK.publicHolidayOn(rec.departDate) : null;
    if (!hol) {
      els.holidayNote.textContent = '';
      els.holidayNote.classList.add('hidden');
      return;
    }
    let text = fmtDayDate(rec.departDate) + ' is a public holiday: ' + hol.name + '.';
    if (!hol.weekday) {
      text += ' Weekend traffic is already assumed.';
    } else if (rec.tripKind !== 'outside' && rec.calc.ok) {
      const p = BKK.bangkokParts(rec.departDate);
      const sunDate = BKK.bangkokDateForDayTime('Sun', p.hour, p.minute, new Date());
      const split = rec.tripKind === 'mixed' ? rec.split : { bkkKm: rec.distanceKm, outKm: 0, outEmptyMin: 0 };
      const sun = BKK.tripEstimate(split, sunDate, { calibration: rec.calTrips });
      text += ' Traffic is usually much lighter than a normal ' + p.dayName +
        ', so this estimate is likely too high.';
      if (sun.ok) {
        text += ' With Sunday traffic at the same time: ≈ ' + formatDuration(sun.totalMinutes) + '.';
      }
    } else {
      text += ' Traffic is usually much lighter than a normal ' + BKK.bangkokParts(rec.departDate).dayName + '.';
    }
    els.holidayNote.textContent = text;
    els.holidayNote.classList.remove('hidden');
  }

  // ---------- Rendering: Go now or wait? Card ----------

  function renderWaitAdvice() {
    const route = selectedRoute();

    // Show only in Leave-at mode, and hide for all-outside trips
    if (!route || state.mode !== 'leave' || route.tripKind === 'outside') {
      els.waitSection.classList.add('hidden');
      return;
    }

    // "Now" must be the exact departure the answer card used (the time shown in the input),
    // not a fresh new Date() a few minutes off — otherwise the two cards can disagree by 1–2 min.
    const baseDate = route.departDate;
    const isMixed = route.tripKind === 'mixed';
    const isInbound = isMixed && route.split.outLeadMin > 0;
    const distKm = isMixed ? route.split.bkkKm : route.distanceKm;
    const advice = BKK.waitAdvice(distKm, baseDate, undefined, {
      outEmptyMin: isMixed ? route.split.outEmptyMin : 0,
      outLeadMin: isMixed ? route.split.outLeadMin : 0,
      calibration: route.calTrips,
    });

    els.waitSection.classList.remove('hidden');
    els.waitTitle.textContent = state.isNowTime
      ? 'Go now or wait?'
      : 'Leave at ' + state.time + ' or wait?';
    els.waitVerdict.textContent = advice.text;
    const nowCal = advice.options[0] && advice.options[0].calibration;
    els.waitBasis.textContent = BKK.BASIS_TEXT +
      (nowCal ? ' Times adjusted from your ' + pluralTrips(route.calTrips.length) + ' on this route.' : '');

    if (route.tripKind === 'mixed') {
      els.waitMixedNote.textContent =
        'Based on the Bangkok part only (' + fmtKm(route.split.bkkKm) +
        ' km) — outside Bangkok has no traffic data.';
      els.waitMixedNote.classList.remove('hidden');
    } else {
      els.waitMixedNote.textContent = '';
      els.waitMixedNote.classList.add('hidden');
    }

    // One row of 5 pills: Now · +30 · +60 · +90 · +120
    els.waitPills.innerHTML = '';
    advice.options.forEach(function (opt, idx) {
      const pill = document.createElement('button');
      pill.type = 'button';
      const bandKey = opt.ok ? opt.band.key : 'nodata';
      const isBest = advice.best === idx && opt.ok;
      pill.className = 'wait-pill band-' + bandKey + (isBest ? ' is-best' : '');
      const offsetLabel = opt.offsetMin === 0 ? 'Now' : '+' + opt.offsetMin;
      const departStr = fmtHHMM(opt.depart, false);
      // Door-to-door time, same number and same formatter as the answer card
      const minStr = opt.ok ? formatDuration(opt.totalMinutes) : '—';

      pill.title =
        offsetLabel + ' (' + departStr + '): ' +
        (opt.ok
          ? formatDuration(opt.totalMinutes) + ' (' + opt.speedAtDepart.toFixed(1) + ' km/h, ' + opt.band.label + ')'
          : BKK.NO_DATA_REASON);

      pill.innerHTML =
        '<span class="wait-pill-offset">' + escapeHtml(offsetLabel) + '</span>' +
        '<span class="wait-pill-depart">' + escapeHtml(departStr) + '</span>' +
        '<span class="wait-pill-min">' + escapeHtml(minStr) + '</span>';

      pill.addEventListener('click', function () {
        const dp = BKK.bangkokParts(opt.depart);
        const keepNow = opt.offsetMin === 0 && state.isNowTime;
        setDayAndTime(dp.dayName, pad2(dp.hour) + ':' + pad2(dp.minute), { isNow: keepNow });
      });

      els.waitPills.appendChild(pill);
    });

    // Small verification table under the pills (depart, minutes, [leave/reach BKK], arrive)
    const bkkCol = isInbound ? 'Reach BKK' : 'Leave BKK';
    const rows = [
      isMixed
        ? '<thead><tr><th>Depart</th><th>Minutes (BKK)</th><th>' + bkkCol + '</th><th>Arrive ≈</th></tr></thead><tbody>'
        : '<thead><tr><th>Depart</th><th>Minutes</th><th>Arrive</th></tr></thead><tbody>',
    ];
    advice.options.forEach(function (opt, idx) {
      const offsetLabel = opt.offsetMin === 0 ? 'Now' : '+' + opt.offsetMin;
      const departStr = fmtHHMM(opt.depart, false) + ' (' + offsetLabel + ')';
      const minStr = opt.ok ? opt.minutes.toFixed(1) + ' min' : '—';
      const bkkTime = isInbound ? opt.enterBkk : opt.exitBkk;
      const exitStr = opt.ok && bkkTime ? fmtHHMM(bkkTime, true) : '—';
      const arrStr = opt.ok ? fmtHHMM(opt.arrive, true) : '—';
      const isBest = advice.best === idx && opt.ok;
      rows.push(
        '<tr' + (isBest ? ' class="is-best"' : '') + '>' +
        '<td>' + escapeHtml(departStr) + '</td>' +
        '<td>' + escapeHtml(minStr) + '</td>' +
        (isMixed ? '<td>' + escapeHtml(exitStr) + '</td>' : '') +
        '<td>' + escapeHtml(arrStr) + '</td>' +
        '</tr>'
      );
    });
    rows.push('</tbody>');
    els.waitTable.innerHTML = rows.join('');
  }

  // ---------- Rendering: Route Cards ----------

  function renderRouteCards() {
    els.routesSection.classList.remove('hidden');
    els.routeCards.innerHTML = '';

    state.currentRoutes.forEach(function (r, idx) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'route-card' + (idx === state.selectedRouteIndex ? ' selected' : '');

      const label = idx === 0 ? 'Recommended' : 'Alternative ' + (idx + 1);
      let metricStr;
      let subStr;

      if (r.tripKind === 'outside') {
        metricStr = '≈ ' + formatDuration(r.osrmMinutes) + ' empty-road';
        subStr = 'Empty-road (OSRM): ' + formatDuration(r.osrmMinutes) + ' (outside Bangkok)';
      } else if (r.tripKind === 'mixed') {
        metricStr = r.calc.ok ? '≈ ' + formatDuration(r.calc.totalMinutes) : 'No iTIC data';
        subStr =
          'Bangkok ' + fmtKm(r.split.bkkKm) + ' km (' +
          (r.calc.ok ? '≈ ' + formatDuration(r.calc.bkkMinutes) + ' iTIC' : 'no iTIC data') +
          ') + outside ' + fmtKm(r.split.outKm) + ' km (≈ ' + formatDuration(r.split.outEmptyMin) +
          ' OSRM) · Empty-road (OSRM): ' + formatDuration(r.osrmMinutes);
      } else {
        metricStr = r.calc.ok ? '≈ ' + formatDuration(r.calc.minutes) + ' iTIC' : 'No iTIC data';
        subStr = 'Empty-road (OSRM): ' + formatDuration(r.osrmMinutes);
      }

      const roadsStr = r.roads.length > 0 ? r.roads.join(' → ') : 'Unnamed local roads';

      let badgesHtml = '';
      if (r.incidents.length > 0) {
        badgesHtml = '<div class="route-badges">' +
          r.incidents.map(function (inc) {
            const until = formatUntil(inc.stop);
            return '<span class="incident-badge">⚠ ' +
              escapeHtml(incidentHeadline(inc)) +
              (until ? ', ' + escapeHtml(until) : '') +
              '</span>';
          }).join('') +
          '</div>';
      }

      card.innerHTML =
        '<div class="route-card-top">' +
          '<span class="route-label' + (idx === 0 ? ' is-rec' : '') + '">' + escapeHtml(label) + '</span>' +
          '<span class="route-metrics">' + escapeHtml(metricStr) + ' · ' + r.distanceKm.toFixed(1) + ' km</span>' +
        '</div>' +
        '<div class="route-sub">' + escapeHtml(subStr) + '</div>' +
        '<div class="route-roads">Via: ' + escapeHtml(roadsStr) + '</div>' +
        badgesHtml;

      card.addEventListener('click', function () {
        selectRoute(idx);
      });

      els.routeCards.appendChild(card);
    });
  }

  // ---------- Rendering: Routes on Map ----------

  function renderRoutesOnMap(fitBounds) {
    if (!map || typeof L === 'undefined') return;

    routeLayers.forEach(function (l) {
      map.removeLayer(l);
    });
    routeLayers = [];

    const allBounds = [];

    // Draw alternatives first, then recommended/selected on top
    const drawOrder = state.currentRoutes
      .map(function (r, idx) { return { r, idx }; })
      .sort(function (a, b) {
        if (a.idx === state.selectedRouteIndex) return 1;
        if (b.idx === state.selectedRouteIndex) return -1;
        return b.idx - a.idx;
      });

    drawOrder.forEach(function (item) {
      const idx = item.idx;
      const r = item.r;
      if (!r.coords.length) return;
      const latlngs = r.coords.map(function (c) { return [c[1], c[0]]; });
      const isRec = idx === 0;
      const isSel = idx === state.selectedRouteIndex;

      const style = isRec
        ? { color: '#2563eb', weight: isSel ? 7 : 5, opacity: isSel ? 0.95 : 0.75 }
        : { color: isSel ? '#0f766e' : '#64748b', weight: isSel ? 6 : 4, opacity: isSel ? 0.95 : 0.6 };

      const poly = L.polyline(latlngs, style).addTo(map);
      poly.on('click', function () {
        selectRoute(idx);
      });
      routeLayers.push(poly);
      allBounds.push(poly.getBounds());
    });

    if (fitBounds && allBounds.length > 0) {
      const combined = allBounds[0];
      for (let i = 1; i < allBounds.length; i++) {
        combined.extend(allBounds[i]);
      }
      map.invalidateSize();
      map.fitBounds(combined, { padding: [36, 36] });
    }
  }

  // ---------- Rendering: Best Time to Leave (SVG Chart + Table) ----------

  function renderDepartureCurve() {
    const route = state.currentRoutes[state.selectedRouteIndex] || state.currentRoutes[0];
    if (!route) return;

    // Hide chart and heatmap for all-outside trips; apply to Bangkok part only for mixed trips
    if (route.tripKind === 'outside') {
      els.curveSection.classList.add('hidden');
      els.heatmapSection.classList.add('hidden');
      return;
    }

    els.heatmapSection.classList.remove('hidden');
    const curveDistKm = route.tripKind === 'mixed' ? route.split.bkkKm : route.distanceKm;
    // Inbound mixed trips: bars are the hour you REACH Bangkok, not the hour you leave home
    const isInbound = route.tripKind === 'mixed' && route.split.outLeadMin > 0;
    const bkkStart = isInbound && route.calc.ok ? route.calc.bkkStartDate : null;
    const curveDay = bkkStart ? BKK.bangkokParts(bkkStart).dayName : state.day;
    const curve = BKK.departureCurve(curveDistKm, curveDay);
    els.curveSection.classList.remove('hidden');
    els.curveChart.dataset.day = curveDay;
    if (isInbound) {
      els.curveTitle.textContent =
        'Best time to reach Bangkok — Bangkok part (' + curveDay + ', ' + fmtKm(curveDistKm) + ' km)';
    } else {
      els.curveTitle.textContent =
        route.tripKind === 'mixed'
          ? 'Best time to leave — Bangkok part (' + curveDay + ', ' + fmtKm(curveDistKm) + ' km)'
          : 'Best time to leave (' + curveDay + ', ' + route.distanceKm.toFixed(1) + ' km)';
    }
    els.curveBasis.textContent = BKK.BASIS_TEXT;

    if (curve.bestIndex >= 0 && curve.worstIndex >= 0) {
      const bestEntry = curve.hours[curve.bestIndex];
      const worstEntry = curve.hours[curve.worstIndex];
      els.curveSummary.textContent =
        'Best: ' + (isInbound ? 'reach Bangkok ' : 'leave ') +
        pad2(bestEntry.hour) + ':00 (' + Math.round(bestEntry.minutes) + ' min). ' +
        'Worst: ' + pad2(worstEntry.hour) + ':00 (' + Math.round(worstEntry.minutes) + ' min).';
    } else {
      els.curveSummary.textContent = 'Trip exceeds the 05:00–23:59 iTIC data window for all departure hours.';
    }

    const { hour: chosenHour } = parseTimeInput(state.time);
    let activeHour = chosenHour;
    if (bkkStart) {
      activeHour = BKK.bangkokParts(bkkStart).hour;
    } else if (route.calc.ok && !isInbound) {
      activeHour = BKK.bangkokParts(route.departDate).hour;
    }

    // Build inline SVG bar chart. The viewBox is close to the real on-screen width (~330–370 px)
    // so 12-unit text renders at ~10–11 px; at the old 608-unit width labels shrank to ~6 px.
    const W = 420;
    const H = 210;
    const padL = 34;
    const padR = 6;
    const padT = 24;
    const padB = 26;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const validMins = curve.hours.filter(Boolean).map((e) => e.minutes);
    const maxVal = validMins.length ? Math.max.apply(null, validMins) : 10;
    const yMax = Math.max(5, Math.ceil(maxVal / 5) * 5);

    const slotW = plotW / BKK.HOURS.length;
    const barW = Math.max(8, slotW - 4);

    const barColorVar = {
      light: 'var(--band-light-bar)',
      moderate: 'var(--band-moderate-bar)',
      heavy: 'var(--band-heavy-bar)',
      severe: 'var(--band-severe-bar)',
    };

    const parts = [];
    parts.push('<svg class="curve-svg" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Travel time by ' + (isInbound ? 'Bangkok arrival' : 'departure') + ' hour on ' + curveDay + '">');

    // Horizontal grid lines (0, mid, top)
    [0, Math.round(yMax / 2), yMax].forEach(function (tick) {
      const y = padT + plotH - (tick / yMax) * plotH;
      parts.push('<line x1="' + padL + '" y1="' + y.toFixed(1) + '" x2="' + (W - padR) + '" y2="' + y.toFixed(1) + '" stroke="var(--border)" stroke-width="1" />');
      parts.push('<text x="' + (padL - 5) + '" y="' + (y + 4).toFixed(1) + '" text-anchor="end" font-size="12" fill="var(--text-muted)">' + tick + 'm</text>');
    });

    curve.hours.forEach(function (entry, i) {
      const hr = BKK.HOURS[i];
      const x = padL + i * slotW + (slotW - barW) / 2;
      const cx = x + barW / 2;
      const isBest = i === curve.bestIndex;
      const isWorst = i === curve.worstIndex;
      const isSel = hr === activeHour;

      if (entry) {
        const h = Math.max(2, (entry.minutes / yMax) * plotH);
        const y = padT + plotH - h;
        const fill = barColorVar[entry.band.key] || '#64748b';
        let stroke = 'none';
        let strokeWidth = 0;
        if (isBest) {
          stroke = '#15803d';
          strokeWidth = 2.5;
        } else if (isWorst) {
          stroke = '#b91c1c';
          strokeWidth = 2.5;
        }
        if (isSel) {
          stroke = 'var(--ring)';
          strokeWidth = 3;
        }

        parts.push(
          '<rect class="curve-bar" data-hour="' + hr + '" x="' + x.toFixed(1) + '" y="' + y.toFixed(1) +
          '" width="' + barW.toFixed(1) + '" height="' + h.toFixed(1) + '" rx="3" fill="' + fill +
          '" stroke="' + stroke + '" stroke-width="' + strokeWidth + '">' +
          '<title>' + pad2(hr) + ':00 — ' + Math.round(entry.minutes) + ' min (' + entry.speed.toFixed(1) + ' km/h, ' + entry.band.label + ')</title>' +
          '</rect>'
        );

        if (isBest) {
          parts.push('<text x="' + cx.toFixed(1) + '" y="' + Math.max(12, y - 6).toFixed(1) + '" text-anchor="middle" font-size="11" font-weight="700" fill="var(--chart-best-text)">Best</text>');
        } else if (isWorst) {
          parts.push('<text x="' + cx.toFixed(1) + '" y="' + Math.max(12, y - 6).toFixed(1) + '" text-anchor="middle" font-size="11" font-weight="700" fill="var(--chart-worst-text)">Worst</text>');
        }
      } else {
        parts.push('<text x="' + cx.toFixed(1) + '" y="' + (padT + plotH - 4).toFixed(1) + '" text-anchor="middle" font-size="12" fill="var(--text-muted)">—</text>');
      }

      parts.push(
        '<text x="' + cx.toFixed(1) + '" y="' + (H - 8) + '" text-anchor="middle" font-size="12" font-weight="' + (isSel ? '800' : '500') + '" fill="' + (isSel ? 'var(--text)' : 'var(--text-muted)') + '">' + pad2(hr) + '</text>'
      );
    });

    parts.push('</svg>');
    els.curveChart.innerHTML = parts.join('');
    // Bar clicks are handled by a single delegated listener (see onCurveBarClick)

    // Compact two-row table
    const hrRow = ['<tr><th>Hour</th>'];
    const minRow = ['<tr><th>Min</th>'];
    curve.hours.forEach(function (entry, i) {
      const hr = BKK.HOURS[i];
      const cls = hr === activeHour ? ' class="is-selected"' : '';
      hrRow.push('<th' + cls + '>' + pad2(hr) + '</th>');
      minRow.push('<td' + cls + '>' + (entry ? Math.round(entry.minutes) : '—') + '</td>');
    });
    hrRow.push('</tr>');
    minRow.push('</tr>');
    els.curveTable.innerHTML = '<thead>' + hrRow.join('') + '</thead><tbody>' + minRow.join('') + '</tbody>';
  }

  // ---------- Rendering: Week at a Glance Heatmap ----------

  function renderHeatmap() {
    const thead = ['<thead><tr><th>Day</th>'];
    BKK.HOURS.forEach(function (hr) {
      thead.push('<th>' + pad2(hr) + '</th>');
    });
    thead.push('</tr></thead>');

    const tbody = ['<tbody>'];
    BKK.DAYS.forEach(function (day) {
      tbody.push('<tr><th>' + day + '</th>');
      BKK.HOURS.forEach(function (hr) {
        const spd = BKK.speedAt(day, hr);
        const b = BKK.band(spd);
        const isCrunch = day === 'Sat' && hr >= 11 && hr <= 16;
        tbody.push(
          '<td><button type="button" class="hm-cell-btn band-' + b.key +
          (isCrunch ? ' is-crunch' : '') +
          '" data-day="' + day + '" data-hour="' + hr + '" title="' +
          day + ' ' + pad2(hr) + ':00 — ' + spd.toFixed(1) + ' km/h (' + b.label + ')' +
          (isCrunch ? ' · Saturday midday crunch' : '') +
          '">' + spd.toFixed(1) + '</button></td>'
        );
      });
      tbody.push('</tr>');
    });
    tbody.push('</tbody>');

    els.heatmapTable.innerHTML = thead.join('') + tbody.join('');
    els.heatmapTable.querySelectorAll('.hm-cell-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        const d = btn.dataset.day;
        const h = parseInt(btn.dataset.hour, 10);
        setDayAndTime(d, pad2(h) + ':00');
      });
    });

    updateHeatmapHighlight();
  }

  function updateHeatmapHighlight() {
    const { hour } = parseTimeInput(state.time);
    els.heatmapTable.querySelectorAll('.hm-cell-btn').forEach(function (btn) {
      const match = btn.dataset.day === state.day && parseInt(btn.dataset.hour, 10) === hour;
      btn.classList.toggle('is-selected', match);
    });
  }

  // ---------- Day/Time & Mode Controls ----------

  function renderDayChips() {
    els.dayChips.innerHTML = '';
    BKK.DAYS.forEach(function (day) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'day-chip' + (day === state.day ? ' active' : '');
      btn.dataset.day = day;
      btn.setAttribute('aria-pressed', String(day === state.day));
      btn.addEventListener('click', function () {
        setDayAndTime(day, state.time);
      });
      els.dayChips.appendChild(btn);
    });
    updateDayChipDates();
  }

  // Each chip is the next such weekday (today included): show its date, and flag Thai public
  // holidays, so "Mon" is never ambiguous and a holiday Monday is visible before planning.
  let dayChipDateKey = null;

  function updateDayChipDates() {
    const now = new Date();
    const todayKey = BKK.bangkokDateKey(now);
    if (todayKey === dayChipDateKey) return;
    dayChipDateKey = todayKey;
    els.dayChips.querySelectorAll('.day-chip').forEach(function (chip) {
      const day = chip.dataset.day;
      const date = BKK.bangkokDateForDayTime(day, 12, 0, now);
      const p = BKK.bangkokParts(date);
      const hol = BKK.publicHolidayOn(date);
      chip.innerHTML =
        '<span class="day-chip-name">' + day + '</span>' +
        '<span class="day-chip-date">' + p.day + (hol ? '<span class="day-chip-hol" aria-hidden="true">•</span>' : '') + '</span>';
      chip.title = fmtDayDate(date) + (BKK.bangkokDateKey(date) === todayKey ? ' (today)' : '') +
        (hol ? ' — public holiday: ' + hol.name : '');
      chip.setAttribute('aria-label', chip.title);
      chip.classList.toggle('is-holiday', Boolean(hol));
    });
  }

  function updateNowBtnState() {
    if (!els.nowBtn) return;
    els.nowBtn.classList.toggle('active', state.isNowTime);
    els.nowBtn.setAttribute('aria-pressed', String(state.isNowTime));
  }

  function setDayAndTime(day, timeStr, opts) {
    const options = opts || {};
    state.day = day;
    state.time = timeStr;
    state.isNowTime = Boolean(options.isNow);
    els.timeInput.value = timeStr;
    els.dayChips.querySelectorAll('.day-chip').forEach(function (chip) {
      const active = chip.dataset.day === day;
      chip.classList.toggle('active', active);
      chip.setAttribute('aria-pressed', String(active));
    });
    updateNowBtnState();
    updateHeatmapHighlight();
    if (state.hasPlanned && state.from && state.to) {
      // Re-plan from cached OSRM routes without calling OSRM again
      recomputeFromCache(false);
    }
  }

  function currentBangkokRoundedDayTime() {
    const nowParts = BKK.bangkokParts(new Date());
    let totalMin = nowParts.hour * 60 + nowParts.minute;
    totalMin = Math.round(totalMin / 5) * 5;
    let dayIdx = BKK.DAYS.indexOf(nowParts.dayName);
    if (totalMin >= 24 * 60) {
      totalMin = 0;
      dayIdx = (dayIdx + 1) % 7;
    }
    const hr = Math.floor(totalMin / 60);
    const mn = totalMin % 60;
    return {
      day: BKK.DAYS[dayIdx >= 0 ? dayIdx : 0],
      time: pad2(hr) + ':' + pad2(mn),
    };
  }

  function refreshNowIfActive() {
    updateDayChipDates(); // dates roll over at midnight even when "Now" is off
    if (!state.isNowTime) return;
    const nowDT = currentBangkokRoundedDayTime();
    state.day = nowDT.day;
    state.time = nowDT.time;
    els.timeInput.value = state.time;
    els.dayChips.querySelectorAll('.day-chip').forEach(function (chip) {
      const active = chip.dataset.day === state.day;
      chip.classList.toggle('active', active);
      chip.setAttribute('aria-pressed', String(active));
    });
    updateHeatmapHighlight();
    // Recompute in either mode so the results always match the time shown in the input
    if (state.hasPlanned && state.from && state.to) {
      recomputeFromCache(false);
    }
  }

  function setMode(mode, opts) {
    state.mode = mode;
    els.modeBtns.forEach(function (btn) {
      const active = btn.dataset.mode === mode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    // "Arrive by" a constantly ticking "now" makes no sense: freeze the shown time
    if (mode === 'arrive' && state.isNowTime) {
      state.isNowTime = false;
      updateNowBtnState();
    }
    if (!(opts && opts.silent) && state.hasPlanned && state.from && state.to) {
      recomputeFromCache(false);
    }
  }

  // Curve bars are DEPARTURE hours (or Bangkok-entry hours for inbound trips),
  // so a click always plans in "Leave at" mode — never as an arrival time.
  function onCurveBarClick(hr) {
    if (!Number.isInteger(hr)) return;
    const day = els.curveChart.dataset.day || state.day;
    if (state.mode !== 'leave') {
      setMode('leave', { silent: true }); // setDayAndTime below recomputes once
    }
    const route = state.currentRoutes[state.selectedRouteIndex] || state.currentRoutes[0];
    const leadMin = route && route.tripKind === 'mixed' ? route.split.outLeadMin || 0 : 0;
    if (leadMin > 0) {
      // Inbound: leave early enough to reach Bangkok at HH:00
      const reach = BKK.bangkokDateForDayTime(day, hr, 0, new Date());
      const dep = BKK.bangkokParts(new Date(reach.getTime() - leadMin * 60000));
      setDayAndTime(dep.dayName, pad2(dep.hour) + ':' + pad2(dep.minute));
      return;
    }
    setDayAndTime(day, pad2(hr) + ':00');
  }

  // ---------- Event Wiring & Initialization ----------

  function initDefaults() {
    const nowDT = currentBangkokRoundedDayTime();
    state.day = nowDT.day;
    state.time = nowDT.time;
    state.isNowTime = true;
    els.timeInput.value = state.time;
    updateNowBtnState();

    els.footerBasis.textContent = BKK.BASIS_TEXT;
  }

  function wireEvents() {
    // Form submit = Plan drive
    els.form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      planDrive();
    });

    // Typeahead search, empty-focus quick pick, and ARIA listbox keyboard navigation
    ['from', 'to'].forEach(function (field) {
      const f = fieldEls(field);
      const fs = fieldSearch[field];

      f.input.addEventListener('focus', function () {
        if (!f.input.value.trim()) {
          openQuickPick(field);
        }
      });

      f.input.addEventListener('keydown', function (ev) {
        if (ev.isComposing) return;
        const ddOpen = !f.dropdown.classList.contains('hidden');

        if (ev.key === 'ArrowDown') {
          ev.preventDefault();
          if (!ddOpen && !f.input.value.trim()) {
            openQuickPick(field);
          }
          const options = getDropdownOptions(field);
          if (options.length > 0 && !f.dropdown.classList.contains('hidden')) {
            const next = fs.activeIndex < options.length - 1 ? fs.activeIndex + 1 : 0;
            setActiveOption(field, next);
          }
          return;
        }

        if (ev.key === 'ArrowUp') {
          if (!ddOpen) return;
          const options = getDropdownOptions(field);
          if (options.length > 0) {
            ev.preventDefault();
            const prev = fs.activeIndex > 0 ? fs.activeIndex - 1 : options.length - 1;
            setActiveOption(field, prev);
          }
          return;
        }

        if (ev.key === 'Escape') {
          if (ddOpen) {
            ev.preventDefault();
            closeDropdowns();
          }
          return;
        }

        if (ev.key === 'Enter') {
          ev.preventDefault();
          submitSearchField(field);
        }
      });

      f.input.addEventListener('input', function () {
        // User edited text manually -> clear bound coords (and the map pin) until they select a result
        if (state[field] && f.input.value !== state[field].name) {
          cancelPendingPlan();
          state[field] = null;
          updateSaveBar(field);
          updateEndpointMarker(field);
        }
        schedulePhotonSearch(field);
      });
    });

    els.fromSearchBtn.addEventListener('click', function () { submitSearchField('from'); });
    els.toSearchBtn.addEventListener('click', function () { submitSearchField('to'); });

    if (els.mapExpandBtn) {
      els.mapExpandBtn.addEventListener('click', function () {
        setMapExpanded(!els.mapPane.classList.contains('is-expanded'));
      });
    }

    if (typeof window.addEventListener === 'function') {
      window.addEventListener('resize', function () {
        placeMapForViewport();
        if (map) map.invalidateSize();
      });
    }

    els.fromSavedBtn.addEventListener('click', function () { toggleSavedMenu('from'); });
    els.toSavedBtn.addEventListener('click', function () { toggleSavedMenu('to'); });

    els.fromPickBtn.addEventListener('click', function () {
      setPickMode(state.pickMode === 'from' ? null : 'from');
    });
    els.toPickBtn.addEventListener('click', function () {
      setPickMode(state.pickMode === 'to' ? null : 'to');
    });

    els.geoBtn.addEventListener('click', useMyLocation);

    els.swapBtn.addEventListener('click', function () {
      const prevFrom = state.from;
      const prevTo = state.to;
      const prevFromText = els.fromInput.value;
      const prevToText = els.toInput.value;
      state.from = prevTo;
      cancelPendingPlan();
      state.to = prevFrom;
      els.fromInput.value = prevToText;
      els.toInput.value = prevFromText;
      updateSaveBar('from');
      updateSaveBar('to');
      updateEndpointMarker('from');
      updateEndpointMarker('to');
      if (state.hasPlanned && state.from && state.to) {
        planDrive();
      }
    });

    // Save place inline flow
    document.querySelectorAll('.save-trigger').forEach(function (btn) {
      btn.addEventListener('click', function () {
        const field = btn.dataset.field;
        const f = fieldEls(field);
        f.saveName.value = state[field] ? state[field].name : '';
        f.saveInline.classList.remove('hidden');
        f.saveName.focus();
      });
    });

    ['from', 'to'].forEach(function (field) {
      const f = fieldEls(field);
      const confirmBtn = field === 'from' ? els.fromSaveConfirm : els.toSaveConfirm;
      const cancelBtn = field === 'from' ? els.fromSaveCancel : els.toSaveCancel;

      confirmBtn.addEventListener('click', function () {
        const place = state[field];
        const name = f.saveName.value.trim();
        if (!place || !name) return;
        const list = loadUserPlaces();
        list.push({ name, lat: place.lat, lon: place.lon });
        saveUserPlaces(list);
        state[field] = { name, lat: place.lat, lon: place.lon };
        f.input.value = name;
        updateEndpointMarker(field);
        updateSaveBar(field);
      });

      cancelBtn.addEventListener('click', function () {
        f.saveInline.classList.add('hidden');
      });

      // The name box sits inside the trip <form>: without this, Enter (or the mobile
      // keyboard's "Go") submits the form and re-plans instead of saving the place.
      f.saveName.addEventListener('keydown', function (ev) {
        if (ev.isComposing) return;
        if (ev.key === 'Enter') {
          ev.preventDefault();
          confirmBtn.click();
        } else if (ev.key === 'Escape') {
          ev.preventDefault();
          cancelBtn.click();
        }
      });
    });

    // "Log actual trip time" (personal calibration) + Reset
    els.logTripBtn.addEventListener('click', function () {
      if (els.logTripForm.classList.contains('hidden')) {
        showLogTripMsg('');
        openLogTrip();
      } else {
        closeLogTrip();
      }
    });
    els.logTripSave.addEventListener('click', saveLoggedTrip);
    els.logTripCancel.addEventListener('click', closeLogTrip);
    els.logTripMin.addEventListener('keydown', function (ev) {
      if (ev.isComposing) return;
      if (ev.key === 'Enter') {
        ev.preventDefault();
        saveLoggedTrip();
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        closeLogTrip();
      }
    });
    els.calibReset.addEventListener('click', resetCalibration);

    // Best-time chart: one delegated listener survives every SVG re-render
    els.curveChart.addEventListener('click', function (ev) {
      const bar = ev.target && ev.target.closest ? ev.target.closest('.curve-bar') : null;
      if (!bar) return;
      onCurveBarClick(parseInt(bar.getAttribute('data-hour'), 10));
    });

    // Mode segmented toggle
    els.modeBtns.forEach(function (btn) {
      btn.addEventListener('click', function () {
        setMode(btn.dataset.mode);
      });
    });

    // Time input change -> re-plan from cache
    els.timeInput.addEventListener('change', function () {
      if (els.timeInput.value) {
        setDayAndTime(state.day, els.timeInput.value, { isNow: false });
      }
    });

    // "Now" button -> reset to current Bangkok time and refresh every 60 s
    if (els.nowBtn) {
      els.nowBtn.addEventListener('click', function () {
        const nowDT = currentBangkokRoundedDayTime();
        setDayAndTime(nowDT.day, nowDT.time, { isNow: true });
      });
    }

    // Close dropdowns when clicking outside
    document.addEventListener('click', function (ev) {
      if (!ev.target.closest('.place-block')) {
        closeDropdowns();
      }
    });
  }

  // Phones freeze background tabs: timers stop, so on return the "Now" time and the incident
  // feed can be minutes or hours old. Catch up as soon as the page is visible / online again.
  function wireWakeUps() {
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState !== 'visible') return;
      refreshNowIfActive();
      if (!state.incidentsUpdatedAt || Date.now() - state.incidentsUpdatedAt.getTime() > 60 * 1000) {
        fetchIncidents();
      }
    });
    if (typeof window.addEventListener === 'function') {
      window.addEventListener('online', function () {
        fetchIncidents();
        // A plan that failed while offline: try again now that we are back
        if (!els.formError.classList.contains('hidden') && state.from && state.to) planDrive();
      });
    }
  }

  // Reopen with the last planned trip (From/To only; the time is always "Now")
  function restoreLastTrip() {
    const last = loadLastTrip();
    if (!last) return;
    setPlace('from', last.from);
    setPlace('to', last.to);
    quietPlan = true;
    planDrive();
  }

  // Boot
  initDefaults();
  renderDayChips();
  renderHeatmap();
  wireEvents();
  wireWakeUps();
  placeMapForViewport();
  initMap();
  if (map) map.invalidateSize();
  fetchIncidents();
  restoreLastTrip();
  window.setInterval(fetchIncidents, 5 * 60 * 1000);
  window.setInterval(refreshNowIfActive, 60 * 1000);
})();
