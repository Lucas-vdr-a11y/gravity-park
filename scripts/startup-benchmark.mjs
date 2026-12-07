#!/usr/bin/env node
/**
 * Startup benchmark for Gravity Park.
 *
 * Owns: scripts/startup-benchmark.mjs only.
 * Drives a real Chrome through CDP (zero dependencies) with a
 * project-local isolated Chrome profile under .night/.
 *
 * For every target (public Pages URL and the local production root)
 * it performs at least --samples (default 7) cache-disabled
 * navigations and records:
 * - FCP (first contentful paint) from page paint entries, reported
 *   directly in ms since navigation time origin (no custom offset)
 * - app entry readiness, counted separately: state (window.__gravityPark),
 *   renderer (state.renderer), chart (state.chart), drawn park canvas,
 *   Run test button enabled, trusted Run test click observed, and a
 *   test result with ride status + sample count
 * - network transfer vs interpreted bytes (resource timing transferSize,
 *   encodedBodySize, decodedBodySize)
 * - native navigation timing (connect/TLS/HTML TTFB) when available
 * - error outcomes (runtime exceptions, console errors, failed loads,
 *   uncaught errors and unhandled rejections)
 * - environment (Chrome version, OS, CPU cores) and network mode
 *
 * Modes:
 * - default: one isolated Chrome process/profile for the whole run
 * - --fresh-process-per-sample: each trial gets a new Chrome process and
 *   a unique temporary profile, cleaned up after exit is observed. This
 *   avoids browser process/connection reuse only; it does not clear the
 *   OS DNS cache.
 *
 * Trust gates:
 * - cache-disabled must succeed for every sample
 * - local target must serve the exact built dist (no repo-root dev fallback)
 * - per-trial bytes/errors/times are reported
 * - exits nonzero on missing/failed trials or stale/invalid report
 */

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectRelease } from './release-runtime.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, '.night', 'startup-benchmark');
const DEFAULT_OUT = path.join(OUT_DIR, 'latest.json');
const DEFAULT_PUBLIC_URL = 'https://lucas-vdr-a11y.github.io/gravity-park/';
const DEFAULT_SAMPLES = 7;
const DEFAULT_READY_TIMEOUT_MS = 15000;
const DEFAULT_CDP_TIMEOUT_MS = 120000;
const DEFAULT_VIEWPORT = '1366x900';
const LAUNCH_TIMEOUT_MS = 20000;
const EXIT_GRACE_MS = 3000;
const EXIT_KILL_MS = 2000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css',
  '.json': 'application/json',
  '.map': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.txt': 'text/plain',
  '.wasm': 'application/wasm',
};

function log(...args) { console.log('[startup-benchmark]', ...args); }
function warn(...args) { console.warn('[startup-benchmark] WARN:', ...args); }
function fail(msg) { console.error('[startup-benchmark] FAIL:', msg); }
function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }
function round3(value) { return Math.round(value * 1000) / 1000; }
function errorMessage(error) { return error && error.message ? error.message : String(error); }

function parseViewport(value) {
  const match = /^(\d{3,5})x(\d{3,5})$/i.exec(String(value || '').trim());
  if (!match) throw new Error(`invalid viewport "${value}"; expected WxH, for example 1366x900`);
  return { width: Number(match[1]), height: Number(match[2]) };
}

function parseArgs(argv) {
  const opts = {
    url: DEFAULT_PUBLIC_URL,
    root: null,
    samples: DEFAULT_SAMPLES,
    chrome: null,
    profile: null,
    out: DEFAULT_OUT,
    viewport: DEFAULT_VIEWPORT,
    readyTimeoutMs: DEFAULT_READY_TIMEOUT_MS,
    cdpTimeoutMs: DEFAULT_CDP_TIMEOUT_MS,
    freshProcessPerSample: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      i += 1;
      if (i >= argv.length) throw new Error(`${arg} requires a value`);
      return argv[i];
    };
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--url') opts.url = next();
    else if (arg === '--root') opts.root = next();
    else if (arg === '--samples') opts.samples = Number(next());
    else if (arg === '--chrome') opts.chrome = next();
    else if (arg === '--profile') opts.profile = next();
    else if (arg === '--out') opts.out = next();
    else if (arg === '--viewport') opts.viewport = next();
    else if (arg === '--ready-timeout') opts.readyTimeoutMs = Number(next());
    else if (arg === '--cdp-timeout') opts.cdpTimeoutMs = Number(next());
    else if (arg === '--fresh-process-per-sample') opts.freshProcessPerSample = true;
    else if (arg.startsWith('--url=')) opts.url = arg.slice(6);
    else if (arg.startsWith('--root=')) opts.root = arg.slice(7);
    else if (arg.startsWith('--samples=')) opts.samples = Number(arg.slice(9));
    else if (arg.startsWith('--chrome=')) opts.chrome = arg.slice(9);
    else if (arg.startsWith('--profile=')) opts.profile = arg.slice(10);
    else if (arg.startsWith('--out=')) opts.out = arg.slice(6);
    else if (arg.startsWith('--viewport=')) opts.viewport = arg.slice(11);
    else if (arg.startsWith('--ready-timeout=')) opts.readyTimeoutMs = Number(arg.slice(16));
    else if (arg.startsWith('--cdp-timeout=')) opts.cdpTimeoutMs = Number(arg.slice(15));
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (!Number.isInteger(opts.samples) || opts.samples < 7) throw new Error('--samples must be an integer of at least 7');
  if (!(opts.readyTimeoutMs > 0) || !(opts.cdpTimeoutMs > 0)) throw new Error('timeouts must be positive');
  if (opts.freshProcessPerSample && opts.profile) throw new Error('--profile cannot be combined with --fresh-process-per-sample');
  parseViewport(opts.viewport);
  return opts;
}

