// End-to-end check in a real headless Firefox against the live services (OSRM, Longdo,
// Nominatim, CARTO tiles). Catches what the Node fake-DOM tests cannot: blocked map tiles,
// real layout overflow, JS errors in the browser, and real network failures.
//
//   node tests/firefox-e2e.mjs                 # headless
//   node tests/firefox-e2e.mjs --headed        # watch it run
//   node tests/firefox-e2e.mjs --shots DIR     # where screenshots go (default: OS temp dir)
//
// Needs Firefox (set FIREFOX_BIN if it is not in the default install location) and internet.
// Not part of `node --test` (file name does not match the test-file patterns) because it needs
// network access and takes ~1 minute.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launchFirefox } from './firefox-bidi.mjs';
import { createStaticServer } from './static-server.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PAGE_URL = pathToFileURL(path.join(ROOT, 'index.html')).href;
const argv = process.argv.slice(2);
const headless = !argv.includes('--headed');
const shotsArg = argv.indexOf('--shots');
const SHOTS = shotsArg >= 0 ? path.resolve(argv[shotsArg + 1]) : path.join(os.tmpdir(), 'bkkdp-firefox-shots');
fs.mkdirSync(SHOTS, { recursive: true });

const results = [];
async function step(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    results.push({ name, ok: true, ms: Date.now() - t0 });
    console.log('  ✔ ' + name + ' (' + (Date.now() - t0) + ' ms)');
  } catch (err) {
    results.push({ name, ok: false, err });
    console.log('  ✖ ' + name + '\n      ' + String(err && err.message).split('\n').join('\n      '));
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = (page, name, opts) => page.screenshot(path.join(SHOTS, name + '.png'), opts);

// Picks preset #fromIdx / #toIdx from the ⭐ menus and submits
const PLAN_PRESETS = `(fromIdx, toIdx) => {
  document.getElementById('from-saved-btn').click();
  document.querySelectorAll('#from-dropdown .dropdown-pick')[fromIdx].click();
  document.getElementById('to-saved-btn').click();
  document.querySelectorAll('#to-dropdown .dropdown-pick')[toIdx].click();
  document.getElementById('plan-btn').click();
}`;
const ANSWER_OR_ERROR = `() => !document.getElementById('answer-section').classList.contains('hidden') ||
  !document.getElementById('form-error').classList.contains('hidden')`;


// Loaded tiles must come from the expected server AND look like a map: OSM's "Access blocked"
// tile is yellow/black stripes, CARTO's keyless tile is one flat colour plus a watermark.
const TILE_LOOKS = `async () => {
  const srcs = [...document.querySelectorAll('img.leaflet-tile-loaded')].slice(0, 4).map((i) => i.src);
  const out = [];
  for (const src of srcs) {
    out.push(await new Promise((res) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        try {
          const c = document.createElement('canvas'); c.width = 256; c.height = 256;
          const x = c.getContext('2d'); x.drawImage(img, 0, 0);
          const d = x.getImageData(0, 0, 256, 256).data;
          const counts = new Map(); let yellow = 0;
          for (let p = 0; p < d.length; p += 4) {
            if (d[p] > 230 && d[p + 1] > 200 && d[p + 2] < 60) yellow++;
            const k = (d[p] >> 3) + ',' + (d[p + 1] >> 3) + ',' + (d[p + 2] >> 3);
            counts.set(k, (counts.get(k) || 0) + 1);
          }
          res({ src, yellow, dominant: Math.max(...counts.values()) / 65536 });
        } catch (e) { res({ src, unreadable: true }); }
      };
      img.onerror = () => res({ src, unreadable: true });
      img.src = src;
    }));
  }
  return out;
}`;

async function checkTiles(pg, expectSet, hostRe) {
  await pg.waitFor(`() => document.querySelectorAll('img.leaflet-tile-loaded').length >= 4`, 20000, '4 loaded tiles');
  assert.equal(await pg.eval(`() => document.getElementById('map').dataset.tiles`), expectSet);
  const looks = await pg.eval(TILE_LOOKS);
  for (const t of looks) {
    assert.match(t.src, hostRe);
    if (t.unreadable) continue; // server without CORS: host check only
    assert.ok(t.yellow < 300, 'OSM "Access blocked" tile: ' + t.src);
    assert.ok(t.dominant < 0.93, 'flat / watermark tile (' + (t.dominant * 100).toFixed(0) + '% one colour): ' + t.src);
  }
}

console.log('Firefox e2e: ' + PAGE_URL);
const ff = await launchFirefox({ headless });
try {
  // ---------- Desktop ----------
  const page = await ff.newPage({ width: 1366, height: 900 });
  await page.init();
  await page.goto(PAGE_URL);

  await step('page boots: Leaflet loaded, incident feed answered', async () => {
    assert.equal(await page.eval(`() => typeof L`), 'object');
    await page.waitFor(`() => !/Loading/.test(document.getElementById('incident-status').textContent)`, 20000, 'incident status');
    const status = await page.eval(`() => document.getElementById('incident-status').textContent`);
    assert.match(status, /Incidents updated \d\d:\d\d · \d+ active in Bangkok|Could not load/);
  });

  await step('map tiles really render from file:// (no "Access blocked" / "API KEY REQUIRED" tiles)', async () => {
    await checkTiles(page, 'hot', /^https:\/\/[abc]\.tile\.openstreetmap\.fr\/hot\//);
    assert.equal(await page.eval(`() => document.querySelectorAll('.map-legend details').length`), 1, 'map legend');
  });

  await step('day chips show dates', async () => {
    const chips = await page.eval(`() => [...document.querySelectorAll('.day-chip')].map((c) => c.textContent)`);
    assert.equal(chips.length, 7);
    chips.forEach((c) => assert.match(c, /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\d{1,2}•?$/));
  });

  await step('plan a Bangkok trip: answer, wait pills, routes, chart, map lines', async () => {
    await page.eval(PLAN_PRESETS, 0, 2);
    await page.waitFor(ANSWER_OR_ERROR, 30000, 'answer or error');
    const r = await page.eval(`() => ({
      err: document.getElementById('form-error').textContent,
      time: document.getElementById('answer-time').textContent,
      verdict: document.getElementById('answer-verdict').textContent,
      pills: document.querySelectorAll('.wait-pill').length,
      routes: document.querySelectorAll('.route-card').length,
      bars: document.querySelectorAll('.curve-bar').length,
      lines: document.querySelectorAll('path.leaflet-interactive').length,
      gmaps: document.getElementById('answer-gmaps').href,
    })`);
    assert.equal(r.err, '', 'OSRM error: ' + r.err);
    assert.match(r.time, /^(≈ \d+ (min|h)|No iTIC data)/);
    if (!/No iTIC/.test(r.time)) assert.equal(r.pills, 5);
    assert.ok(r.routes >= 1);
    assert.ok(r.lines >= 1, 'route polyline on map');
    assert.match(r.gmaps, /^https:\/\/www\.google\.com\/maps\/dir\/\?api=1&origin=13\.75/);
    if (!/No iTIC/.test(r.time)) assert.equal(r.bars >= 1, true);
    await sleep(1200); // tiles for the new view
    await shot(page, 'desktop-planned');
  });

  await step('best-time chart labels render at a readable size (>= 9 px)', async () => {
    const px = await page.eval(`() => {
      const t = [...document.querySelectorAll('#curve-chart text')].find((x) => /^\\d\\d$/.test(x.textContent));
      return t ? t.getBoundingClientRect().height : null;
    }`);
    if (px == null) return; // whole day outside the data window
    assert.ok(px >= 9, 'hour label height ' + px.toFixed(1) + ' px');
  });

  await step('incident warnings (if any on this route) offer "Show on map"', async () => {
    const n = await page.eval(`() => document.querySelectorAll('#answer-avoid .avoid-item').length`);
    if (n === 0) return;
    await page.eval(`() => document.querySelector('#answer-avoid .avoid-show').click()`);
    await page.waitFor(`() => document.querySelector('.leaflet-popup-content .inc-popup')`, 5000, 'incident popup');
  });

  await step('reload restores the last trip and re-plans it', async () => {
    await page.goto(PAGE_URL);
    await page.waitFor(ANSWER_OR_ERROR, 30000, 'restored answer');
    const from = await page.eval(`() => document.getElementById('from-input').value`);
    assert.equal(from, 'BTS Phaya Thai');
  });

  await step('mixed trip Bangkok -> Hua Hin splits Bangkok and outside parts', async () => {
    await page.eval(`() => {
      localStorage.setItem('bkkdp.places', JSON.stringify([{ name: 'Hua Hin test', lat: 12.5684, lon: 99.9577 }]));
    }`);
    await page.eval(`() => { document.getElementById('to-saved-btn').click(); }`);
    await page.eval(`() => { const picks = document.querySelectorAll('#to-dropdown .dropdown-pick'); picks[picks.length - 1].click(); }`);
    await page.eval(`() => document.getElementById('plan-btn').click()`);
    await page.waitFor(`() => /outside Bangkok/.test(document.getElementById('answer-verdict').textContent) ||
      !document.getElementById('form-error').classList.contains('hidden')`, 30000, 'mixed answer');
    const v = await page.eval(`() => document.getElementById('answer-verdict').textContent`);
    assert.match(v, /^Bangkok part [\d.]+ km ≈ .* \+ outside Bangkok [\d.]+ km/);
    await page.eval(`() => localStorage.removeItem('bkkdp.places')`);
  });

  await step('no JavaScript errors in the console (desktop)', async () => {
    assert.deepEqual(page.errors, []);
  });

  // ---------- Hung routing server ----------
  await step('hung OSRM server: times out with a message, Plan button never stuck', async () => {
    const p2 = await ff.newPage({ width: 1280, height: 900 });
    await p2.init();
    await p2.goto(PAGE_URL);
    await p2.eval(`() => { localStorage.removeItem('bkkdp.lastTrip');
      const f = window.fetch; window.fetch = (u, o) => /osrm/.test(String(u)) ? new Promise(() => {}) : f(u, o); }`);
    await p2.eval(PLAN_PRESETS, 1, 2);
    assert.equal(await p2.eval(`() => document.getElementById('plan-btn').disabled`), true);
    await p2.waitFor(`() => !document.getElementById('form-error').classList.contains('hidden')`, 20000, 'timeout message');
    const r = await p2.eval(`() => [document.getElementById('form-error').textContent, document.getElementById('plan-btn').disabled]`);
    assert.match(r[0], /did not answer within 15 s/);
    assert.equal(r[1], false);
  });

  // ---------- Served over http:// (GitHub Pages / local server): standard OSM tiles ----------
  await step('served over http://: OSM standard tiles render (Referer sent)', async () => {
    const server = createStaticServer();
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    try {
      const h = await ff.newPage({ width: 1280, height: 800 });
      await h.init();
      await h.goto('http://127.0.0.1:' + server.address().port + '/index.html');
      await checkTiles(h, 'osm', /^https:\/\/tile\.openstreetmap\.org\//);
      await shot(h, 'http-map');
      assert.deepEqual(h.errors, []);
    } finally {
      server.close();
    }
  });

  // ---------- Phone ----------
  await step('phone (390 px): no sideways scroll, answer scrolled into view after planning', async () => {
    const m = await ff.newPage({ width: 390, height: 844 });
    await m.init();
    await m.goto(PAGE_URL);
    await m.eval(`() => localStorage.removeItem('bkkdp.lastTrip')`);
    await m.goto(PAGE_URL);
    await m.eval(PLAN_PRESETS, 0, 2);
    await m.waitFor(ANSWER_OR_ERROR, 30000, 'answer');
    await sleep(900); // smooth scroll
    const r = await m.eval(`() => ({
      sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth,
      answerTop: document.getElementById('answer-section').getBoundingClientRect().top,
      legendOpen: document.querySelector('.map-legend details').open,
    })`);
    assert.ok(r.sw <= r.cw, 'page wider than screen: ' + r.sw + ' > ' + r.cw);
    assert.ok(r.answerTop >= -2 && r.answerTop < 300, 'answer card top at ' + r.answerTop);
    assert.equal(r.legendOpen, false, 'legend collapsed on phones');
    await shot(m, 'phone-answer');
    await m.eval(`() => document.getElementById('map').scrollIntoView({ block: 'center' })`);
    await sleep(1200);
    await shot(m, 'phone-map');
    assert.deepEqual(m.errors, []);
  });
} finally {
  await ff.close();
}

const failed = results.filter((r) => !r.ok);
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' Firefox checks passed. Screenshots: ' + SHOTS);
process.exitCode = failed.length ? 1 : 0;
