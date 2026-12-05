// Minimal fake DOM + fake Leaflet so app.js can be booted and driven inside Node's vm.
// Only implements what app.js actually touches. Elements built from innerHTML strings are
// not parsed (tests interact with createElement-built nodes and id/class elements from index.html).
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function makeEvent(type, props) {
  return Object.assign(
    {
      type,
      target: null,
      defaultPrevented: false,
      isComposing: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() {},
    },
    props || {}
  );
}

class FakeClassList {
  constructor() { this.set = new Set(); }
  add(...c) { c.forEach((x) => this.set.add(x)); }
  remove(...c) { c.forEach((x) => this.set.delete(x)); }
  contains(c) { return this.set.has(c); }
  toggle(c, force) {
    const on = force === undefined ? !this.set.has(c) : Boolean(force);
    if (on) this.set.add(c); else this.set.delete(c);
    return on;
  }
}

function camel(s) {
  return s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
}

export class FakeElement {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.listeners = {};
    this.attributes = {};
    this.dataset = {};
    this.style = {};
    this.classList = new FakeClassList();
    this._text = '';
    this._html = '';
    this.value = '';
    this.disabled = false;
    this.type = '';
    this.title = '';
    this.id = '';
  }
  get className() { return [...this.classList.set].join(' '); }
  set className(v) { this.classList.set = new Set(String(v).split(/\s+/).filter(Boolean)); }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
  set textContent(v) { this._text = String(v); this._html = ''; this.children = []; }
  get innerHTML() { return this._html; }
  set innerHTML(v) { this._html = String(v); this._text = ''; this.children = []; }
  appendChild(c) {
    if (c.parentNode && Array.isArray(c.parentNode.children)) {
      const idx = c.parentNode.children.indexOf(c);
      if (idx >= 0) c.parentNode.children.splice(idx, 1);
    }
    c.parentNode = this;
    this.children.push(c);
    return c;
  }
  setAttribute(k, v) {
    this.attributes[k] = String(v);
    if (k.startsWith('data-')) this.dataset[camel(k.slice(5))] = String(v);
    if (k === 'class') this.className = v;
  }
  removeAttribute(k) {
    delete this.attributes[k];
    if (k.startsWith('data-')) delete this.dataset[camel(k.slice(5))];
  }
  getAttribute(k) {
    if (k.startsWith('data-') && this.dataset[camel(k.slice(5))] !== undefined) return this.dataset[camel(k.slice(5))];
    return k in this.attributes ? this.attributes[k] : null;
  }
  addEventListener(t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); }
  dispatchEvent(ev) {
    if (!ev.target) ev.target = this;
    ev.currentTarget = this;
    (this.listeners[ev.type] || []).forEach((fn) => fn.call(this, ev));
    return !ev.defaultPrevented;
  }
  click() { if (!this.disabled) this.dispatchEvent(makeEvent('click')); }
  focus() {}
  scrollIntoView() {}
  matches(sel) { return sel.startsWith('.') && this.classList.contains(sel.slice(1)); }
  closest(sel) {
    for (let n = this; n; n = n.parentNode) if (n.matches && n.matches(sel)) return n;
    return null;
  }
  querySelectorAll(sel) {
    const out = [];
    const walk = (n) => n.children.forEach((c) => { if (c.matches(sel)) out.push(c); walk(c); });
    walk(this);
    return out;
  }
}

// Build the id/class elements declared in index.html (flat; no nesting needed by app.js)
function elementsFromIndexHtml() {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const all = [];
  const tagRe = /<([a-zA-Z][\w-]*)\s([^>]*)>/g;
  let m;
  while ((m = tagRe.exec(html))) {
    const attrs = {};
    const attrRe = /([\w-]+)="([^"]*)"/g;
    let a;
    while ((a = attrRe.exec(m[2]))) attrs[a[1]] = a[2];
    if (!attrs.id && !attrs.class) continue;
    const el = new FakeElement(m[1]);
    Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, v));
    if (attrs.id) el.id = attrs.id;
    all.push(el);
  }
  return all;
}