function usage() {
  console.log(`Usage: node scripts/startup-benchmark.mjs [options]

Options:
  --url <url>              Public target URL (default: ${DEFAULT_PUBLIC_URL})
  --root <dir>            Local static root (default: dist/; must be a build, no dev fallback)
  --samples <n>           Cold navigations per target (default: ${DEFAULT_SAMPLES}, minimum: 7)
  --chrome <path>         Chrome/Chromium executable
  --profile <dir>         New Chrome profile directory (default: a fresh directory under .night/startup-benchmark/)
  --out <file>           JSON report path (default: .night/startup-benchmark/latest.json)
  --viewport <WxH>        Viewport (default: ${DEFAULT_VIEWPORT})
  --ready-timeout <ms>    Readiness timeout per navigation (default: ${DEFAULT_READY_TIMEOUT_MS})
  --cdp-timeout <ms>     CDP command timeout (default: ${DEFAULT_CDP_TIMEOUT_MS})
  --fresh-process-per-sample  New Chrome process and temporary profile per trial
  --help                 Show this help

The script owns only scripts/startup-benchmark.mjs.
`);
}

function findChrome(explicit) {
  if (explicit) {
    if (fs.existsSync(explicit)) return explicit;
    throw new Error(`Chrome executable not found: ${explicit}`);
  }
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    'google-chrome',
    'google-chrome-stable',
    'chromium',
    'chromium-browser',
  ];
  for (const candidate of candidates) {
    if (candidate.includes('/')) {
      if (fs.existsSync(candidate)) return candidate;
    } else {
      const result = spawnSync('which', [candidate], { encoding: 'utf8' });
      if (result.status === 0 && result.stdout.trim()) return result.stdout.trim();
    }
  }
  throw new Error('Chrome/Chromium not found');
}

function httpGet(url, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode || 0, body }));
    });
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`timeout fetching ${url}`)));
  });
}

function verifyBuildRuntime(root) {
  if (path.resolve(root) === ROOT) throw new Error('use the built dist directory as the local target');
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    throw new Error(`local static root does not exist or is not a directory: ${root}`);
  }
  const release = inspectRelease({ distRoot: root, sourceRoot: ROOT });
  if (!release.ok) {
    throw new Error(`local static root is not the exact current release (${release.errors.join('; ')}). Run npm run build.`);
  }
  const index = fs.readFileSync(path.join(root, 'index.html'));
  return [
    { file: 'index.html', bytes: index.length, sha256: createHash('sha256').update(index).digest('hex') },
    ...release.activeFiles.map((file) => ({ file: file.path, bytes: file.bytes, sha256: file.sha256 })),
  ];
}

function createStaticServer(root) {
  const server = http.createServer((req, res) => {
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { 'content-type': 'text/plain' });
        res.end('method not allowed');
        return;
      }
      const requestUrl = new URL(req.url || '/', 'http://127.0.0.1');
      let pathname;
      try { pathname = decodeURIComponent(requestUrl.pathname); }
      catch { pathname = requestUrl.pathname; }
      let filePath = path.resolve(root, `.${pathname}`);
      if (filePath !== root && !filePath.startsWith(root + path.sep)) {
        res.writeHead(403, { 'content-type': 'text/plain' });
        res.end('forbidden');
        return;
      }
      let stat = null;
      try { stat = fs.statSync(filePath); } catch {}
      if (stat?.isDirectory()) {
        filePath = path.join(filePath, 'index.html');
        try { stat = fs.statSync(filePath); } catch { stat = null; }
      }
      if (!stat?.isFile()) {
        res.writeHead(404, { 'content-type': 'text/plain' });
        res.end('not found');
        return;
      }
      const type = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
      res.writeHead(200, {
        'content-type': type,
        'cache-control': 'no-store',
        'content-length': stat.size,
      });
      if (req.method === 'HEAD') res.end();
      else fs.createReadStream(filePath).pipe(res);
    } catch (error) {
      res.writeHead(500, { 'content-type': 'text/plain' });
      res.end(String(error));
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({ server, port, url: `http://127.0.0.1:${port}/`, root });
    });
  });
}
// Init script: runs at document start (before app scripts). It captures paint
// entries and page errors, and records trusted test-button clicks. Timing is
// based on performance.now() / paint entry startTime which are both relative to
// the navigation time origin (timeOrigin) — no custom offset is applied.
const INIT_SOURCE = `(() => {
  const store = {
    paints: [],
    errors: [],
    clicks: [],
    timeOrigin: performance.timeOrigin,
  };
  window.__gpBenchmark = store;
  window.__gpClicks = store.clicks;
  try {
    if (PerformanceObserver && PerformanceObserver.supportedEntryTypes && PerformanceObserver.supportedEntryTypes.includes('paint')) {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          store.paints.push({ name: entry.name, startTime: entry.startTime, duration: entry.duration });
        }
      }).observe({ type: 'paint', buffered: true });
    }
  } catch (error) {
    store.errors.push({ type: 'paint-observer', message: String(error) });
  }
  window.addEventListener('error', (event) => {
    store.errors.push({
      type: 'error',
      message: event.message || String(event.error || 'error'),
      filename: event.filename || '',
      lineno: event.lineno || 0,
    });
  }, true);
  window.addEventListener('unhandledrejection', (event) => {
    store.errors.push({ type: 'unhandledrejection', message: String(event.reason || 'rejection') });
  });
  try { if (window.localStorage) window.localStorage.clear(); } catch (error) {}
  try { if (window.sessionStorage) window.sessionStorage.clear(); } catch (error) {}
  document.addEventListener('click', (event) => {
    const button = event.target && event.target.closest ? event.target.closest('button[data-action]') : null;
    if (button) {
      store.clicks.push({ action: button.dataset.action, at: performance.now(), trusted: event.isTrusted === true });
    }
  }, true);
})();`;

const START_INFO_EXPR = `(() => {
  const store = window.__gpBenchmark;
  if (!store) return null;
  return { timeOrigin: store.timeOrigin, paints: Array.isArray(store.paints) ? store.paints : [], errors: Array.isArray(store.errors) ? store.errors : [] };
})()`;

