// Tiny WebDriver BiDi client for driving a real (headless) Firefox from Node 22+.
// No dependencies: uses Firefox's built-in remote agent (--remote-debugging-port) and
// Node's global WebSocket. Used by tests/firefox-e2e.mjs.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DEFAULT_FIREFOX = process.platform === 'win32'
  ? 'C:/Program Files/Mozilla Firefox/firefox.exe'
  : process.platform === 'darwin'
    ? '/Applications/Firefox.app/Contents/MacOS/firefox'
    : 'firefox';

export function findFirefox() {
  const fromEnv = process.env.FIREFOX_BIN;
  if (fromEnv) return fromEnv;
  if (process.platform !== 'linux' && !fs.existsSync(DEFAULT_FIREFOX)) return null;
  return DEFAULT_FIREFOX;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function launchFirefox({ headless = true, port = 9300 + Math.floor(Math.random() * 500), prefs = {} } = {}) {
  const bin = findFirefox();
  if (!bin) throw new Error('Firefox not found; set FIREFOX_BIN');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bkkdp-ff-'));
  const allPrefs = Object.assign({
    'remote.active-protocols': 1,
    'browser.shell.checkDefaultBrowser': false,
    'datareporting.policy.dataSubmissionEnabled': false,
    'toolkit.telemetry.reportingpolicy.firstRun': false,
    'browser.startup.homepage_override.mstone': 'ignore',
    'browser.aboutwelcome.enabled': false,
    'geo.provider.network.url': '',
  }, prefs);
  fs.writeFileSync(
    path.join(profile, 'user.js'),
    Object.entries(allPrefs).map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('\n')
  );
  const args = ['--remote-debugging-port', String(port), '--profile', profile, '--no-remote', '--new-instance'];
  if (headless) args.unshift('--headless');
  const proc = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  proc.stderr.on('data', (d) => { stderr += d; });

  const url = `ws://127.0.0.1:${port}/session`;
  let ws = null;
  for (let i = 0; i < 100 && !ws; i++) {
    await sleep(200);
    if (!/WebDriver BiDi listening/.test(stderr)) continue;
    ws = await new Promise((resolve) => {
      const s = new WebSocket(url);
      s.onopen = () => resolve(s);
      s.onerror = () => resolve(null);
    });
  }
  if (!ws) {
    proc.kill();
    throw new Error('Could not connect to Firefox BiDi on ' + url + '\n' + stderr.slice(-800));
  }
  const ff = new BiDi(ws, proc, profile);
  await ff.send('session.new', { capabilities: { alwaysMatch: { acceptInsecureCerts: true } } });
  return ff;
}

class BiDi {
  constructor(ws, proc, profile) {
    this.ws = ws;
    this.proc = proc;
    this.profile = profile;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = [];
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id != null && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.type === 'error') reject(new Error(msg.error + ': ' + msg.message));
        else resolve(msg.result);
      } else if (msg.type === 'event') {
        this.listeners.forEach((fn) => fn(msg));
      }
    };
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  on(fn) { this.listeners.push(fn); }

  async close() {
    try { await this.send('browser.close'); } catch (_) { /* already closing */ }
    try { this.ws.close(); } catch (_) { /* ignore */ }
    await sleep(500);
    try { this.proc.kill(); } catch (_) { /* ignore */ }
    try { fs.rmSync(this.profile, { recursive: true, force: true }); } catch (_) { /* locked on Windows */ }
  }

  async newPage({ width = 1280, height = 900 } = {}) {
    const { context } = await this.send('browsingContext.create', { type: 'tab' });
    await this.send('browsingContext.setViewport', { context, viewport: { width, height } });
    return new Page(this, context);
  }
}

class Page {
  constructor(ff, context) {
    this.ff = ff;
    this.context = context;
    this.console = [];
    this.errors = [];
    this.requests = [];
    ff.on((msg) => {
      const p = msg.params || {};
      const ctx = p.source ? p.source.context : p.context;
      if (ctx && ctx !== this.context) return;
      if (msg.method === 'log.entryAdded') {
        const text = p.text || (p.args || []).map((a) => a.value).join(' ');
        const entry = { level: p.level, type: p.type, text };
        if (p.type === 'javascript' || p.level === 'error') this.errors.push(entry);
        this.console.push(entry);
      } else if (msg.method === 'network.responseCompleted' || msg.method === 'network.fetchError') {
        this.requests.push({
          url: p.request && p.request.url,
          status: p.response ? p.response.status : null,
          error: p.errorText || null,
        });
      }
    });
  }

  async init() {
    await this.ff.send('session.subscribe', {
      events: ['log.entryAdded', 'network.responseCompleted', 'network.fetchError'],
      contexts: [this.context],
    });
  }

  async goto(url) {
    await this.ff.send('browsingContext.navigate', { context: this.context, url, wait: 'complete' });
  }

  async setViewport(width, height) {
    await this.ff.send('browsingContext.setViewport', { context: this.context, viewport: { width, height } });
  }

  /** Evaluate an async function body in the page; returns its JSON-serialisable result. */
  async eval(fnBody, ...args) {
    const res = await this.ff.send('script.callFunction', {
      functionDeclaration: `async function (...raw) { const __r = await (${fnBody})(...raw.map((s) => JSON.parse(s))); return JSON.stringify(__r === undefined ? null : __r); }`,
      target: { context: this.context },
      arguments: args.map((a) => ({ type: 'string', value: JSON.stringify(a) })),
      awaitPromise: true,
      resultOwnership: 'none',
    });
    if (res.type === 'exception') {
      throw new Error('Page exception: ' + (res.exceptionDetails && res.exceptionDetails.text));
    }
    return JSON.parse(res.result.value);
  }

  /** Wait until fnBody (sync predicate) is truthy in the page. */
  async waitFor(fnBody, timeoutMs = 15000, label = fnBody) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      const ok = await this.eval(`() => { try { return Boolean((${fnBody})()); } catch (e) { return false; } }`);
      if (ok) return true;
      await sleep(150);
    }
    throw new Error('Timed out waiting for: ' + label);
  }

  async screenshot(file, { fullPage = false } = {}) {
    const params = { context: this.context };
    if (fullPage) params.origin = 'document';
    const { data } = await this.ff.send('browsingContext.captureScreenshot', params);
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
    return file;
  }
}