function makeLeaflet() {
  const layers = new Set();
  const layer = (extra) =>
    Object.assign(
      {
        addTo() { layers.add(this); return this; },
        on() { return this; },
        bindTooltip(t) { this.tooltip = t; return this; },
        bindPopup() { return this; },
        setLatLng(ll) { this.latlng = ll; return this; },
        getLatLng() { return { lat: this.latlng[0], lng: this.latlng[1] }; },
        clearLayers() {},
        getBounds() { return { extend() { return this; } }; },
      },
      extra
    );
  const container = { style: {} };
  const mapObj = {
    invalidateSizeCalls: 0,
    fitBoundsCalls: 0,
    setView() { return this; },
    on() { return this; },
    getContainer() { return container; },
    removeLayer(l) { layers.delete(l); },
    fitBounds() { this.fitBoundsCalls++; },
    invalidateSize() { this.invalidateSizeCalls++; },
  };
  const L = {
    map: () => mapObj,
    tileLayer: (url, opts) => layer({ kind: 'tile', url, opts: opts || {} }),
    layerGroup: () => layer({ kind: 'group' }),
    marker: (latlng, opts) => layer({ kind: 'marker', latlng, opts: opts || {} }),
    divIcon: (o) => o,
    polyline: (latlngs, style) => layer({ kind: 'polyline', latlngs, style }),
  };
  return { L, layers, mapObj };
}

// Date whose no-argument form (and Date.now) is frozen at nowMs; everything else is a real Date
function makeFixedDate(nowMs) {
  return class FixedDate extends Date {
    constructor(...args) {
      if (args.length === 0) super(nowMs);
      else super(...args);
    }
    static now() { return nowMs; }
  };
}

/**
 * Boot core.js + app.js in a fresh vm context.
 * opts.fetch(url) -> { ok, status, json() } (may throw / reject)
 * opts.geolocation -> { coords: { latitude, longitude } } returned synchronously on getCurrentPosition
 * opts.now -> Date | ms: freeze the app's clock ("Now" button, 60 s tick) at this instant
 * opts.storage -> { key: string } pre-seeded localStorage entries
 * opts.timeScale -> multiply every app setTimeout delay (e.g. 0.001 turns a 15 s timeout into 15 ms)
 * opts.online -> navigator.onLine (default true)
 * opts.protocol -> location.protocol, e.g. 'file:' (default) or 'https:'
 */