// Lightweight readiness probe. It does NOT copy the full canvas: after
// confirming canvas dimensions it samples a few 1x1 pixels at known scene
// locations (center + quadrants). This is a draw signal, not a pixel dump.
const PROBE_EXPR = `(() => {
  const s = window.__gravityPark || null;
  const btn = document.querySelector('button[data-action="test"]');
  const canvas = document.getElementById('park-canvas');
  let canvasDrawn = false;
  let canvasSize = null;
  if (canvas) {
    const width = canvas.width || 0;
    const height = canvas.height || 0;
    canvasSize = { width, height };
    if (width > 0 && height > 0) {
      try {
        const ctx = canvas.getContext('2d');
        if (ctx && typeof ctx.getImageData === 'function') {
          const points = [
            [Math.floor(width / 2), Math.floor(height / 2)],
            [Math.floor(width * 0.25), Math.floor(height * 0.30)],
            [Math.floor(width * 0.75), Math.floor(height * 0.30)],
            [Math.floor(width * 0.25), Math.floor(height * 0.70)],
            [Math.floor(width * 0.75), Math.floor(height * 0.70)],
            [Math.floor(width * 0.5), Math.floor(height * 0.25)],
            [Math.floor(width * 0.5), Math.floor(height * 0.75)],
            [Math.floor(width * 0.2), Math.floor(height * 0.5)],
            [Math.floor(width * 0.8), Math.floor(height * 0.5)],
          ];
          for (const [x, y] of points) {
            const px = Math.max(0, Math.min(width - 1, x));
            const py = Math.max(0, Math.min(height - 1, y));
            const d = ctx.getImageData(px, py, 1, 1).data;
            if (d[0] || d[1] || d[2] || d[3]) { canvasDrawn = true; break; }
          }
        }
      } catch (e) { canvasDrawn = false; }
    }
  }
  const clicks = Array.isArray(window.__gpClicks) ? window.__gpClicks : [];
  const testClicks = clicks.filter((c) => c && c.action === 'test');
  const lastTestClick = testClicks.length ? testClicks[testClicks.length - 1] : null;
  const rideStatus = s && typeof s.rideStatus === 'string' ? s.rideStatus : null;
  const sampleCount = s && Array.isArray(s.rideSamples) ? s.rideSamples.length : 0;
  return {
    nowMs: performance.now(),
    stateReady: !!s,
    rendererReady: !!(s && s.renderer),
    chartReady: !!(s && s.chart),
    canvasDrawn,
    canvasSize,
    runTestReady: !!(s?.renderer && s?.chart && canvasDrawn && btn && !btn.disabled),
    runTestClickSeen: !!lastTestClick,
    runTestClickTrusted: !!(lastTestClick && lastTestClick.trusted === true),
    runTestClickMs: lastTestClick && typeof lastTestClick.at === 'number' ? lastTestClick.at : null,
    rideStatus,
    sampleCount,
    // "Run test result" means the click produced a real test result.
    runTestResultReady: !!(rideStatus && sampleCount > 0),
  };
})()`;

const BUTTON_POS_EXPR = `(() => {
  const b = document.querySelector('button[data-action="test"]');
  if (!b) return null;
  const r = b.getBoundingClientRect();
  if (!r || r.width <= 0 || r.height <= 0) return null;
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, width: r.width, height: r.height };
})()`;

const FCP_EXPR = `(() => {
  const store = window.__gpBenchmark;
  if (store && Array.isArray(store.paints)) {
    const fcp = store.paints.find((p) => p && p.name === 'first-contentful-paint');
    if (fcp) return { name: fcp.name, startTime: fcp.startTime };
  }
  if (typeof performance !== 'undefined' && typeof performance.getEntriesByName === 'function') {
    const list = performance.getEntriesByName('first-contentful-paint');
    if (list && list.length) return { name: list[0].name, startTime: list[0].startTime };
  }
  return null;
})()`;

const RESOURCE_EXPR = `(() => {
  const entries = typeof performance !== 'undefined' && typeof performance.getEntriesByType === 'function'
    ? performance.getEntriesByType('resource') : [];
  return entries.map((e) => ({
    name: e.name,
    transferSize: typeof e.transferSize === 'number' ? e.transferSize : 0,
    encodedBodySize: typeof e.encodedBodySize === 'number' ? e.encodedBodySize : 0,
    decodedBodySize: typeof e.decodedBodySize === 'number' ? e.decodedBodySize : 0,
  }));
})()`;

const NAV_EXPR = `(() => {
  const nav = typeof performance !== 'undefined' && typeof performance.getEntriesByType === 'function'
    ? performance.getEntriesByType('navigation')[0] : null;
  if (!nav) return null;
  const out = {};
  for (const key of ['connectStart', 'connectEnd', 'secureConnectionStart', 'requestStart', 'responseStart', 'responseEnd', 'nextHopProtocol']) {
    out[key] = nav[key];
  }
  return out;
})()`;

function connectCdp(wsUrl, timeoutMs) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const pending = new Map();
    const messages = [];
    let nextId = 1;
    let opened = false;
    const handshakeTimeout = Math.min(timeoutMs, LAUNCH_TIMEOUT_MS);
    const handshakeTimer = setTimeout(() => {
      try { ws.close(); } catch {}
      reject(new Error(`CDP websocket handshake timed out after ${handshakeTimeout}ms`));
    }, handshakeTimeout);
    const client = {
      messages,
      send(method, params = {}, sessionId = null) {
        return new Promise((resolve, reject) => {
          const id = nextId++;
          const payload = { id, method, params };
          if (sessionId) payload.sessionId = sessionId;
          let settled = false;
          const finish = (msg) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            pending.delete(id);
            if (msg.error) reject(new Error(`${method}: ${msg.error.message}`));
            else resolve(msg.result);
          };
          const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            pending.delete(id);
            reject(new Error(`${method} timed out after ${timeoutMs}ms`));
          }, timeoutMs);
          pending.set(id, finish);
          ws.send(JSON.stringify(payload));
        });
      },
      close() {
        try { if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close(); } catch {}
      },
    };
    ws.onopen = () => { opened = true; clearTimeout(handshakeTimer); resolve(client); };
    ws.onerror = () => { clearTimeout(handshakeTimer); if (!opened) reject(new Error('CDP websocket error')); };
    ws.onclose = () => { clearTimeout(handshakeTimer); if (!opened) reject(new Error('CDP websocket closed before it opened')); };
    ws.onmessage = (event) => {
      let msg;
      try { msg = JSON.parse(event.data); } catch { return; }
      if (msg.id !== undefined && pending.has(msg.id)) {
        const done = pending.get(msg.id);
        pending.delete(msg.id);
        done(msg);
      } else if (msg.method) {
        messages.push(msg);
      }
    };
  });
}

async function evaluate(cdp, sessionId, expression) {
  const result = await cdp.send('Runtime.evaluate', {
    expression,
    awaitPromise: false,
    returnByValue: true,
  }, sessionId);
  if (result && result.exceptionDetails) {
    const details = result.exceptionDetails;
    throw new Error(String(details.exception?.description || details.text || 'evaluation error'));
  }
  return result && result.result ? result.result.value : undefined;
}

