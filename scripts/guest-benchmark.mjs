#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RUNTIME_DIR, describeServedRoot } from './release-runtime.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NIGHT = path.join(ROOT, '.night');
const BENCH_DIR = path.join(NIGHT, 'guest-benchmark');
const DEFAULT_PROFILE = path.join(BENCH_DIR, `chrome-profile-${Date.now()}`);
const DEFAULT_OUT = path.join(BENCH_DIR, 'latest.json');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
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
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
};

function log(...args) { console.log('[guest-benchmark]', ...args); }
function warn(...args) { console.warn('[guest-benchmark] WARN:', ...args); }
function fail(msg) { console.error('[guest-benchmark] FAIL:', msg); }
function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

function parseViewport(value) {
  const match = /^(\d{3,5})x(\d{3,5})$/i.exec(String(value || '').trim());
  if (!match) throw new Error(`invalid viewport "${value}"; expected WxH, for example 1366x900`);
  return { width: Number(match[1]), height: Number(match[2]) };
}

function parseArgs(argv) {
  const opts = {
    url: null,
    root: null,
    port: null,
    chrome: null,
    profile: DEFAULT_PROFILE,
    out: DEFAULT_OUT,
    viewport: '1366x900',
    guests: 5000,
    fixture: 'wide',
    warmupMs: 3000,
    measureMs: 12000,
    readyTimeoutMs: 15000,
    cdpTimeoutMs: 120000,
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
    else if (arg === '--build' || arg === '--root' || arg === '--dir') opts.root = next();
    else if (arg === '--port') opts.port = Number(next());
    else if (arg === '--chrome' || arg === '--chrome-path') opts.chrome = next();
    else if (arg === '--profile') opts.profile = next();
    else if (arg === '--out') opts.out = next();
    else if (arg === '--viewport') opts.viewport = next();
    else if (arg === '--width' || arg === '--height') {
      const current = parseViewport(opts.viewport);
      opts.viewport = arg === '--width'
        ? `${next()}x${current.height}`
        : `${current.width}x${next()}`;
    } else if (arg === '--guests') opts.guests = Number(next());
    else if (arg === '--fixture') opts.fixture = next();
    else if (arg === '--warmup') opts.warmupMs = Number(next());
    else if (arg === '--duration' || arg === '--measure') opts.measureMs = Number(next());
    else if (arg === '--ready-timeout') opts.readyTimeoutMs = Number(next());
    else if (arg === '--cdp-timeout') opts.cdpTimeoutMs = Number(next());
    else if (arg.startsWith('--url=')) opts.url = arg.slice(6);
    else if (arg.startsWith('--build=')) opts.root = arg.slice(8);
    else if (arg.startsWith('--root=')) opts.root = arg.slice(7);
    else if (arg.startsWith('--viewport=')) opts.viewport = arg.slice(11);
    else if (arg.startsWith('--guests=')) opts.guests = Number(arg.slice(9));
    else if (arg.startsWith('--fixture=')) opts.fixture = arg.slice(9);
    else if (arg.startsWith('--warmup=')) opts.warmupMs = Number(arg.slice(9));
    else if (arg.startsWith('--duration=')) opts.measureMs = Number(arg.slice(11));
    else if (arg.startsWith('--profile=')) opts.profile = arg.slice(10);
    else if (arg.startsWith('--out=')) opts.out = arg.slice(6);
    else if (arg.startsWith('--port=')) opts.port = Number(arg.slice(7));
    else if (arg.startsWith('--chrome=')) opts.chrome = arg.slice(9);
    else if (arg.startsWith('--cdp-timeout=')) opts.cdpTimeoutMs = Number(arg.slice(14));
    else throw new Error(`unknown argument: ${arg}`);
  }
  return opts;
}

function usage() {
  console.log(`Usage: node scripts/guest-benchmark.mjs [options]

Options:
  --url <url>              Benchmark an existing app URL (dev server or Pages)
  --build <dir>            Serve this directory as the static app (default: repository root)
  --port <port>            Static server port (default: ephemeral)
  --viewport <WxH>         Pin viewport (default: 1366x900)
  --guests <n>             Configured park guests (default: 5000)
  --fixture <compact|wide> Park benchmark fixture (default: wide)
  --warmup <ms>            Warmup before measurement (default: 3000)
  --duration <ms>          Measured RAF window, minimum 10000 (default: 12000)
  --ready-timeout <ms>     App/renderer readiness timeout (default: 15000)
  --profile <dir>          Chrome profile under .night (default: .night/guest-benchmark/chrome-profile)
  --out <file>             JSON report path (default: .night/guest-benchmark/latest.json)
  --chrome <path>          Chrome/Chromium executable
  --help                   Show this help

No CDN or npm dependency is used. The script owns only scripts/guest-benchmark.mjs.
Exercises the candidate's normal Park-mode RAF (no direct synchronous draw in the measured path).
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

async function waitForHttp(url, timeoutMs = 30000) {
  const origin = new URL(url).origin;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await httpGet(origin, 2000);
      if (response.status > 0 && response.status < 500) return true;
    } catch {}
    await sleep(250);
  }
  return false;
}

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function createStaticServer(rootDir, preferredPort = 0) {
  const root = path.resolve(rootDir);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    throw new Error(`static root does not exist or is not a directory: ${root}`);
  }
  const server = http.createServer((req, res) => {
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('method not allowed');
        return;
      }
      const requestUrl = new URL(req.url || '/', 'http://127.0.0.1');
      let pathname;
      try { pathname = decodeURIComponent(requestUrl.pathname); }
      catch { pathname = requestUrl.pathname; }
      let filePath = path.resolve(root, `.${pathname}`);
      if (filePath !== root && !filePath.startsWith(root + path.sep)) {
        res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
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
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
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
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(String(error));
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(preferredPort || 0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, port, url: `http://127.0.0.1:${port}/` });
    });
  });
}

const INIT_SCRIPT = `(() => {
  const store = {
    paints: [],
    longtasks: [],
    errors: [],
    startedAt: performance.now(),
  };
  window.__gpBenchmark = store;
  try {
    if (PerformanceObserver.supportedEntryTypes.includes('paint')) {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          store.paints.push({
            name: entry.name,
            startTime: entry.startTime,
            duration: entry.duration,
          });
        }
      }).observe({ type: 'paint', buffered: true });
    }
  } catch (error) {
    store.errors.push({ type: 'paint-observer', message: String(error) });
  }
  try {
    if (PerformanceObserver.supportedEntryTypes.includes('longtask')) {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          store.longtasks.push({ startTime: entry.startTime, duration: entry.duration });
        }
      }).observe({ type: 'longtask', buffered: true });
    }
  } catch (error) {
    store.errors.push({ type: 'longtask-observer', message: String(error) });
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
})();`;

async function pageReadyProbe(timeoutMs) {
  const deadline = performance.now() + timeoutMs;
  const findRenderer = (root, state) => {
    const containers = [state, root, state?.view, state?.scene, state?.render, state?.viewport, window];
    const names = ['renderer', 'parkRenderer', 'canvasRenderer', 'viewRenderer', 'sceneRenderer'];
    const methods = ['draw', 'render', 'frame'];
    for (const container of containers) {
      if (!container || typeof container !== 'object') continue;
      for (const name of names) {
        const candidate = container[name];
        if (!candidate || typeof candidate !== 'object') continue;
        for (const method of methods) {
          if (typeof candidate[method] === 'function') return { source: name, method };
        }
      }
    }
    return null;
  };
  const check = () => {
    const root = window.__gravityPark || null;
    const state = root && typeof root === 'object'
      ? (root.state && typeof root.state === 'object' ? root.state : root)
      : null;
    const canvas = document.getElementById('park-canvas')
      || (state && state.canvas)
      || (root && root.canvas)
      || null;
    const renderer = findRenderer(root, state);
    const ready = Boolean(state && canvas && renderer);
    if (ready || performance.now() >= deadline) {
      return {
        ready,
        readyAt: performance.now(),
        waitedMs: performance.now() - (deadline - timeoutMs),
        statePresent: Boolean(state),
        stateKeys: state ? Object.keys(state).slice(0, 80) : [],
        canvas: canvas ? { id: canvas.id || '', width: canvas.width || 0, height: canvas.height || 0 } : null,
        renderer,
        rootKeys: root && typeof root === 'object' ? Object.keys(root).slice(0, 80) : [],
        visibilityState: document.visibilityState,
        hasFocus: document.hasFocus(),
      };
    }
    return new Promise((resolve) => setTimeout(() => resolve(check()), 25));
  };
  return check();
}