export function bootApp(opts) {
  const options = opts || {};
  const elements = elementsFromIndexHtml();
  const byId = new Map(elements.filter((e) => e.id).map((e) => [e.id, e]));
  const docListeners = {};
  const document = {
    visibilityState: 'visible',
    getElementById(id) {
      if (!byId.has(id)) { const e = new FakeElement('div'); e.id = id; byId.set(id, e); }
      return byId.get(id);
    },
    querySelectorAll(sel) { return elements.filter((e) => e.matches(sel)); },
    createElement(tag) { return new FakeElement(tag); },
    addEventListener(t, fn) { (docListeners[t] = docListeners[t] || []).push(fn); },
  };

  const store = new Map(Object.entries(options.storage || {}));
  const localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
  };

  const intervals = [];
  const scale = Number.isFinite(options.timeScale) ? options.timeScale : 1;
  const timers = new Map();
  let nextTimerId = 1;
  const ctxSetTimeout = (fn, ms) => {
    const id = nextTimerId++;
    const handle = setTimeout(() => {
      timers.delete(id);
      fn();
    }, (ms || 0) * scale);
    if (handle && typeof handle.unref === 'function') handle.unref();
    timers.set(id, { fn, ms, handle });
    return id;
  };
  const ctxClearTimeout = (id) => {
    const t = timers.get(id);
    if (t) {
      clearTimeout(t.handle);
      timers.delete(id);
    }
  };
  const winListeners = {};
  const { L, layers, mapObj } = makeLeaflet();
  const fetchImpl = options.fetch || (async () => ({ ok: true, status: 200, json: async () => [] }));

  const ctx = {
    console,
    AbortController,
    setTimeout: ctxSetTimeout,
    clearTimeout: ctxClearTimeout,
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    addEventListener: (t, fn) => { (winListeners[t] = winListeners[t] || []).push(fn); },
    document,
    localStorage,
    innerWidth: options.innerWidth != null ? options.innerWidth : 1280,
    location: { protocol: options.protocol || 'file:' },
    L,
    fetch: (url, init) => Promise.resolve().then(() => fetchImpl(String(url), init)),
    navigator: {
      onLine: options.online !== false,
      geolocation: options.geolocation
        ? { getCurrentPosition: (ok) => ok(options.geolocation) }
        : undefined,
    },
  };
  if (options.now != null) {
    ctx.Date = makeFixedDate(options.now instanceof Date ? options.now.getTime() : Number(options.now));
  }
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'core.js'), 'utf8'), ctx, { filename: 'core.js' });
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8'), ctx, { filename: 'app.js' });

  const $ = (id) => document.getElementById(id);
  return {
    ctx,
    $,
    layers,
    mapObj,
    store,
    intervals,
    // Fire a document-level event (e.g. 'visibilitychange') at the app's listeners
    fireDocument(type) {
      (docListeners[type] || []).forEach((fn) => fn(makeEvent(type)));
    },
    // Pick a preset/saved place via the ⭐ menu (index into the menu's pick buttons)
    pickSaved(field, index) {
      $(field + '-saved-btn').click();
      const picks = $(field + '-dropdown').querySelectorAll('.dropdown-pick');
      picks[index].click();
    },
    typeInput(field, text) {
      const inp = $(field + '-input');
      inp.value = text;
      inp.dispatchEvent(makeEvent('input'));
    },
    pendingTimers() {
      return [...timers.values()].map((t) => ({ ms: t.ms }));
    },
    flushTimers() {
      const pending = [...timers.entries()];
      pending.forEach(([id, t]) => {
        clearTimeout(t.handle);
        timers.delete(id);
        t.fn();
      });
    },
    resize(width) {
      ctx.innerWidth = width;
      (winListeners.resize || []).forEach((fn) => fn(makeEvent('resize')));
    },
    setTime(hhmm) {
      $('time-input').value = hhmm;
      $('time-input').dispatchEvent(makeEvent('change'));
    },
    setDay(day) {
      $('day-chips').children.find((c) => c.dataset.day === day).click();
    },
    submit() {
      $('trip-form').dispatchEvent(makeEvent('submit'));
    },
    endpointMarkers() {
      return [...layers].filter((l) => l.kind === 'marker' && l.opts.draggable);
    },
    tileLayers() {
      return [...layers].filter((l) => l.kind === 'tile');
    },
    polylines() {
      return [...layers].filter((l) => l.kind === 'polyline');
    },
  };
}

// Let pending fetch()/json() promises and planDrive() settle
export function settle() {
  return new Promise((r) => setTimeout(r, 5));
}

export function photonResponse(features) {
  return {
    ok: true,
    status: 200,
    json: async () => ({ type: 'FeatureCollection', features: features || [] }),
  };
}

export function photonFeature(name, lat, lon, props) {
  return {
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [lon, lat] },
    properties: Object.assign({ name }, props || {}),
  };
}

export function osrmResponse(routes) {
  return { ok: true, status: 200, json: async () => ({ code: 'Ok', routes }) };
}

export function osrmRoute(distanceM, durationS, name, steps) {
  const st = steps || [
    {
      name,
      distance: distanceM,
      duration: durationS,
      geometry: { type: 'LineString', coordinates: [[100.5338, 13.7569], [100.5206, 13.7803]] },
    },
  ];
  const coords = st.flatMap((s) => s.geometry.coordinates);
  return {
    distance: distanceM,
    duration: durationS,
    geometry: { type: 'LineString', coordinates: coords },
    legs: [{ steps: st }],
  };
}