const SIGNAL_NAMES = ['stateReady', 'rendererReady', 'chartReady', 'canvasDrawn', 'runTestReady', 'runTestClick', 'runTestResult'];

function statsFor(values) {
  const clean = values.filter((value) => typeof value === 'number' && Number.isFinite(value)).sort((a, b) => a - b);
  if (!clean.length) return { count: 0, median: null, p90: null, worst: null };
  const n = clean.length;
  const median = n % 2 ? clean[(n - 1) / 2] : (clean[n / 2 - 1] + clean[n / 2]) / 2;
  const p90 = clean[Math.min(n - 1, Math.ceil((90 / 100) * n) - 1)];
  return { count: n, median, p90, worst: clean[n - 1] };
}

function sumValues(values) {
  return (values || []).reduce((sum, value) => sum + (value || 0), 0);
}

function summarize(samples) {
  const metricKeys = ['fcpMs', 'stateReadyMs', 'rendererReadyMs', 'chartReadyMs', 'canvasDrawnMs', 'runTestReadyMs', 'runTestClickMs', 'runTestResultMs', 'clickToResultMs'];
  const metrics = {};
  for (const key of metricKeys) {
    metrics[key] = statsFor(samples.map((sample) => sample[key]).filter((value) => value !== null && value !== undefined));
  }
  return {
    samples: samples.length,
    metrics,
    totals: {
      transferredBytes: sumValues(samples.map((sample) => sample.transferredBytes)),
      encodedBytes: sumValues(samples.map((sample) => sample.encodedBytes)),
      decodedBytes: sumValues(samples.map((sample) => sample.decodedBytes)),
    },
  };
}

function collectNetworkData(cdp, sessionId) {
  let responses = 0;
  let cdpEncodedBytes = 0;
  let diskCacheResponses = 0;
  let serviceWorkerResponses = 0;
  for (const msg of cdp.messages) {
    if (!msg.sessionId || msg.sessionId !== sessionId) continue;
    if (msg.method === 'Network.responseReceived') {
      responses += 1;
      const response = msg.params && msg.params.response;
      if (response && typeof response.encodedDataLength === 'number') cdpEncodedBytes += response.encodedDataLength;
      if (response && response.fromDiskCache) diskCacheResponses += 1;
      if (response && response.fromServiceWorker) serviceWorkerResponses += 1;
    }
  }
  return { responses, cdpEncodedBytes, diskCacheResponses, serviceWorkerResponses };
}

function collectSampleErrors(cdp, sessionId) {
  const errors = [];
  for (const msg of cdp.messages) {
    if (!msg.sessionId || msg.sessionId !== sessionId) continue;
    if (msg.method === 'Runtime.exceptionThrown') {
      const details = msg.params && msg.params.exceptionDetails;
      errors.push({ type: 'exception', message: String(details?.exception?.description || details?.text || 'exception') });
    } else if (msg.method === 'Runtime.consoleAPICalled') {
      if (msg.params && msg.params.type === 'error') {
        errors.push({ type: 'console', message: (msg.params.args || []).map((a) => a.value || a.description || '').join(' ') });
      }
    } else if (msg.method === 'Log.entryAdded') {
      if (msg.params && msg.params.entry && msg.params.entry.level === 'error') {
        errors.push({ type: 'log', message: String(msg.params.entry.text || '') });
      }
    } else if (msg.method === 'Network.loadingFailed') {
      const p = msg.params || {};
      // Canceled navigations/aborts can be noisy; keep them visible.
      errors.push({ type: 'loadFailed', message: String(p.errorText || p.description || 'load failed'), url: p.type ? String(p.type) : undefined });
    }
  }
  return errors;
}

function chromeArgs(profile) {
  return [
    '--remote-debugging-port=0',
    `--user-data-dir=${profile}`,
    '--headless=new',
    '--disable-gpu',
    ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
  ];
}

// Chrome writes the actual port and browser websocket path into the owned
// profile. Reading that file avoids racing a separately probed free port and
// never targets a Chrome other than the one we spawned. Every profile used
// here is newly created, so the file cannot belong to an earlier Chrome.
function readDevToolsActivePort(profile) {
  try {
    const [portLine, wsPath] = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').trim().split(/\r?\n/);
    const port = Number(portLine);
    return Number.isInteger(port) && port > 0 && wsPath && wsPath.startsWith('/') ? { port, wsPath } : null;
  } catch {
    return null;
  }
}

async function waitForDevTools(profile, proc, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null || proc.signalCode !== null) {
      throw new Error(`Chrome exited before opening its debug endpoint (code=${proc.exitCode}, signal=${proc.signalCode})`);
    }
    const active = readDevToolsActivePort(profile);
    if (active) return active;
    await sleep(100);
  }
  throw new Error(`Chrome debug endpoint unavailable after ${timeoutMs}ms`);
}

// Starts one owned Chrome process. On failure the context is still returned
// with .error set so the caller can always await closeOwnedChrome(ctx).
async function startChrome({ chromePath, profile, cdpTimeoutMs }) {
  const proc = spawn(chromePath, chromeArgs(profile), { stdio: 'ignore' });
  const ctx = { proc, cdp: null, port: null, versionInfo: null, error: null };
  const spawnFailure = await new Promise((resolve) => {
    proc.once('spawn', () => resolve(null));
    proc.once('error', (error) => resolve(error));
  });
  if (spawnFailure) {
    ctx.error = spawnFailure;
    return ctx;
  }
  try {
    const active = await waitForDevTools(profile, proc, Math.min(cdpTimeoutMs, LAUNCH_TIMEOUT_MS));
    ctx.port = active.port;
    ctx.cdp = await connectCdp(`ws://127.0.0.1:${active.port}${active.wsPath}`, cdpTimeoutMs);
    ctx.versionInfo = await ctx.cdp.send('Browser.getVersion');
  } catch (error) {
    ctx.error = error;
  }
  return ctx;
}

function waitForExit(proc, timeoutMs) {
  if (proc.exitCode !== null || proc.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    let timer = null;
    const onExit = () => { clearTimeout(timer); resolve(true); };
    timer = setTimeout(() => {
      proc.removeListener('exit', onExit);
      resolve(false);
    }, timeoutMs);
    proc.once('exit', onExit);
  });
}