async function pageTimingProbe() {
  const round = (value) => (typeof value === 'number' && Number.isFinite(value) ? Math.round(value * 1000) / 1000 : null);
  const store = window.__gpBenchmark || {};
  const paints = Array.isArray(store.paints) ? store.paints : [];
  const fcpEntry = paints.find((paint) => paint.name === 'first-contentful-paint')
    || (typeof performance.getEntriesByName === 'function'
      ? performance.getEntriesByName('first-contentful-paint')[0]
      : null);
  const firstPaintEntry = paints.find((paint) => paint.name === 'first-paint')
    || (typeof performance.getEntriesByName === 'function'
      ? performance.getEntriesByName('first-paint')[0]
      : null);
  const navigation = typeof performance.getEntriesByType === 'function'
    ? (performance.getEntriesByType('navigation')[0] || null)
    : null;
  const resources = typeof performance.getEntriesByType === 'function'
    ? performance.getEntriesByType('resource')
      .filter((entry) => /src\/|\.js|\.css|index\.html/.test(entry.name || ''))
      .slice(0, 80)
      .map((entry) => ({
        name: entry.name,
        initiatorType: entry.initiatorType,
        startTime: round(entry.startTime),
        duration: round(entry.duration),
        transferSize: entry.transferSize ?? null,
        encodedBodySize: entry.encodedBodySize ?? null,
        decodedBodySize: entry.decodedBodySize ?? null,
      }))
    : [];
  return {
    fcpMs: fcpEntry ? round(fcpEntry.startTime) : null,
    firstPaintMs: firstPaintEntry ? round(firstPaintEntry.startTime) : null,
    paintEntries: paints.slice(0, 40),
    navigation: navigation ? {
      startTime: round(navigation.startTime),
      redirectEnd: round(navigation.redirectEnd),
      fetchStart: round(navigation.fetchStart),
      domainLookupStart: round(navigation.domainLookupStart),
      domainLookupEnd: round(navigation.domainLookupEnd),
      connectStart: round(navigation.connectStart),
      connectEnd: round(navigation.connectEnd),
      requestStart: round(navigation.requestStart),
      responseStart: round(navigation.responseStart),
      responseEnd: round(navigation.responseEnd),
      domInteractive: round(navigation.domInteractive),
      domContentLoadedEventStart: round(navigation.domContentLoadedEventStart),
      domContentLoadedEventEnd: round(navigation.domContentLoadedEventEnd),
      domComplete: round(navigation.domComplete),
      loadEventStart: round(navigation.loadEventStart),
      loadEventEnd: round(navigation.loadEventEnd),
      transferSize: navigation.transferSize ?? null,
      encodedBodySize: navigation.encodedBodySize ?? null,
      decodedBodySize: navigation.decodedBodySize ?? null,
    } : null,
    longtasks: (store.longtasks || []).slice(0, 120),
    pageErrors: (store.errors || []).slice(0, 120),
    resources,
    visibilityState: document.visibilityState,
    hasFocus: document.hasFocus(),
  };
}