// Closes only the CDP connection and the process handle we own. Escalates,
// waits for the exit event, and reports anything that did not work.
async function closeOwnedChrome(ctx) {
  if (!ctx) return;
  const problems = [];
  try { ctx.cdp?.close(); } catch (error) { problems.push(`CDP close failed: ${errorMessage(error)}`); }
  const { proc } = ctx;
  if (proc?.pid !== undefined && proc.exitCode === null && proc.signalCode === null) {
    for (const [signal, waitMs] of [['SIGTERM', EXIT_GRACE_MS], ['SIGKILL', EXIT_KILL_MS]]) {
      try { proc.kill(signal); } catch (error) {
        if (error.code !== 'ESRCH') problems.push(`${signal} failed: ${errorMessage(error)}`);
      }
      if (await waitForExit(proc, waitMs)) break;
      if (signal === 'SIGKILL') problems.push(`Chrome pid ${proc.pid} did not exit after SIGKILL`);
    }
  }
  if (problems.length) throw new Error(problems.join('; '));
}

function environmentFromVersionInfo(info) {
  return {
    chrome: info.product || info.Browser || info['User-Agent'] || 'unknown',
    userAgent: info.userAgent || info['User-Agent'] || null,
    platform: os.platform(),
    release: os.release(),
    arch: os.arch(),
    cpuCores: os.cpus().length,
  };
}

async function runSample(cdp, targetUrl, viewport, opts) {
  const { index, readyTimeoutMs, freshProcess = null } = opts;
  const created = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const targetId = created.targetId;
  const attached = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const sessionId = attached.sessionId;

  const sample = {
    index,
    url: targetUrl,
    fcpMs: null,
    fcpName: null,
    stateReadyMs: null,
    rendererReadyMs: null,
    chartReadyMs: null,
    canvasDrawnMs: null,
    runTestReadyMs: null,
    // Time the trusted click event was observed (nav-origin ms). This is the
    // "click" moment, distinct from when the test calculation finished.
    runTestClickMs: null,
    // Time the browser probe first observes rideStatus and ride samples.
    runTestResultMs: null,
    // The test result is observed by a browser probe after the trusted click.
    clickToResultMs: null,
    runTestOk: false,
    click: null,
    rideStatus: null,
    sampleCount: 0,
    canvasSize: null,
    cacheDisabledVerified: false,
    transferredBytes: 0,
    encodedBytes: 0,
    decodedBytes: 0,
    cdpEncodedBytes: 0,
    cdpResponseCount: 0,
    diskCacheResponses: 0,
    serviceWorkerResponses: 0,
    resources: [],
    navigationTiming: null,
    errors: [],
    ready: false,
  };
  if (freshProcess) sample.freshProcess = freshProcess;

  try {
    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('Runtime.enable', {}, sessionId);
    await cdp.send('Network.enable', {}, sessionId);
    await cdp.send('Log.enable', {}, sessionId).catch(() => {});

    // Hard requirement: disable HTTP caching for every measured navigation.
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true }, sessionId);
    sample.cacheDisabledVerified = true;

    const [width, height] = viewport.split('x').map(Number);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }, sessionId);
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: INIT_SOURCE }, sessionId);
    await cdp.send('Page.bringToFront', {}, sessionId);
    await cdp.send('Page.navigate', { url: targetUrl }, sessionId);

    const times = {};
    let clicked = false;
    let clickPos = null;
    const deadline = Date.now() + readyTimeoutMs;

    while (Date.now() < deadline) {
      let snap = null;
      try { snap = await evaluate(cdp, sessionId, PROBE_EXPR); } catch { break; }
      if (!snap) break;

      // All times are performance.now() values (ms since navigation time origin).
      const nowMs = typeof snap.nowMs === 'number' ? snap.nowMs : null;
      if (nowMs !== null) {
        if (times.stateReady === undefined && snap.stateReady) times.stateReady = nowMs;
        if (times.rendererReady === undefined && snap.rendererReady) times.rendererReady = nowMs;
        if (times.chartReady === undefined && snap.chartReady) times.chartReady = nowMs;
        if (times.canvasDrawn === undefined && snap.canvasDrawn) times.canvasDrawn = nowMs;
        if (times.runTestReady === undefined && snap.runTestReady) times.runTestReady = nowMs;
      }

      // Click once, only after the app is actually ready to accept it.
      if (!clicked && snap.runTestReady && times.canvasDrawn !== undefined && times.chartReady !== undefined) {
        let pos = null;
        try { pos = await evaluate(cdp, sessionId, BUTTON_POS_EXPR); } catch { pos = null; }
        if (pos) {
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pos.x, y: pos.y, buttons: 1 }, sessionId);
          await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pos.x, y: pos.y, button: 'left', clickCount: 1, buttons: 1 }, sessionId);
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pos.x, y: pos.y, button: 'left', clickCount: 1 }, sessionId);
          clickPos = { x: pos.x, y: pos.y, width: pos.width, height: pos.height };
          clicked = true;
        }
      }

      // The click event time comes from the page (trusted DOM event timestamp).
      if (times.runTestClick === undefined && snap.runTestClickSeen && snap.runTestClickTrusted && typeof snap.runTestClickMs === 'number') {
        times.runTestClick = snap.runTestClickMs;
      }
      if (times.runTestResult === undefined && snap.runTestResultReady) {
        times.runTestResult = nowMs;
        sample.rideStatus = snap.rideStatus;
        sample.sampleCount = snap.sampleCount;
      }
      if (snap.canvasSize) sample.canvasSize = snap.canvasSize;

      const ready = ['stateReady', 'rendererReady', 'chartReady', 'canvasDrawn', 'runTestReady', 'runTestClick', 'runTestResult']
        .every((name) => times[name] !== undefined);
      if (ready) {
        sample.ready = true;
        break;
      }
      await sleep(25);
    }

    // Final snapshot for metadata even on timeout.
    try {
      const snap = await evaluate(cdp, sessionId, PROBE_EXPR);
      if (snap) {
        if (sample.rideStatus == null) sample.rideStatus = snap.rideStatus;
        if (!sample.sampleCount) sample.sampleCount = snap.sampleCount || 0;
        if (!sample.canvasSize && snap.canvasSize) sample.canvasSize = snap.canvasSize;
        // If we missed the in-loop result but it is ready now, record it.
        if (times.runTestResult === undefined && snap.runTestResultReady && typeof snap.nowMs === 'number') {
          times.runTestResult = snap.nowMs;
          sample.rideStatus = snap.rideStatus;
          sample.sampleCount = snap.sampleCount;
        }
        if (times.runTestClick === undefined && snap.runTestClickSeen && snap.runTestClickTrusted && typeof snap.runTestClickMs === 'number') {
          times.runTestClick = snap.runTestClickMs;
        }
      }
    } catch {}

    // FCP is reported directly (paint entry startTime is ms since navigation origin).
    const fcp = await evaluate(cdp, sessionId, FCP_EXPR).catch(() => null);
    if (fcp && typeof fcp.startTime === 'number') {
      sample.fcpMs = round3(fcp.startTime);
      sample.fcpName = fcp.name;
    }

    // Resource sizes (per trial).
    const resources = await evaluate(cdp, sessionId, RESOURCE_EXPR).catch(() => []);
    sample.resources = Array.isArray(resources) ? resources : [];
    sample.transferredBytes = sumValues(sample.resources.map((r) => r.transferSize));
    sample.encodedBytes = sumValues(sample.resources.map((r) => r.encodedBodySize));
    sample.decodedBytes = sumValues(sample.resources.map((r) => r.decodedBodySize));

    // Native navigation timing. Derived values are kept only when the
    // underlying phases are present and ordered.
    const nav = await evaluate(cdp, sessionId, NAV_EXPR).catch(() => null);
    if (nav && typeof nav === 'object') {
      const num = (value) => typeof value === 'number' && Number.isFinite(value);
      const delta = (from, to) => num(nav[from]) && num(nav[to]) && nav[from] > 0 && nav[to] >= nav[from]
        ? round3(nav[to] - nav[from]) : null;
      sample.navigationTiming = {
        ...nav,
        connectMs: delta('connectStart', 'connectEnd'),
        tlsMs: delta('secureConnectionStart', 'connectEnd'),
        htmlTtfbMs: delta('requestStart', 'responseStart'),
      };
    }

    // Page-side init errors + CDP protocol errors.
    const storeInfo = await evaluate(cdp, sessionId, START_INFO_EXPR).catch(() => null);
    const initErrors = storeInfo && Array.isArray(storeInfo.errors) ? storeInfo.errors : [];
    const cdpev = collectSampleErrors(cdp, sessionId);
    sample.errors = initErrors.concat(cdpev);

    const netData = collectNetworkData(cdp, sessionId);
    sample.cdpEncodedBytes = netData.cdpEncodedBytes;
    sample.cdpResponseCount = netData.responses;
    sample.diskCacheResponses = netData.diskCacheResponses;
    sample.serviceWorkerResponses = netData.serviceWorkerResponses;

    sample.stateReadyMs = times.stateReady === undefined ? null : round3(times.stateReady);
    sample.rendererReadyMs = times.rendererReady === undefined ? null : round3(times.rendererReady);
    sample.chartReadyMs = times.chartReady === undefined ? null : round3(times.chartReady);
    sample.canvasDrawnMs = times.canvasDrawn === undefined ? null : round3(times.canvasDrawn);
    sample.runTestReadyMs = times.runTestReady === undefined ? null : round3(times.runTestReady);
    sample.runTestClickMs = times.runTestClick === undefined ? null : round3(times.runTestClick);
    sample.runTestResultMs = times.runTestResult === undefined ? null : round3(times.runTestResult);
    sample.clickToResultMs = (typeof times.runTestResult === 'number' && typeof times.runTestClick === 'number')
      ? round3(times.runTestResult - times.runTestClick)
      : null;

    sample.click = clickPos ? {
      x: Math.round(clickPos.x * 10) / 10,
      y: Math.round(clickPos.y * 10) / 10,
      trustedDispatch: true,
      seenByPage: times.runTestClick !== undefined,
    } : null;

    const trustedClickOk = clicked === true && times.runTestClick !== undefined;
    const resultOk = typeof sample.rideStatus === 'string' && sample.rideStatus.length > 0 && sample.sampleCount > 0;
    sample.runTestOk = trustedClickOk && resultOk;
    sample.ready = ['stateReady', 'rendererReady', 'chartReady', 'canvasDrawn', 'runTestReady', 'runTestClick', 'runTestResult']
      .every((name) => times[name] !== undefined) && sample.runTestOk;

    // Hard trust gates per sample.
    if (!sample.cacheDisabledVerified) sample.errors.push({ type: 'gate', message: 'Network.setCacheDisabled did not succeed' });
    if (sample.diskCacheResponses > 0) sample.errors.push({ type: 'gate', message: `disk cache responses observed: ${sample.diskCacheResponses}` });
    if (sample.serviceWorkerResponses > 0) sample.errors.push({ type: 'gate', message: `service worker responses observed: ${sample.serviceWorkerResponses}` });
    if (!sample.runTestOk) sample.errors.push({ type: 'gate', message: 'Run test was not a trusted successful click producing a ride result' });
    if (!sample.ready) sample.errors.push({ type: 'gate', message: 'missing required readiness signals' });
  } catch (error) {
    sample.errors.push({ type: 'sample', message: String(error && error.message ? error.message : error) });
  } finally {
    try { await cdp.send('Target.closeTarget', { targetId }); } catch (error) {
      // Closing the target is best-effort; the sample already ran.
      warn(`Target.closeTarget failed: ${error && error.message ? error.message : error}`);
    }
  }

  return sample;
}