async function pageBenchmark(config) {
  const result = {
    ok: false,
    warnings: [],
    errors: [],
    app: {},
    guest: {},
    timing: {},
    benchmark: {},
  };
  const round = (value) => (typeof value === 'number' && Number.isFinite(value) ? Math.round(value * 1000) / 1000 : null);
  const pushWarning = (message) => result.warnings.push(String(message));
  const pushError = (message) => result.errors.push(String(message));
  const percentile = (sorted, p) => {
    if (!sorted.length) return null;
    const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
    return sorted[index];
  };
  const statsFor = (values) => {
    const clean = values.filter((value) => typeof value === 'number' && Number.isFinite(value)).sort((a, b) => a - b);
    if (!clean.length) return { count: 0 };
    const sum = clean.reduce((total, value) => total + value, 0);
    return {
      count: clean.length,
      min: round(clean[0]),
      p50: round(percentile(clean, 50)),
      p75: round(percentile(clean, 75)),
      p90: round(percentile(clean, 90)),
      p95: round(percentile(clean, 95)),
      p99: round(percentile(clean, 99)),
      max: round(clean[clean.length - 1]),
      mean: round(sum / clean.length),
    };
  };
  const distributionFor = (frameList, key) => {
    const values = frameList.map((frame) => frame[key]).filter((value) => typeof value === 'number');
    const stats = statsFor(values);
    const over = (limit) => values.filter((value) => value > limit).length;
    return {
      ...stats,
      over16_7ms: over(16.7),
      over33ms: over(33.3),
      over50ms: over(50),
    };
  };

  const asState = (root) => {
    if (!root || typeof root !== 'object') return null;
    const candidates = [root.state, root.appState, root.gameState, root.app, root.game, root];
    for (const candidate of candidates) {
      if (candidate && typeof candidate === 'object'
        && (candidate.track || candidate.park || candidate.renderer || candidate.rideSamples)) {
        return candidate;
      }
    }
    return null;
  };

  const findRenderer = (root, state) => {
    const containers = [state, root, state?.view, state?.scene, state?.render, state?.viewport, window];
    const names = ['renderer', 'parkRenderer', 'canvasRenderer', 'viewRenderer', 'sceneRenderer', 'rendererInstance'];
    const methods = ['draw', 'render', 'frame'];
    for (const container of containers) {
      if (!container || typeof container !== 'object') continue;
      for (const name of names) {
        const candidate = container[name];
        if (!candidate || typeof candidate !== 'object') continue;
        for (const method of methods) {
          if (typeof candidate[method] === 'function') {
            return { renderer: candidate, method, source: name };
          }
        }
      }
      if (typeof container.draw === 'function') {
        return { renderer: container, method: 'draw', source: 'container.draw' };
      }
    }
    return null;
  };

  const runtimePrefix = typeof config.runtimePrefix === 'string' ? config.runtimePrefix : '';
  const importAppModule = async (relativePath) => {
    const requested = `${runtimePrefix}${relativePath}`;
    try {
      const href = new URL(requested, document.baseURI).href;
      return { ok: true, module: await import(href), href };
    } catch (error) {
      return { ok: false, error: String(error && error.message ? error.message : error), href: new URL(requested, document.baseURI).href };
    }
  };

  const clonePark = (park) => {
    try {
      if (typeof structuredClone === 'function') return structuredClone(park);
    } catch {}
    try { return JSON.parse(JSON.stringify(park)); } catch { return { ...park }; }
  };

  const root = window.__gravityPark || null;
  const state = asState(root);
  if (!state) {
    result.errors.push('window.__gravityPark state is unavailable; the app did not expose its runtime state.');
    return result;
  }

  const found = findRenderer(root, state);
  if (!found) {
    result.errors.push('no app renderer with draw/render/frame was found on window.__gravityPark or related state.');
    result.app.stateKeys = Object.keys(state).slice(0, 120);
    result.app.rootKeys = root && typeof root === 'object' ? Object.keys(root).slice(0, 120) : [];
    return result;
  }
  const { renderer, method: drawMethod, source: rendererSource } = found;

  const canvas = document.getElementById('park-canvas')
    || state.canvas
    || root?.canvas
    || null;
  if (!(canvas instanceof HTMLCanvasElement)) {
    result.errors.push('park-canvas is unavailable.');
    return result;
  }

  const [trackModule, physicsModule, parkModule, guestsModule] = await Promise.all([
    importAppModule('src/track.js'),
    importAppModule('src/physics.js'),
    importAppModule('src/park.js'),
    importAppModule('src/guests.js'),
  ]);
  result.app.modules = {
    track: trackModule.ok,
    physics: physicsModule.ok,
    park: parkModule.ok,
    trackHref: trackModule.href,
    physicsHref: physicsModule.href,
    parkHref: parkModule.href,
    errors: [trackModule, physicsModule, parkModule].filter((entry) => !entry.ok).map((entry) => entry.error),
  };

  let trackIds = Array.isArray(state.track) && state.track.length ? state.track.slice() : null;
  let trackSource = trackIds ? 'state.track' : 'fallback';
  const starterTrack = trackModule.ok && Array.isArray(trackModule.module.STARTER_TRACK)
    ? [...trackModule.module.STARTER_TRACK]
    : null;
  const validateIds = (ids) => {
    if (!trackModule.ok || typeof trackModule.module.validateTrack !== 'function') return true;
    try { return Boolean(trackModule.module.validateTrack(ids)); } catch { return false; }
  };
  if ((!trackIds || !trackIds.length) && starterTrack) {
    trackIds = starterTrack.slice();
  } else if (trackIds && starterTrack && !validateIds(trackIds)) {
    pushWarning(`state.track failed validateTrack; benchmark uses STARTER_TRACK for a valid renderer workload.`);
    trackIds = starterTrack.slice();
    trackSource = 'STARTER_TRACK invalid-state fallback';
  }
  if (!trackIds || !trackIds.length) {
    result.errors.push('no usable track IDs are available from state or src/track.js.');
    return result;
  }

  let samples = Array.isArray(state.samples) && state.samples.length ? state.samples
    : Array.isArray(state.trackSamples) && state.trackSamples.length ? state.trackSamples
    : null;
  if (!samples && trackModule.ok && typeof trackModule.module.buildTrack === 'function') {
    try {
      samples = trackModule.module.buildTrack(trackIds);
    } catch (error) {
      result.errors.push(`buildTrack failed: ${error && error.message ? error.message : error}`);
      return result;
    }
  }
  if (!Array.isArray(samples) || !samples.length) {
    result.errors.push('renderer samples are unavailable.');
    return result;
  }

  const validTrack = validateIds(trackIds);
  if (!validTrack) {
    pushWarning(`track failed validateTrack; using ${trackSource} anyway for renderer workload.`);
  }
  if (trackSource !== 'state.track' || !Array.isArray(state.track) || !state.track.length) {
    try { state.track = trackIds.slice(); } catch {}
  }

  let rideSamples = Array.isArray(state.rideSamples) && state.rideSamples.length ? state.rideSamples : null;
  let rideSummary = state.rideSummary && typeof state.rideSummary === 'object' ? state.rideSummary : null;
  let rideStatus = typeof state.rideStatus === 'string' ? state.rideStatus : (rideSummary?.status || null);
  let rideComputed = false;
  if (!rideSamples && physicsModule.ok && typeof physicsModule.module.ride === 'function') {
    try {
      const rideResult = physicsModule.module.ride(samples);
      rideSamples = Array.isArray(rideResult?.samples) ? rideResult.samples : null;
      rideSummary = rideResult?.summary && typeof rideResult.summary === 'object' ? rideResult.summary : null;
      rideStatus = typeof rideResult?.status === 'string' ? rideResult.status : rideStatus;
      rideComputed = true;
    } catch (error) {
      pushWarning(`physics ride failed; continuing with geometry-only ride samples: ${error && error.message ? error.message : error}`);
    }
  }
  if (rideSamples && !Array.isArray(state.rideSamples)) {
    try { state.rideSamples = rideSamples; } catch {}
  }
  if (rideSummary && !state.rideSummary) {
    try { state.rideSummary = rideSummary; } catch {}
  }
  if (rideStatus && !state.rideStatus) {
    try { state.rideStatus = rideStatus; } catch {}
  }

  let basePark = state.park && typeof state.park === 'object' ? clonePark(state.park) : null;
  if (!basePark && parkModule.ok && typeof parkModule.module.createPark === 'function') {
    try { basePark = parkModule.module.createPark(); } catch (error) {
      pushWarning(`createPark failed: ${error && error.message ? error.message : error}`);
    }
  }
  if (!basePark || typeof basePark !== 'object') {
    result.errors.push('park state is unavailable and src/park.js createPark did not provide one.');
    return result;
  }

  const configuredGuests = config.guests;

const PARK_GRID_LIMIT = 40;
const MAX_FIXTURE_FACILITIES = 200;

function buildCompactFixture() {
  // Original small connected layout: a path corridor plus one snack and one
  // thrill ride. Kept byte-for-byte so `--fixture compact` stays reproducible.
  const fixtureFacilities = [];
  for (let x = 0; x < 12; x += 1) {
    for (let z = 0; z < 6; z += 1) {
      if (z === 0 || x % 3 === 0) fixtureFacilities.push({ type: 'path', x, z });
    }
  }
  fixtureFacilities.push({ type: 'snack', x: 11, z: 1 });
  fixtureFacilities.push({ type: 'thrill', x: 0, z: 2 });
  return fixtureFacilities;
}

function buildWideFixture() {
  // Physically wider connected park: a rectangular loop that spans the
  // park grid near its +/-40 boundary (x in [-20, 20], z from 0 to 39) with
  // path nodes along the loop and amenities placed on the loop's edges.
  // Path nodes cover a meaningful part of the actual grid and every
  // facility stays inside the park boundary.
  const fixtureFacilities = [];
  const xMin = -20;
  const xMax = 20;
  const zBottom = 0;
  const zTop = 39;
  for (let x = xMin; x <= xMax; x += 1) {
    fixtureFacilities.push({ type: 'path', x, z: zBottom });
  }
  for (let x = xMin; x <= xMax; x += 1) {
    fixtureFacilities.push({ type: 'path', x, z: zTop });
  }
  for (let z = zBottom + 1; z < zTop; z += 1) {
    fixtureFacilities.push({ type: 'path', x: xMin, z });
    fixtureFacilities.push({ type: 'path', x: xMax, z });
  }
  fixtureFacilities.push({ type: 'snack', x: -10, z: zTop + 1 });
  fixtureFacilities.push({ type: 'snack', x: 10, z: zTop + 1 });
  fixtureFacilities.push({ type: 'thrill', x: 10, z: zBottom - 1 });
  fixtureFacilities.push({ type: 'thrill', x: -10, z: zBottom - 1 });
  return fixtureFacilities;
}

function buildFixtureFacilities(mode) {
  if (mode === 'compact') return buildCompactFixture();
  if (mode === 'wide') return buildWideFixture();
  throw new Error(`unknown fixture mode "${mode}"; expected compact or wide`);
}

function validateFixtureFacilities(facilities) {
  const errors = [];
  let maxAbsCoord = 0;
  if (!Array.isArray(facilities) || facilities.length === 0) {
    return { ok: false, maxAbsCoord: 0, errors: ['fixture facilities must be a non-empty array'] };
  }
  for (const facility of facilities) {
    if (!facility || typeof facility !== 'object'
      || !Number.isInteger(facility.x) || !Number.isInteger(facility.z)
      || Math.abs(facility.x) > PARK_GRID_LIMIT || Math.abs(facility.z) > PARK_GRID_LIMIT) {
      errors.push(`facility outside park grid limit +/-${PARK_GRID_LIMIT}: ${JSON.stringify(facility)}`);
      continue;
    }
    maxAbsCoord = Math.max(maxAbsCoord, Math.abs(facility.x), Math.abs(facility.z));
  }
  if (facilities.length > MAX_FIXTURE_FACILITIES) {
    errors.push(`fixture has ${facilities.length} facilities; maximum is ${MAX_FIXTURE_FACILITIES}`);
  }
  return { ok: errors.length === 0, maxAbsCoord, errors };
}

function countFixtureTypes(facilities) {
  const counts = { path: 0, snack: 0, thrill: 0 };
  for (const facility of facilities || []) {
    if (Object.hasOwn(counts, facility?.type)) counts[facility.type] += 1;
  }
  return counts;
}

  // Realistic connected park layout used as the benchmark fixture (not a tiny
  // 3-tile path). Facilities are a connected corridor grid plus amenities, so
  // createCrowd has a real walkable connected graph. `compact` reproduces the
  // original small fixture; `wide` uses a physically wider connected layout.
  const fixtureFacilities = buildFixtureFacilities(config.fixture);
  const fixtureCheck = validateFixtureFacilities(fixtureFacilities);
  if (!fixtureCheck.ok) {
    pushWarning(`fixture invalid (${config.fixture}): ${fixtureCheck.errors.join('; ')}`);
  }

  let benchmarkPark = { ...clonePark(basePark), guests: configuredGuests, facilities: fixtureFacilities, open: true };
  let guestSource = 'createCrowd fixture on realistic connected layout';
  let openSource = 'benchmark-fixture-open';
  if (parkModule.ok && typeof parkModule.module.operate === 'function' && rideSummary) {
    try {
      const operated = parkModule.module.operate(clonePark({ ...basePark, facilities: fixtureFacilities }), { ...rideSummary, status: rideStatus || rideSummary.status || 'complete' });
      if (operated && operated.open) {
        benchmarkPark = { ...clonePark(operated), guests: configuredGuests, facilities: fixtureFacilities };
        openSource = 'park-api-operate+fixture';
      }
    } catch (error) {
      pushWarning(`park operate probe failed: ${error && error.message ? error.message : error}`);
    }
  }
  benchmarkPark.guests = configuredGuests;
  benchmarkPark.open = true;
  benchmarkPark.facilities = fixtureFacilities;

  // Inject the 5000-guest crowd using the real createCrowd module on the
  // connected layout above (not a synthetic renderer-only loop).
  let benchmarkCrowd = null;
  if (guestsModule.ok && typeof guestsModule.module.createCrowd === 'function' && parkModule.ok && typeof parkModule.module.connectedPathSet === 'function') {
    try {
      const connectedPaths = parkModule.module.connectedPathSet(fixtureFacilities);
      benchmarkCrowd = guestsModule.module.createCrowd({
        count: configuredGuests,
        connectedPaths,
        facilities: fixtureFacilities,
        seed: benchmarkPark.day || 1,
      });
    } catch (error) {
      pushWarning(`createCrowd fixture failed: ${error && error.message ? error.message : error}`);
    }
  } else {
    pushWarning('createCrowd or connectedPathSet unavailable; crowd fixture could not be built.');
  }

  try { state.park = benchmarkPark; } catch {}
  try { state.crowd = benchmarkCrowd; } catch {}
  try { state.mode = 'park'; } catch {}

  try {
    document.querySelector('[data-action="close-help"]')?.click();
    document.querySelectorAll('dialog[open]').forEach((dialog) => {
      try { dialog.close?.(); } catch {}
    });
  } catch {}
  try {
    const parkTab = document.querySelector('[data-tab="park"]');
    if (parkTab) parkTab.click();
  } catch (error) {
    pushWarning(`could not select park workspace: ${error && error.message ? error.message : error}`);
  }

  result.app = {
    stateSource: 'window.__gravityPark',
    stateKeys: Object.keys(state).slice(0, 120),
    track: {
      source: trackSource,
      valid: validTrack,
      length: trackIds.length,
      first: trackIds[0],
      last: trackIds[trackIds.length - 1],
    },
    samples: { count: samples.length, firstS: samples[0]?.s ?? null, lastS: samples[samples.length - 1]?.s ?? null },
    ride: {
      computedByBenchmark: rideComputed,
      status: rideStatus,
      sampleCount: rideSamples?.length || 0,
      summary: rideSummary ? {
        duration: rideSummary.duration ?? null,
        maxSpeed: rideSummary.maxSpeed ?? null,
        energyKWh: rideSummary.energyKWh ?? null,
      } : null,
    },
    park: {
      configuredGuests,
      parkGuests: benchmarkPark.guests,
      open: Boolean(benchmarkPark.open),
      openSource,
      guestSource,
      day: benchmarkPark.day ?? null,
      cash: benchmarkPark.cash ?? null,
      facilityCount: Array.isArray(benchmarkPark.facilities) ? benchmarkPark.facilities.length : null,
      note: '5000 is injected as a benchmark fixture via createCrowd on a realistic connected layout (see guestSource); advanceDay caps daily guests well below 5000, so the represented count is configured directly rather than through a simulated day.',
    },
    fixture: {
      mode: config.fixture,
      facilityCount: Array.isArray(benchmarkPark.facilities) ? benchmarkPark.facilities.length : null,
      typeCounts: countFixtureTypes(benchmarkPark.facilities),
      maxAbsCoord: fixtureCheck.ok ? fixtureCheck.maxAbsCoord : null,
      valid: fixtureCheck.ok,
      compactBaselineOccupiedCells: 6,
    },
    renderer: {
      source: rendererSource,
      method: drawMethod,
      keys: (() => {
        try { return Object.keys(renderer).slice(0, 120); } catch { return []; }
      })(),
      protoKeys: (() => {
        try { return Object.getOwnPropertyNames(Object.getPrototypeOf(renderer) || {}).slice(0, 120); } catch { return []; }
      })(),
    },
    canvas: {
      id: canvas.id || '',
      width: canvas.width || 0,
      height: canvas.height || 0,
      cssWidth: canvas.clientWidth || 0,
      cssHeight: canvas.clientHeight || 0,
      devicePixelRatio: window.devicePixelRatio || null,
    },
    workspaceMode: state.mode || document.getElementById('workspace')?.getAttribute('data-mode') || null,
  };

  const device = {
    userAgent: navigator.userAgent || '',
    platform: navigator.platform || '',
    language: navigator.language || '',
    languages: Array.isArray(navigator.languages) ? navigator.languages.slice(0, 12) : [],
    hardwareConcurrency: navigator.hardwareConcurrency ?? null,
    deviceMemory: navigator.deviceMemory ?? null,
    maxTouchPoints: navigator.maxTouchPoints ?? null,
    cookieEnabled: navigator.cookieEnabled ?? null,
    onLine: navigator.onLine ?? null,
    screen: {
      width: screen.width || null,
      height: screen.height || null,
      availWidth: screen.availWidth || null,
      availHeight: screen.availHeight || null,
      colorDepth: screen.colorDepth || null,
      pixelDepth: screen.pixelDepth || null,
    },
    viewport: {
      innerWidth: window.innerWidth || null,
      innerHeight: window.innerHeight || null,
      outerWidth: window.outerWidth || null,
      outerHeight: window.outerHeight || null,
      devicePixelRatio: window.devicePixelRatio || null,
    },
  };
  try {
    const probe = document.createElement('canvas');
    const gl = probe.getContext('webgl') || probe.getContext('experimental-webgl');
    if (gl) {
      const debug = gl.getExtension('WEBGL_debug_renderer_info');
      device.webgl = {
        vendor: debug ? gl.getParameter(debug.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
        renderer: debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
        version: gl.getParameter(gl.VERSION),
        shadingLanguageVersion: gl.getParameter(gl.SHADING_LANGUAGE_VERSION),
      };
    }
  } catch (error) {
    device.webglError = String(error && error.message ? error.message : error);
  }
  result.app.device = device;

  const RENDERER_ALIASES = {
    agentsAdvanced: ['agentsAdvanced', 'advancedAgents', 'advanced', 'agentsAdvancedCount', 'advancedCount', 'advancedAgentCount'],
    processedAgents: ['processedAgents', 'processed', 'processedAgentCount', 'agentsProcessed', 'processedCount'],
    renderedAgents: ['renderedAgents', 'visibleAgents', 'visible', 'onScreenAgents', 'onscreenAgents', 'shownAgents', 'drawnAgents', 'visibleCount', 'renderedCount', 'onScreenCount', 'onScreen'],
    occupiedCells: ['occupiedCells', 'occupied', 'cells', 'cellCount', 'occupiedCellCount', 'densityCells', 'occupiedCell'],
  };
  const rendererAliasValue = (rendererObj, kind) => {
    if (!rendererObj || typeof rendererObj !== 'object') return null;
    const names = RENDERER_ALIASES[kind] || [];
    for (const name of names) {
      const value = rendererObj[name];
      if (typeof value === 'number' && Number.isFinite(value)) return value;
    }
    return null;
  };
  const crowdPositionChecksum = (crowdObj) => {
    if (!crowdObj || typeof crowdObj !== 'object') return null;
    const arrays = [];
    if (crowdObj.x && typeof crowdObj.x.length === 'number') arrays.push(crowdObj.x);
    if (crowdObj.z && typeof crowdObj.z.length === 'number') arrays.push(crowdObj.z);
    if (crowdObj.s && typeof crowdObj.s.length === 'number') arrays.push(crowdObj.s);
    if (!arrays.length) return null;
    let hash = 2166136261;
    for (const arr of arrays) {
      for (let i = 0; i < arr.length; i += 1) {
        const v = Number(arr[i]);
        if (!Number.isFinite(v)) continue;
        const bits = Math.round(v * 1000) | 0;
        hash ^= bits;
        hash = Math.imul(hash, 16777619);
      }
    }
    return (hash >>> 0);
  };

  const drawTap = {
    installed: false,
    calls: 0,
    warmupCalls: 0,
    measureCalls: 0,
    appCalls: 0,
    probeCalls: 0,
    totalMs: 0,
    warmupMs: 0,
    measureMs: 0,
    appMs: 0,
    probeMs: 0,
    errors: 0,
    maxMs: 0,
    lastResult: undefined,
    lastError: null,
    lastRecord: null,
    records: [],
  };
  const originalDraw = renderer[drawMethod];
  try {
    renderer[drawMethod] = function tappedDraw(...args) {
      const view = args[0];
      const benchmarkView = Boolean(view && typeof view === 'object' && view.__gpBenchmark);
      const phase = window.__gpBenchmarkPhase || 'unknown';
      const started = performance.now();
      let callError = null;
      try {
        const value = originalDraw.apply(this, args);
        drawTap.lastResult = value;
        return value;
      } catch (error) {
        callError = error && error.message ? error.message : String(error);
        drawTap.lastError = callError;
        drawTap.errors += 1;
        throw error;
      } finally {
        const elapsed = performance.now() - started;
        drawTap.calls += 1;
        drawTap.totalMs += elapsed;
        drawTap.maxMs = Math.max(drawTap.maxMs, elapsed);
        if (benchmarkView) {
          if (phase === 'warmup') { drawTap.warmupCalls += 1; drawTap.warmupMs += elapsed; }
          else if (phase === 'measure') { drawTap.measureCalls += 1; drawTap.measureMs += elapsed; }
          else if (phase === 'probe') { drawTap.probeCalls += 1; drawTap.probeMs += elapsed; }
        } else {
          drawTap.appCalls += 1;
          drawTap.appMs += elapsed;
        }
        drawTap.lastRecord = {
          ms: round(elapsed),
          phase,
          benchmark: benchmarkView,
          error: callError,
        };
        if (drawTap.records.length < 80) {
          drawTap.records.push(drawTap.lastRecord);
        }
        // App-driven frame capture (production callbacks), no direct draw.
        if (window.__gpBenchmarkPhase === 'measure') {
          window.__gpBenchmarkFrames = window.__gpBenchmarkFrames || [];
          if (window.__gpBenchmarkFrames.length < 100000) {
            const __renderer = (typeof renderer !== 'undefined') ? renderer : null;
            const __agentsAdvanced = rendererAliasValue(__renderer, 'agentsAdvanced');
            const __processedAgents = rendererAliasValue(__renderer, 'processedAgents');
            const __renderedAgents = rendererAliasValue(__renderer, 'renderedAgents');
            const __occupiedCells = rendererAliasValue(__renderer, 'occupiedCells');
            window.__gpBenchmarkFrames.push({
              t: performance.now(),
              ms: round(elapsed),
              w: round(elapsed),
              c: round(elapsed),
              agentsAdvanced: __agentsAdvanced,
              processedAgents: __processedAgents,
              renderedAgents: __renderedAgents,
              visibleAgents: __renderedAgents,
              visible: __renderedAgents,
              onScreenAgents: __renderedAgents,
              occupiedCells: __occupiedCells,
            });
          }
        }
        if (window.__gpBenchmarkFirstDrawAt == null) window.__gpBenchmarkFirstDrawAt = performance.now();
      }
    };
    drawTap.installed = true;
  } catch (error) {
    pushWarning(`could not instrument renderer.${drawMethod}: ${error && error.message ? error.message : error}`);
  }

  const rafTap = {
    installed: false,
    callbacks: 0,
    warmupCallbacks: 0,
    measureCallbacks: 0,
    appCallbacks: 0,
    totalMs: 0,
    warmupMs: 0,
    measureMs: 0,
    appMs: 0,
    errors: 0,
    maxMs: 0,
  };
  try {
    const originalRAF = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = function tappedRequestAnimationFrame(callback) {
      const tagged = Boolean(callback && callback.__gpBenchmarkFrame);
      return originalRAF(function rafTimestamp(timestamp) {
        const started = performance.now();
        try {
          return callback.call(window, timestamp);
        } catch (error) {
          rafTap.errors += 1;
          throw error;
        } finally {
          const elapsed = performance.now() - started;
          const phase = window.__gpBenchmarkPhase || 'unknown';
          rafTap.callbacks += 1;
          rafTap.totalMs += elapsed;
          rafTap.maxMs = Math.max(rafTap.maxMs, elapsed);
          if (tagged) {
            if (phase === 'warmup') { rafTap.warmupCallbacks += 1; rafTap.warmupMs += elapsed; }
            else if (phase === 'measure') { rafTap.measureCallbacks += 1; rafTap.measureMs += elapsed; }
          } else {
            rafTap.appCallbacks += 1;
            if (phase === 'measure') rafTap.appMs += elapsed;
          }
        }
      });
    };
    rafTap.installed = true;
  } catch (error) {
    pushWarning(`could not instrument requestAnimationFrame: ${error && error.message ? error.message : error}`);
  }

  const guestKeyPattern = /guest|visitor|crowd|agent|walker|npc|person|people|pedestrian|sprite|entity|render|draw|visible|culled|lod|instance|shown|spawn/i;
  const configuredPathPattern = /(^|\.)(park|view|input|options|config|requested|target|state|samples|rideSamples|track|facilities|ledger|scenario)(\.|$)/i;
  const extractGuestMetrics = (object, pathName = 'root', depth = 0, output = []) => {
    if (!object || typeof object !== 'object' || depth > 3 || output.length > 120) return output;
    let entries = [];
    try { entries = Object.entries(object).slice(0, 100); } catch { return output; }
    for (const [key, value] of entries) {
      if (output.length > 120) break;
      const childPath = `${pathName}.${key}`;
      if (typeof value === 'number' && Number.isFinite(value) && guestKeyPattern.test(key)) {
        output.push({ path: childPath, key, value: round(value) });
        continue;
      }
      if (value && typeof value === 'object' && !Array.isArray(value) && depth < 3
        && !/^(park|view|input|options|config|requested|target|samples|rideSamples|track|facilities|ledger|scenario)$/i.test(key)) {
        extractGuestMetrics(value, childPath, depth + 1, output);
      }
    }
    return output;
  };
  const chooseRenderedGuests = (metrics) => {
    const usable = (metrics || []).filter((metric) => metric && typeof metric.value === 'number'
      && !configuredPathPattern.test(metric.path || '')
      && !/configured|requested|target|input|park|capacity|limit/i.test(metric.key || ''));
    if (!usable.length) return { actualRenderedGuests: null, basis: 'unexposed' };
    const preferred = usable.find((metric) => /render|draw|visible|active|alive|spawn|shown|onscreen|inview|culled|lod|instance|sprite|agent|walker|npc|crowd|visitor|guest/i.test(metric.key || ''));
    const chosen = preferred || usable[0];
    return {
      actualRenderedGuests: chosen.value,
      basis: preferred ? 'renderer-metric' : 'indirect-metric',
      chosenPath: chosen.path,
      candidates: usable.slice(0, 20),
    };
  };

  const makeView = (now, progress) => ({
    samples,
    rideSamples: rideSamples || null,
    progress,
    park: benchmarkPark,
    mode: 'park',
    selected: null,
    time: now,
    __gpBenchmark: config.runId || 'guest-benchmark',
  });

  const rideLength = Array.isArray(rideSamples) ? rideSamples.length : 0;
  const rideDuration = Math.max(8, Math.min(180, Number(rideSummary?.duration) || 30));
  const progressFor = (now) => {
    if (!rideLength) return null;
    const phaseTime = (now / 1000) % rideDuration;
    return Math.max(0, Math.min(rideLength - 1, Math.floor((phaseTime / rideDuration) * rideLength)));
  };

  const frames = [];
  const appFrameTimes = [];
  let crowdChecksumBefore = null;
  let crowdChecksumAfter = null;
  let firstDrawAt = null;
  let firstDrawError = null;
  let phase = 'idle';
  let phaseStart = null;
  let measureStart = null;
  let measureEnd = null;
  let previousTimestamp = null;

  window.__gpBenchmarkPhase = 'idle';
  window.__gpBenchmarkFrames = [];
  window.__gpBenchmarkStore = window.__gpBenchmarkStore || {};

  // App-driven measurement: do NOT call renderer.draw directly. The candidate's
  // normal Park-mode RAF (crowdRafActive -> startCrowdRaf -> renderScene) drives
  // rendering. We only manage phase boundaries with timers and collect frames
  // recorded by the instrumented renderer.draw (production callbacks).
  crowdChecksumBefore = crowdPositionChecksum(state.crowd);
  window.__gpBenchmarkPhase = 'warmup';
  phase = 'warmup';
  phaseStart = performance.now();
  measureStart = null;
  const warmupTimer = setTimeout(() => {
    phase = 'measure';
    window.__gpBenchmarkPhase = 'measure';
    measureStart = performance.now();
    window.__gpBenchmarkMeasureStart = measureStart;
  }, config.warmupMs);
  const measureTimer = setTimeout(() => {
    phase = 'done';
    window.__gpBenchmarkPhase = 'done';
    measureEnd = performance.now();
    window.__gpBenchmarkMeasureEnd = measureEnd;
  }, config.warmupMs + config.measureMs);

  // Wait for the measurement window to elapse, polling phase without drawing.
  await new Promise((resolve) => {
    const check = () => {
      if (window.__gpBenchmarkPhase === 'done') { resolve(); return; }
      setTimeout(check, 50);
    };
    check();
  });
  clearTimeout(warmupTimer);
  clearTimeout(measureTimer);

  // Collect frames recorded by the tapped renderer.draw during measure phase.
  const recorded = Array.isArray(window.__gpBenchmarkFrames) ? window.__gpBenchmarkFrames : [];
  for (const rec of recorded) frames.push(rec);
  crowdChecksumAfter = crowdPositionChecksum(state.crowd);

  firstDrawAt = (typeof window !== 'undefined' && window.__gpBenchmarkFirstDrawAt) ? window.__gpBenchmarkFirstDrawAt : firstDrawAt;
  // compute deltas
  let _prevT = null;
  for (const f of frames) {
    if (_prevT == null) f.d = 0;
    else f.d = round(f.t - _prevT);
    _prevT = f.t;
  }

  const store = window.__gpBenchmark || {};
  const paints = Array.isArray(store.paints) ? store.paints : [];
  const fcpEntry = paints.find((paint) => paint.name === 'first-contentful-paint')
    || (typeof performance.getEntriesByName === 'function'
      ? performance.getEntriesByName('first-contentful-paint')[0]
      : null);
  const firstPaintEntry = paints.find((paint) => paint.name === 'first-paint')
    || (typeof performance.getEntriesByName === 'function'
      ? performance.getEntriesByName('first-paint')[0]
      : null);
  const navigation = typeof performance.getEntriesByType === 'function'
    ? (performance.getEntriesByType('navigation')[0] || null)
    : null;
  const longtasks = Array.isArray(store.longtasks) ? store.longtasks : [];
  const measuredLongtasks = measureStart == null ? [] : longtasks.filter((task) => (
    task.startTime < measureEnd && task.startTime + task.duration > measureStart
  ));
  const resources = typeof performance.getEntriesByType === 'function'
    ? performance.getEntriesByType('resource')
      .filter((entry) => /src\/|\.js|\.css|index\.html/.test(entry.name || ''))
      .slice(0, 80)
      .map((entry) => ({
        name: entry.name,
        initiatorType: entry.initiatorType,
        startTime: round(entry.startTime),
        duration: round(entry.duration),
        transferSize: entry.transferSize ?? null,
        encodedBodySize: entry.encodedBodySize ?? null,
        decodedBodySize: entry.decodedBodySize ?? null,
      }))
    : [];

  const rendererMetrics = extractGuestMetrics(renderer, 'renderer', 0, []);
  const drawResultMetrics = extractGuestMetrics(drawTap.lastResult, 'drawResult', 0, []);
  const guestMetricCandidates = [...rendererMetrics, ...drawResultMetrics];
  const renderedGuestChoice = chooseRenderedGuests(guestMetricCandidates);
  const domGuestCounts = {};
  const domGuestSamples = [];
  try {
    const selectors = [
      '[data-guest]', '[data-guests]', '[data-visitor]', '[data-visitors]',
      '[class*="guest"]', '[class*="visitor"]', '[class*="crowd"]',
      '[class*="agent"]', '[class*="walker"]', '[class*="npc"]', '[class*="sprite"]',
    ];
    for (const selector of selectors) {
      const nodes = Array.from(document.querySelectorAll(selector));
      if (nodes.length) domGuestCounts[selector] = nodes.length;
      for (const node of nodes.slice(0, 5)) {
        domGuestSamples.push({ selector, tag: node.tagName, className: String(node.className || '').slice(0, 120), text: String(node.textContent || '').trim().slice(0, 80) });
      }
    }
  } catch (error) {
    pushWarning(`DOM guest-node inspection failed: ${error && error.message ? error.message : error}`);
  }

  result.timing = {
    appReady: config.readyInfo || null,
    firstPaintMs: firstPaintEntry ? round(firstPaintEntry.startTime ?? firstPaintEntry.startTime) : null,
    fcpMs: fcpEntry ? round(fcpEntry.startTime ?? fcpEntry.startTime) : null,
    navigation: navigation ? {
      startTime: round(navigation.startTime),
      redirectEnd: round(navigation.redirectEnd),
      fetchStart: round(navigation.fetchStart),
      domainLookupStart: round(navigation.domainLookupStart),
      domainLookupEnd: round(navigation.domainLookupEnd),
      connectStart: round(navigation.connectStart),
      connectEnd: round(navigation.connectEnd),
      requestStart: round(navigation.requestStart),
      responseStart: round(navigation.responseStart),
      responseEnd: round(navigation.responseEnd),
      domInteractive: round(navigation.domInteractive),
      domContentLoadedEventStart: round(navigation.domContentLoadedEventStart),
      domContentLoadedEventEnd: round(navigation.domContentLoadedEventEnd),
      domComplete: round(navigation.domComplete),
      loadEventStart: round(navigation.loadEventStart),
      loadEventEnd: round(navigation.loadEventEnd),
      transferSize: navigation.transferSize ?? null,
      encodedBodySize: navigation.encodedBodySize ?? null,
      decodedBodySize: navigation.decodedBodySize ?? null,
    } : null,
    firstRendererDrawMs: firstDrawAt == null ? null : round(firstDrawAt),
    firstRendererDrawScope: 'app-park-mode-requestAnimationFrame',
    firstRendererDrawError: firstDrawError,
    measurementWindow: {
      warmupStart: phaseStart == null ? null : round(phaseStart),
      measureStart: measureStart == null ? null : round(measureStart),
      measureEnd: measureEnd == null ? null : round(measureEnd),
      measuredWallMs: measureStart == null || measureEnd == null ? null : round(measureEnd - measureStart),
    },
    paintEntries: paints.slice(0, 40),
    longtasksDuringMeasurement: measuredLongtasks.slice(0, 80),
    pageErrors: (store.errors || []).slice(0, 80),
    resources: resources.filter((entry) => entry.name.includes('/src/') || entry.name.endsWith('index.html')).slice(0, 40),
  };

  const frameAgentsAdvanced = frames.map((f) => f.agentsAdvanced).filter((v) => typeof v === 'number');
  const minAgentsAdvanced = frameAgentsAdvanced.length ? Math.min(...frameAgentsAdvanced) : null;
  const meanAgentsAdvanced = frameAgentsAdvanced.length ? frameAgentsAdvanced.reduce((a, b) => a + b, 0) / frameAgentsAdvanced.length : null;
  const frameProcessedAgents = frames.map((f) => f.processedAgents).filter((v) => typeof v === 'number');
  const minProcessedAgents = frameProcessedAgents.length ? Math.min(...frameProcessedAgents) : null;
  const meanProcessedAgents = frameProcessedAgents.length ? frameProcessedAgents.reduce((a, b) => a + b, 0) / frameProcessedAgents.length : null;
  const frameVisibleAgents = frames.map((f) => f.visibleAgents ?? f.renderedAgents).filter((v) => typeof v === 'number');
  const minVisibleAgents = frameVisibleAgents.length ? Math.min(...frameVisibleAgents) : null;
  const meanVisibleAgents = frameVisibleAgents.length ? frameVisibleAgents.reduce((a, b) => a + b, 0) / frameVisibleAgents.length : null;
  const frameOccupiedCells = frames.map((f) => f.occupiedCells).filter((v) => typeof v === 'number');
  const minOccupiedCells = frameOccupiedCells.length ? Math.min(...frameOccupiedCells) : null;
  const meanOccupiedCells = frameOccupiedCells.length ? frameOccupiedCells.reduce((a, b) => a + b, 0) / frameOccupiedCells.length : null;
  if (config.fixture === 'wide' && (minOccupiedCells == null || minOccupiedCells <= 6)) {
    pushWarning(`wide fixture did not materially increase occupied cells (min=${minOccupiedCells}); compact baseline was 6`);
  }

  result.guest = {
    configuredGuests,
    parkGuests: benchmarkPark.guests,
    guestObjectsInParkApi: 0,
    guestRepresentation: 'park.guests scalar; no per-guest park API objects are exposed by the current contract',
    renderedGuests: renderedGuestChoice.actualRenderedGuests,
    renderedGuestsBasis: renderedGuestChoice.basis,
    renderedGuestsPath: renderedGuestChoice.chosenPath || null,
    agentsAdvanced: {
      min: minAgentsAdvanced == null ? null : round(minAgentsAdvanced),
      mean: meanAgentsAdvanced == null ? null : round(meanAgentsAdvanced),
      max: frameAgentsAdvanced.length ? round(Math.max(...frameAgentsAdvanced)) : null,
      samples: frameAgentsAdvanced.length,
      requested: configuredGuests,
      gate: minAgentsAdvanced != null ? minAgentsAdvanced >= configuredGuests : false,
    },
    processedAgents: {
      min: minProcessedAgents == null ? null : round(minProcessedAgents),
      mean: meanProcessedAgents == null ? null : round(meanProcessedAgents),
      max: frameProcessedAgents.length ? round(Math.max(...frameProcessedAgents)) : null,
      samples: frameProcessedAgents.length,
      requested: configuredGuests,
      gate: minProcessedAgents != null ? minProcessedAgents >= configuredGuests : false,
    },
    visibleAgents: {
      min: minVisibleAgents == null ? null : round(minVisibleAgents),
      mean: meanVisibleAgents == null ? null : round(meanVisibleAgents),
      max: frameVisibleAgents.length ? round(Math.max(...frameVisibleAgents)) : null,
      samples: frameVisibleAgents.length,
      requested: configuredGuests,
      gate: minVisibleAgents != null ? minVisibleAgents >= configuredGuests : false,
      source: 'renderer.renderedAgents or explicit visible field; no crowd.count fallback',
    },
    renderedAgentsPerFrame: frames.map((f) => f.renderedAgents).filter((v) => typeof v === 'number'),
    visibleAgentsPerFrame: frames.map((f) => f.visibleAgents).filter((v) => typeof v === 'number'),
    occupiedCells: {
      min: minOccupiedCells == null ? null : round(minOccupiedCells),
      mean: meanOccupiedCells == null ? null : round(meanOccupiedCells),
      max: frameOccupiedCells.length ? round(Math.max(...frameOccupiedCells)) : null,
      samples: frameOccupiedCells.length,
    },
    occupiedCellsPerFrame: frames.map((f) => f.occupiedCells).filter((v) => typeof v === 'number'),
    guestMetrics: guestMetricCandidates.slice(0, 80),
    domGuestCounts,
    domGuestSamples: domGuestSamples.slice(0, 40),
  };

  const measuredSecondsForFps = measureStart && measureEnd ? (measureEnd - measureStart) / 1000 : 0;
  const effectiveFpsValue = frames.length >= 2
    ? ((frames.length - 1) * 1000) / (frames.at(-1).t - frames[0].t)
    : null;
  const intervalGaps = frames.slice(1).map((f) => (typeof f.d === 'number' ? f.d : null)).filter((v) => v != null);
  const droppedFrameGaps = intervalGaps.filter((v) => v > 33.333).length;
  const statisticalDroppedFrames = measuredSecondsForFps > 0
    ? Math.max(0, Math.round(measuredSecondsForFps * 60) - frames.length)
    : 0;
  const intervalBins = {
    le16_7ms: intervalGaps.filter((v) => v <= 16.7).length,
    from16_7to33_3ms: intervalGaps.filter((v) => v > 16.7 && v <= 33.333).length,
    from33_3to50ms: intervalGaps.filter((v) => v > 33.333 && v <= 50).length,
    gt50ms: intervalGaps.filter((v) => v > 50).length,
  };
  const drawDistribution = distributionFor(frames, 'w');
  const frameBudgetMs = 1000 / 60;
  const minimumFps = 59.5; // Allows fractional 60 Hz scheduling and timestamp rounding.

  result.benchmark = {
    drawDriver: 'app-park-mode-requestAnimationFrame',
    measuredBy: 'production callbacks (no direct synchronous draw in measured path)',
    drawMethod,
    rendererSource,
    configuredGuests,
    crowdPositionChecksum: {
      before: crowdChecksumBefore,
      after: crowdChecksumAfter,
      changed: (crowdChecksumBefore != null && crowdChecksumAfter != null) ? crowdChecksumBefore !== crowdChecksumAfter : null,
      proof: 'all x/z or s arrays (outside per-frame collector)',
    },
    warmupMs: config.warmupMs,
    requestedMeasureMs: config.measureMs,
    frames: frames.length,
    effectiveFps: effectiveFpsValue,
    minimumFps,
    frameBudgetMs,
    drawBudgetRemainingP95Ms: drawDistribution.p95 == null ? null : frameBudgetMs - drawDistribution.p95,
    droppedFrames: droppedFrameGaps,
    statisticalDroppedFrames,
    intervalBins,
    longtaskCount: measuredLongtasks.length,
    longtasksFabricated: false,
    attendanceMode: 'synthetic-stress',
    syntheticSimultaneousBurst: true,
    normalAttendance: false,
    burstFrameCount: frames.length,
    agentsAdvancedPerFrame: statsFor(frames.map((f) => f.agentsAdvanced).filter((v) => typeof v === 'number')),
    processedAgentsPerFrame: statsFor(frames.map((f) => f.processedAgents).filter((v) => typeof v === 'number')),
    visibleAgentsPerFrame: statsFor(frames.map((f) => f.visibleAgents).filter((v) => typeof v === 'number')),
    occupiedCellsPerFrame: statsFor(frames.map((f) => f.occupiedCells).filter((v) => typeof v === 'number')),
    frameIntervalMs: distributionFor(frames.slice(1), 'd'),
    frameOccupiedCells: frames.map((f) => f.occupiedCells),
    frameIntervalDeltas: frames.map((f) => f.d),
    callbackMs: distributionFor(frames, 'c'),
    rendererDrawMs: drawDistribution,
    drawTap: {
      installed: drawTap.installed,
      calls: drawTap.calls,
      warmupCalls: drawTap.warmupCalls,
      measureCalls: drawTap.measureCalls,
      appCalls: drawTap.appCalls,
      probeCalls: drawTap.probeCalls,
      totalMs: round(drawTap.totalMs),
      measureMs: round(drawTap.measureMs),
      appMs: round(drawTap.appMs),
      probeMs: round(drawTap.probeMs),
      errors: drawTap.errors,
      maxMs: round(drawTap.maxMs),
      lastError: drawTap.lastError,
      records: drawTap.records.slice(-20),
    },
    rafTap: {
      installed: rafTap.installed,
      callbacks: rafTap.callbacks,
      warmupCallbacks: rafTap.warmupCallbacks,
      measureCallbacks: rafTap.measureCallbacks,
      appCallbacks: rafTap.appCallbacks,
      totalMs: round(rafTap.totalMs),
      measureMs: round(rafTap.measureMs),
      appMs: round(rafTap.appMs),
      errors: rafTap.errors,
      maxMs: round(rafTap.maxMs),
    },
    visibility: {
      visibilityState: document.visibilityState,
      hasFocus: document.hasFocus(),
      hidden: document.hidden,
      prerendering: document.prerendering ?? null,
      headlessLikely: /HeadlessChrome/.test(navigator.userAgent || ''),
    },
    heap: (() => {
      const memory = performance.memory;
      if (!memory) return null;
      return {
        usedJSHeapSize: memory.usedJSHeapSize ?? null,
        totalJSHeapSize: memory.totalJSHeapSize ?? null,
        jsHeapSizeLimit: memory.jsHeapSizeLimit ?? null,
      };
    })(),
    frameSamples: frames.slice(0, 10).concat(frames.slice(-10)),
  };

  const measuredFrames = frames.length;
  const measuredSeconds = measureStart && measureEnd ? (measureEnd - measureStart) / 1000 : 0;
  if (measuredFrames < Math.max(30, measuredSeconds * 20)) {
    pushWarning(`only ${measuredFrames} RAF frames were measured in ${round(measuredSeconds)}s; the tab may be throttled or hidden.`);
  }
  if (result.benchmark.visibility.visibilityState !== 'visible') {
    pushWarning(`document.visibilityState is ${result.benchmark.visibility.visibilityState}, not visible.`);
  }
  if (drawTap.errors > 0) {
    pushWarning(`renderer.${drawMethod} threw ${drawTap.errors} time(s); see drawTap.lastError.`);
  }
  if (rafTap.appCallbacks === 0) {
    pushError('no real production requestAnimationFrame callbacks were observed during measurement; the app Park-mode RAF did not run.');
  }
  if (frameAgentsAdvanced.length === 0 || frameAgentsAdvanced.every((v) => v == null)) {
    pushError('production renderer did not expose an agentsAdvanced count; unavailable count fails the gate.');
  }
  if (minAgentsAdvanced != null && minAgentsAdvanced < configuredGuests) {
    pushError(`fewer than requested advanced agents per frame at steady state: min=${minAgentsAdvanced} < ${configuredGuests}.`);
  }
  if (frameProcessedAgents.length === 0 || frameProcessedAgents.every((v) => v == null)) {
    pushError('production renderer did not expose a processedAgents count; unavailable count fails the gate.');
  }
  if (minProcessedAgents != null && minProcessedAgents < configuredGuests) {
    pushError(`fewer than requested processed agents per frame at steady state: min=${minProcessedAgents} < ${configuredGuests}.`);
  }
  if (frameVisibleAgents.length === 0 || frameVisibleAgents.every((v) => v == null)) {
    pushError('production renderer did not expose a visible/on-screen agent count; unavailable count fails the gate.');
  }
  if (minVisibleAgents != null && minVisibleAgents < configuredGuests) {
    pushError(`fewer than requested visible/on-screen agents per frame at steady state: min=${minVisibleAgents} < ${configuredGuests}.`);
  }
  if (frameOccupiedCells.length === 0 || frameOccupiedCells.every((v) => v == null)) {
    pushError('production renderer did not expose an occupiedCells count; unavailable count fails the gate.');
  }
  // Count mismatches across recorded frames fail.
  const mismatchedFrames = frames.filter((f) => (
    f.agentsAdvanced !== configuredGuests ||
    f.processedAgents !== configuredGuests ||
    f.visibleAgents !== configuredGuests ||
    !Number.isFinite(f.occupiedCells) || f.occupiedCells < 1
  ));
  if (mismatchedFrames.length > 0) {
    pushError(`${mismatchedFrames.length} recorded frame(s) had agent count mismatches against ${configuredGuests}.`);
  }
  if (!result.benchmark.crowdPositionChecksum.changed) {
    pushError('crowd positions were unavailable or did not change across the measurement window.');
  }
  if (!Number.isFinite(effectiveFpsValue) || effectiveFpsValue < minimumFps) {
    pushError(`effective FPS ${effectiveFpsValue} was below the ${minimumFps} frame/s gate.`);
  }
  if (!Number.isFinite(drawDistribution.p95) || drawDistribution.p95 >= frameBudgetMs) {
    pushError(`renderer draw p95 ${drawDistribution.p95} ms exceeded the 60 FPS draw budget.`);
  }
  if (measuredLongtasks.length > 0) {
    pushError(`${measuredLongtasks.length} long task(s) during the measurement window.`);
  }
  if (result.guest.renderedGuests == null) {
    pushWarning('renderer does not expose an actual rendered-guest count; configuredGuests is not proof that all 5000 guests are drawn.');
  }
  if (measuredFrames === 0) {
    pushError('no RAF frames were measured; the renderer did not run during the measurement window.');
  }

  result.ok = result.errors.length === 0 && measuredFrames > 0;
  return result;
}

function cdpSummary(result) {
  const lines = [];
  const ms = (value) => (typeof value === 'number' && Number.isFinite(value)
    ? `${value >= 10 ? Math.round(value) : value.toFixed(1)}ms`
    : 'n/a');
  const num = (value) => (typeof value === 'number' && Number.isFinite(value) ? String(value) : 'n/a');
  lines.push(`target=${result.target?.url || 'unknown'}`);
  lines.push(`viewport=${result.config?.viewport ? `${result.config.viewport.width}x${result.config.viewport.height}` : 'unknown'}`);
  lines.push(`chrome=${result.environment?.chrome || 'unknown'} ${result.environment?.chromeVersion || ''}`);
  lines.push(`browser=${result.app?.device?.userAgent || 'unknown'}`);
  lines.push(`fcp=${ms(result.timing?.fcpMs)} appReady=${ms(result.timing?.appReady?.readyAt)} firstDraw=${ms(result.timing?.firstRendererDrawMs)}`);
  const bench = result.benchmark || {};
  lines.push(`frames=${num(bench.frames)} effectiveFps=${num(bench.effectiveFps)} drawP50=${ms(bench.rendererDrawMs?.p50)} drawP95=${ms(bench.rendererDrawMs?.p95)} drawP99=${ms(bench.rendererDrawMs?.p99)}`);
  lines.push(`guests configured=${num(result.guest?.configuredGuests)} park=${num(result.guest?.parkGuests)} rendered=${result.guest?.renderedGuests ?? 'unexposed'} (${result.guest?.renderedGuestsBasis || 'n/a'})`);
  if (result.warnings?.length) lines.push(`warnings=${result.warnings.length}`);
  if (result.errors?.length) lines.push(`errors=${result.errors.length}`);
  return lines.join('\n');
}

function hashFile(filePath) {
  const bytes = fs.readFileSync(filePath);
  return { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
}

function runtimeProvenance(root) {
  const served = describeServedRoot(root);
  return {
    ...served,
    prefix: served.kind === 'release' ? `${RUNTIME_DIR}/${served.digest}/` : '',
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    usage();
    return;
  }

  const viewport = parseViewport(opts.viewport);
  if (opts.fixture !== 'compact' && opts.fixture !== 'wide') throw new Error(`--fixture must be compact or wide, got "${opts.fixture}"`);
  if (!Number.isInteger(opts.guests) || opts.guests <= 0) throw new Error('--guests must be a positive integer');
  if (!Number.isFinite(opts.warmupMs) || opts.warmupMs < 0) throw new Error('--warmup must be >= 0 ms');
  if (!Number.isFinite(opts.measureMs) || opts.measureMs < 10000) throw new Error('--duration must be >= 10000 ms');
  if (!Number.isFinite(opts.readyTimeoutMs) || opts.readyTimeoutMs <= 0) throw new Error('--ready-timeout must be > 0');
  if (opts.port != null && (!Number.isInteger(opts.port) || opts.port < 1 || opts.port > 65535)) {
    throw new Error('--port must be an integer between 1 and 65535');
  }

  const profile = path.resolve(opts.profile);
  const profileNight = path.resolve(NIGHT);
  if (profile !== profileNight && !profile.startsWith(profileNight + path.sep)) {
    throw new Error(`Chrome profile must be under ${NIGHT}: ${profile}`);
  }
  const outPath = path.resolve(opts.out);
  fs.mkdirSync(path.dirname(profile), { recursive: true });
  fs.mkdirSync(path.dirname(outPath), { recursive: true });

  let staticServer = null;
  let targetUrl = opts.url;
  let servedRoot = null;
  let servedProvenance = null;
  if (!targetUrl) {
    servedRoot = path.resolve(opts.root || ROOT);
    servedProvenance = runtimeProvenance(servedRoot);
    staticServer = await createStaticServer(servedRoot, opts.port);
    targetUrl = staticServer.url;
    log('serving', servedRoot, 'at', targetUrl);
  }
  const targetProtocol = new URL(targetUrl).protocol;
  if (targetProtocol !== 'http:' && targetProtocol !== 'https:') {
    throw new Error(`--url must be http(s), got ${targetUrl}`);
  }
  if (!(await waitForHttp(targetUrl, 10000))) {
    throw new Error(`target is not reachable: ${targetUrl}`);
  }

  const debugPort = await getFreePort();
  const chromePath = findChrome(opts.chrome);
  fs.mkdirSync(profile, { recursive: true });
  log('launching chrome', chromePath, 'profile', profile, 'debug port', debugPort);
  const chrome = spawn(chromePath, [
    `--remote-debugging-port=${debugPort}`,
    `--remote-debugging-address=127.0.0.1`,
    `--user-data-dir=${profile}`,
    '--headless=new',
    `--window-size=${viewport.width},${viewport.height}`,
    '--force-device-scale-factor=1',
    '--hide-scrollbars',
    '--mute-audio',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-default-apps',
    '--disable-sync',
    '--disable-translate',
    '--metrics-recording-only',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
  ], { stdio: 'ignore' });

  const cleanupLaunched = () => {
    try { chrome.kill('SIGTERM'); } catch {}
    if (staticServer) {
      try { staticServer.server.close(); } catch {}
    }
  };

  let wsUrl = null;
  let ws = null;
  try {
    const chromeDeadline = Date.now() + 20000;
    while (Date.now() < chromeDeadline && !wsUrl) {
      if (chrome.exitCode != null) throw new Error(`Chrome exited early with code ${chrome.exitCode}`);
      try {
        const response = await httpGet(`http://127.0.0.1:${debugPort}/json/version`, 1500);
        wsUrl = JSON.parse(response.body).webSocketDebuggerUrl || null;
      } catch {}
      if (!wsUrl) await sleep(250);
    }
    if (!wsUrl) throw new Error('Chrome DevTools endpoint did not become available');

    ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = reject;
    });
  } catch (error) {
    cleanupLaunched();
    throw error;
  }

  let msgId = 1;
  const pending = new Map();
  const pageErrors = [];
  let sessionId = null;
  ws.onmessage = (event) => {
    let message;
    try { message = JSON.parse(event.data); } catch { return; }
    if (message.id && pending.has(message.id)) {
      const entry = pending.get(message.id);
      pending.delete(message.id);
      clearTimeout(entry.timer);
      if (message.error) entry.reject(new Error(message.error.message || JSON.stringify(message.error)));
      else entry.resolve(message.result || {});
    }
    if (sessionId && message.sessionId === sessionId) {
      if (message.method === 'Runtime.exceptionThrown') {
        pageErrors.push(message.params?.exceptionDetails?.exception?.description || message.params?.exceptionDetails?.text || 'exception');
      } else if (message.method === 'Runtime.consoleAPICalled' && message.params?.type === 'error') {
        pageErrors.push((message.params.args || []).map((arg) => arg.value ?? arg.description ?? '').join(' '));
      } else if (message.method === 'Log.entryAdded' && message.params?.entry?.level === 'error') {
        pageErrors.push(message.params.entry.text || 'console error');
      }
    }
  };

  function send(method, params = {}, session = null, timeoutMs = opts.cdpTimeoutMs) {
    return new Promise((resolve, reject) => {
      const id = msgId++;
      const payload = { id, method, params };
      if (session) payload.sessionId = session;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP timeout after ${timeoutMs}ms: ${method}`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify(payload));
    });
  }

  const evaluate = async (expression, timeoutMs = opts.cdpTimeoutMs) => {
    const response = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    }, sessionId, timeoutMs);
    if (response.exceptionDetails) {
      const detail = response.exceptionDetails.exception?.description || response.exceptionDetails.text || 'evaluation failed';
      throw new Error(detail);
    }
    return response.result?.value;
  };

  const callFunction = async (functionSource, args = [], timeoutMs = opts.cdpTimeoutMs) => {
    const serializedArgs = args.map((value) => JSON.stringify(value)).join(',');
    return evaluate(`(${functionSource})(${serializedArgs})`, timeoutMs);
  };

  let browserVersion = null;
  try {
    const versionInfo = await send('Browser.getVersion');
    browserVersion = versionInfo?.product || versionInfo?.Browser || null;
  } catch {}

  const report = {
    generatedAt: new Date().toISOString(),
    target: { url: targetUrl, origin: new URL(targetUrl).origin },
    config: {
      viewport,
      guests: opts.guests,
      warmupMs: opts.warmupMs,
      measureMs: opts.measureMs,
      readyTimeoutMs: opts.readyTimeoutMs,
      profile,
      staticRoot: servedRoot,
    },
    provenance: {
      gitSha: spawnSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).stdout?.trim() || null,
      script: hashFile(fileURLToPath(import.meta.url)),
      servedFiles: servedProvenance?.files ?? null,
      servedRuntime: servedProvenance
        ? { kind: servedProvenance.kind, digest: servedProvenance.digest, prefix: servedProvenance.prefix }
        : null,
      checkedAfterRun: false,
    },
    environment: {
      chrome: chromePath,
      chromeVersion: browserVersion,
      node: process.version,
      platform: process.platform,
      arch: process.arch,
    },
    timing: {},
    app: {},
    guest: {},
    benchmark: {},
    warnings: [],
    errors: [],
    pageErrors,
    ok: false,
  };

  try {
    const target = await send('Target.createTarget', { url: 'about:blank' });
    const attached = await send('Target.attachToTarget', { targetId: target.targetId, flatten: true });
    sessionId = attached.sessionId;
    await send('Page.enable', {}, sessionId);
    await send('Runtime.enable', {}, sessionId);
    await send('Log.enable', {}, sessionId);
    try { await send('Performance.enable', {}, sessionId); } catch {}
    await send('Page.addScriptToEvaluateOnNewDocument', { source: INIT_SCRIPT }, sessionId);
    await send('Emulation.setDeviceMetricsOverride', {
      width: viewport.width,
      height: viewport.height,
      deviceScaleFactor: 1,
      mobile: viewport.width < 600,
      screenWidth: viewport.width,
      screenHeight: viewport.height,
    }, sessionId);
    try { await send('Emulation.setFocusEmulationEnabled', { enabled: true }, sessionId); } catch {}

    const navigationStarted = Date.now();
    await send('Page.navigate', { url: targetUrl }, sessionId);
    report.timing.navigateWallMs = Date.now() - navigationStarted;

    const readyInfo = await callFunction(pageReadyProbe.toString(), [opts.readyTimeoutMs], opts.readyTimeoutMs + 10000);
    report.timing.appReady = {
      ...readyInfo,
      wallMsSinceNavigateCall: Date.now() - navigationStarted,
    };
    try { await send('Page.bringToFront', {}, sessionId); } catch {}
    await sleep(100);

    const runId = `gb-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const pageConfig = {
      runId,
      guests: opts.guests,
      fixture: opts.fixture,
      warmupMs: opts.warmupMs,
      measureMs: opts.measureMs,
      readyInfo,
      viewport,
      targetUrl,
      runtimePrefix: servedProvenance?.prefix ?? '',
    };
    const pageResult = await callFunction(pageBenchmark.toString(), [pageConfig], opts.cdpTimeoutMs);
    const timingProbe = await callFunction(pageTimingProbe.toString(), [], 10000).catch(() => null);
    report.app = pageResult.app || {};
    report.guest = pageResult.guest || {};
    report.benchmark = pageResult.benchmark || {};
    report.timing.fcpMs = pageResult.timing?.fcpMs ?? timingProbe?.fcpMs ?? null;
    report.timing.firstPaintMs = pageResult.timing?.firstPaintMs ?? timingProbe?.firstPaintMs ?? null;
    report.timing.firstRendererDrawMs = pageResult.timing?.firstRendererDrawMs ?? null;
    report.timing.firstRendererDrawScope = pageResult.timing?.firstRendererDrawScope || 'benchmark-requestAnimationFrame';
    report.timing.navigation = pageResult.timing?.navigation || timingProbe?.navigation || null;
    report.timing.measurementWindow = pageResult.timing?.measurementWindow || null;
    report.timing.longtasksDuringMeasurement = pageResult.timing?.longtasksDuringMeasurement || [];
    report.timing.longtasks = timingProbe?.longtasks || [];
    report.timing.paintEntries = timingProbe?.paintEntries || pageResult.timing?.paintEntries || [];
    report.timing.resources = pageResult.timing?.resources || timingProbe?.resources || [];
    report.timing.pageVisibility = timingProbe ? {
      visibilityState: timingProbe.visibilityState ?? null,
      hasFocus: timingProbe.hasFocus ?? null,
    } : null;
    report.pageErrors = Array.from(new Set([
      ...(pageErrors || []),
      ...(pageResult.timing?.pageErrors || []),
      ...(timingProbe?.pageErrors || []),
    ])).slice(0, 120);
    report.limitations = [
      'Headless Chrome requestAnimationFrame is capped near 60 fps; effectiveFps cannot exceed the browser frame cap.',
      'Gate requires the candidate Park-mode RAF to run (visibilityState visible, not prefers-reduced-motion); hidden or throttled tabs fail the frame-count check.',
      'Advanced, processed and visible counts come from the production renderer. Visible visitors contribute to density cells.',
      'The fixture injects simultaneous visitors on a synthetic connected layout. It does not measure naturally generated daily attendance.',
      'No direct synchronous renderer.draw call is made in the measured path; all draws are production callbacks.',
    ];
    report.warnings = pageResult.warnings || [];
    report.errors = pageResult.errors || [];
    if (report.pageErrors.length > 0) {
      report.errors.push(`${report.pageErrors.length} browser error(s) recorded during the run.`);
    }
    if (servedRoot) {
      report.provenance.checkedAfterRun = JSON.stringify(servedProvenance.files) === JSON.stringify(runtimeProvenance(servedRoot).files);
      if (!report.provenance.checkedAfterRun) report.errors.push('Served runtime files changed during measurement.');
    }
    report.ok = Boolean(pageResult.ok) && report.errors.length === 0;
  } catch (error) {
    report.errors.push(error && error.stack ? error.stack : String(error));
    report.ok = false;
  } finally {
    try { ws?.close(); } catch {}
    cleanupLaunched();
  }

  const baselinePath = path.join(BENCH_DIR, 'baseline.json');
  let baseline = null;
  try {
    if (fs.existsSync(baselinePath)) baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
  } catch {}
  if (baseline) {
    report.comparison = {
      baselinePath,
      baselineGeneratedAt: baseline.generatedAt || null,
      baselineEffectiveFps: baseline.benchmark?.effectiveFps ?? null,
      currentEffectiveFps: report.benchmark?.effectiveFps ?? null,
      deltaEffectiveFps: (typeof report.benchmark?.effectiveFps === 'number' && typeof baseline.benchmark?.effectiveFps === 'number')
        ? report.benchmark.effectiveFps - baseline.benchmark.effectiveFps : null,
      baselineMinAgentsAdvanced: baseline.guest?.agentsAdvanced?.min ?? null,
      currentMinAgentsAdvanced: report.guest?.agentsAdvanced?.min ?? null,
      baselineOk: baseline.ok ?? null,
      currentOk: report.ok,
    };
  } else {
    report.comparison = { baselinePath, status: 'no baseline present; current run will become baseline if successful' };
  }

  fs.writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`);
  log(cdpSummary(report));
  if (report.comparison?.deltaEffectiveFps != null) {
    log('baseline fps delta:', report.comparison.deltaEffectiveFps);
  }
  log('report', outPath);

  if (report.ok && !fs.existsSync(baselinePath)) {
    try { fs.writeFileSync(baselinePath, `${JSON.stringify(report, null, 2)}\n`); log('baseline written', baselinePath); } catch {}
  }

  if (!report.ok) {
    fail('benchmark did not complete cleanly');
    process.exitCode = 1;
  }
}

main().catch((error) => {
  fail(error && error.stack ? error.stack : String(error));
  process.exitCode = 1;
});