// One trial in a new Chrome process with its own temporary profile. The
// profile folder is removed only after the owned process exit is observed.
async function runFreshSample(targetUrl, index, opts) {
  const profile = fs.mkdtempSync(path.join(OUT_DIR, 'chrome-profile-'));
  let chrome = null;
  let sample = null;
  let failure = null;
  try {
    chrome = await startChrome({ chromePath: opts.chromePath, profile, cdpTimeoutMs: opts.cdpTimeoutMs });
    if (chrome.error) throw chrome.error;
    if (!opts.environment && chrome.versionInfo) opts.environment = environmentFromVersionInfo(chrome.versionInfo);
    sample = await runSample(chrome.cdp, targetUrl, opts.viewport, {
      index,
      readyTimeoutMs: opts.readyTimeoutMs,
      freshProcess: { pid: chrome.proc.pid ?? null, debugPort: chrome.port, profile },
    });
  } catch (error) {
    failure = error;
  }

  const cleanupProblems = [];
  try { await closeOwnedChrome(chrome); } catch (error) { cleanupProblems.push(errorMessage(error)); }
  const stillRunning = chrome?.proc.pid && chrome.proc.exitCode === null && chrome.proc.signalCode === null;
  if (!stillRunning) {
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch (error) {
      cleanupProblems.push(`remove profile: ${errorMessage(error)}`);
    }
  }
  if (cleanupProblems.length) {
    const cleanupError = `fresh-process cleanup failed: ${cleanupProblems.join('; ')}`;
    throw new Error(failure ? `${errorMessage(failure)}; ${cleanupError}` : cleanupError);
  }
  if (failure) throw failure;
  sample.freshProcess.exited = true;
  return sample;
}

async function runTarget(cdp, target, opts) {
  const { name, url, networkMode } = target;
  const targetResult = {
    name,
    url,
    networkMode,
    environment: opts.environment,
    samples: [],
    summary: null,
    ok: false,
    failures: [],
  };

  const nextSample = opts.freshProcessPerSample
    ? (index) => runFreshSample(url, index, opts)
    : (index) => runSample(cdp, url, opts.viewport, { index, readyTimeoutMs: opts.readyTimeoutMs });

  for (let i = 0; i < opts.samples; i += 1) {
    const sample = await nextSample(i + 1);
    targetResult.samples.push(sample);
    log(
      `[${name}] sample ${sample.index}/${opts.samples}: ` +
      `fcp=${sample.fcpMs}ms state=${sample.stateReadyMs}ms renderer=${sample.rendererReadyMs}ms ` +
      `chart=${sample.chartReadyMs}ms canvas=${sample.canvasDrawnMs}ms readyBtn=${sample.runTestReadyMs}ms ` +
      `click=${sample.runTestClickMs}ms result=${sample.runTestResultMs}ms clickToResult=${sample.clickToResultMs}ms ` +
      `status=${sample.rideStatus || 'n/a'} samples=${sample.sampleCount} ` +
      `bytes(t/e/d)=${sample.transferredBytes}/${sample.encodedBytes}/${sample.decodedBytes} ` +
      `errors=${sample.errors.length} ok=${sample.runTestOk} ready=${sample.ready}` +
      (sample.freshProcess ? ` pid=${sample.freshProcess.pid} profile=${path.basename(sample.freshProcess.profile)}` : '')
    );
  }

  if (!targetResult.environment && opts.environment) targetResult.environment = opts.environment;
  targetResult.summary = summarize(targetResult.samples);
  targetResult.failures = collectTargetFailures(targetResult, opts.samples);
  targetResult.ok = targetResult.failures.length === 0;
  return targetResult;
}

function collectTargetFailures(targetResult, expectedSamples) {
  const failures = [];
  if (targetResult.samples.length !== expectedSamples) {
    failures.push(`${targetResult.name}: expected ${expectedSamples} samples, got ${targetResult.samples.length}`);
  }
  for (const sample of targetResult.samples) {
    if (!sample.cacheDisabledVerified) failures.push(`${targetResult.name}#${sample.index}: cache-disabled not verified`);
    if (!sample.ready) failures.push(`${targetResult.name}#${sample.index}: not ready (missing readiness signal)`);
    if (!sample.runTestOk) failures.push(`${targetResult.name}#${sample.index}: Run test not trusted/successful`);
    if (!sample.rideStatus) failures.push(`${targetResult.name}#${sample.index}: missing rideStatus`);
    if (!(sample.sampleCount > 0)) failures.push(`${targetResult.name}#${sample.index}: missing ride sample count`);
    if (sample.errors.some((e) => e.type !== 'gate')) failures.push(`${targetResult.name}#${sample.index}: runtime/network errors (${sample.errors.length})`);
    if (sample.errors.some((e) => e.type === 'gate')) failures.push(`${targetResult.name}#${sample.index}: gate errors`);
    if (sample.fcpMs === null) failures.push(`${targetResult.name}#${sample.index}: missing FCP`);
  }
  return failures;
}

function formatMetricLine(name, stats) {
  if (!stats || !stats.count) return `  ${name}: n=0`;
  return `  ${name}: n=${stats.count} median=${stats.median} p90=${stats.p90} worst=${stats.worst}`;
}

function reportConclusion(report) {
  const lines = [];
  const fmt = (s) => (s && s.count ? `median=${s.median}ms p90=${s.p90}ms worst=${s.worst}ms` : 'n=0');
  const under1s = (value) => typeof value === 'number' && value <= 1000;
  for (const target of report.targets) {
    const m = target.summary.metrics;
    const fcp = m.fcpMs || {};
    const ready = m.runTestReadyMs || {};
    const click = m.runTestClickMs || {};
    const result = m.runTestResultMs || {};
    const clickToResult = m.clickToResultMs || {};
    const errors = target.samples.reduce((n, s) => n + s.errors.length, 0);
    lines.push(
      `[${target.name}] FCP ${fmt(fcp)} (median<=1000ms ${under1s(fcp.median) ? 'PASS' : 'FAIL'}, worst<=1000ms ${under1s(fcp.worst) ? 'PASS' : 'FAIL'}); ` +
      `run-test-ready ${fmt(ready)} (median<=1000ms ${under1s(ready.median) ? 'PASS' : 'FAIL'}); ` +
      `trusted-click ${fmt(click)} (median<=1000ms ${under1s(click.median) ? 'PASS' : 'FAIL'}, worst<=1000ms ${under1s(click.worst) ? 'PASS' : 'FAIL'}); ` +
      `observed test-result ${fmt(result)}; observed click-to-result ${fmt(clickToResult)} (includes polling delay); ` +
      `errors=${errors}.`
    );
  }
  return lines;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) { usage(); return; }

  // Invalidate the previous result before checking the build or launching Chrome.
  const outPath = path.resolve(opts.out || DEFAULT_OUT);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const staleMarker = { ok: false, stale: true, generatedAt: new Date().toISOString(), message: 'previous result invalidated before startup checks' };
  fs.writeFileSync(outPath, JSON.stringify(staleMarker, null, 2) + '\n');

  // Local target is the production build output. No dev fallback.
  const defaultRoot = path.join(ROOT, 'dist');
  const rootResolved = opts.root ? path.resolve(opts.root) : defaultRoot;
  const runtimeFiles = verifyBuildRuntime(rootResolved);
  const chromePath = findChrome(opts.chrome);
  fs.mkdirSync(OUT_DIR, { recursive: true });

  // Default mode owns one isolated project-local profile for the run; fresh
  // mode creates a unique temporary profile per trial instead.
  const profile = opts.freshProcessPerSample
    ? null
    : (opts.profile ? path.resolve(opts.profile) : fs.mkdtempSync(path.join(OUT_DIR, 'chrome-profile-')));
  if (opts.profile) fs.mkdirSync(profile);

  let chrome = null;
  let cdp = null;
  let server = null;
  const mode = opts.freshProcessPerSample ? 'fresh-process-per-sample' : 'shared-process';
  const report = {
    ok: false,
    script: 'scripts/startup-benchmark.mjs',
    generatedAt: new Date().toISOString(),
    mode,
    environment: null,
    config: {
      url: opts.url,
      localRoot: rootResolved,
      samples: opts.samples,
      viewport: opts.viewport,
      readyTimeoutMs: opts.readyTimeoutMs,
      cdpTimeoutMs: opts.cdpTimeoutMs,
      chromePath,
      profile: profile || '(per-sample temporary profiles)',
      freshProcessPerSample: opts.freshProcessPerSample,
    },
    limitations: opts.freshProcessPerSample
      ? [
          'Each trial launches a new dedicated Chrome process with a temporary unique profile; the OS DNS cache is not cleared.',
          'Result timing includes the delay until the browser probe observes the result.',
          'Runtime hashes verify the locally served build.',
        ]
      : [
          'Trials disable HTTP caching. Browser connections may be reused.',
          'Result timing includes the delay until the browser probe observes the result.',
          'Runtime hashes verify the locally served build.',
        ],
    targets: [],
    localRuntimeFiles: runtimeFiles,
    failures: [],
    conclusion: [],
  };

  try {
    if (!opts.freshProcessPerSample) {
      chrome = await startChrome({ chromePath, profile, cdpTimeoutMs: opts.cdpTimeoutMs });
      if (chrome.error) throw chrome.error;
      cdp = chrome.cdp;
      report.environment = environmentFromVersionInfo(chrome.versionInfo);
    }

    server = await createStaticServer(rootResolved);
    // Confirm the server is serving the exact dist root we intended.
    const servedIndex = await httpGet(server.url, 5000);
    if (servedIndex.status !== 200 || !servedIndex.body.includes('src/app.js')) {
      throw new Error(`local server did not serve the expected dist index from ${rootResolved}`);
    }

    const targets = [
      { name: 'public', url: opts.url, networkMode: 'public' },
      { name: 'local-dist', url: server.url, networkMode: 'loopback (dist build)' },
    ];

    const targetOpts = {
      environment: report.environment,
      viewport: opts.viewport,
      samples: opts.samples,
      readyTimeoutMs: opts.readyTimeoutMs,
      cdpTimeoutMs: opts.cdpTimeoutMs,
      chromePath,
      freshProcessPerSample: opts.freshProcessPerSample,
    };

    for (const target of targets) {
      const result = await runTarget(cdp, target, targetOpts);
      report.targets.push(result);
    }
    if (!report.environment) {
      report.environment = targetOpts.environment || {
        chrome: 'unknown',
        userAgent: null,
        platform: os.platform(),
        release: os.release(),
        arch: os.arch(),
        cpuCores: os.cpus().length,
      };
    }

    report.failures = report.targets.flatMap((t) => t.failures);
    if (JSON.stringify(verifyBuildRuntime(rootResolved)) !== JSON.stringify(runtimeFiles)) {
      report.failures.push('local runtime changed during measurement');
    }
    await closeOwnedChrome(chrome);
    chrome = null;
    report.ok = report.failures.length === 0 && report.targets.length === targets.length;
    report.conclusion = reportConclusion(report);

    // Persist the real report (replaces stale marker).
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n');

    // Console summary.
    for (const target of report.targets) {
      console.log(`[${target.name}] url=${target.url} network=${target.networkMode} ok=${target.ok}`);
      for (const key of ['fcpMs', 'stateReadyMs', 'rendererReadyMs', 'chartReadyMs', 'canvasDrawnMs', 'runTestReadyMs', 'runTestClickMs', 'runTestResultMs', 'clickToResultMs']) {
        console.log(formatMetricLine(key, target.summary.metrics[key]));
      }
      console.log(`  totals: transferred=${target.summary.totals.transferredBytes} encoded=${target.summary.totals.encodedBytes} decoded=${target.summary.totals.decodedBytes}`);
      console.log(`  per-trial:`);
      for (const s of target.samples) {
        console.log(
          `    #${s.index} fcp=${s.fcpMs} ready=${s.runTestReadyMs} click=${s.runTestClickMs} result=${s.runTestResultMs} clickToResult=${s.clickToResultMs}ms ` +
          `status=${s.rideStatus || 'n/a'} samples=${s.sampleCount} bytes(t/e/d)=${s.transferredBytes}/${s.encodedBytes}/${s.decodedBytes} errors=${s.errors.length} ok=${s.runTestOk}`
        );
      }
    }
    for (const line of report.conclusion) console.log(line);
    console.log(`report: ${outPath}`);

    if (!report.ok) {
      console.error('[startup-benchmark] FAIL: benchmark invalid');
      for (const f of report.failures) console.error(` - ${f}`);
      process.exitCode = 1;
    }
  } catch (error) {
    report.failures.push(errorMessage(error));
    report.ok = false;
    report.conclusion = reportConclusion(report);
    try { fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n'); } catch {}
    throw error;
  } finally {
    if (server) { try { server.server.close(); } catch {} }
    if (chrome) {
      try { await closeOwnedChrome(chrome); } catch (error) {
        warn(`Chrome cleanup failed: ${errorMessage(error)}`);
        process.exitCode = 1;
      }
    }
  }
}

main().catch((error) => {
  fail(error && error.message ? error.message : error);
  process.exitCode = 1;
});
