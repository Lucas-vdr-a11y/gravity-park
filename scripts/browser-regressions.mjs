#!/usr/bin/env node
/**
 * Browser behavior regressions for Gravity Park.
 *
 * Owns: scripts/browser-regressions.mjs only.
 * Drives the real UI through CDP Input events (trusted clicks/keys/mouse)
 * against the local dev server. window.__gravityPark is read for assertions
 * only; every state change goes through buttons, timeline controls, canvas
 * keys, or navigation. Screenshots land in ignored .night/.
 *
 * Checks:
 * - boot of the full 11-piece catalogue (9 core pieces + left/right turns) + desktop/mobile horizontal overflow
 * - explicit left/right turns replace the starter curves at equal cost, still test-ride, and survive share/reload
 * - closed route rejects appends; timeline remove reopens it
 * - paid append -> undo -> redo cash accounting (nonzero deltas)
 * - test ride summary metrics; park open + next-day guests/revenue/wear/costs
 * - reload preserves open park; edits invalidate stale test/open state
 * - part replace via timeline selection; retest after edits
 * - share link = preview only (no save overwrite); explicit edit applies
 * - facility placement via real keyboard (focus + Enter) at a real coordinate
 * - keyboard-only placement: Path via Enter, canvas auto-focus, arrow-key tile
 *   cursor with coordinate/occupied feedback, Enter places a connected free
 *   tile for 10 €, Esc cancels, Tab+Enter places nothing, autosave persists
 * - mobile viewport: facility tap + canvas tap still places a facility
 * - no page console/runtime errors
 *
 * Modes:
 * - default: one Chrome session; the ordered groups run back-to-back.
 * - --groups: the same ordered groups, each in a fresh Chrome profile and
 *   session. A group that throws (for example a CDP timeout) is receipted as
 *   incomplete, the run continues, and the exit status stays non-zero.
 * - --group <name>: one group only (implies --groups).
 * - --url <url>: the app under test. A non-loopback URL is probed as given
 *   (full path, HTTPS included) and is never replaced by a local dev server.
 * - --reference-pack: the ten reference captures, unchanged.
 * - --static-dir <dir>: serve a built dist instead of starting the dev server.
 * - --expected-runtime-digest <16 lower hex>: grouped runs only. A complete
 *   group whose observed same-origin CSS/JS runtime graph is different, missing,
 *   or mixed cannot report green under this expectation.
 *
 * Aggregate receipt (one command):
 *   node scripts/browser-regressions.mjs --groups --static-dir dist
 * GROUPS_JSON= in stdout carries per-group status/counts, per-group runtime
 * observation, and top-level observed digest consensus; RESULTS_JSON= carries
 * the individual checks.
 *
 * Exit code is non-zero when any check fails, when any grouped run is
 * incomplete, or when a grouped run records a duplicate check.
 */

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { REQUIRED_RUNTIME_FILES as RUNTIME_FILES } from './runtime-files.mjs';
import { describeServedRoot, inspectRelease, packPagesRelease, verifyRuntimeGraph } from './release-runtime.mjs';

const ROOT = process.cwd();
const SHOTS = path.join(ROOT, '.night');
const args = process.argv.slice(2);

function argValue(name) {
  const i = args.indexOf(name);
  if (i >= 0 && args[i + 1] && !args[i + 1].startsWith('--')) return args[i + 1];
  const pref = `${name}=`;
  const hit = args.find((a) => a.startsWith(pref));
  return hit ? hit.slice(pref.length) : null;
}
const hasFlag = (name) => args.includes(name);

const REFERENCE_PACK = hasFlag('--reference-pack');
const RELEASE_CACHE = hasFlag('--release-cache');
const RELEASE_CACHE_KEEP = hasFlag('--release-cache-keep');
const PROFILE = path.join(ROOT, '.night', RELEASE_CACHE ? 'chrome-profile-release-cache' : 'chrome-profile-regressions');
const REFERENCE_OUT = path.resolve(ROOT, argValue('--reference-out') || '.night/reference-pack');
const CANDIDATE_OUT = argValue('--candidate-out') ? path.resolve(ROOT, argValue('--candidate-out')) : null;
const STATIC_DIR = argValue('--static-dir') ? path.resolve(ROOT, argValue('--static-dir')) : null;
const STATIC_PORT = Number(argValue('--port') || 0) || 0;
const GROUP_FILTER = argValue('--group');
const GROUPED = hasFlag('--groups') || GROUP_FILTER !== null;
const EXPECTED_RUNTIME_DIGEST = argValue('--expected-runtime-digest');

let urlArg = (() => {
  const i = args.indexOf('--url');
  if (i >= 0 && args[i + 1] && !args[i + 1].startsWith('--')) return args[i + 1];
  const u = args.find((a) => a.startsWith('http'));
  return u || process.env.BROWSER_CHECK_URL || process.env.URL || 'http://127.0.0.1:5174';
})();

function log(...m) { console.log('[browser-regressions]', ...m); }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function findChrome() {
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    'google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser',
  ];
  for (const c of candidates) {
    if (c.includes('/')) { if (fs.existsSync(c)) return c; }
    else {
      const r = spawnSync('which', [c], { encoding: 'utf8' });
      if (r.status === 0) return r.stdout.trim();
    }
  }
  throw new Error('Chrome not found');
}

function httpGet(url, timeoutMs = 0) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const transport = target.protocol === 'https:' ? https : target.protocol === 'http:' ? http : null;
    if (!transport) {
      reject(new Error(`unsupported URL protocol for ${url}: ${target.protocol}`));
      return;
    }
    const options = timeoutMs > 0 ? { signal: AbortSignal.timeout(timeoutMs) } : {};
    transport.get(target, options, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
      res.on('error', reject);
    }).on('error', reject);
  });
}

async function waitForServer(url, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      // Probe the full application URL (path and query included) over the
      // transport its scheme names, with each attempt bounded by the budget.
      const r = await httpGet(url, Math.max(1, deadline - Date.now()));
      if (r.status >= 200 && r.status < 400) return true;
    } catch {}
    if (Date.now() >= deadline) break;
    await sleep(400);
  }
  return false;
}

function isLoopbackUrl(url) {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return host === 'localhost' || host.endsWith('.localhost') || host === '::1' ||
    host === '0.0.0.0' || (net.isIPv4(host) && host.startsWith('127.'));
}

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
    s.on('error', reject);
  });
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8', '.map': 'application/json; charset=utf-8',
};

function createStaticServer(rootDir, preferredPort = 0, cacheControl = () => 'no-store', overrides = {}) {
  const rootRef = typeof rootDir === 'function' ? rootDir : () => rootDir;
  const initialRoot = path.resolve(rootRef());
  if (!fs.existsSync(initialRoot) || !fs.statSync(initialRoot).isDirectory()) {
    throw new Error(`static root does not exist or is not a directory: ${initialRoot}`);
  }
  const server = http.createServer((req, res) => {
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8' }); res.end('method not allowed'); return;
      }
      const root = path.resolve(rootRef());
      const requestUrl = new URL(req.url || '/', 'http://127.0.0.1');
      let pathname;
      try { pathname = decodeURIComponent(requestUrl.pathname); } catch { pathname = requestUrl.pathname; }
      const override = overrides[pathname];
      if (override) {
        const body = Buffer.isBuffer(override.body) ? override.body : Buffer.from(String(override.body));
        res.writeHead(200, {
          'content-type': override.contentType || 'text/html; charset=utf-8',
          'content-length': body.length,
          'cache-control': cacheControl(pathname),
        });
        if (req.method === 'HEAD') res.end(); else res.end(body);
        return;
      }
      let filePath = path.resolve(root, `.${pathname}`);
      if (filePath !== root && !filePath.startsWith(root + path.sep)) {
        res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' }); res.end('forbidden'); return;
      }
      let stat = null;
      try { stat = fs.statSync(filePath); } catch {}
      if (stat?.isDirectory()) {
        filePath = path.join(filePath, 'index.html');
        try { stat = fs.statSync(filePath); } catch { stat = null; }
      }
      if (!stat?.isFile()) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); res.end('not found'); return;
      }
      const body = fs.readFileSync(filePath);
      res.writeHead(200, { 'content-type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream', 'content-length': body.length, 'cache-control': cacheControl(pathname) });
      if (req.method === 'HEAD') res.end(); else res.end(body);
    } catch (err) {
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' }); res.end(String(err?.message || err));
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(preferredPort, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, port, url: `http://127.0.0.1:${port}` });
    });
  });
}

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

function inspectServedRelease() {
  if (!STATIC_DIR) {
    return {
      ok: false, digest: null, indexSha256: null, activeFiles: [], retainedDigests: [], totalBytes: 0,
      errors: ['--static-dir is required (serve the built dist)'],
    };
  }
  return inspectRelease({ distRoot: STATIC_DIR, sourceRoot: ROOT });
}

function writeManifestAtomic(manifestPath, manifest) {
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  const tmp = `${manifestPath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(manifest, null, 2) + '\n');
  fs.renameSync(tmp, manifestPath);
}

function parseRgb(str) {
  const m = String(str).match(/rgba?\(([^)]+)\)/);
  if (!m) return null;
  const parts = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
  if (parts.length < 3 || parts.slice(0, 3).some((n) => !Number.isFinite(n))) return null;
  return { r: parts[0], g: parts[1], b: parts[2], a: parts.length >= 4 && Number.isFinite(parts[3]) ? parts[3] : 1 };
}
function srgbToLin(c) { const v = c / 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
function luminance(rgb) { return 0.2126 * srgbToLin(rgb.r) + 0.7152 * srgbToLin(rgb.g) + 0.0722 * srgbToLin(rgb.b); }
function contrastRatio(fg, bg) {
  const L1 = luminance(fg);
  const L2 = luminance(bg);
  const lighter = Math.max(L1, L2);
  const darker = Math.min(L1, L2);
  return (lighter + 0.05) / (darker + 0.05);
}
function parseGradientStops(bgImage) {
  const colors = [];
  const re = /rgba?\([^)]+\)/g;
  let m;
  while ((m = re.exec(String(bgImage)))) {
    const c = parseRgb(m[0]);
    if (c) colors.push(c);
  }
  return colors;
}
function minContrast(textStr, bgImage, bgColor) {
  const fg = parseRgb(textStr);
  const stops = parseGradientStops(bgImage);
  const colors = stops.length ? stops : (parseRgb(bgColor) ? [parseRgb(bgColor)] : []);
  if (!fg || !colors.length) return { min: null, max: null, fg, colors, ratios: [] };
  const ratios = colors.map((c) => contrastRatio(fg, c));
  return { min: Math.min(...ratios), max: Math.max(...ratios), fg, colors, ratios };
}
function fmtRatio(r) { return r && r.min != null ? r.min.toFixed(2) : 'unreadable'; }

const results = [];
function record(name, expected, actual, ok, detail = '') {
  results.push({ name, expected, actual, ok, detail });
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}`);
  console.log(`  expected: ${expected}`);
  console.log(`  actual:   ${actual}`);
  if (detail) console.log(`  detail:   ${detail}`);
}

async function main() {
  if ([REFERENCE_PACK, RELEASE_CACHE, GROUPED].filter(Boolean).length > 1) {
    throw new Error('Choose one of --reference-pack, --release-cache, or grouped browser checks');
  }
  if (EXPECTED_RUNTIME_DIGEST !== null || hasFlag('--expected-runtime-digest')) {
    if (!/^[0-9a-f]{16}$/.test(EXPECTED_RUNTIME_DIGEST ?? '')) {
      throw new Error('--expected-runtime-digest requires a 16-character lowercase hex digest');
    }
    if (!GROUPED) throw new Error('--expected-runtime-digest requires --groups or --group <name>');
  }
  const groupedRuntime = GROUPED && STATIC_DIR
    ? inspectRelease({ distRoot: STATIC_DIR, allowLegacy: true })
    : null;
  // The release-cache check needs an isolated, initially cold profile so the
  // A warm-up proof is real; it is never cleared between A and B.
  if (RELEASE_CACHE) fs.rmSync(PROFILE, { recursive: true, force: true });
  fs.mkdirSync(PROFILE, { recursive: true });
  fs.mkdirSync(SHOTS, { recursive: true });

  let staticServer = null;
  let devProc = null;
  if (REFERENCE_PACK) {
    // Fail early before any desktop work if the served dist is missing/stale.
    // Also pre-write a red pending manifest so an old green manifest cannot survive.
    const outDir = REFERENCE_OUT;
    const manifestPath = path.join(outDir, 'manifest.json');
    const release = inspectServedRelease();
    const servedDist = {
      dir: STATIC_DIR,
      digest: release.digest,
      indexSha256: release.indexSha256,
      files: release.activeFiles,
      retainedDigests: release.retainedDigests,
      totalBytes: release.totalBytes,
      errors: release.errors,
    };
    const sourceRuntime = describeServedRoot(ROOT);
    const distMatchesSource = release.ok;
    const pending = {
      schema: 1,
      kind: 'gravity-park-reference-pack',
      status: 'pending',
      ok: false,
      createdAt: new Date().toISOString(),
      finishedAt: null,
      url: urlArg,
      staticDir: STATIC_DIR ? path.relative(ROOT, STATIC_DIR) || '.' : null,
      staticDirAbs: STATIC_DIR || null,
      servedDist,
      sourceRuntime,
      distMatchesSource,
      git: (() => {
        const g = { sha: null, dirty: null, dirtyCount: null, porcelainSample: [] };
        try {
          const rev = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' });
          if (rev.status === 0) g.sha = rev.stdout.trim();
          const st = spawnSync('git', ['status', '--porcelain'], { cwd: ROOT, encoding: 'utf8' });
          if (st.status === 0) {
            const lines = st.stdout.split('\n').map((line) => line.replace(/\n$/, '')).filter(Boolean);
            g.dirty = lines.length > 0; g.dirtyCount = lines.length; g.porcelainSample = lines.slice(0, 20);
          }
        } catch {}
        return g;
      })(),
      notes: [
        'Static reference frames captured from the actual built dist via trusted CDP input events.',
        'Not a capture of the live animation; runtime is animated (Canvas 2D ride + chart cursor).',
        'Synthetic local saves/storage reset between cases.',
      ],
      limits: ['Static screenshots only; they do not prove animation smoothness or audio.'],
      cases: [],
      errors: [],
    };
    writeManifestAtomic(manifestPath, pending);
    if (!STATIC_DIR) {
      pending.status = 'failed';
      pending.finishedAt = new Date().toISOString();
      pending.errors.push({ message: '--static-dir is required in --reference-pack mode (serve the built dist to capture; do not rely on a dev server or implicit URL)' });
      writeManifestAtomic(manifestPath, pending);
      console.error(`[browser-regressions] ${pending.errors[0].message}`);
      process.exit(1);
    }
    if (!distMatchesSource) {
      pending.status = 'failed';
      pending.finishedAt = new Date().toISOString();
      pending.errors.push({ message: `served dist does not match current source/runtime (served digest=${servedDist.digest} source kind=${sourceRuntime.kind} source digest=${sourceRuntime.digest}; ${release.errors.join('; ')})` });
      writeManifestAtomic(manifestPath, pending);
      console.error(`[browser-regressions] ${pending.errors[0].message}`);
      process.exit(1);
    }
  }

  if (STATIC_DIR) {
    const served = await createStaticServer(STATIC_DIR, STATIC_PORT);
    staticServer = served.server;
    urlArg = `${served.url}/`;
    log('serving static dir', STATIC_DIR, 'at', urlArg);
  } else if (!RELEASE_CACHE) {
    const loopback = isLoopbackUrl(urlArg);
    const probeMs = loopback ? 2000 : 5000;
    if (!(await waitForServer(urlArg, probeMs))) {
      if (!loopback) {
        console.error(`[browser-regressions] target not reachable at ${urlArg}; not starting a local dev server for a non-loopback URL`);
        process.exit(1);
      }
      log('starting dev server on', new URL(urlArg).port || '5173');
      const port = new URL(urlArg).port || '5173';
      devProc = spawn('npm', ['run', 'dev', '--', '--port', String(port)], { cwd: ROOT, stdio: 'ignore', detached: false });
      if (!(await waitForServer(urlArg, 30000))) {
        console.error('[browser-regressions] dev server not reachable at ' + urlArg);
        if (devProc) devProc.kill();
        process.exit(1);
      }
    }
  }

  // ---- Chrome session lifecycle ----
  // One session is one Chrome process with its own profile and CDP socket.
  // Normal mode keeps a single session for the whole suite; grouped mode opens
  // a fresh session per group so a stuck CDP command cannot take down the run.
  let chromeProc = null;
  let ws = null;
  let pending = new Map();
  let msgId = 1;
  let sessionId = null;
  const pageErrors = [];

  function send(method, params = {}, session = null) {
    return new Promise((resolve, reject) => {
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        reject(new Error(`CDP socket is not open: ${method}`));
        return;
      }
      const id = msgId++;
      const payload = { id, method, params };
      if (session) payload.sessionId = session;
      const timeout = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP command timed out: ${method}`));
      }, 15000);
      pending.set(id, { resolve, reject, timeout });
      ws.send(JSON.stringify(payload));
    });
  }

  async function openBrowserSession(profileDir, label = 'browser') {
    fs.mkdirSync(profileDir, { recursive: true });
    const port = await getFreePort();
    const chrome = findChrome();
    log(`chrome (${label})`, chrome, 'debug port', port, 'profile', path.relative(ROOT, profileDir));
    const proc = spawn(chrome, [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profileDir}`,
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
    ], { stdio: 'ignore' });
    chromeProc = proc;
    proc.once('exit', (code, signal) => {
      // During a normal close chromeProc is already null; anything else is a
      // real browser exit and explains a following CDP connection error.
      if (chromeProc === proc) log(`chrome (${label}) exited unexpectedly`, { code, signal });
    });

    let wsUrl = null;
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline && !wsUrl) {
      if (proc.exitCode !== null) break;
      try {
        const remaining = Math.max(1, deadline - Date.now());
        const r = await httpGet(`http://127.0.0.1:${port}/json/version`, Math.min(2000, remaining));
        wsUrl = JSON.parse(r.body).webSocketDebuggerUrl;
      } catch {}
      const remaining = deadline - Date.now();
      if (!wsUrl && remaining > 0) await sleep(Math.min(300, remaining));
    }
    if (!wsUrl) {
      await closeBrowserSession();
      throw new Error(`chrome debug endpoint unavailable (${label})`);
    }

    ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`CDP websocket open timed out (${label})`)), 10000);
      ws.onopen = () => { clearTimeout(timer); resolve(); };
      ws.onerror = (err) => { clearTimeout(timer); reject(err); };
    });
    pending = new Map();
    msgId = 1;
    const sessionPending = pending;
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && sessionPending.has(msg.id)) {
        const entry = sessionPending.get(msg.id);
        sessionPending.delete(msg.id);
        clearTimeout(entry.timeout);
        entry.resolve(msg);
      }
    };
    ws.onclose = () => {
      for (const entry of sessionPending.values()) {
        clearTimeout(entry.timeout);
        entry.reject(new Error('CDP connection closed'));
      }
      sessionPending.clear();
    };

    const target = await send('Target.createTarget', { url: 'about:blank' });
    sessionId = (await send('Target.attachToTarget', { targetId: target.result.targetId, flatten: true })).result.sessionId;
    await send('Page.enable', {}, sessionId);
    await send('Runtime.enable', {}, sessionId);
    await send('Log.enable', {}, sessionId);
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.sessionId !== sessionId) return;
      if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params?.exceptionDetails;
        pageErrors.push(d?.exception?.description || d?.text || 'exception');
      } else if (msg.method === 'Log.entryAdded') {
        const e = msg.params?.entry;
        if (e && e.level === 'error') pageErrors.push(`[log] ${e.text}`);
      } else if (msg.method === 'Runtime.consoleAPICalled') {
        if (msg.params?.type === 'error') {
          pageErrors.push(`[console.error] ${(msg.params.args || []).map((a) => a.value || a.description || '').join(' ')}`);
        }
      }
    });
  }

  // Kills only the Chrome process this harness started, never a browser that
  // was already running on the machine.
  async function closeBrowserSession() {
    const proc = chromeProc;
    chromeProc = null;
    try { ws?.close(); } catch {}
    ws = null;
    sessionId = null;
    if (proc && proc.exitCode === null && !proc.killed) {
      proc.kill();
      const deadline = Date.now() + 5000;
      while (proc.exitCode === null && Date.now() < deadline) await sleep(50);
      if (proc.exitCode === null) proc.kill('SIGKILL');
    }
  }

  async function evaluate(expr) {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, sessionId);
    if (r.result?.exceptionDetails) {
      throw new Error(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text || 'evaluation error');
    }
    return r.result?.result?.value;
  }

  // Page functions must be self-contained (no closure references); they are
  // always invoked, so an expression can never silently return a function.
  async function evFn(fn, ...args) {
    const expr = `(${fn.toString()})(${args.map((a) => JSON.stringify(a)).join(',')})`;
    return evaluate(expr);
  }

  async function navigate(url) {
    await send('Page.navigate', { url }, sessionId);
    await sleep(1600);
    await send('Page.bringToFront', {}, sessionId);
  }

  async function resetApp(url = urlArg, afterFirstLoad) {
    await navigate(url);
    if (afterFirstLoad) await afterFirstLoad();
    await evFn(() => { try { localStorage.clear(); sessionStorage.clear(); } catch {} });
    await navigate(url);
    await sleep(600);
  }

  // ---- two-build cached same-origin release check ----
  // Reproduces the Pages failure mode: a fresh index is served while the
  // previously cached CSS/JS graph is still fresh under max-age=600. With one
  // shared directory version the new index must name new asset URLs; with
  // per-file or unversioned names the browser keeps the old dependency.
  async function runReleaseCacheCheck() {
    const fixtures = path.join(SHOTS, 'release-cache');
    fs.rmSync(fixtures, { recursive: true, force: true });
    fs.mkdirSync(fixtures, { recursive: true });

    const copySource = (dest) => {
      for (const rel of RUNTIME_FILES) {
        const target = path.join(dest, rel);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.copyFileSync(path.join(ROOT, rel), target);
      }
    };
    const sourceA = path.join(fixtures, 'source-a');
    const sourceB = path.join(fixtures, 'source-b');
    copySource(sourceA);
    copySource(sourceB);
    // Only a dependency changes; app.js stays byte-identical between builds.
    fs.appendFileSync(path.join(sourceA, 'src', 'physics.js'), "\nglobalThis.__releaseCacheMarker = 'A';\n");
    fs.appendFileSync(path.join(sourceB, 'src', 'physics.js'), "\nglobalThis.__releaseCacheMarker = 'B';\n");

    for (const source of [sourceA, sourceB]) {
      const built = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'build.mjs')], { cwd: source, encoding: 'utf8' });
      if (built.status !== 0) {
        record('release fixture build', 'build succeeds', (built.stderr || built.stdout || `exit ${built.status}`).trim(), false);
        return;
      }
    }
    const distA = path.join(sourceA, 'dist');
    const distB = path.join(sourceB, 'dist');
    const indexA = fs.readFileSync(path.join(distA, 'index.html'), 'utf8');
    const indexB = fs.readFileSync(path.join(distB, 'index.html'), 'utf8');

    const refsFor = (index) => [...index.matchAll(/(?:href|src)="([^"]+)"/g)]
      .map((match) => match[1])
      .filter((url) => /\.(?:css|js)$/.test(url));
    const prefixFor = (index) => {
      const refs = refsFor(index);
      const prefixes = new Set(refs.map((url) => {
        const versioned = url.match(/^(\.\/runtime\/[0-9a-f]{16,64}\/)/);
        if (versioned) return versioned[1];
        return url.replace(/(?:style\.css|src\/app\.js)$/, '');
      }));
      return prefixes.size === 1 ? [...prefixes][0] : null;
    };
    const prefixA = prefixFor(indexA);
    const prefixB = prefixFor(indexB);
    const entryFor = (dist, prefix) => path.join(dist, (prefix || './').replace(/^\.\//, ''), 'src/app.js');

    record(
      'a dependency-only change produces a new index (cache busting)',
      'B index differs from A index while src/app.js is byte-identical',
      indexA === indexB ? 'indexes are byte-identical' : 'indexes differ',
      indexA !== indexB && fs.readFileSync(entryFor(distA, prefixA)).equals(fs.readFileSync(entryFor(distB, prefixB)))
    );
    const versioned = !!prefixB && /^\.\/runtime\/[0-9a-f]{16,}\/$/.test(prefixB);
    record(
      'B index names exactly one versioned runtime directory',
      'one ./runtime/<16+ hex>/ prefix for CSS and the ES entry',
      prefixB === null ? refsFor(indexB).join(', ') : prefixB,
      versioned
    );

    const walk = (dir, base = dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name);
      return entry.isDirectory() ? walk(full, base) : [path.relative(base, full).split(path.sep).join('/')];
    });
    const expectedB = prefixB
      ? walk(path.join(distB, prefixB.replace(/^\.\//, ''))).map((rel) => `/${prefixB.replace(/^\.\//, '')}${rel}`).sort()
      : walk(distB).filter((rel) => rel !== 'index.html').map((rel) => `/${rel}`).sort();
    const expectedA = prefixA
      ? walk(path.join(distA, prefixA.replace(/^\.\//, ''))).map((rel) => `/${prefixA.replace(/^\.\//, '')}${rel}`).sort()
      : [];

    // A is a real previous release: retain its verified graph in B's Pages
    // artifact, exactly like scripts/retain-page-runtime.mjs does in production.
    const runtimeLeaves = (dir) => new Map(RUNTIME_FILES
      .filter((rel) => rel !== 'index.html')
      .map((rel) => [rel, fs.readFileSync(path.join(dir, rel))]));
    const graphA = verifyRuntimeGraph({
      revision: 'release-cache-a',
      versioned: true,
      index: fs.readFileSync(path.join(sourceA, 'index.html')),
      leaves: runtimeLeaves(sourceA),
    });
    if (graphA.digest !== (prefixA || '').replace(/^\.\/runtime\//, '').replace(/\/$/, '')) {
      throw new Error(`release-cache fixture A digest ${graphA.digest} does not match its built index ${prefixA}`);
    }
    const pagesB = path.join(fixtures, 'pages-b');
    packPagesRelease({ distRoot: distB, outRoot: pagesB, graphs: [graphA] });

    // The currently deployed unversioned release: its index is the source
    // index, so one legacy set represents it during the transition.
    const legacyIndex = fs.readFileSync(path.join(sourceA, 'index.html'));
    const graphLegacy = verifyRuntimeGraph({
      revision: 'release-cache-legacy',
      versioned: false,
      index: legacyIndex,
      leaves: runtimeLeaves(sourceA),
    });
    const pagesBLegacy = path.join(fixtures, 'pages-b-legacy');
    packPagesRelease({ distRoot: distB, outRoot: pagesBLegacy, graphs: [graphLegacy] });

    const overrides = {
      '/__held-a.html': { body: indexA, contentType: 'text/html; charset=utf-8' },
      '/__held-legacy.html': { body: legacyIndex, contentType: 'text/html; charset=utf-8' },
    };
    let activeRoot = distA;
    const served = await createStaticServer(
      () => activeRoot,
      0,
      (pathname) => (pathname === '/' || pathname.endsWith('.html') ? 'no-cache' : 'public, max-age=600'),
      overrides
    );
    const origin = `http://127.0.0.1:${served.port}`;

    const netResponses = [];
    const capture = (event) => {
      const message = JSON.parse(event.data);
      if (message.sessionId !== sessionId || message.method !== 'Network.responseReceived') return;
      const response = message.params?.response;
      if (response) netResponses.push(response);
    };
    ws.addEventListener('message', capture);
    await send('Network.enable', {}, sessionId);

    const sameOriginAssets = () => [...new Set(netResponses
      .map((response) => new URL(response.url))
      .filter((url) => url.origin === origin && /\.(?:css|js)$/.test(url.pathname))
      .map((url) => url.pathname))].sort();
    const statusOf = (assetPath) => {
      const response = netResponses.find((item) => new URL(item.url).pathname === assetPath);
      return response ? response.status : null;
    };

    const goto = async (url) => {
      netResponses.length = 0;
      await send('Page.navigate', { url }, sessionId);
      const deadline = Date.now() + 15000;
      let snapshot = null;
      while (Date.now() < deadline) {
        try {
          snapshot = await evaluate(`window.__gravityPark ? { marker: globalThis.__releaseCacheMarker ?? null } : null`);
        } catch {}
        if (snapshot) break;
        await sleep(100);
      }
      await sleep(400);
      return snapshot;
    };

    // Load one held old index at the origin root so its relative asset URLs
    // resolve against the deployment being tested.
    const gotoHeld = async (url, pathname) => {
      netResponses.length = 0;
      await send('Page.navigate', { url }, sessionId);
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline) {
        try {
          const state = await evaluate(`location.pathname === ${JSON.stringify(pathname)} ? document.readyState : null`);
          if (state === 'complete') break;
        } catch {}
        await sleep(100);
      }
      await sleep(400);
    };

    try {
      const firstA = await goto(`${origin}/`);
      record('A loads with its own marker', "marker 'A'", JSON.stringify(firstA), firstA?.marker === 'A');

      await goto(`${origin}/?warm=1`);
      const warmEntries = await evaluate(`performance.getEntriesByType('resource')
        .filter((e) => /\\.(css|js)$/.test(new URL(e.name).pathname))
        .map((e) => ({ path: new URL(e.name).pathname, transferSize: e.transferSize }))`);
      const warmPaths = sameOriginAssets();
      const warmHit = (assetPath) => {
        const entry = (warmEntries || []).find((item) => item.path === assetPath);
        const response = netResponses.find((item) => new URL(item.url).pathname === assetPath);
        return !!response && (response.fromDiskCache === true || response.fromMemoryCache === true || (entry && entry.transferSize === 0));
      };
      const warmMisses = warmPaths.filter((assetPath) => !warmHit(assetPath));
      record(
        'A CSS/JS graph is actually warm in Chrome cache',
        'every A asset is a cache hit before B is served',
        `${warmPaths.length - warmMisses.length}/${warmPaths.length} cached${warmMisses.length ? `; misses=${warmMisses.join(',')}` : ''}`,
        warmPaths.length > 0 && warmMisses.length === 0
      );

      // Same origin, same Chrome profile, no cache clearing: only the served
      // build changes, exactly like a new Pages deployment. B carries A.
      activeRoot = pagesB;
      const firstB = await goto(`${origin}/?release=B`);
      record('B marker is actually active after the switch', "marker 'B'", JSON.stringify(firstB), firstB?.marker === 'B');

      const loadedB = sameOriginAssets();
      record(
        'B loads exactly one version of every CSS/JS file',
        expectedB.join(', '),
        loadedB.join(', '),
        JSON.stringify(loadedB) === JSON.stringify(expectedB)
      );

      const entriesB = await evaluate(`performance.getEntriesByType('resource')
        .filter((e) => /\\.(css|js)$/.test(new URL(e.name).pathname))
        .map((e) => ({ path: new URL(e.name).pathname, transferSize: e.transferSize }))`);
      const cachedB = loadedB.filter((assetPath) => {
        const entry = (entriesB || []).find((item) => item.path === assetPath);
        const response = netResponses.find((item) => new URL(item.url).pathname === assetPath);
        return (!!response && (response.fromDiskCache === true || response.fromMemoryCache === true)) || (!!entry && entry.transferSize === 0);
      });
      record(
        'B assets are real B bytes, not cached A bytes',
        'no B asset served from cache',
        cachedB.length ? `cached: ${[...new Set(cachedB)].join(',')}` : 'all from network',
        cachedB.length === 0
      );

      if (prefixA && prefixA !== prefixB) {
        const leaked = loadedB.filter((assetPath) => assetPath.startsWith(prefixA.replace(/^\.\//, '/')));
        record('no A-version asset is requested after the switch', '0 A-version URLs', `${leaked.length}${leaked.length ? `: ${leaked.join(',')}` : ''}`, leaked.length === 0);
      }

      // A client that still holds the old A index requests A's graph from the
      // new deployment. Cache is disabled so this proves the artifact, not
      // the browser cache, serves every old asset.
      await send('Network.setCacheDisabled', { cacheDisabled: true }, sessionId);
      await gotoHeld(`${origin}/__held-a.html`, '/__held-a.html');
      const fetchedA = sameOriginAssets();
      const statusesA = expectedA.map((assetPath) => ({ path: assetPath, status: statusOf(assetPath) }));
      record(
        'held A index still fetches its complete graph from the B deployment',
        `${expectedA.length} A asset(s) all HTTP 200`,
        statusesA.map((item) => `${item.path}=${item.status}`).join(', '),
        expectedA.length > 0
          && statusesA.every((item) => item.status === 200)
          && JSON.stringify(fetchedA) === JSON.stringify(expectedA)
      );
      await send('Network.setCacheDisabled', { cacheDisabled: false }, sessionId);

      const backB = await goto(`${origin}/?after-held-a=1`);
      const loadedBackB = sameOriginAssets();
      record(
        'the new index still exclusively uses B after serving the held A index',
        expectedB.join(', '),
        loadedBackB.join(', '),
        backB?.marker === 'B' && JSON.stringify(loadedBackB) === JSON.stringify(expectedB)
      );

      // Transition: the current unversioned index is cached while the first
      // versioned deployment goes live. It must still resolve at the root.
      activeRoot = sourceA;
      const legacyWarm = await goto(`${origin}/?legacy=warm`);
      record('legacy unversioned release loads before the transition', "marker 'A'", JSON.stringify(legacyWarm), legacyWarm?.marker === 'A');
      const expectedLegacy = ['/style.css', ...RUNTIME_FILES.filter((rel) => rel.startsWith('src/')).map((rel) => `/${rel}`)].sort();

      activeRoot = pagesBLegacy;
      await send('Network.setCacheDisabled', { cacheDisabled: true }, sessionId);
      await gotoHeld(`${origin}/__held-legacy.html`, '/__held-legacy.html');
      const fetchedLegacy = sameOriginAssets();
      const statusesLegacy = expectedLegacy.map((assetPath) => ({ path: assetPath, status: statusOf(assetPath) }));
      record(
        'held legacy index still fetches every unversioned asset from the first versioned deployment',
        `${expectedLegacy.length} legacy asset(s) all HTTP 200`,
        statusesLegacy.map((item) => `${item.path}=${item.status}`).join(', '),
        statusesLegacy.every((item) => item.status === 200)
          && JSON.stringify(fetchedLegacy) === JSON.stringify(expectedLegacy)
      );
      await send('Network.setCacheDisabled', { cacheDisabled: false }, sessionId);

      const transitionB = await goto(`${origin}/?legacy=b`);
      record(
        'the versioned index stays active after serving the held legacy index',
        "marker 'B'",
        JSON.stringify(transitionB),
        transitionB?.marker === 'B'
      );

      activeRoot = distA;
      let firstObservation;
      await resetApp(`${origin}/?observe-first-load=1`, async () => {
        firstObservation = await observeRuntimeGraph();
        activeRoot = pagesB;
      });
      const resetObservation = await observeRuntimeGraph();
      const [digestB] = prefixB.match(/[0-9a-f]{16}/);
      record(
        'runtime receipts distinguish the first navigation from the reset',
        `first=${graphA.digest} reset=${digestB} with all canonical assets on both loads`,
        `first=${firstObservation?.digest} reset=${resetObservation.digest}`,
        firstObservation?.digest === graphA.digest && resetObservation.digest === digestB
      );

      const chartPath = expectedB.find((assetPath) => assetPath.endsWith('/src/chart.js'));
      await send('Network.setCacheDisabled', { cacheDisabled: true }, sessionId);
      await send('Network.setBlockedURLs', { urls: [`${origin}${chartPath}`] }, sessionId);
      try {
        await gotoHeld(`${origin}/?observe-blocked-dependency=1`, '/');
        const blockedObservation = await observeRuntimeGraph();
        record(
          'a network-blocked runtime dependency cannot attest its version',
          'the runtime receipt identifies the failed or missing chart module and reports no digest',
          JSON.stringify(blockedObservation),
          blockedObservation.kind === 'incomplete' && blockedObservation.digest === null &&
            (blockedObservation.failedPaths.includes(chartPath) || blockedObservation.missingPaths?.includes(chartPath))
        );
      } finally {
        await send('Network.setBlockedURLs', { urls: [] }, sessionId);
        await send('Network.setCacheDisabled', { cacheDisabled: false }, sessionId);
      }
    } finally {
      ws.removeEventListener('message', capture);
      served.server.close();
      if (!RELEASE_CACHE_KEEP) fs.rmSync(fixtures, { recursive: true, force: true });
      else log('kept release-cache fixtures in', fixtures);
    }
  }

  // ---- real input helpers (trusted CDP events) ----
  async function mouseMove(x, y) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, sessionId);
  }
  async function mouseClickAt(x, y) {
    await mouseMove(x, y);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }, sessionId);
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }, sessionId);
  }
  async function mouseDownAt(x, y) {
    await mouseMove(x, y);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }, sessionId);
  }
  async function mouseUpAt(x, y) {
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }, sessionId);
  }
  async function dragPointer(x1, y1, x2, y2, steps = 10) {
    await mouseDownAt(x1, y1);
    await sleep(30);
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      await mouseMove(x1 + (x2 - x1) * t, y1 + (y2 - y1) * t);
      await sleep(20);
    }
    await mouseUpAt(x2, y2);
    await sleep(150);
  }
  async function mouseDrag(x1, y1, x2, y2) {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x1, y: y1, button: 'left', clickCount: 1, buttons: 1 }, sessionId);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x2, y: y2, buttons: 1 }, sessionId);
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x2, y: y2, button: 'left', clickCount: 1, buttons: 0 }, sessionId);
    await sleep(120);
  }
  async function touchDrag(x1, y1, x2, y2) {
    const start = await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x1, y: y1, id: 1 }] }, sessionId);
    if (start.error) return { ok: false, error: start.error.message || 'touchStart failed' };
    const move = await send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x2, y: y2, id: 1 }] }, sessionId);
    if (move.error) return { ok: false, error: move.error.message || 'touchMove failed' };
    const end = await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }, sessionId);
    await sleep(120);
    return end.error ? { ok: false, error: end.error.message || 'touchEnd failed' } : { ok: true };
  }
  async function tapAt(x, y) {
    const start = await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] }, sessionId);
    const end = await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }, sessionId);
    if (start.error || end.error) throw new Error(start.error?.message || end.error?.message);
  }
  // Scrolls the control into view before measuring, then hit-tests the click
  // point so a row clipped by overflow fails loudly instead of clicking blind.
  async function rectOf(sel, block = 'nearest') {
    return evFn((s, b) => {
      const el = document.querySelector(s);
      if (!el) return null;
      el.scrollIntoView({ block: b, inline: 'nearest', behavior: 'instant' });
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      const hit = document.elementFromPoint(x, y);
      return {
        x, y, w: r.width, h: r.height,
        inViewport: r.top >= -0.5 && r.left >= -0.5 && r.bottom <= innerHeight + 0.5 && r.right <= innerWidth + 0.5,
        hitTag: hit ? hit.tagName.toLowerCase() : null,
        clickable: !!hit && (hit === el || el.contains(hit)),
      };
    }, sel, block);
  }
  async function clickSelector(sel) {
    let r = await rectOf(sel);
    if (!r) return { ok: false, reason: `missing ${sel}` };
    if (!r.clickable || !r.inViewport) r = await rectOf(sel, 'center');
    if (!r.clickable || !r.inViewport) {
      return { ok: false, reason: `clipped ${sel} at ${Math.round(r.x)},${Math.round(r.y)} hit=${r.hitTag} inViewport=${r.inViewport}` };
    }
    await mouseClickAt(r.x, r.y);
    await sleep(120);
    return { ok: true };
  }
  async function pressKey(key, code, vk, text, modifiers = 0) {
    const base = { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers };
    await send('Input.dispatchKeyEvent', { type: 'keyDown', ...base, ...(text ? { text } : {}) }, sessionId);
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base }, sessionId);
    await sleep(120);
  }
  const pressEnter = () => pressKey('Enter', 'Enter', 13, '\r');
  async function setViewport(w, h, opts = {}) {
    const dpr = opts.dpr ?? 1;
    const mobile = opts.mobile ?? (w < 600);
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: dpr, mobile }, sessionId);
    await send('Page.bringToFront', {}, sessionId);
    await sleep(350);
  }
  async function shot(name, dir = SHOTS) {
    const r = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
    if (!r.result?.data) return null;
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${name}.png`);
    const buf = Buffer.from(r.result.data, 'base64');
    fs.writeFileSync(file, buf);
    return { file, bytes: buf.length, sha256: sha256(buf) };
  }

  const snap = () => evFn(() => {
    const s = window.__gravityPark || {};
    const p = s.park || {};
    const metrics = Array.from(document.querySelectorAll('[data-metric]'));
    const populated = metrics.filter((el) => el.textContent.trim() && el.textContent.trim() !== '—').length;
    const ledger = {};
    document.querySelectorAll('[data-ledger]').forEach((el) => { ledger[el.dataset.ledger] = el.textContent.trim(); });
    return {
      track: (s.track || []).slice(),
      cash: p.cash ?? null,
      open: p.open ?? null,
      day: p.day ?? null,
      guests: p.guests ?? null,
      price: p.price ?? null,
      reputation: p.reputation ?? null,
      wear: p.wear ?? null,
      facilities: Array.isArray(p.facilities) ? p.facilities.length : null,
      facilityList: Array.isArray(p.facilities) ? p.facilities.slice() : [],
      rideStatus: s.rideStatus ?? null,
      rideSamples: Array.isArray(s.rideSamples) ? s.rideSamples.length : 0,
      progress: s.progress ?? null,
      sharedImport: !!s.sharedImport,
      metricsPopulated: populated,
      ledger,
      wearText: (document.querySelector('[data-wear]')?.textContent || '').trim(),
      scenarioText: (document.querySelector('[data-scenario]')?.textContent || '').trim(),
      statusText: (document.getElementById('status')?.textContent || '').trim(),
      parkMessage: p.message ?? null,
    };
  });

  const chartPlaybackState = () => evFn(() => {
    const s = window.__gravityPark || {};
    return {
      animating: !!s.animating,
      progress: Number.isInteger(s.progress) ? s.progress : null,
      playbackTime: Number.isFinite(s.playbackTime) ? s.playbackTime : null,
      sampleCount: Array.isArray(s.rideSamples) ? s.rideSamples.length : 0,
      focused: document.activeElement === document.getElementById('telemetry-canvas'),
    };
  });

  const savedState = () => evFn(() => {
    try {
      const raw = localStorage.getItem('gravity-park.save');
      if (!raw) return null;
      const j = JSON.parse(raw);
      return j && j.state ? { track: j.state.track, cash: j.state.park?.cash, day: j.state.park?.day, guests: j.state.park?.guests, name: j.state.name } : null;
    } catch { return null; }
  });

  const overflow = () => evFn(() => {
    const de = document.documentElement;
    return { scrollWidth: de.scrollWidth, clientWidth: de.clientWidth, overflow: de.scrollWidth > de.clientWidth + 1 };
  });

  const gridEstimate = () => evFn(() => {
    const el = document.querySelector('[data-grid-estimate]');
    if (!el) return { found: false, hidden: true, text: '' };
    const style = getComputedStyle(el);
    return {
      found: true,
      hidden: el.hidden || style.display === 'none' || style.visibility === 'hidden',
      text: (el.textContent || '').trim(),
    };
  });
  // Shared across groups: one track encoder and one part-cost model, so a
  // group never redeclares a fixture body that another group already owns.
  const saveModule = await import(pathToFileURL(path.join(ROOT, 'src', 'save.js')).href);
  const { encodeTrack, decodeTrack } = saveModule;
  const PART_COST = { station: 1200, lift: 900, drop: 700, hill: 600, curve: 800, loop: 1500, launch: 1800, brake: 400, straight: 250, 'curve-left': 800, 'curve-right': 800 };
  const costOf = (ids) => ids.reduce((sum, id) => sum + (PART_COST[id] || 0), 0);

  // Observe what the group's first page load requested, including when the
  // deployment lives under a project path such as /gravity-park/ on Pages.
  async function observeRuntimeGraph() {
    const resources = await evFn(() => performance.getEntriesByType('resource').flatMap((entry) => {
      const url = new URL(entry.name, location.href);
      return url.origin === location.origin && /\.(?:css|js)$/.test(url.pathname)
        ? [{ path: url.pathname, status: entry.responseStatus }]
        : [];
    }));
    const paths = [...new Set(resources.map(({ path }) => path))].sort();
    const failedPaths = [...new Set(resources.filter(({ status }) =>
      !((status >= 200 && status < 300) || status === 304)
    ).map(({ path }) => path))].sort();
    const matches = paths.map((path) => path.match(/^(.*?\/runtime\/([0-9a-f]{16})\/).+$/));
    const version = matches.find(Boolean);
    const report = { paths, failedPaths, digest: null };
    if (!paths.length) return { ...report, kind: 'incomplete' };
    if (!version) return { ...report, kind: 'unversioned' };

    const [, prefix, digest] = version;
    if (!matches.every((match) => match?.[1] === prefix)) return { ...report, kind: 'mixed' };
    const expectedPaths = RUNTIME_FILES.filter((file) => file !== 'index.html').map((file) => `${prefix}${file}`);
    const missingPaths = expectedPaths.filter((path) => !paths.includes(path));
    const unexpectedPaths = paths.filter((path) => !expectedPaths.includes(path));
    if (failedPaths.length || missingPaths.length || unexpectedPaths.length) {
      return { ...report, missingPaths, unexpectedPaths, kind: 'incomplete' };
    }
    return { ...report, kind: 'versioned', digest };
  }

  async function scrubPeak(label) {
    const point = await evFn(() => {
      const { chart, rideSamples } = window.__gravityPark;
      const canvas = document.getElementById('telemetry-canvas');
      canvas.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      const rect = canvas.getBoundingClientRect();
      const index = rideSamples.reduce((peak, row, i) =>
        Math.abs(row.verticalG) > Math.abs(rideSamples[peak].verticalG) ? i : peak, 0);
      let left = rect.left;
      let right = rect.right;
      for (let i = 0; i < 32; i += 1) {
        const x = (left + right) / 2;
        const picked = chart.pick(x);
        if (picked === index) return { index, x, y: rect.top + rect.height / 2, verticalG: rideSamples[index].verticalG };
        if (picked == null ? x < (rect.left + rect.right) / 2 : picked < index) left = x;
        else right = x;
      }
      return null;
    });
    if (!point) throw new Error(`${label}: no chart coordinate maps to the highest absolute vertical G sample`);
    await mouseClickAt(point.x, point.y);
    const { progress } = await snap();
    const offset = point.index - progress;
    if (!Number.isInteger(progress) || Math.abs(offset) > 6) {
      throw new Error(`${label}: chart click selected sample ${progress}, outside the target area of sample ${point.index}`);
    }
    // A CSS pixel can cover several samples on the phone. Use the chart's
    // single-sample arrow controls to reach the exact point after clicking.
    for (let i = 0; i < Math.abs(offset); i += 1) {
      if (offset > 0) await pressKey('ArrowRight', 'ArrowRight', 39);
      else await pressKey('ArrowLeft', 'ArrowLeft', 37);
    }
    if ((await snap()).progress !== point.index) throw new Error(`${label}: chart arrow keys did not reach sample ${point.index}`);
    return `Selected sample ${point.index} at ${point.verticalG.toFixed(3)} vertical G by click and ${Math.abs(offset)} arrow steps.`;
  }

  async function runReferencePack() {
    const outDir = REFERENCE_OUT;
    fs.mkdirSync(outDir, { recursive: true });
    const manifestPath = path.join(outDir, 'manifest.json');

    const release = inspectServedRelease();
    const servedDist = {
      dir: STATIC_DIR,
      digest: release.digest,
      indexSha256: release.indexSha256,
      files: release.activeFiles,
      retainedDigests: release.retainedDigests,
      totalBytes: release.totalBytes,
      errors: release.errors,
    };
    const sourceRuntime = describeServedRoot(ROOT);
    const distMatchesSource = release.ok;

    const manifest = {
      schema: 1,
      kind: 'gravity-park-reference-pack',
      status: 'pending',
      ok: false,
      createdAt: new Date().toISOString(),
      finishedAt: null,
      url: urlArg,
      staticDir: STATIC_DIR ? path.relative(ROOT, STATIC_DIR) || '.' : null,
      staticDirAbs: STATIC_DIR || null,
      servedDist,
      sourceRuntime,
      distMatchesSource,
      git: { sha: null, dirty: null, dirtyCount: null, porcelainSample: [] },
      provenance: {
        note: 'candidate/runtime provenance: git.sha is HEAD; servedDist hashes are the actual files served by --static-dir; sourceRuntime hashes are the current working-tree runtime files. distMatchesSource=false means the served dist is stale/mismatched relative to current source/runtime.',
      },
      notes: [
        'Static reference frames captured from the actual built dist via trusted CDP input events.',
        'Not a capture of the live animation; runtime is animated (Canvas 2D ride + chart cursor).',
        'Synthetic local saves/storage reset between cases.',
      ],
      limits: [
        'Static screenshots only; they do not prove animation smoothness or audio.',
      ],
      cases: [],
      errors: [],
    };
    try {
      const rev = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' });
      if (rev.status === 0) manifest.git.sha = rev.stdout.trim();
      const st = spawnSync('git', ['status', '--porcelain'], { cwd: ROOT, encoding: 'utf8' });
      if (st.status === 0) {
        const lines = st.stdout.split('\n').map((line) => line.replace(/\n$/, '')).filter(Boolean);
        manifest.git.dirty = lines.length > 0;
        manifest.git.dirtyCount = lines.length;
        manifest.git.porcelainSample = lines.slice(0, 20);
      } else {
        manifest.git.dirty = null;
        manifest.git.dirtyCount = null;
      }
    } catch {}

    const caseErrors = [];
    const pushCase = async (entry) => {
      manifest.cases.push(entry);
      log('captured', entry.name, '->', entry.file || '(no file)');
    };

    const fail = (msg) => { const e = new Error(msg); e._referencePack = true; throw e; };
    const mustClick = async (sel) => {
      const r = await clickSelector(sel);
      if (!r.ok) fail(`required click failed for ${sel}: ${r.reason || 'unknown'}`);
      return r;
    };
    const mustCompleteRide = async (label) => {
      let last = null;
      for (let i = 0; i < 60; i++) {
        last = await snap();
        if (last.rideStatus === 'complete' && last.rideSamples > 10) return last;
        await sleep(250);
      }
      fail(`${label}: expected rideStatus=complete with samples>10, got status=${last?.rideStatus} samples=${last?.rideSamples} statusText="${last?.statusText || ''}"`);
    };
    const assertReady = async (label) => {
      const ready = await evFn(() => {
        const s = window.__gravityPark || {};
        return { hasState: !!window.__gravityPark, ready: !!(s.renderer && s.chart), trackLen: Array.isArray(s.track) ? s.track.length : null };
      });
      if (!ready.hasState || !ready.ready || !(ready.trackLen > 0)) fail(`${label}: app not ready (${JSON.stringify(ready)})`);
      return ready;
    };

    // Write a red/pending manifest before any desktop work so an old green manifest
    // cannot survive a failed or partial capture.
    writeManifestAtomic(manifestPath, manifest);

    let fatalError = null;
    try {
      if (!distMatchesSource) {
        fail(`served dist does not match current source/runtime (served digest=${servedDist.digest} source kind=${sourceRuntime.kind} source digest=${sourceRuntime.digest}; ${release.errors.join('; ')})`);
      }

      async function captureCase(name, opts, fn) {
        pageErrors.length = 0; // scope console errors per case
        await resetApp(urlArg);
        await sleep(300);
        await assertReady(`${name}: after reset`);
        if (opts.viewport) await setViewport(opts.viewport.width, opts.viewport.height, { dpr: opts.viewport.dpr ?? 2, mobile: opts.viewport.mobile ?? opts.viewport.width < 600 });
        await sleep(250);
        const meta = await fn();
        await sleep(opts.settleMs ?? 250);
        const snapData = await snap();
        const stateMeta = await evFn(() => {
          const s = window.__gravityPark || {};
          return {
            version: (window.__APP_VERSION__ || null),
            ready: !!(s.renderer && s.chart),
            trackLen: Array.isArray(s.track) ? s.track.length : null,
            track: Array.isArray(s.track) ? s.track.slice() : null,
            rideStatus: s.rideStatus ?? null,
            rideSamples: Array.isArray(s.rideSamples) ? s.rideSamples.length : 0,
            progress: s.progress ?? null,
            open: s.park?.open ?? null,
            day: s.park?.day ?? null,
            guests: s.park?.guests ?? null,
            cash: s.park?.cash ?? null,
            sharedImport: !!s.sharedImport,
            tab: document.querySelector('#tab-bar [role="tab"][aria-selected="true"]')?.dataset?.tab || null,
            helpOpen: !!document.getElementById('help-dialog')?.open,
          };
        });
        if (!stateMeta.ready) fail(`${name}: renderer/chart not ready after capture`);
        if (!Array.isArray(stateMeta.track) || stateMeta.track.length < 1) fail(`${name}: missing track after capture`);
        const fileBase = name.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase();
        const shotRes = await shot(fileBase, outDir);
        if (!shotRes || !shotRes.file) fail(`${name}: screenshot capture returned no data`);
        const consoleErrors = pageErrors.slice();
        if (consoleErrors.length) caseErrors.push({ name, errors: consoleErrors.slice(0, 5) });
        await pushCase({
          name,
          file: shotRes.file,
          candidateFile: null,
          bytes: shotRes.bytes,
          sha256: shotRes.sha256,
          viewport: opts.viewport,
          url: urlArg,
          appState: stateMeta,
          metrics: {
            metricsPopulated: snapData.metricsPopulated,
            statusText: snapData.statusText,
            scenarioText: snapData.scenarioText,
            ledger: snapData.ledger,
            wearText: snapData.wearText,
          },
          consoleErrors,
          context: meta?.context || null,
          note: meta?.note || null,
        });
        // Keep the on-disk manifest red/pending during the run; it becomes green only at finalization.
        writeManifestAtomic(manifestPath, { ...manifest, status: 'capturing', ok: false, finishedAt: null, caseErrorCount: caseErrors.length, consoleErrorsTotal: caseErrors.reduce((n, c) => n + c.errors.length, 0) });
        return { shotRes, stateMeta, consoleErrors };
      }

      // 1) Clean build (desktop)
      await captureCase('clean-build-desktop', {
        viewport: { width: 1440, height: 900, dpr: 2, mobile: false },
      }, async () => {
        await mustClick('[data-tab="build"]');
        await sleep(200);
        const state = await snap();
        if (!Array.isArray(state.track) || state.track.length < 2) fail('clean-build-desktop: expected default starter track');
        return { context: 'clean-build', note: 'Fresh load with cleared local storage; default build tab.' };
      });

      // 2) Complete test with deterministic informative point on G chart (desktop)
      await captureCase('test-complete-g-chart-desktop', {
        viewport: { width: 1440, height: 900, dpr: 2, mobile: false },
        settleMs: 400,
      }, async () => {
        await mustClick('[data-tab="test"]');
        await sleep(150);
        await mustClick('[data-action="test"]');
        const completed = await mustCompleteRide('test-complete-g-chart-desktop');
        if (completed.metricsPopulated !== 10) fail(`test-complete-g-chart-desktop: expected 10/10 metrics, got ${completed.metricsPopulated}/10`);
        return { context: 'complete-test-g-chart', note: await scrubPeak('test-complete-g-chart-desktop') };
      });

      // 3) Normal operated Park day (desktop)
      await captureCase('park-day-operated-desktop', {
        viewport: { width: 1440, height: 900, dpr: 2, mobile: false },
        settleMs: 400,
      }, async () => {
        await mustClick('[data-action="test"]');
        await mustCompleteRide('park-day-operated-desktop: test');
        await mustClick('[data-action="open"]');
        await sleep(300);
        const opened = await snap();
        if (opened.open !== true) fail(`park-day-operated-desktop: park did not open (open=${opened.open}, status="${opened.statusText}")`);
        await mustClick('[data-tab="park"]');
        await sleep(150);
        await mustClick('[data-action="next-day"]');
        await sleep(400);
        const afterDay = await snap();
        if (!(afterDay.day > (opened.day ?? 0))) fail(`park-day-operated-desktop: day did not advance (${opened.day} -> ${afterDay.day})`);
        if (!(afterDay.guests > 0)) fail(`park-day-operated-desktop: expected guests>0 after next day, got ${afterDay.guests}`);
        return { context: 'park-day-operated', note: `Tested, opened, and advanced one normal operating day on starter track (day=${afterDay.day}, guests=${afterDay.guests}).` };
      });

      // 4) Mobile build
      await captureCase('mobile-build', {
        viewport: { width: 390, height: 844, dpr: 2, mobile: true },
      }, async () => {
        await mustClick('[data-tab="build"]');
        await sleep(200);
        const state = await snap();
        if (!Array.isArray(state.track) || state.track.length < 2) fail('mobile-build: expected default starter track');
        return { context: 'mobile-build', note: 'Mobile build tab at 390x844 @2x DPR.' };
      });

      // 5) Mobile pieces (ensure pieces palette visible)
      await captureCase('mobile-pieces', {
        viewport: { width: 390, height: 844, dpr: 2, mobile: true },
      }, async () => {
        await mustClick('[data-tab="build"]');
        await sleep(150);
        const scrolled = await evFn(() => {
          const el = document.getElementById('pieces') || document.querySelector('[data-part]');
          if (!el) return { ok: false, reason: 'missing pieces palette' };
          el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
          const r = el.getBoundingClientRect();
          return { ok: r.width > 0 && r.height > 0, top: r.top, bottom: r.bottom, height: r.height };
        });
        if (!scrolled?.ok) fail(`mobile-pieces: pieces palette not visible (${JSON.stringify(scrolled)})`);
        await sleep(200);
        return { context: 'mobile-pieces', note: 'Mobile build tab scrolled to pieces palette.' };
      });

      // 6) Mobile test plot
      await captureCase('mobile-test-plot', {
        viewport: { width: 390, height: 844, dpr: 2, mobile: true },
        settleMs: 400,
      }, async () => {
        await mustClick('[data-tab="test"]');
        await sleep(150);
        await mustClick('[data-action="test"]');
        const completed = await mustCompleteRide('mobile-test-plot');
        if (completed.metricsPopulated !== 10) fail(`mobile-test-plot: expected 10/10 metrics, got ${completed.metricsPopulated}/10`);
        // pick same deterministic point for consistency
        return { context: 'mobile-test-plot', note: await scrubPeak('mobile-test-plot') };
      });

      // 7) Mobile help
      await captureCase('mobile-help', {
        viewport: { width: 390, height: 844, dpr: 2, mobile: true },
      }, async () => {
        await mustClick('[data-tab="build"]');
        await sleep(100);
        await mustClick('[data-action="help"]');
        await sleep(300);
        const open = await evFn(() => !!document.getElementById('help-dialog')?.open);
        if (!open) fail('mobile-help: help dialog did not open after trusted click');
        return { context: 'mobile-help', note: 'Mobile help dialog opened via trusted click.' };
      });

      // 8) Cleared/empty draft using trusted Clear control (only station remains)
      await captureCase('cleared-empty-draft-clear', {
        viewport: { width: 1440, height: 900, dpr: 2, mobile: false },
      }, async () => {
        const before = await snap();
        if (!Array.isArray(before.track) || before.track.length < 2) fail('cleared-empty-draft-clear: expected starter track before clear');
        await mustClick('[data-action="clear"]');
        await sleep(300);
        const after = await snap();
        const onlyStation = Array.isArray(after.track) && after.track.length === 1 && after.track[0] === 'station';
        if (!onlyStation) fail(`Expected cleared draft to be only station, got ${JSON.stringify(after.track)}`);
        return { context: 'cleared-empty-draft', note: `Trusted Clear clicked; track before=${JSON.stringify(before.track)} after=${JSON.stringify(after.track)} (asserted only station remains).` };
      });

      // 9) Rollback by trusted Test on shared example ?track=1shs
      await captureCase('rollback-track-1shs', {
        viewport: { width: 1440, height: 900, dpr: 2, mobile: false },
        settleMs: 400,
      }, async () => {
        const u = new URL(urlArg);
        u.searchParams.set('track', '1shs');
        await navigate(u.toString());
        await sleep(600);
        await assertReady('rollback-track-1shs: after shared load');
        const loaded = await snap();
        if (!loaded.sharedImport) fail(`rollback-track-1shs: expected sharedImport=true after loading ?track=1shs, got ${loaded.sharedImport}`);
        await mustClick('[data-action="test"]');
        // wait for terminal state (rollback/complete/stalled) — rollback expected
        let finalSnap = null;
        for (let i = 0; i < 80; i++) { // up to ~20s
          const s = await snap();
          if (s.rideStatus === 'rollback' || s.rideStatus === 'complete' || s.rideStatus === 'stalled') {
            finalSnap = s;
            if (s.rideStatus === 'rollback') break;
          }
          await sleep(250);
        }
        if (!finalSnap) finalSnap = await snap();
        if (finalSnap.rideStatus !== 'rollback') {
          fail(`Expected rideStatus rollback for track 1shs, got ${JSON.stringify(finalSnap.rideStatus)} (statusText="${finalSnap.statusText}")`);
        }
        return { context: 'rollback-1shs', note: `Loaded ?track=1shs (sharedImport=${loaded.sharedImport}, track=${JSON.stringify(loaded.track)}). Ran Test; observed rideStatus=${finalSnap.rideStatus} after wait (expected rollback behavior).` };
      });

      // 10) Shared preview against an existing paid save
      await captureCase('shared-preview-against-paid-save', {
        viewport: { width: 1440, height: 900, dpr: 2, mobile: false },
        settleMs: 400,
      }, async () => {
        // Create an existing paid save: remove closing station, add a paid piece.
        const s0 = await snap();
        const lastIdx = s0.track.length - 1;
        await mustClick(`#timeline button[data-action="remove"][data-index="${lastIdx}"]`);
        await sleep(250);
        await mustClick('[data-part="hill"]'); // costs 600
        await sleep(300);
        const paidSaveSnap = await snap();
        const paidSaveEvidence = () => evFn(() => ({
          raw: localStorage.getItem('gravity-park.save'),
          cashText: document.getElementById('cash')?.textContent.trim() ?? '',
        }));
        const paid = await paidSaveEvidence();
        const paidSaved = await savedState();
        if (!paid.raw || !paidSaved || !Array.isArray(paidSaved.track)) fail('Expected paid save to be persisted in localStorage');
        if (JSON.stringify(paidSaved.track) === JSON.stringify(s0.track)) fail(`shared-preview-against-paid-save: paid save track did not change (${JSON.stringify(paidSaved.track)})`);
        if (paidSaveSnap.sharedImport || paidSaved.cash === s0.cash || paidSaved.cash !== paidSaveSnap.cash || paid.cashText !== String(Math.round(paidSaveSnap.cash))) {
          fail(`Expected a paid edit with matching saved and displayed cash; before=${s0.cash}, saved=${paidSaved.cash}, park=${paidSaveSnap.cash}, display=${paid.cashText}`);
        }
        // Now navigate to share preview URL
        const u = new URL(urlArg);
        u.searchParams.set('track', '1shs');
        await navigate(u.toString());
        await sleep(800);
        await assertReady('shared-preview-against-paid-save: after preview load');
        const previewSnap = await snap();
        const preview = await paidSaveEvidence();
        const decodedShared = decodeTrack('1shs');
        if (!decodedShared) fail('Failed to decode shared track 1shs');
        if (!previewSnap.sharedImport) fail('Expected sharedImport true during share preview');
        if (JSON.stringify(previewSnap.track) !== JSON.stringify(decodedShared)) {
          fail(`Expected preview track ${JSON.stringify(decodedShared)}, got ${JSON.stringify(previewSnap.track)}`);
        }
        const paidSha = sha256(paid.raw);
        if (preview.raw !== paid.raw) {
          fail(`Raw paid save changed during preview; before=${paidSha}, after=${preview.raw === null ? 'missing' : sha256(preview.raw)}`);
        }
        if (previewSnap.cash !== paidSaveSnap.cash || preview.cashText !== paid.cashText) {
          fail(`Expected preview cash to stay ${paidSaveSnap.cash} (${paid.cashText}); got ${previewSnap.cash} (${preview.cashText})`);
        }
        return {
          context: 'shared-preview-paid-save',
          note: `Created paid save (track=${JSON.stringify(paidSaved.track)}, cash=${paidSaved.cash}) and opened ?track=1shs. The preview left cash at ${preview.cashText} and preserved all ${Buffer.byteLength(paid.raw)} save bytes (SHA-256 ${paidSha}).`,
        };
      });

    } catch (err) {
      fatalError = err;
      manifest.errors.push({ message: err?.message || String(err), stack: String(err?.stack || '').split('\n').slice(0, 6) });
    } finally {
      // Manifest integrity / finalization: always write a final red/green manifest (atomic).
      manifest.consoleErrorsTotal = caseErrors.reduce((n, c) => n + c.errors.length, 0);
      manifest.caseErrorCount = caseErrors.length;
      manifest.cases = manifest.cases.map((c) => ({ ...c, file: path.relative(ROOT, c.file), candidateFile: c.candidateFile ? path.relative(ROOT, c.candidateFile) : null }));
      manifest.finishedAt = new Date().toISOString();

      // Verify the captured files and the served runtime again before exporting.
      const missingFiles = [];
      for (const c of manifest.cases) {
        const abs = path.join(ROOT, c.file);
        if (!fs.existsSync(abs)) missingFiles.push(c.file);
        else {
          const png = fs.readFileSync(abs);
          if (png.length < 1000 || png.length !== c.bytes || sha256(png) !== c.sha256) {
            missingFiles.push(`${c.file} (file differs from capture)`);
          }
        }
      }
      manifest.missingFiles = missingFiles;

      const finalRelease = inspectServedRelease();
      const finalSource = describeServedRoot(ROOT);
      manifest.runtimeUnchanged = finalRelease.ok
        && finalRelease.digest === manifest.servedDist.digest
        && finalRelease.indexSha256 === manifest.servedDist.indexSha256
        && JSON.stringify(finalSource.files) === JSON.stringify(manifest.sourceRuntime.files);
      if (!manifest.runtimeUnchanged && !fatalError) {
        fatalError = new Error('source or served runtime changed during reference capture');
        manifest.errors.push({ message: fatalError.message });
      }
      let ok = !fatalError && missingFiles.length === 0 && manifest.consoleErrorsTotal === 0 && manifest.distMatchesSource && manifest.cases.length === 10;
      if (ok && CANDIDATE_OUT && CANDIDATE_OUT !== outDir) {
        try {
          fs.mkdirSync(CANDIDATE_OUT, { recursive: true });
          for (const c of manifest.cases) {
            const destination = path.join(CANDIDATE_OUT, path.basename(c.file));
            fs.copyFileSync(path.join(ROOT, c.file), destination);
            c.candidateFile = path.relative(ROOT, destination);
          }
        } catch (error) {
          fatalError = error;
          manifest.errors.push({ message: error.message });
          ok = false;
        }
      }
      manifest.ok = ok;
      manifest.status = ok ? 'ok' : 'failed';
      writeManifestAtomic(manifestPath, manifest);

      const manifestRel = path.relative(ROOT, manifestPath);
      const summary = {
        ok,
        status: manifest.status,
        outDir: path.relative(ROOT, outDir),
        manifest: manifestRel,
        cases: manifest.cases.length,
        consoleErrorsTotal: manifest.consoleErrorsTotal,
        missingFiles,
        distMatchesSource: manifest.distMatchesSource,
        servedDistDigest: manifest.servedDist.digest,
        servedIndexSha256: manifest.servedDist.indexSha256,
        sourceRuntimeKind: manifest.sourceRuntime.kind,
        sourceRuntimeDigest: manifest.sourceRuntime.digest,
        files: manifest.cases.map((c) => ({ name: c.name, file: c.file, bytes: c.bytes, sha256: c.sha256 })),
        limits: manifest.limits,
        error: fatalError ? (fatalError.message || String(fatalError)) : null,
      };
      console.log('REFERENCE_PACK_JSON=' + JSON.stringify(summary));
      console.log('\n=== REFERENCE PACK SUMMARY ===');
      console.log(`status: ${summary.status}  cases: ${summary.cases}  consoleErrors: ${summary.consoleErrorsTotal}  missing: ${missingFiles.length}  distMatchesSource=${summary.distMatchesSource}`);
      for (const f of summary.files) console.log(` - ${f.name}: ${f.file} (${f.bytes} bytes, sha256=${f.sha256.slice(0, 12)}…)`);
      if (summary.error) console.log(`error: ${summary.error}`);
      if (summary.limits.length) { console.log('limits:'); for (const l of summary.limits) console.log(` - ${l}`); }
      if (!summary.ok) process.exitCode = 1;
    }
  }

  async function groupBoot() {
    // --- boot ---
    const boot = await evFn(() => {
      const partButtons = Array.from(document.querySelectorAll('[data-part]'));
      const partIds = partButtons.map((b) => b.dataset.part);
      const coreIds = ['station', 'lift', 'drop', 'hill', 'curve', 'loop', 'launch', 'brake', 'straight'];
      const turnIds = ['curve-left', 'curve-right'];
      const iconsOk = partButtons.every((b) => {
        const use = b.querySelector('svg use');
        const label = (b.querySelector('.part-label')?.textContent || '').trim();
        const aria = (b.getAttribute('aria-label') || '').trim();
        return use?.getAttribute('href') === `#icon-part-${b.dataset.part}` &&
          !!document.querySelector(`#icon-part-${b.dataset.part}`) && !!label && !!aria;
      });
      return {
        hasState: !!window.__gravityPark,
        hasCanvas: !!document.getElementById('park-canvas'),
        hasTelemetry: !!document.getElementById('telemetry-canvas'),
        hasTest: !!document.querySelector('[data-action="test"]'),
        hasUndo: !!document.querySelector('[data-action="undo"]'),
        hasRedo: !!document.querySelector('[data-action="redo"]'),
        hasShare: !!document.querySelector('[data-action="share"]'),
        hasOpen: !!document.querySelector('[data-action="open"]'),
        hasNextDay: !!document.querySelector('[data-action="next-day"]'),
        parts: partButtons.length,
        partIds,
        coreCount: coreIds.filter((id) => partIds.includes(id)).length,
        turnCount: turnIds.filter((id) => partIds.includes(id)).length,
        iconsOk,
        facilities: document.querySelectorAll('[data-facility]').length,
        demolishExists: !!document.querySelector('[data-facility="demolish"]'),
        timelineSteps: document.querySelectorAll('#timeline li').length,
        status: (document.getElementById('status')?.textContent || '').trim(),
      };
    });
    const hasDemolish = boot.demolishExists === true;
    record(
      'app boots and exposes interactive controls',
      'app loads, initializes window.__gravityPark, renders the complete 11-piece palette (9 core pieces plus left/right turns with icons), timeline, 3 facility tools plus Demolish, and action buttons',
      `hasState=${boot.hasState} canvas=${boot.hasCanvas} telemetry=${boot.hasTelemetry} parts=${boot.parts} (core=${boot.coreCount}/9 turns=${boot.turnCount}/2 icons=${boot.iconsOk}) facilities=${boot.facilities} demolish=${hasDemolish} timeline=${boot.timelineSteps} ids=${boot.partIds.join(',')} status="${boot.status}"`,
      boot.hasState && boot.hasCanvas && boot.hasTelemetry && boot.hasTest && boot.hasUndo && boot.hasRedo && boot.hasShare && boot.hasOpen && boot.hasNextDay && boot.parts === 11 && boot.coreCount === 9 && boot.turnCount === 2 && boot.iconsOk && boot.facilities === 4 && hasDemolish,
      `pageErrors=${JSON.stringify(pageErrors.slice(0, 5))}`
    );
    if (!boot.hasState) throw new Error('app did not boot; aborting dependent checks');

    // --- responsive overflow ---
    await setViewport(1366, 900);
    const ovDesk = await overflow();
    await shot('reg-desktop');
    await setViewport(390, 844);
    const ovMob = await overflow();
    await shot('reg-mobile');
    await setViewport(320, 844);
    const ovNarrow = await overflow();
    await shot('reg-mobile-320');
    await setViewport(1366, 900);
    record(
      'desktop and mobile layouts have no horizontal overflow',
      'document scrollWidth fits clientWidth at 1366px, 390px and 320px viewports',
      `desktop ${ovDesk.scrollWidth}>${ovDesk.clientWidth} overflow=${ovDesk.overflow}; 390 ${ovMob.scrollWidth}>${ovMob.clientWidth} overflow=${ovMob.overflow}; 320 ${ovNarrow.scrollWidth}>${ovNarrow.clientWidth} overflow=${ovNarrow.overflow}`,
      !ovDesk.overflow && !ovMob.overflow && !ovNarrow.overflow
    );

  }

  async function groupContrast() {
    // --- contrast: Run test button + selected Test tab (normal + hover) ---
    {
      await setViewport(1366, 900);
      await clickSelector('[data-tab="test"]');
      await sleep(200);
      const readContrastTargets = () => evFn(() => {
        const btn = document.querySelector('[data-action="test"]');
        const tab = document.querySelector('.tabbar__tab[data-tab="test"]');
        const pick = (el) => {
          if (!el) return null;
          const cs = getComputedStyle(el);
          const r = el.getBoundingClientRect();
          return {
            text: cs.color,
            bg: cs.backgroundColor,
            bgImage: cs.backgroundImage,
            fontSize: cs.fontSize,
            fontWeight: cs.fontWeight,
            ariaSelected: el.getAttribute('aria-selected'),
            visible: r.width > 0 && r.height > 0,
          };
        };
        return { button: pick(btn), testTab: pick(tab) };
      });

      const normal = await readContrastTargets();
      const btnRect = await rectOf('[data-action="test"]');
      if (btnRect) { await mouseMove(btnRect.x, btnRect.y); await sleep(180); }
      const hoveredBtn = await readContrastTargets();
      await mouseMove(0, 0);
      await sleep(100);

      const tabRect = await rectOf('.tabbar__tab[data-tab="test"]');
      if (tabRect) { await mouseMove(tabRect.x, tabRect.y); await sleep(180); }
      const hoveredTab = await readContrastTargets();
      await mouseMove(0, 0);
      await sleep(80);

      const btnNormal = minContrast(normal?.button?.text, normal?.button?.bgImage, normal?.button?.bg);
      const btnHover = minContrast(hoveredBtn?.button?.text, hoveredBtn?.button?.bgImage, hoveredBtn?.button?.bg);
      const tabNormal = minContrast(normal?.testTab?.text, normal?.testTab?.bgImage, normal?.testTab?.bg);
      const tabHover = minContrast(hoveredTab?.testTab?.text, hoveredTab?.testTab?.bgImage, hoveredTab?.testTab?.bg);

      const threshold = 4.5;
      const detail = [
        `button.normal text=${normal?.button?.text} bgImage=${normal?.button?.bgImage} ratios=${btnNormal.ratios?.map((v) => v.toFixed(2)).join(',')}`,
        `button.hover  text=${hoveredBtn?.button?.text} bgImage=${hoveredBtn?.button?.bgImage} ratios=${btnHover.ratios?.map((v) => v.toFixed(2)).join(',')}`,
        `testTab.selected aria=${normal?.testTab?.ariaSelected} text=${normal?.testTab?.text} bg=${normal?.testTab?.bg} bgImage=${normal?.testTab?.bgImage} ratios=${tabNormal.ratios?.map((v) => v.toFixed(2)).join(',')}`,
        `testTab.hover    aria=${hoveredTab?.testTab?.ariaSelected} text=${hoveredTab?.testTab?.text} bg=${hoveredTab?.testTab?.bg} bgImage=${hoveredTab?.testTab?.bgImage} ratios=${tabHover.ratios?.map((v) => v.toFixed(2)).join(',')}`,
      ].join(' | ');

      const ok = normal?.testTab?.ariaSelected === 'true'
        && normal?.button?.visible === true
        && normal?.testTab?.visible === true
        && btnNormal.min != null && btnNormal.min >= threshold
        && btnHover.min != null && btnHover.min >= threshold
        && tabNormal.min != null && tabNormal.min >= threshold
        && tabHover.min != null && tabHover.min >= threshold;
      record(
        'Run test button and selected Test tab meet 4.5:1 text contrast (normal + hover)',
        'computed text color vs actual computed gradient stops/background is >= 4.5:1 for Run test button (normal, hover) and selected Test tab (normal, hover); selected tab is actually selected',
        `button normal=${fmtRatio(btnNormal)} hover=${fmtRatio(btnHover)}; selected Test tab normal=${fmtRatio(tabNormal)} hover=${fmtRatio(tabHover)}; selected=${normal?.testTab?.ariaSelected}`,
        ok,
        detail
      );
    }

  }

  async function groupChart() {
    // --- telemetry chart: hover is not scrub; intentional input still is ---
    await resetApp(urlArg);
    await evFn(() => document.getElementById('telemetry-canvas')?.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }));
    await clickSelector('[data-action="test"]');
    await sleep(900);
    await clickSelector('[data-action="pause"]');
    await sleep(150);
    const chartProbe = await evFn(() => {
      const canvas = document.getElementById('telemetry-canvas');
      const s = window.__gravityPark;
      const chart = s && s.chart;
      const samples = s && Array.isArray(s.rideSamples) ? s.rideSamples : [];
      if (!canvas || !chart || typeof chart.pick !== 'function' || samples.length < 2) return null;
      const rect = canvas.getBoundingClientRect();
      if (rect.width < 120 || rect.height < 60) return null;
      const midY = rect.top + rect.height / 2;
      let leftX = null;
      let rightX = null;
      for (let x = rect.left + 1; x < rect.right; x += 2) {
        let index = null;
        try { index = chart.pick(x); } catch {}
        if (index != null) {
          if (leftX == null) leftX = x;
          rightX = x;
        }
      }
      if (leftX == null || rightX == null || rightX - leftX < 40) return null;
      const inset = Math.max(6, (rightX - leftX) * 0.05);
      const plotLeft = leftX + inset;
      const plotRight = rightX - inset;
      const xAt = (fraction) => plotLeft + (plotRight - plotLeft) * fraction;
      const point = (name, x, y) => {
        let index = null;
        try { index = chart.pick(x); } catch {}
        const hit = document.elementFromPoint(x, y);
        return {
          name,
          x,
          y,
          index,
          hit: hit === canvas ? 'canvas' : (hit ? (hit.id || hit.className || hit.tagName) : 'none'),
        };
      };
      const hoverPoints = [
        point('plot', xAt(0.5), midY),
        point('top-padding', xAt(0.5), rect.top + 2),
        point('bottom-padding', xAt(0.5), rect.bottom - 2),
        point('left-padding', rect.left + 2, midY),
        point('right-padding', rect.right - 2, midY),
      ];
      const points = {
        click: point('click', xAt(0.62), midY),
        dragStart: point('dragStart', xAt(0.25), midY),
        dragEnd: point('dragEnd', xAt(0.78), midY),
        touchStart: point('touchStart', xAt(0.18), midY),
        touchEnd: point('touchEnd', xAt(0.70), midY),
      };
      const summary = s.rideSummary || {};
      const traceOk = samples.length > 1 &&
        samples.every((sample) => Number.isFinite(sample.verticalG) && Number.isFinite(sample.lateralG)) &&
        Number.isFinite(summary.minG) && Number.isFinite(summary.maxG) && Number.isFinite(summary.maxLateralG);
      const legend = Array.from(document.querySelectorAll('.legend__key')).map((el) => el.textContent.trim());
      const legendOk = ['Vertical G', 'Lateral G', '1 G baseline'].every((label) => legend.includes(label));
      const ariaLabel = canvas.getAttribute('aria-label') || '';
      return {
        rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
        plotLeft,
        plotRight,
        hoverPoints,
        points,
        indices: Object.fromEntries(Object.entries(points).map(([key, value]) => [key, value.index])),
        traceOk,
        legendOk,
        ariaOk: /vertical and lateral G/i.test(ariaLabel) && /1 G baseline/i.test(ariaLabel),
        sampleCount: samples.length,
      };
    });

    if (!chartProbe) {
      record(
        'telemetry chart hover does not interrupt playback',
        'after Test and Play, trusted mousemoves over plot and padding leave animating=true and the playhead advancing',
        'chart probe unavailable',
        false
      );
    } else {
      const hoverStart = await chartPlaybackState();
      for (const point of chartProbe.hoverPoints) {
        await mouseMove(point.x, point.y);
        await sleep(90);
      }
      const hoverEnd = await chartPlaybackState();
      let hoverAdvanced = hoverEnd;
      for (let i = 0; i < 24; i += 1) {
        await sleep(150);
        hoverAdvanced = await chartPlaybackState();
        if (!hoverAdvanced.animating) break;
        if (hoverAdvanced.progress != null && hoverEnd.progress != null && hoverAdvanced.progress > hoverEnd.progress) break;
      }
      record(
        'telemetry chart hover does not interrupt playback',
        'after Test and Play, trusted mousemoves over plot, top/bottom padding and side padding leave animating=true and the playhead advancing',
        `start=${JSON.stringify(hoverStart)} afterHover=${JSON.stringify(hoverEnd)} advanced=${JSON.stringify(hoverAdvanced)} points=${chartProbe.hoverPoints.map((p) => `${p.name}:${Math.round(p.x)},${Math.round(p.y)}:${p.hit}`).join(' ')}`,
        !!(hoverStart.animating && hoverEnd.animating && hoverAdvanced.animating &&
          hoverAdvanced.progress != null && hoverEnd.progress != null && hoverAdvanced.progress > hoverEnd.progress),
        `traceOk=${chartProbe.traceOk} legendOk=${chartProbe.legendOk} ariaOk=${chartProbe.ariaOk} samples=${chartProbe.sampleCount}`
      );

      const indicesOk = ['click', 'dragStart', 'dragEnd', 'touchStart', 'touchEnd']
        .every((key) => Number.isInteger(chartProbe.indices[key])) &&
        chartProbe.indices.dragStart !== chartProbe.indices.dragEnd &&
        chartProbe.indices.touchStart !== chartProbe.indices.touchEnd;
      const pointsHitCanvas = [...chartProbe.hoverPoints, ...Object.values(chartProbe.points)]
        .every((point) => point.hit === 'canvas');
      if (!indicesOk || !pointsHitCanvas) {
        record(
          'telemetry chart click, drag, keyboard and touch scrub playback',
          'trusted click/drag/touch and arrow/Space keys scrub to chart.pick indices and pause or resume playback on the real vertical/lateral G trace',
          `bad probe indices=${JSON.stringify(chartProbe.indices)} hits=${JSON.stringify([...chartProbe.hoverPoints, ...Object.values(chartProbe.points)].map((p) => `${p.name}:${p.hit}`))}`,
          false
        );
      } else {
        const click = chartProbe.points.click;
        await mouseClickAt(click.x, click.y);
        const afterClick = await chartPlaybackState();

        const dragStart = chartProbe.points.dragStart;
        const dragEnd = chartProbe.points.dragEnd;
        await mouseDrag(dragStart.x, dragStart.y, dragEnd.x, dragEnd.y);
        const afterDrag = await chartPlaybackState();

        await pressKey('ArrowRight', 'ArrowRight', 39);
        const afterArrow = await chartPlaybackState();
        await pressKey(' ', 'Space', 32, ' ');
        const afterSpacePlay = await chartPlaybackState();
        await pressKey(' ', 'Space', 32, ' ');
        const afterSpacePause = await chartPlaybackState();

        const touchStart = chartProbe.points.touchStart;
        const touchEnd = chartProbe.points.touchEnd;
        const touch = await touchDrag(touchStart.x, touchStart.y, touchEnd.x, touchEnd.y);
        const afterTouch = await chartPlaybackState();

        const expectedArrow = Math.min(chartProbe.sampleCount - 1, chartProbe.indices.dragEnd + 1);
        const ok = !afterClick.animating && afterClick.progress === chartProbe.indices.click &&
          !afterDrag.animating && afterDrag.progress === chartProbe.indices.dragEnd &&
          !afterArrow.animating && afterArrow.progress === expectedArrow &&
          afterSpacePlay.animating && !afterSpacePause.animating &&
          touch.ok && !afterTouch.animating && afterTouch.progress === chartProbe.indices.touchEnd && afterTouch.focused &&
          chartProbe.traceOk && chartProbe.legendOk && chartProbe.ariaOk;
        record(
          'telemetry chart click, drag, keyboard and touch scrub playback',
          'trusted click/drag/touch and arrow/Space keys scrub to chart.pick indices and pause or resume playback on the real vertical/lateral G trace',
          `click=${JSON.stringify(afterClick)} drag=${JSON.stringify(afterDrag)} arrow=${JSON.stringify(afterArrow)} spacePlay=${JSON.stringify(afterSpacePlay)} spacePause=${JSON.stringify(afterSpacePause)} touch=${JSON.stringify({ result: touch, state: afterTouch })}`,
          ok,
          `expected click=${chartProbe.indices.click} drag=${chartProbe.indices.dragEnd} arrow=${expectedArrow} touch=${chartProbe.indices.touchEnd}; focused=${afterTouch.focused}`
        );
      }
    }

    // --- precise selected-sample force readout ---
    await resetApp(urlArg);
    await clickSelector('[data-action="test"]');
    await evFn(() => document.getElementById('telemetry-canvas')?.scrollIntoView({ block: 'center', behavior: 'instant' }));

    const readoutSnapshot = () => evFn(() => {
      const { progress, rideSamples } = window.__gravityPark;
      const sample = rideSamples?.[progress];
      const el = document.getElementById('sample-readout');
      return {
        progress,
        sample: sample ? { s: sample.s, verticalG: sample.verticalG, lateralG: sample.lateralG } : null,
        text: el?.textContent || '',
        hidden: el?.hidden === true,
        ariaLive: el?.getAttribute('aria-live') || null,
      };
    });

    const scrubToSample = async (target) => {
      const point = await evFn((targetIndex) => {
        const canvas = document.getElementById('telemetry-canvas');
        const { chart } = window.__gravityPark;
        const rect = canvas.getBoundingClientRect();
        const y = Math.round(rect.top + rect.height / 2);
        let nearest = null;
        for (let x = Math.ceil(rect.left); x < rect.right; x++) {
          if (document.elementFromPoint(x, y) !== canvas) continue;
          const index = chart.pick(x);
          if (index == null) continue;
          if (!nearest || Math.abs(index - targetIndex) < Math.abs(nearest.index - targetIndex)) nearest = { x, y, index };
          if (index === targetIndex) break;
        }
        return nearest;
      }, target);
      if (!point || Math.abs(point.index - target) > 6) return null;
      await mouseClickAt(point.x, point.y);
      const clicked = await readoutSnapshot();
      if (clicked.progress !== point.index) return null;
      for (let index = point.index; index < target; index++) await pressKey('ArrowRight', 'ArrowRight', 39);
      for (let index = point.index; index > target; index--) await pressKey('ArrowLeft', 'ArrowLeft', 37);
      return readoutSnapshot();
    };

    const state317 = await scrubToSample(317) || {};
    await pressKey('ArrowLeft', 'ArrowLeft', 37);
    const state316 = await readoutSnapshot();
    const state693 = await scrubToSample(693) || {};

    const sample317Ok = !!state317.sample && state317.progress === 317 &&
      Math.abs(state317.sample.s - 158.5) < 1e-9 &&
      Math.abs(state317.sample.verticalG + 1.123271160051365) < 1e-9 &&
      Math.abs(state317.sample.lateralG) < 1e-12;
    const text317Ok = !state317.hidden && /158\.5\s*m/.test(state317.text) &&
      /-1\.12\s*G\s*vertical/i.test(state317.text) &&
      /\+?0\.00\s*G\s*lateral/i.test(state317.text);
    const sample693Ok = !!state693.sample && state693.progress === 693 &&
      Math.abs(state693.sample.s - 346.5) < 1e-9 &&
      Math.abs(state693.sample.verticalG - 1.6828948800864147) < 1e-9 &&
      Math.abs(state693.sample.lateralG - 0.09261161127985328) < 1e-9;
    const text693Ok = !state693.hidden && /346\.5\s*m/.test(state693.text) &&
      /\+1\.68\s*G\s*vertical/i.test(state693.text) &&
      /\+0\.09\s*G\s*lateral/i.test(state693.text);
    const keyboardOk = state316.progress === 316 && state316.text !== state317.text;
    const ariaOk = state317.ariaLive === 'off';

    record(
      'precise selected-sample force readout (keyboard and pointer)',
      'scrubbing to starter sample 317 and lateral-trace sample 693 shows exact distance, signed vertical G and signed lateral G; keyboard moves update it',
      `317=${JSON.stringify(state317)} 316=${JSON.stringify(state316)} 693=${JSON.stringify(state693)}`,
      !!(sample317Ok && text317Ok && sample693Ok && text693Ok && keyboardOk && ariaOk)
    );

    await clickSelector('[data-action="test"]');
    const resetState = await readoutSnapshot();
    await clickSelector('[data-action="clear"]');
    const clearedState = await readoutSnapshot();
    const staleOk = clearedState.progress === null && clearedState.text === '' && clearedState.hidden &&
      resetState.progress === 0 && !resetState.hidden && /^0\.0 m/.test(resetState.text);
    record(
      'selected-sample force readout clears stale values after edit or test reset',
      'rerunning Test moves the readout back to the first sample, and clearing the track hides it',
      `cleared=${JSON.stringify(clearedState)} reset=${JSON.stringify(resetState)}`,
      staleOk
    );

    // Simulate a cached page shell from before the optional sample readout.
    await resetApp(urlArg);
    const removedReadout = await evFn(() => {
      const readout = document.getElementById('sample-readout');
      if (!readout) return false;
      readout.remove();
      return true;
    });
    const legacyShellTest = await clickSelector('[data-action="test"]');
    const legacyShellRide = await snap();
    record(
      'ride testing still works with a cached shell without the sample readout',
      'a trusted Test still completes, draws the force chart and reports completion with the optional readout absent',
      `removed=${removedReadout} clicked=${legacyShellTest.ok} samples=${legacyShellRide.rideSamples} status="${legacyShellRide.statusText}"`,
      removedReadout && legacyShellTest.ok && legacyShellRide.rideSamples === 885 &&
        legacyShellRide.rideStatus === 'complete' && /test ride: complete/i.test(legacyShellRide.statusText)
    );

  }

  async function groupTurns() {
    // --- explicit left/right turn variants in the builder ---
    // Runs on a clean page and restores a clean page afterwards so the legacy
    // starter-track checks below keep their original coverage.
    await resetApp(urlArg);
    const sTurnStart = await snap();
    const leftIdx = sTurnStart.track.indexOf('curve');
    const rightIdx = leftIdx >= 0 ? sTurnStart.track.indexOf('curve', leftIdx + 1) : -1;
    const turnPalette = await evFn(() => {
      const read = (id) => {
        const b = document.querySelector(`[data-part="${id}"]`);
        if (!b) return null;
        return {
          href: b.querySelector('svg use')?.getAttribute('href') || null,
          label: (b.querySelector('.part-label')?.textContent || '').trim(),
          aria: (b.getAttribute('aria-label') || '').trim(),
        };
      };
      return { left: read('curve-left'), right: read('curve-right') };
    });
    const turnPaletteOk = !!turnPalette.left && turnPalette.left.href === '#icon-part-curve-left' &&
      /left/i.test(turnPalette.left.aria) && !!turnPalette.right &&
      turnPalette.right.href === '#icon-part-curve-right' && /right/i.test(turnPalette.right.aria);

    const stepState = (idx) => evFn((i) => {
      const li = document.querySelector(`#timeline li[data-index="${i}"]`);
      const btn = li?.querySelector('button[data-select-index]');
      return {
        selected: !!li && (li.classList.contains('selected') || li.getAttribute('aria-selected') === 'true'),
        pressed: btn?.getAttribute('aria-pressed') || null,
        text: (btn?.textContent || '').trim(),
      };
    }, idx);

    await clickSelector(`#timeline button[data-select-index="${leftIdx}"]`);
    await sleep(200);
    const selectedLeft = await stepState(leftIdx);
    const cashBeforeLeft = (await snap()).cash;
    const leftClick = await clickSelector('[data-part="curve-left"]');
    await sleep(250);
    const sTurnLeft = await snap();
    const leftStep = await stepState(leftIdx);

    await clickSelector(`#timeline button[data-select-index="${rightIdx}"]`);
    await sleep(200);
    const selectedRight = await stepState(rightIdx);
    const cashBeforeRight = (await snap()).cash;
    const rightClick = await clickSelector('[data-part="curve-right"]');
    await sleep(250);
    const sTurnRight = await snap();
    const rightStep = await stepState(rightIdx);

    record(
      'left/right turn variants replace legacy curves at equal cost',
      'selecting each starter Banked turn step and choosing Left/Right banked turn swaps curve→curve-left and curve→curve-right at 800 € each, so cash is unchanged and the timeline labels follow',
      `palette=${JSON.stringify(turnPalette)} selectedLeft=${JSON.stringify(selectedLeft)} selectedRight=${JSON.stringify(selectedRight)} track[${leftIdx}]=${sTurnLeft.track[leftIdx]} track[${rightIdx}]=${sTurnRight.track[rightIdx]} cash ${sTurnStart.cash}->${cashBeforeLeft}->${sTurnLeft.cash}->${cashBeforeRight}->${sTurnRight.cash} labels="${leftStep.text}" / "${rightStep.text}" clicks=${JSON.stringify([leftClick, rightClick])}`,
      leftIdx >= 0 && rightIdx > leftIdx && turnPaletteOk &&
        selectedLeft.selected && selectedLeft.pressed === 'true' && selectedRight.selected && selectedRight.pressed === 'true' &&
        leftClick.ok && rightClick.ok &&
        sTurnLeft.track[leftIdx] === 'curve-left' && sTurnRight.track[rightIdx] === 'curve-right' &&
        sTurnLeft.cash === cashBeforeLeft && sTurnRight.cash === cashBeforeRight &&
        /left banked turn/i.test(leftStep.text) && /right banked turn/i.test(rightStep.text)
    );

    await clickSelector('[data-action="test"]');
    await sleep(900);
    const sTurnTest = await snap();
    record(
      'explicit left/right turn track completes a test ride',
      'after replacing both starter curves, Test ride still finishes the circuit with samples and all summary metrics',
      `track=${JSON.stringify(sTurnTest.track)} rideStatus=${sTurnTest.rideStatus} samples=${sTurnTest.rideSamples} metrics=${sTurnTest.metricsPopulated}/10 status="${sTurnTest.statusText}"`,
      sTurnTest.track.includes('curve-left') && sTurnTest.track.includes('curve-right') &&
        sTurnTest.rideStatus === 'complete' && sTurnTest.rideSamples > 10 && sTurnTest.metricsPopulated === 10
    );

    await clickSelector('[data-action="share"]');
    await sleep(350);
    const shareState = await evFn(() => ({
      link: window.__gravityPark.lastShareLink || null,
      status: (document.getElementById('status')?.textContent || '').trim(),
    }));
    const shareEnc = shareState.link ? new URL(shareState.link).searchParams.get('track') : null;
    const sharedTurnIds = shareEnc ? decodeTrack(shareEnc) : null;
    await navigate(shareState.link || urlArg);
    await sleep(800);
    const sTurnShare = await snap();
    await evaluate(`(() => { location.reload(); return true; })()`);
    await sleep(1800);
    const sTurnReload = await snap();
    const turnTrack = sTurnRight.track;
    record(
      'shared turn track keeps both explicit variants after reload',
      'Share produces a compact ?track= link that decodes to the same left/right track; opening it previews both variants, and a reload restores the autosaved track with both variants intact',
      `share=${shareEnc} decoded=${JSON.stringify(sharedTurnIds)} preview=${JSON.stringify(sTurnShare.track)} sharedImport=${sTurnShare.sharedImport} reload=${JSON.stringify(sTurnReload.track)} status="${shareState.status}"`,
      !!sharedTurnIds && sharedTurnIds.join() === turnTrack.join() &&
        sharedTurnIds.includes('curve-left') && sharedTurnIds.includes('curve-right') &&
        sTurnShare.track.join() === turnTrack.join() && sTurnShare.sharedImport === true &&
        sTurnReload.track.join() === turnTrack.join() &&
        sTurnReload.track.includes('curve-left') && sTurnReload.track.includes('curve-right')
    );
    await resetApp(urlArg);

  }

  async function groupChartAccessibility() {
    // --- force chart slider semantics: role, value text, keyboard, clearing ---
    await send('Accessibility.enable', {}, sessionId);
    await resetApp(urlArg);
    await setViewport(1440, 900, { dpr: 2 });
    await evFn(() => document.getElementById('telemetry-canvas')?.scrollIntoView({ block: 'center', behavior: 'instant' }));

    const axOf = async (selector) => {
      const r = await send('Runtime.evaluate', { expression: `document.querySelector(${JSON.stringify(selector)})` }, sessionId);
      const objectId = r.result?.result?.objectId;
      if (!objectId) return null;
      const tree = await send('Accessibility.getPartialAXTree', { objectId, fetchRelatives: false }, sessionId);
      const node = tree.result?.nodes?.[0];
      if (!node) return null;
      const prop = (name) => node.properties?.find((p) => p.name === name)?.value?.value ?? null;
      return {
        ignored: !!node.ignored,
        role: node.role?.value ?? null,
        name: node.name?.value ?? null,
        value: node.value?.value ?? null,
        disabled: prop('disabled'),
        valuemin: prop('valuemin'),
        valuemax: prop('valuemax'),
        valuetext: prop('valuetext'),
      };
    };

    const sliderSnapshot = () => evFn(() => {
      const canvas = document.getElementById('telemetry-canvas');
      const readout = document.getElementById('sample-readout');
      const s = window.__gravityPark || {};
      const attr = (name) => canvas?.getAttribute(name) ?? null;
      return {
        progress: Number.isInteger(s.progress) ? s.progress : null,
        samples: Array.isArray(s.rideSamples) ? s.rideSamples.length : 0,
        animating: !!s.animating,
        role: attr('role'),
        tabindex: attr('tabindex'),
        disabled: attr('aria-disabled'),
        min: attr('aria-valuemin'),
        max: attr('aria-valuemax'),
        now: attr('aria-valuenow'),
        text: attr('aria-valuetext'),
        readoutText: readout ? readout.textContent : null,
        readoutHidden: readout ? readout.hidden === true : null,
        readoutLive: readout ? readout.getAttribute('aria-live') : null,
        focused: document.activeElement === canvas,
      };
    });

    const emptySlider = await sliderSnapshot();
    const emptyAx = await axOf('#telemetry-canvas');
    record(
      'force chart exposes an empty disabled slider before a ride is tested',
      'the existing telemetry canvas is role=slider, disabled with index 0 of 0 and no measurement text; the optional readout stays hidden and the AX tree reports a disabled slider',
      `dom=${JSON.stringify(emptySlider)} ax=${JSON.stringify(emptyAx)}`,
      emptySlider.role === 'slider' && emptySlider.disabled === 'true' &&
        emptySlider.tabindex === '-1' && emptySlider.min === '0' &&
        emptySlider.max === '0' && emptySlider.now === '0' &&
        emptySlider.text === 'No ride samples yet' &&
        emptySlider.readoutHidden === true && emptySlider.readoutText === '' &&
        emptyAx?.role === 'slider' && emptyAx.disabled === true && emptyAx.value === 0
    );

    await clickSelector('[data-action="test"]');
    await sleep(900);
    const testedSlider = await sliderSnapshot();
    const testedAx = await axOf('#telemetry-canvas');
    const testedSample = await evFn(() => {
      const s = window.__gravityPark;
      const sample = s.rideSamples?.[s.progress];
      return sample ? { s: sample.s, verticalG: sample.verticalG, lateralG: sample.lateralG } : null;
    });
    const sampleTextShape = /^\d+(?:\.\d+)? m · [+-]\d+\.\d{2} G vertical · [+-]\d+\.\d{2} G lateral$/;
    record(
      'force chart slider exposes the selected sample as its value',
      'after Test, role=slider has min/max/now by sample index, aria-valuetext exactly equals the visible readout (distance, signed vertical and lateral G), and the AX tree reports the same range and numeric value',
      `dom=${JSON.stringify(testedSlider)} sample=${JSON.stringify(testedSample)} ax=${JSON.stringify(testedAx)}`,
      testedSlider.samples > 10 && testedSlider.progress === 0 && testedSlider.disabled === null &&
        testedSlider.tabindex === '0' && testedSlider.min === '0' &&
        testedSlider.max === String(testedSlider.samples - 1) && testedSlider.now === '0' &&
        sampleTextShape.test(testedSlider.text || '') &&
        testedSlider.text === testedSlider.readoutText && testedSlider.readoutHidden === false &&
        testedSlider.readoutLive === 'off' && !!testedSample &&
        (testedSlider.text || '').startsWith(`${testedSample.s.toFixed(1)} m`) &&
        testedAx?.role === 'slider' && testedAx.disabled === null && testedAx.value === 0 &&
        testedAx.valuemin === 0 && testedAx.valuemax === testedSlider.samples - 1,
      `AX valuetext=${JSON.stringify(testedAx?.valuetext)} is not surfaced for ARIA sliders by this Chromium CDP build; the DOM aria-valuetext is asserted to equal the visible readout exactly.`
    );

    const chartRect = await rectOf('#telemetry-canvas');
    await mouseClickAt(chartRect.x, chartRect.y);
    const keyboardBase = await sliderSnapshot();
    await pressKey('ArrowRight', 'ArrowRight', 39);
    const afterRight = await sliderSnapshot();
    await pressKey('ArrowUp', 'ArrowUp', 38);
    const afterUp = await sliderSnapshot();
    await pressKey('ArrowLeft', 'ArrowLeft', 37);
    const afterLeft = await sliderSnapshot();
    await pressKey('ArrowDown', 'ArrowDown', 40);
    const afterDown = await sliderSnapshot();
    await pressKey('ArrowRight', 'ArrowRight', 39, undefined, 8);
    const afterShiftRight = await sliderSnapshot();
    await pressKey('Home', 'Home', 36);
    const afterHome = await sliderSnapshot();
    await pressKey('End', 'End', 35);
    const afterEnd = await sliderSnapshot();
    await pressKey('PageUp', 'PageUp', 33);
    const afterPageUp = await sliderSnapshot();
    await pressKey('PageDown', 'PageDown', 34);
    const afterPageDown = await sliderSnapshot();
    const keyBase = keyboardBase.progress;
    const keyCount = keyboardBase.samples;
    const afterKeys = [afterRight, afterUp, afterLeft, afterDown, afterShiftRight, afterHome, afterEnd, afterPageUp, afterPageDown];
    record(
      'force chart slider follows Slider APG keyboard semantics',
      'Right/Up increase, Left/Down decrease, Shift+Arrow keeps the existing 10-sample step, Home/End jump to the ends, and PageUp/PageDown keep their 10-sample steps; aria-valuenow and aria-valuetext track each move exactly',
      `base=${keyBase}/${keyCount} right=${afterRight.progress} up=${afterUp.progress} left=${afterLeft.progress} down=${afterDown.progress} shiftRight=${afterShiftRight.progress} home=${afterHome.progress} end=${afterEnd.progress} pageUp=${afterPageUp.progress} pageDown=${afterPageDown.progress}`,
      keyboardBase.focused && Number.isInteger(keyBase) && keyBase > 10 && keyBase < keyCount - 20 &&
        afterRight.progress === keyBase + 1 && afterRight.now === String(keyBase + 1) &&
        afterUp.progress === keyBase + 2 && afterUp.now === String(keyBase + 2) &&
        afterLeft.progress === keyBase + 1 && afterLeft.now === String(keyBase + 1) &&
        afterDown.progress === keyBase && afterDown.now === String(keyBase) &&
        afterShiftRight.progress === Math.min(keyCount - 1, keyBase + 10) &&
        afterShiftRight.now === String(Math.min(keyCount - 1, keyBase + 10)) &&
        afterHome.progress === 0 && afterHome.now === '0' &&
        afterEnd.progress === keyCount - 1 && afterEnd.now === String(keyCount - 1) &&
        afterPageUp.progress === Math.max(0, keyCount - 11) && afterPageUp.now === String(Math.max(0, keyCount - 11)) &&
        afterPageDown.progress === keyCount - 1 && afterPageDown.now === String(keyCount - 1) &&
        afterKeys.every((s) => s.text === s.readoutText && !s.animating)
    );

    await evFn(() => {
      const chart = window.__gravityPark.chart;
      const original = chart.draw;
      let count = 0;
      chart.draw = (...drawArgs) => { count++; return original(...drawArgs); };
      window.__chartDrawProbe = { count: () => count, restore: () => { chart.draw = original; } };
    });
    const drawCount = () => evFn(() => window.__chartDrawProbe.count());
    const drawsBeforeClick = await drawCount();
    await mouseClickAt(chartRect.x, chartRect.y);
    const drawsAfterClick = await drawCount();
    await mouseClickAt(chartRect.x, chartRect.y);
    const drawsAfterSameClick = await drawCount();
    await pressKey('Home', 'Home', 36);
    const drawsAfterHome = await drawCount();
    await pressKey(' ', 'Space', 32, ' ');
    await sleep(600);
    const drawsDuringPlayback = await drawCount();
    await pressKey(' ', 'Space', 32, ' ');
    const drawsAtPause = await drawCount();
    await sleep(400);
    const drawsAfterPause = await drawCount();
    await evFn(() => window.__chartDrawProbe.restore());
    record(
      'force chart redraws only when the selected sample changes',
      'a repeated click on the same sample and starting playback at the current sample keep the cached draw, while a new sample and playback frames redraw it and pausing stops the redraws',
      `before=${drawsBeforeClick} click=${drawsAfterClick} sameClick=${drawsAfterSameClick} home=${drawsAfterHome} playback=${drawsDuringPlayback} pause=${drawsAtPause} settled=${drawsAfterPause}`,
      drawsAfterClick > drawsBeforeClick &&
        drawsAfterSameClick === drawsAfterClick &&
        drawsAfterHome === drawsAfterSameClick + 1 &&
        drawsDuringPlayback > drawsAfterHome &&
        drawsAfterPause === drawsAtPause
    );

    await pressKey('Home', 'Home', 36);
    const playAnchor = await sliderSnapshot();
    await pressKey(' ', 'Space', 32, ' ');
    const playStart = await sliderSnapshot();
    await sleep(800);
    const playMid = await sliderSnapshot();
    await pressKey(' ', 'Space', 32, ' ');
    const playPaused = await sliderSnapshot();
    record(
      'playback does not churn the focused slider value every frame',
      'while playback advances the sample index, aria-valuenow/valuetext stay at the last chosen sample (no per-frame announcements); pausing resyncs them to the current sample',
      `anchor=${JSON.stringify(playAnchor)} start=${JSON.stringify(playStart)} mid=${JSON.stringify(playMid)} paused=${JSON.stringify(playPaused)}`,
      playAnchor.progress === 0 && playAnchor.now === '0' &&
        playStart.animating && playStart.now === '0' && playStart.text === playAnchor.text &&
        playMid.animating && playMid.progress > playAnchor.progress &&
        playMid.now === '0' && playMid.text === playAnchor.text &&
        !playPaused.animating && playPaused.progress >= playMid.progress &&
        playPaused.now === String(playPaused.progress) && playPaused.text === playPaused.readoutText
    );

    await shot('force-slider-accessibility-desktop');
    await setViewport(390, 844, { dpr: 2 });
    const phoneChart = await rectOf('#telemetry-canvas', 'center');
    await tapAt(Math.round(phoneChart.x), Math.round(phoneChart.y));
    await pressKey('ArrowDown', 'ArrowDown', 40);
    await shot('force-slider-accessibility-mobile');

    await clickSelector('[data-action="clear"]');
    await sleep(150);
    const clearedSlider = await sliderSnapshot();
    const clearedAx = await axOf('#telemetry-canvas');
    record(
      'force chart slider clears selected values when the track is edited',
      'clearing the track invalidates the ride: the slider becomes disabled, drops its sample range and stale distance/G text, and the AX tree reports a disabled slider with no stale measurement',
      `dom=${JSON.stringify(clearedSlider)} ax=${JSON.stringify(clearedAx)}`,
      clearedSlider.progress === null && clearedSlider.samples === 0 &&
        clearedSlider.disabled === 'true' && clearedSlider.tabindex === '-1' &&
        clearedSlider.min === '0' && clearedSlider.max === '0' && clearedSlider.now === '0' &&
        clearedSlider.text === 'No ride samples yet' &&
        !/ G (vertical|lateral)/.test(clearedSlider.text || '') &&
        clearedSlider.readoutHidden === true && clearedSlider.readoutText === '' &&
        clearedAx?.role === 'slider' && clearedAx.disabled === true && clearedAx.value === 0
    );
    await setViewport(1366, 900);
  }

  async function groupTimeline() {
    // --- closed route rejects appends (starter ends with station) ---
    await resetApp(urlArg);
    const sStart = await snap();
    await clickSelector('[data-part="hill"]');
    await sleep(200);
    const sClosed = await snap();
    record(
      'closed route rejects part append',
      'clicking a paid part while the route ends at a station is rejected with guidance and changes nothing',
      `track ${sStart.track.length}->${sClosed.track.length}, cash ${sStart.cash}->${sClosed.cash}, status="${sClosed.statusText}"`,
      sClosed.track.length === sStart.track.length && sClosed.cash === sStart.cash && sClosed.statusText.length > 0
    );

    // --- remove final station via timeline UI, then paid append + undo/redo ---
    const lastIdx = sStart.track.length - 1;
    const rm = await clickSelector(`#timeline button[data-action="remove"][data-index="${lastIdx}"]`);
    await sleep(250);
    const sOpen = await snap();
    const routeOpen = sOpen.track.length === sStart.track.length - 1 && sOpen.track[sOpen.track.length - 1] !== 'station';
    // hill costs 600
    const cashBeforeAdd = sOpen.cash;
    await clickSelector('[data-part="hill"]');
    await sleep(250);
    const sAdd = await snap();
    const addOk = sAdd.track.length === sOpen.track.length + 1 && sAdd.cash === round2(cashBeforeAdd - 600);
    await clickSelector('[data-action="undo"]');
    await sleep(250);
    const sUndo = await snap();
    const undoOk = sUndo.cash === sOpen.cash && sUndo.track.length === sOpen.track.length && sUndo.track.join() === sOpen.track.join();
    await clickSelector('[data-action="redo"]');
    await sleep(250);
    const sRedo = await snap();
    const redoOk = sRedo.cash === sAdd.cash && sRedo.track.join() === sAdd.track.join();
    record(
      'timeline remove reopens route and paid append spends cash',
      `remove button on last step drops the closing station (refund), then clicking Air-time hill appends it for 600 €`,
      `remove click=${JSON.stringify(rm)} track ${sStart.track.length}->${sOpen.track.length} cash ${sStart.cash}->${sOpen.cash}; append cash ${cashBeforeAdd}->${sAdd.cash} len ${sAdd.track.length}`,
      rm.ok && routeOpen && addOk,
      `status="${sAdd.statusText}"`
    );
    record(
      'funding: undo restores cash, redo reapplies cost',
      'undo after a paid append restores pre-add cash and track; redo reapplies part and cost exactly',
      `undo cash=${sUndo.cash} len=${sUndo.track.length} (want ${sOpen.cash}/${sOpen.track.length}); redo cash=${sRedo.cash} len=${sRedo.track.length} trackTail=${sRedo.track.slice(-2).join(',')} (want ${sAdd.cash}/${sAdd.track.length})`,
      undoOk && redoOk
    );

    // --- paid edits keep cash, Finance Other and profit in step through reload ---
    await resetApp(urlArg);
    const ledgerStart = await snap();
    const ledgerLastIndex = ledgerStart.track.length - 1;
    const ledgerMoney = (value) => round2(Number.parseFloat(value));
    await clickSelector(`#timeline button[data-action="remove"][data-index="${ledgerLastIndex}"]`);
    await sleep(250);
    const ledgerRemoved = await snap();
    await clickSelector('[data-action="undo"]');
    await sleep(250);
    const ledgerUndone = await snap();
    await clickSelector('[data-action="redo"]');
    await sleep(250);
    const ledgerRedone = await snap();
    await clickSelector('[data-part="brake"]');
    await sleep(250);
    const ledgerBrake = await snap();
    await evaluate(`(() => { location.reload(); return true; })()`);
    await sleep(1800);
    const ledgerReload = await snap();
    const ledgerSteps = [
      ['start', ledgerStart, 0],
      ['remove closing station', ledgerRemoved, 1200],
      ['undo', ledgerUndone, 0],
      ['redo', ledgerRedone, 1200],
      ['append brake', ledgerBrake, 800],
      ['reload', ledgerReload, 800],
    ];
    const ledgerOk = ledgerSteps.every(([, step, net]) =>
      step.cash === round2(ledgerStart.cash + net) &&
      ledgerMoney(step.ledger.other) === -net &&
      ledgerMoney(step.ledger.profit) === net
    ) && ledgerReload.track.join() === ledgerBrake.track.join();
    record(
      'paid edits book cash, Other and profit together through undo, redo and reload',
      'removing the closing station refunds 1200 into Other, undo and redo reverse it exactly, appending a 400 brake nets 800, and reload keeps the same track, cash and ledger',
      ledgerSteps.map(([label, step]) => `${label}: cash=${step.cash} other=${step.ledger.other} profit=${step.ledger.profit}`).join('; '),
      ledgerOk
    );

    const timelineFocus = () => evFn(() => {
      const button = document.activeElement;
      return {
        inTimeline: !!button?.closest('#timeline'),
        index: button?.dataset.selectIndex ?? button?.dataset.index ?? null,
        label: button?.getAttribute('aria-label') ?? null,
      };
    });
    await resetApp(urlArg);
    const focusTrack = ['station', 'launch', 'hill', 'brake', 'station'];
    const focusUrl = new URL(urlArg);
    focusUrl.searchParams.set('track', encodeTrack(focusTrack));
    await navigate(focusUrl.toString());
    await evFn(() => document.querySelector('#timeline [data-select-index="2"]')?.focus());
    await pressEnter();
    const selectedStep = await snap();
    const selectedFocus = await timelineFocus();
    await pressKey('Delete', 'Delete', 46);
    const deletedStep = await snap();
    const deleteFocus = await timelineFocus();
    record(
      'timeline Enter keeps focus on the selected step so Delete can remove it',
      'Enter keeps step 3 focused; Delete removes the hill, settles the preview at €5300 and focuses the brake now at step 3',
      `selected=${JSON.stringify(selectedFocus)} status="${selectedStep.statusText}" track=${deletedStep.track.join()} cash=${deletedStep.cash} after=${JSON.stringify(deleteFocus)}`,
      selectedFocus.inTimeline && selectedFocus.index === '2' && /air-time hill/i.test(selectedFocus.label) &&
        /press Delete to remove it/i.test(selectedStep.statusText) &&
        deletedStep.track.join() === 'station,launch,brake,station' && deletedStep.cash === 5300 &&
        deleteFocus.inTimeline && deleteFocus.index === '2' && /brake/i.test(deleteFocus.label)
    );

    await resetApp(urlArg);
    const lastRemovableUrl = new URL(urlArg);
    lastRemovableUrl.searchParams.set('track', encodeTrack(['station', 'hill']));
    await navigate(lastRemovableUrl.toString());
    await evFn(() => document.querySelector('#timeline button[data-action="remove"][data-index="1"]')?.focus());
    await pressEnter();
    const afterRemove = await snap();
    const finalFocus = await timelineFocus();
    await pressKey('Delete', 'Delete', 46);
    const protectedStation = await snap();
    record(
      'removing the last removable step focuses and protects the initial station',
      'activating the last Remove button refunds the route down to one station, focuses that station, and Delete leaves it and cash untouched',
      `track=${afterRemove.track.join()} focus=${JSON.stringify(finalFocus)} cash=${afterRemove.cash}→${protectedStation.cash} status="${protectedStation.statusText}"`,
      afterRemove.track.join() === 'station' && afterRemove.cash === 8700 &&
        finalFocus.inTimeline && finalFocus.index === '0' && /select step 1, station/i.test(finalFocus.label) &&
        protectedStation.track.join() === 'station' && protectedStation.cash === afterRemove.cash &&
        /keep the initial station/i.test(protectedStation.statusText)
    );

    const removeFocusUrl = new URL(urlArg);
    removeFocusUrl.searchParams.set('track', encodeTrack(['station', 'drop', 'hill', 'brake', 'station']));
    await resetApp(urlArg);
    await navigate(removeFocusUrl.toString());
    await evFn(() => document.querySelector('#timeline [data-select-index="1"]')?.focus());
    await pressEnter();
    const beforeDelete = (await snap()).statusText;
    for (let tab = 0; tab < 5; tab += 1) await pressKey('Tab', 'Tab', 9);
    const removeFocus = await timelineFocus();
    await pressKey('Delete', 'Delete', 46);
    const afterDelete = await snap();
    const deleteSave = await savedState();
    const persistedOther = await evFn(() => JSON.parse(localStorage.getItem('gravity-park.save'))?.state?.park?.ledger?.other);
    const nextFocus = await timelineFocus();
    record(
      'Delete on a focused Remove button removes its own step',
      'while Drop is selected, Tab reaches Remove step 4 and Delete removes the brake, settles the paid save, and focuses Remove step 4, Station',
      `before="${beforeDelete}" focus=${JSON.stringify(removeFocus)} track=${afterDelete.track} cash=${afterDelete.cash} other=${afterDelete.ledger.other} savedOther=${persistedOther} after=${JSON.stringify(nextFocus)}`,
      beforeDelete.includes('Selected step 2') && removeFocus.label === 'Remove step 4, Brake run' &&
        afterDelete.track.join() === 'station,drop,hill,station' && afterDelete.cash === 6200 &&
        ledgerMoney(afterDelete.ledger.other) === -3700 && ledgerMoney(afterDelete.ledger.profit) === 3700 &&
        deleteSave?.track.join() === afterDelete.track.join() && deleteSave.cash === 6200 && persistedOther === -3700 &&
        nextFocus.inTimeline && nextFocus.label === 'Remove step 4, Station'
    );

    await resetApp(urlArg);
    await navigate(removeFocusUrl.toString());
    await evFn(() => document.querySelector('#timeline button[data-action="remove"][data-index="2"]')?.focus());
    const backspaceFocus = await timelineFocus();
    const selectedBeforeBackspace = await evFn(() => window.__gravityPark.selectedPartIndex);
    await pressKey('Backspace', 'Backspace', 8);
    const afterBackspace = await snap();
    record(
      'Backspace on a focused Remove button works without a selected step',
      'with no selected step, Backspace on Remove step 3 removes the hill and settles cash and Other',
      `focus=${JSON.stringify(backspaceFocus)} selected=${selectedBeforeBackspace} track=${afterBackspace.track} cash=${afterBackspace.cash} other=${afterBackspace.ledger.other}`,
      selectedBeforeBackspace === null && backspaceFocus.label === 'Remove step 3, Air-time hill' &&
        afterBackspace.track.join() === 'station,drop,brake,station' && afterBackspace.cash === 6400 &&
        ledgerMoney(afterBackspace.ledger.other) === -3900
    );

  }

  async function groupDialogHistory() {
    // Real repro: Clear track, open How to play, press Ctrl+Z while the modal
    // Close button has focus. Undo/redo must not mutate the paid track behind
    // the dialog; Escape must still close it natively; undo works after close.
    await resetApp(urlArg);
    const starter = await snap();
    const rawSave = () => evFn(() => localStorage.getItem('gravity-park.save'));
    const dialogState = () => evFn(() => {
      const d = document.getElementById('help-dialog');
      const active = document.activeElement;
      return {
        open: !!d?.open,
        activeAction: active?.dataset?.action || null,
        activeId: active?.id || null,
        activeInDialog: !!(d && active && d.contains(active)),
      };
    });

    const clearClick = await clickSelector('[data-action="clear"]');
    const cleared = await snap();
    const clearedSave = await rawSave();
    record(
      'clear track leaves one station and refunds to 8700 €',
      'trusted Clear track on a fresh game leaves only the station and cash at 8700 €',
      `click=${JSON.stringify(clearClick)} track=${JSON.stringify(cleared.track)} cash=${cleared.cash} saveBytes=${(clearedSave || '').length}`,
      clearClick.ok && cleared.track.length === 1 && cleared.track[0] === 'station' && cleared.cash === 8700 && typeof clearedSave === 'string' && clearedSave.includes('"cash":8700')
    );

    const helpClick = await clickSelector('[data-action="help"]');
    await sleep(200);
    const opened = await dialogState();
    const beforeKey = await snap();
    const beforeKeySave = await rawSave();

    await pressKey('z', 'KeyZ', 90, undefined, 2);
    await sleep(200);
    const afterUndoKey = await snap();
    const afterUndoKeySave = await rawSave();
    const afterUndoDialog = await dialogState();
    record(
      'Ctrl+Z does not undo while the How to play dialog is open',
      'while the modal Close button is focused, Ctrl+Z leaves the cleared track, cash and save unchanged and leaves the dialog open',
      `helpClick=${JSON.stringify(helpClick)} opened=${JSON.stringify(opened)} before=${JSON.stringify({ track: beforeKey.track, cash: beforeKey.cash, saveBytes: (beforeKeySave || '').length })} after=${JSON.stringify({ track: afterUndoKey.track, cash: afterUndoKey.cash, saveBytes: (afterUndoKeySave || '').length })} dialog=${JSON.stringify(afterUndoDialog)}`,
      helpClick.ok && opened.open && opened.activeAction === 'close-help' && opened.activeInDialog &&
        beforeKey.track.length === 1 && beforeKey.track[0] === 'station' && beforeKey.cash === 8700 &&
        afterUndoKey.track.length === 1 && afterUndoKey.track[0] === 'station' && afterUndoKey.cash === 8700 &&
        afterUndoKeySave === beforeKeySave && afterUndoDialog.open
    );

    await pressKey('Escape', 'Escape', 27);
    await sleep(200);
    const afterEscape = await dialogState();
    record(
      'Escape closes the How to play dialog without being prevented',
      'pressing Escape closes the native modal dialog',
      `dialog=${JSON.stringify(afterEscape)}`,
      afterEscape.open === false
    );

    const beforePostCloseUndo = await snap();
    await pressKey('z', 'KeyZ', 90, undefined, 2);
    await sleep(250);
    const afterUndo = await snap();
    const afterUndoSave = await rawSave();
    record(
      'Ctrl+Z undoes the cleared track after the dialog closes',
      'after the dialog closes, Ctrl+Z restores the starter track and starter cash from the cleared state',
      `before=${JSON.stringify({ track: beforePostCloseUndo.track, cash: beforePostCloseUndo.cash })} after=${JSON.stringify({ track: afterUndo.track, cash: afterUndo.cash })} saveHas8700=${(afterUndoSave || '').includes('"cash":8700')} saveHas2500=${(afterUndoSave || '').includes('"cash":2500')}`,
      beforePostCloseUndo.track.length === 1 && beforePostCloseUndo.cash === 8700 &&
        afterUndo.track.join() === starter.track.join() && afterUndo.cash === starter.cash &&
        typeof afterUndoSave === 'string' && afterUndoSave.includes('"cash":2500') && !afterUndoSave.includes('"cash":8700')
    );

    // Redo is now available (undo restored starter). Open dialog and prove the
    // same guard blocks redo; then close and prove redo works.
    const helpClick2 = await clickSelector('[data-action="help"]');
    await sleep(200);
    const opened2 = await dialogState();
    const beforeRedoKey = await snap();
    const beforeRedoSave = await rawSave();
    await pressKey('y', 'KeyY', 89, undefined, 2);
    await sleep(200);
    const afterRedoKey = await snap();
    const afterRedoKeySave = await rawSave();
    const afterRedoDialog = await dialogState();
    record(
      'Ctrl+Y does not redo while the How to play dialog is open',
      'while the modal dialog is focused, Ctrl+Y leaves the restored starter track, cash and save unchanged and leaves the dialog open',
      `helpClick=${JSON.stringify(helpClick2)} opened=${JSON.stringify(opened2)} before=${JSON.stringify({ track: beforeRedoKey.track, cash: beforeRedoKey.cash })} after=${JSON.stringify({ track: afterRedoKey.track, cash: afterRedoKey.cash })} dialog=${JSON.stringify(afterRedoDialog)}`,
      helpClick2.ok && opened2.open && opened2.activeAction === 'close-help' && opened2.activeInDialog &&
        afterRedoKey.track.join() === starter.track.join() && afterRedoKey.cash === starter.cash &&
        afterRedoKeySave === beforeRedoSave && afterRedoDialog.open
    );

    await pressKey('Escape', 'Escape', 27);
    await sleep(200);
    const afterEscape2 = await dialogState();
    await pressKey('y', 'KeyY', 89, undefined, 2);
    await sleep(250);
    const afterRedo = await snap();
    const afterRedoSave = await rawSave();
    record(
      'Ctrl+Y redoes after the dialog closes',
      'after Escape closes the dialog, Ctrl+Y reapplies the cleared track and refunded cash',
      `dialogClosed=${JSON.stringify(afterEscape2)} track=${JSON.stringify(afterRedo.track)} cash=${afterRedo.cash} saveHas8700=${(afterRedoSave || '').includes('"cash":8700')}`,
      afterEscape2.open === false &&
        afterRedo.track.length === 1 && afterRedo.track[0] === 'station' && afterRedo.cash === 8700 &&
        typeof afterRedoSave === 'string' && afterRedoSave.includes('"cash":8700')
    );
  }

  async function groupSaveQuota() {
    await resetApp(urlArg);
    const lastIndex = (await snap()).track.length - 1;
    await clickSelector(`#timeline button[data-action="remove"][data-index="${lastIndex}"]`);
    await clickSelector('[data-part="loop"]');
    const paid = await snap();
    const rawSave = () => evFn(() => localStorage.getItem('gravity-park.save'));
    const saved = await rawSave();
    const quotaKey = 'gravity-park.regression.quota';
    const quota = await evFn((key) => {
      let fits = 0;
      let exceeds = 16 * 1024 * 1024;
      let error = null;
      while (exceeds - fits > 1) {
        const length = Math.floor((fits + exceeds) / 2);
        try {
          localStorage.setItem(key, 'x'.repeat(length));
          fits = length;
        } catch (failure) {
          error = failure.name;
          exceeds = length;
        }
      }
      return { error, filled: localStorage.getItem(key)?.length, fits };
    }, quotaKey);
    if (paid.cash !== 2200 || !saved || quota.error !== 'QuotaExceededError' || quota.filled !== quota.fits) {
      throw new Error(`Could not prepare the paid park at the real storage quota: cash=${paid.cash} ${JSON.stringify(quota)}`);
    }

    const purchase = '[data-part="launch"]';
    const warning = "Park changes couldn't be saved. Keep this tab open, check browser storage, then make another change to retry.";
    const charge = 'Launch added for 1800.00 €.';
    await clickSelector(purchase);
    const failed = await snap();
    const sameAfterFailure = saved === await rawSave();
    record(
      'a real quota failure keeps the paid edit in memory and discloses the failed autosave',
      'the Launch costs 1800 in memory, the old save stays byte-identical, and the status shows the charge and failed save',
      `quota=${JSON.stringify(quota)} cash=${paid.cash}->${failed.cash} sameSave=${sameAfterFailure} status=${JSON.stringify(failed.statusText)}`,
      failed.cash === 400 && failed.track.join() === [...paid.track, 'launch'].join() && sameAfterFailure &&
        failed.statusText === `${charge} ${warning}`
    );
    await setViewport(1440, 900, { dpr: 2 });
    await shot('save-quota-desktop');
    await setViewport(390, 844, { dpr: 2, mobile: true });
    await evFn(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await shot('save-quota-mobile');
    await setViewport(1366, 900);

    const preview = new URL(urlArg);
    preview.searchParams.set('track', '1shs');
    await navigate(preview.toString());
    await clickSelector('[data-action="test"]');
    const previewTest = await snap();
    const sameAfterPreview = saved === await rawSave();
    await clickSelector('[data-action="return-to-my-park"]');
    await sleep(750);
    const restored = await snap();
    record(
      'the full storage quota leaves free previews warning-free and the prior paid park restorable',
      'Test in the unpaid preview keeps the prior save, and Return restores the original track and balance from it',
      `preview=${previewTest.sharedImport} status=${JSON.stringify(previewTest.statusText)} sameSave=${sameAfterPreview} restoredCash=${restored.cash}`,
      previewTest.sharedImport && previewTest.statusText === 'Test ride: rollback.' && sameAfterPreview &&
        !restored.sharedImport && restored.cash === paid.cash && restored.track.join() === paid.track.join() && saved === await rawSave()
    );

    await clickSelector(purchase);
    const failedAgain = await snap();
    await evFn((key) => localStorage.removeItem(key), quotaKey);
    await clickSelector('[data-part="brake"]');
    const savedAgain = await snap();
    const recovered = await rawSave();
    await send('Page.reload', {}, sessionId);
    await sleep(750);
    const reloaded = await snap();
    record(
      'the next successful autosave clears the warning and persists both edits',
      'after freeing storage, paying for Brake saves the current track and cash, restores the plain receipt, and reloads the new save',
      `before=${JSON.stringify(failedAgain.statusText)} after=${JSON.stringify(savedAgain.statusText)} cash=${savedAgain.cash} reloaded=${reloaded.track.join()}`,
      failedAgain.statusText === `${charge} ${warning}` && savedAgain.statusText === 'Brake run added for 400.00 €.' &&
        savedAgain.cash === 0 && savedAgain.track.join() === [...paid.track, 'launch', 'brake'].join() &&
        recovered != null && recovered !== saved && recovered === await rawSave() &&
        reloaded.cash === savedAgain.cash && reloaded.track.join() === savedAgain.track.join()
    );
  }

  async function groupStarterDay() {
    // --- starter track: test, open, advance day ---
    await resetApp(urlArg);
    await clickSelector('[data-action="test"]');
    await sleep(700);
    const sTest = await snap();
    record(
      'test ride populates all summary metrics',
      'after Test ride, every [data-metric] shows a numeric value and ride status is recorded',
      `rideStatus=${sTest.rideStatus} samples=${sTest.rideSamples} metrics=${sTest.metricsPopulated}/10 status="${sTest.statusText}"`,
      sTest.rideStatus != null && sTest.rideSamples > 10 && sTest.metricsPopulated === 10
    );
    const starterEstimate = await gridEstimate();
    record(
      'starter ride estimate reports capacity included',
      'a complete tested ride under the 60 kW peak allowance shows its 40.9 kW peak and that capacity is included',
      `estimate="${starterEstimate.text}" hidden=${starterEstimate.hidden}`,
      !starterEstimate.hidden && starterEstimate.text === 'Grid peak 40.9 kW · capacity included'
    );
    await clickSelector('[data-action="open"]');
    await sleep(300);
    const sOpened = await snap();
    const wearBefore = sOpened.wear;
    await clickSelector('[data-action="next-day"]');
    await sleep(400);
    const sDay = await snap();
    const ledgerVals = Object.values(sDay.ledger).filter((v) => v && v !== '—' && !v.startsWith('0.00'));
    record(
      'park open + next day produces guests, revenue, wear and costs',
      'opening the tested park and advancing a day yields guests>0, revenue>0 in the ledger, increased wear, and nonzero energy/maintenance costs',
      `open=${sOpened.open} day ${sOpened.day}->${sDay.day} guests=${sDay.guests} cash ${sOpened.cash}->${sDay.cash} wear ${wearBefore}->${sDay.wear} ledger=${JSON.stringify(sDay.ledger)} scenario="${sDay.scenarioText.slice(0, 90)}"`,
      sOpened.open === true && sDay.guests > 0 && sDay.day === sOpened.day + 1 &&
        parseFloat(sDay.ledger.revenue) > 0 && sDay.wear > wearBefore &&
        (parseFloat(sDay.ledger.energy) > 0 || parseFloat(sDay.ledger.maintenance) > 0),
      `status="${sDay.statusText}"`
    );
    await shot('reg-park-day');

    // --- reload preserves open park ---
    const readRawSave = () => evFn(() => localStorage.getItem('gravity-park.save'));
    const saveBeforeReload = await readRawSave();
    await send('Page.reload', {}, sessionId);
    await sleep(1800);
    const sReload = await snap();
    const sameSave = saveBeforeReload !== null && saveBeforeReload === await readRawSave();
    record(
      'reload preserves open park state',
      'reload acknowledges an open park and restores the same tested track, finances, guests, day and raw save',
      `day=${sReload.day} guests=${sReload.guests} cash=${sReload.cash} ride=${sReload.rideStatus} samples=${sReload.rideSamples} open=${sReload.open} sameSave=${sameSave} status="${sReload.statusText}"`,
      sReload.open === true && sReload.day === sDay.day && sReload.guests === sDay.guests && sReload.cash === sDay.cash && sReload.track.join() === sDay.track.join() &&
        sReload.rideStatus === 'complete' && sReload.rideSamples === sTest.rideSamples && sameSave &&
        JSON.stringify(sReload.ledger) === JSON.stringify(sDay.ledger) && sReload.statusText === 'Saved park restored. The park is open.'
    );

    for (const [label, encoded] of [['invalid', 'invalid-link'], ['empty', '']]) {
      const link = new URL(urlArg);
      link.searchParams.set('track', encoded);
      link.searchParams.set('keep', '1');
      link.hash = 'frag';
      await navigate(link.toString());
      const restored = await snap();
      const sameSave = saveBeforeReload !== null && saveBeforeReload === await readRawSave();
      const actualUrl = await evFn(() => location.href);
      record(
        `${label} shared link keeps its warning while restoring the saved open park`,
        'the invalid link warning is visible, the query and fragment stay intact, and the open park still uses the same save and tested track',
        `open=${restored.open} preview=${restored.sharedImport} sameSave=${sameSave} url=${actualUrl} status="${restored.statusText}"`,
        restored.open && !restored.sharedImport && sameSave && actualUrl === link.toString() &&
          restored.track.join() === sDay.track.join() && restored.rideSamples === sDay.rideSamples &&
          restored.statusText === 'The shared track link is invalid or unsupported.'
      );
    }
    await setViewport(1440, 900, { dpr: 2 });
    await shot('empty-shared-link-desktop');
    await setViewport(390, 844, { dpr: 2, mobile: true });
    await shot('empty-shared-link-mobile');
    await setViewport(1366, 900);
    await navigate(urlArg);

    // --- edit invalidates stale open/test state; replace + retest ---
    const lastIdx2 = sReload.track.length - 1;
    await clickSelector(`#timeline button[data-action="remove"][data-index="${lastIdx2}"]`);
    await sleep(300);
    const sEdited = await snap();
    const invalidated = sEdited.open === false && sEdited.rideStatus == null && sEdited.rideSamples === 0;
    record(
      'edit invalidates stale test/open state',
      'removing the closing station via the timeline closes the park and clears ride test state',
      `open ${sReload.open}->${sEdited.open} rideStatus ${sReload.rideStatus}->${sEdited.rideStatus} samples=${sEdited.rideSamples} trackLen=${sEdited.track.length} status="${sEdited.statusText}"`,
      invalidated
    );

    // replace last step (index len-1) with brake via timeline select + palette click
    const repIdx = sEdited.track.length - 1;
    const oldPart = sEdited.track[repIdx];
    await clickSelector(`#timeline button[data-select-index="${repIdx}"]`);
    await sleep(200);
    const cashPreReplace = (await snap()).cash;
    await clickSelector('[data-part="brake"]');
    await sleep(250);
    const sReplace = await snap();
    const expectedDelta = (PART_COST.brake || 0) - (PART_COST[oldPart] || 0);
    const replaceOk = sReplace.track[repIdx] === 'brake' && sReplace.track.length === sEdited.track.length &&
      sReplace.cash === round2(cashPreReplace - expectedDelta);
    record(
      'timeline select + palette click replaces a part with correct cost delta',
      `selecting step ${repIdx + 1} then clicking Brake swaps ${oldPart} for brake and refunds the cost difference`,
      `track[${repIdx}] ${oldPart}->${sReplace.track[repIdx]} cash ${cashPreReplace}->${sReplace.cash} (delta ${round2(sReplace.cash - cashPreReplace)})`,
      replaceOk,
      `expectedDelta=${expectedDelta} status="${sReplace.statusText}"`
    );

    // retest after edits
    await clickSelector('[data-action="test"]');
    await sleep(800);
    const sRetest = await snap();
    record(
      'retest after edits runs the ride again',
      'after track edits, Test ride produces fresh samples, a status and repopulated metrics',
      `rideStatus=${sRetest.rideStatus} samples=${sRetest.rideSamples} metrics=${sRetest.metricsPopulated}/10 status="${sRetest.statusText}"`,
      sRetest.rideStatus != null && sRetest.rideSamples > 10 && sRetest.metricsPopulated === 10
    );

  }

  async function groupSharedEditReceipt() {
    const station = ['station'];
    const openStarter = ['station', 'lift', 'drop', 'hill', 'curve', 'hill', 'curve', 'hill'];
    const expensive = [...openStarter, 'loop'];
    const turnVariant = ['station', 'lift', 'drop', 'hill', 'curve-left', 'hill', 'curve-right', 'hill', 'station'];
    const cases = [
      { name: 'clearing a shared draft', preview: ['station', 'lift', 'drop', 'hill', 'brake', 'station'],
        controls: ['[data-action="clear"]'], result: station, amount: '6200.00 € refunded', cash: 8700, shot: 'shared-edit-refund-desktop' },
      { name: 'adding a station to a shared draft', preview: expensive,
        controls: ['[data-part="station"]'], result: [...expensive, 'station'], amount: '1500.00 € charged', cash: 1000, shot: 'shared-edit-charge-mobile' },
      { name: 'removing a station from a shared draft', preview: [...expensive, 'station'],
        controls: ['#timeline [data-action="remove"][data-index="9"]'], result: expensive, amount: '300.00 € charged', cash: 2200 },
      { name: 'replacing a shared draft part', preview: turnVariant,
        controls: ['#timeline [data-select-index="4"]', '[data-part="curve"]'],
        result: turnVariant.map((id, i) => i === 4 ? 'curve' : id), amount: 'No construction cost difference', cash: 2500 },
    ];
    for (const fixture of cases) {
      await resetApp(urlArg);
      if (fixture.shot?.endsWith('-mobile')) await setViewport(390, 844, { dpr: 2 });
      else await setViewport(1440, 900, { dpr: 2 });
      const baseline = await snap();
      const url = new URL(urlArg);
      url.searchParams.set('track', encodeTrack(fixture.preview));
      await navigate(url.toString());
      const preview = await snap();
      const clicks = [];
      for (const selector of fixture.controls) clicks.push(await clickSelector(selector));
      const final = await snap();
      const saved = await savedState();
      const track = fixture.result.join();
      const cashDelta = round2(final.cash - preview.cash);
      const otherDelta = round2(Number.parseFloat(final.ledger.other) - Number.parseFloat(preview.ledger.other));
      const profitDelta = round2(Number.parseFloat(final.ledger.profit) - Number.parseFloat(preview.ledger.profit));
      record(
        `${fixture.name} reports the same net amount as the paid save`,
        `enter and edit an unpaid preview through the real controls, then announce "${fixture.amount}", save cash ${fixture.cash}, and book the signed delta once in Other and profit`,
        `cash=${baseline.cash}→${preview.cash}→${final.cash} other=${preview.ledger.other}→${final.ledger.other} profit=${preview.ledger.profit}→${final.ledger.profit} saved=${saved?.cash} track=${final.track.join()} status="${final.statusText}"`,
        clicks.every((click) => click.ok) && baseline.cash === 2500 && preview.sharedImport &&
          preview.cash === baseline.cash && !final.sharedImport && final.track.join() === track &&
          final.cash === fixture.cash && saved?.cash === fixture.cash && saved?.track?.join() === track &&
          otherDelta === -cashDelta && profitDelta === cashDelta &&
          Number.parseFloat(final.ledger.other) === round2(baseline.cash - fixture.cash) &&
          final.statusText.includes(fixture.amount)
      );
      if (fixture.shot) await shot(fixture.shot);
    }
    await setViewport(1366, 900);
  }

  async function groupShare() {
    // --- share link: preview only until explicit edit ---
    const sharedIds = ['station', 'lift', 'drop', 'hill', 'brake'];
    const sharedEnc = encodeTrack(sharedIds);
    const shareUrl = new URL(urlArg);
    shareUrl.searchParams.set('track', sharedEnc);
    const beforeShare = await snap();
    const savedBeforeShare = await savedState();
    await navigate(shareUrl.toString());
    await sleep(800);
    const sShare = await snap();
    const saveAfterImport = await savedState();
    // Preview must not create or overwrite an autosave. A fresh group may have
    // no save yet; then it must still have none after the preview.
    const savedUntouched = savedBeforeShare
      ? !!saveAfterImport && saveAfterImport.track.join() === savedBeforeShare.track.join()
      : saveAfterImport === null;
    const previewOk = sShare.track.join() === sharedIds.join() &&
      sShare.cash === beforeShare.cash && sShare.day === beforeShare.day && sShare.guests === beforeShare.guests &&
      savedUntouched;
    record(
      'share link previews track without overwriting saved park',
      'opening a share URL shows the shared track while local park state and the autosave stay untouched until an edit',
      `imported=${JSON.stringify(sShare.track)} sharedImport=${sShare.sharedImport} park cash=${sShare.cash} day=${sShare.day} guests=${sShare.guests}; saved before=${JSON.stringify(savedBeforeShare?.track ?? null)} after=${JSON.stringify(saveAfterImport?.track ?? null)} status="${sShare.statusText}"`,
      previewOk
    );
    // reload without editing: preview must not persist
    await evaluate(`(() => { location.reload(); return true; })()`);
    await sleep(1800);
    const sAfterReload = await snap();
    const previewNotSaved = sAfterReload.track.join() === beforeShare.track.join();
    record(
      'share preview is not persisted by reload alone',
      'reloading after a share import without edits restores the previously saved track',
      `track after reload=${JSON.stringify(sAfterReload.track)} (saved=${JSON.stringify(beforeShare.track)})`,
      previewNotSaved
    );
    // explicit apply: re-import then append a piece through the UI
    await navigate(shareUrl.toString());
    await sleep(800);
    const cashPreApply = (await snap()).cash;
    await clickSelector('[data-part="straight"]');
    await sleep(300);
    const sApplied = await snap();
    const saveApplied = await savedState();
    const netAdoptDelta = costOf([...sharedIds, 'straight']) - costOf(beforeShare.track);
    const appliedCashDelta = round2(sApplied.cash - cashPreApply);
    const appliedOtherDelta = round2(Number.parseFloat(sApplied.ledger.other) - Number.parseFloat(beforeShare.ledger.other));
    const appliedProfitDelta = round2(Number.parseFloat(sApplied.ledger.profit) - Number.parseFloat(beforeShare.ledger.profit));
    const applyOk = sApplied.track.join() === [...sharedIds, 'straight'].join() &&
      sApplied.cash === round2(cashPreApply - netAdoptDelta) &&
      appliedCashDelta === -netAdoptDelta && appliedOtherDelta === netAdoptDelta && appliedProfitDelta === -netAdoptDelta &&
      saveApplied && saveApplied.track.join() === sApplied.track.join();
    record(
      'explicit edit applies shared track and autosaves',
      'after a share preview, clicking a part commits the shared design plus the new piece once into cash, Other and profit, and persists it',
      `track=${JSON.stringify(sApplied.track)} cash ${cashPreApply}->${sApplied.cash}; other=${beforeShare.ledger.other}->${sApplied.ledger.other} profit=${beforeShare.ledger.profit}->${sApplied.ledger.profit}; saved=${JSON.stringify(saveApplied?.track)}`,
      applyOk,
      `status="${sApplied.statusText}"`
    );

    // undo restores the previously paid track, cash and ledger exactly
    await clickSelector('[data-action="undo"]');
    await sleep(300);
    const sUndoAdopt = await snap();
    const undoAdoptOk = sUndoAdopt.track.join() === beforeShare.track.join() &&
      sUndoAdopt.cash === round2(cashPreApply) &&
      JSON.stringify(sUndoAdopt.ledger) === JSON.stringify(beforeShare.ledger);
    record(
      'shared adoption undo restores paid track, cash and ledger',
      'undo after a charged shared adoption restores the previously paid track, refunds the exact net construction cost and reverses Other and profit',
      `track=${JSON.stringify(sUndoAdopt.track)} cash=${sUndoAdopt.cash} ledger=${JSON.stringify(sUndoAdopt.ledger)} (want ${JSON.stringify(beforeShare.track)} / ${cashPreApply} / ${JSON.stringify(beforeShare.ledger)})`,
      undoAdoptOk,
      `status="${sUndoAdopt.statusText}"`
    );

    const expectedShareUrl = new URL(urlArg);
    expectedShareUrl.searchParams.set('track', encodeTrack(sUndoAdopt.track));
    const focusShare = () => evFn(() => document.querySelector('[data-action="share"]').focus());
    const readShare = () => evFn(() => ({
      action: document.activeElement?.dataset?.action ?? null,
      clipboardCalls: window.__shareClipboardProbe.calls,
      status: document.getElementById('status').textContent.trim(),
      shareLink: window.__gravityPark.lastShareLink,
      save: localStorage.getItem('gravity-park.save'),
    }));
    await evFn(() => {
      const descriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
      const probe = {
        calls: 0,
        defer: false,
        restore() {
          if (descriptor) Object.defineProperty(navigator, 'clipboard', descriptor);
          else delete navigator.clipboard;
          delete window.__shareClipboardProbe;
        },
      };
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText() {
            probe.calls++;
            const error = new DOMException('Fixture denies clipboard write', 'NotAllowedError');
            if (!probe.defer) return Promise.reject(error);
            return new Promise((_, reject) => { probe.reject = () => reject(error); });
          },
        },
      });
      window.__shareClipboardProbe = probe;
    });
    try {
      await focusShare();
      const beforeShareKey = await readShare();
      await pressEnter();
      const afterShareKey = await readShare();

      await evFn(() => { window.__shareClipboardProbe.defer = true; });
      await focusShare();
      await pressEnter();
      await pressKey('Tab', 'Tab', 9);
      const beforeDeferredRejection = await readShare();
      await evFn(() => window.__shareClipboardProbe.reject());
      const afterDeferredRejection = await readShare();

      const expectedShareLink = expectedShareUrl.toString();
      const matches = (sample, expectedAction, calls) =>
        sample.action === expectedAction && sample.clipboardCalls === calls &&
        sample.shareLink === expectedShareLink && sample.save === beforeShareKey.save &&
        (/^Share link copied\./.test(sample.status) || sample.status === `Copy this share link: ${expectedShareLink}`);
      record(
        'keyboard Share preserves focus and paid save when the clipboard fallback runs',
        'a trusted Enter with a denied clipboard keeps focus on Share, or on Help if Tab moved there before rejection',
        `focus=${beforeShareKey.action}→${afterShareKey.action}; delayed=${beforeDeferredRejection.action}→${afterDeferredRejection.action}; attempts=${afterDeferredRejection.clipboardCalls}; saveSame=${beforeShareKey.save === afterDeferredRejection.save}; link=${afterDeferredRejection.shareLink}`,
        beforeShareKey.action === 'share' && typeof beforeShareKey.save === 'string' &&
          matches(afterShareKey, 'share', 1) && beforeDeferredRejection.action === 'help' &&
          matches(afterDeferredRejection, 'help', 2)
      );
    } finally {
      await evFn(() => window.__shareClipboardProbe.restore());
    }
  }

  async function groupOverpriced() {
    // --- overpriced shared track: preview/test allowed, adoption fails without mutation ---
    const overpricedIds = ['station', 'lift', 'drop', 'drop', 'drop', 'loop', 'loop', 'loop', 'drop', 'curve', 'station'];
    const overpricedEnc = encodeTrack(overpricedIds);
    const overpricedUrl = new URL(urlArg);
    overpricedUrl.searchParams.set('track', overpricedEnc);
    const beforeOver = await snap();
    const rawSave = () => evFn(() => localStorage.getItem('gravity-park.save'));
    const rawBeforeOver = await rawSave();
    const cashBeforeOver = beforeOver.cash;
    const trackBeforeOver = beforeOver.track.join();
    await navigate(overpricedUrl.toString());
    await sleep(800);
    const sOver = await snap();
    const overPreviewOk = sOver.track.join() === overpricedIds.join() &&
      sOver.sharedImport === true && sOver.cash === cashBeforeOver;
    await clickSelector('[data-action="test"]');
    await sleep(800);
    const sOverTest = await snap();
    const overTestOk = sOverTest.rideStatus != null && sOverTest.sharedImport === true &&
      sOverTest.cash === cashBeforeOver;
    await clickSelector('[data-action="open"]');
    await sleep(300);
    const sOverOpen = await snap();
    const overAdoptBlockedOk = sOverOpen.sharedImport === true &&
      sOverOpen.cash === cashBeforeOver && sOverOpen.track.join() === overpricedIds.join() &&
      JSON.stringify(sOverOpen.ledger) === JSON.stringify(beforeOver.ledger);
    const finalStation = overpricedIds.length - 1;
    const editAttempt = await clickSelector(`#timeline [data-action="remove"][data-index="${finalStation}"]`);
    const sOverEdit = await snap();
    const saveUntouched = await rawSave() === rawBeforeOver;
    const overEditBlockedOk = editAttempt.ok && sOverEdit.sharedImport &&
      sOverEdit.track.join() === overpricedIds.join() && sOverEdit.cash === cashBeforeOver &&
      sOverEdit.statusText.includes('Not enough cash') &&
      JSON.stringify(sOverEdit.ledger) === JSON.stringify(beforeOver.ledger) && saveUntouched;
    await evaluate(`(() => { location.reload(); return true; })()`);
    await sleep(1800);
    const sOverReload = await snap();
    const overReloadOk = sOverReload.track.join() === trackBeforeOver &&
      JSON.stringify(sOverReload.ledger) === JSON.stringify(beforeOver.ledger);
    record(
      'overpriced shared track stays preview-only',
      'an overpriced shared track can be previewed and tested for free. Opening or an unaffordable edit leaves the paid cash, ledger and exact save intact, and reload restores the paid track',
      `preview=${sOver.sharedImport} test=${sOverTest.rideStatus} cash=${cashBeforeOver}→${sOverOpen.cash}→${sOverEdit.cash} other=${beforeOver.ledger.other}→${sOverEdit.ledger.other} rawSaveSame=${saveUntouched} reloadTrack=${JSON.stringify(sOverReload.track)}`,
      overPreviewOk && overTestOk && overAdoptBlockedOk && overEditBlockedOk && overReloadOk,
      `openStatus="${sOverOpen.statusText}" editStatus="${sOverEdit.statusText}"`
    );

  }

  async function groupSafePreview() {
    // Opening a safe shared design adopts it at the net construction cost.
    await resetApp(urlArg);
    const paidBeforeOpen = await snap();
    const openSharedIds = ['station', 'lift', 'drop', 'hill', 'brake', 'station'];
    const openSharedUrl = new URL(urlArg);
    openSharedUrl.searchParams.set('track', encodeTrack(openSharedIds));
    await navigate(openSharedUrl.toString());
    await sleep(800);
    await clickSelector('[data-action="test"]');
    await sleep(900);
    const testedPreview = await snap();
    await clickSelector('[data-action="open"]');
    await sleep(300);
    const adoptedOpen = await snap();
    const adoptedSave = await savedState();
    const expectedOpenCash = round2(paidBeforeOpen.cash + costOf(paidBeforeOpen.track) - costOf(openSharedIds));
    const sharedOpenDelta = round2(costOf(openSharedIds) - costOf(paidBeforeOpen.track));
    const sharedOpenCashDelta = round2(adoptedOpen.cash - paidBeforeOpen.cash);
    const sharedOpenOtherDelta = round2(Number.parseFloat(adoptedOpen.ledger.other) - Number.parseFloat(paidBeforeOpen.ledger.other));
    const sharedOpenProfitDelta = round2(Number.parseFloat(adoptedOpen.ledger.profit) - Number.parseFloat(paidBeforeOpen.ledger.profit));
    await evaluate(`(() => { location.reload(); return true; })()`);
    await sleep(1800);
    const adoptedReload = await snap();
    record(
      'opening a safe preview applies the net construction balance',
      'testing leaves cash untouched, then opening adopts the safe design at the exact net cost once in cash, Other and profit, saves that balance, and reload keeps the same ledger',
      `test=${testedPreview.rideStatus} cash=${paidBeforeOpen.cash}->${testedPreview.cash}->${adoptedOpen.cash} want=${expectedOpenCash} other=${paidBeforeOpen.ledger.other}->${adoptedOpen.ledger.other} profit=${paidBeforeOpen.ledger.profit}->${adoptedOpen.ledger.profit} opened=${adoptedOpen.open} saved=${adoptedSave?.cash} reload=${JSON.stringify(adoptedReload.ledger)}`,
      testedPreview.sharedImport && testedPreview.cash === paidBeforeOpen.cash &&
        testedPreview.rideStatus === 'complete' && adoptedOpen.open && !adoptedOpen.sharedImport &&
        adoptedOpen.cash === expectedOpenCash && adoptedSave?.cash === expectedOpenCash &&
        adoptedSave?.track.join() === openSharedIds.join() &&
        sharedOpenCashDelta === -sharedOpenDelta && sharedOpenOtherDelta === sharedOpenDelta &&
        sharedOpenProfitDelta === -sharedOpenDelta &&
        adoptedReload.cash === adoptedOpen.cash && adoptedReload.track.join() === openSharedIds.join() &&
        JSON.stringify(adoptedReload.ledger) === JSON.stringify(adoptedOpen.ledger),
      `status="${adoptedOpen.statusText}"`
    );

    // Paid open day with measurable wear, then test a safe unpaid design.
    await resetApp(urlArg);
    await setViewport(1366, 900);
    await clickSelector('[data-action="test"]');
    await clickSelector('[data-action="open"]');
    await clickSelector('[data-action="next-day"]');
    const previewParkState = () => evFn(() => {
      const { park, sharedImport, facilityType } = window.__gravityPark;
      return { park: JSON.stringify(park), cash: park.cash, wear: park.wear, price: park.price,
        sharedImport, facilityType, slider: document.querySelector('#price').value,
        save: localStorage.getItem('gravity-park.save'), status: document.querySelector('#status').textContent };
    });
    const beforeSharedOperations = await previewParkState();
    await navigate(openSharedUrl.toString());
    await clickSelector('[data-action="test"]');
    const beforePreviewMaintain = await previewParkState();
    const maintainAttempt = await clickSelector('[data-action="maintain"]');
    const afterPreviewMaintain = await previewParkState();
    const samePark = (before, after) => before.save !== null && before.save === after.save && before.park === after.park && after.sharedImport;
    record(
      'maintenance cannot mutate an unpaid shared preview with a paid open save',
      'Maintain leaves the whole preview park and raw paid save unchanged while asking the player to adopt the design',
      `cash ${beforePreviewMaintain.cash}->${afterPreviewMaintain.cash}, wear ${beforePreviewMaintain.wear}->${afterPreviewMaintain.wear}, status="${afterPreviewMaintain.status}"`,
      maintainAttempt.ok && beforePreviewMaintain.wear > 0 && beforeSharedOperations.save === beforePreviewMaintain.save &&
        samePark(beforePreviewMaintain, afterPreviewMaintain) && /adopt.*maintain/i.test(afterPreviewMaintain.status)
    );
    await evFn(() => document.querySelector('#price').focus());
    await pressKey('End', 'End', 35);
    const afterPreviewPrice = await previewParkState();
    record(
      'the unpaid preview rejects ticket price changes and restores the range control',
      'a real End key leaves the park, paid save and slider value at the paid ticket price',
      `price ${afterPreviewMaintain.price}->${afterPreviewPrice.price}, slider=${afterPreviewPrice.slider}, status="${afterPreviewPrice.status}"`,
      afterPreviewMaintain.price < 100 && samePark(afterPreviewMaintain, afterPreviewPrice) &&
        Number(afterPreviewPrice.slider) === afterPreviewMaintain.price && /adopt.*ticket price/i.test(afterPreviewPrice.status)
    );
    const pathAttempt = await clickSelector('[data-facility="path"]');
    const afterPreviewTool = await previewParkState();
    if (afterPreviewTool.facilityType === 'path') {
      for (let i = 0; i < 3; i++) await pressKey('ArrowRight', 'ArrowRight', 39);
      await pressEnter();
    }
    const afterPreviewFacility = await previewParkState();
    record(
      'the unpaid preview rejects the facility tool and preserves the paid save',
      'selecting Path cannot start placement or alter facilities, cash, ledger or saved park',
      `tool=${afterPreviewTool.facilityType}, cash ${afterPreviewPrice.cash}->${afterPreviewFacility.cash}, status="${afterPreviewTool.status}"`,
      pathAttempt.ok && !afterPreviewTool.facilityType && samePark(afterPreviewPrice, afterPreviewFacility) &&
        /adopt.*facilit/i.test(afterPreviewTool.status)
    );
    const demolishAttempt = await clickSelector('[data-facility="demolish"]');
    const afterPreviewDemolish = await previewParkState();
    record(
      'the unpaid preview rejects demolition and preserves the paid save',
      'selecting Demolish cannot target facilities or change the preview park or its paid save',
      `tool=${afterPreviewDemolish.facilityType}, cash=${afterPreviewDemolish.cash}, status="${afterPreviewDemolish.status}"`,
      demolishAttempt.ok && !afterPreviewDemolish.facilityType && samePark(afterPreviewFacility, afterPreviewDemolish) &&
        /adopt.*facilit/i.test(afterPreviewDemolish.status)
    );

    await clickSelector('[data-action="open"]');
    const afterOperationsAdoption = await previewParkState();
    await clickSelector('[data-action="maintain"]');
    const afterPaidMaintain = await previewParkState();
    record(
      'maintenance charges and persists again after adopting the shared design',
      'Open adopts the valid preview, then Maintain lowers wear and cash and persists the new paid save',
      `preview=${afterOperationsAdoption.sharedImport}, cash ${afterOperationsAdoption.cash}->${afterPaidMaintain.cash}, wear ${afterOperationsAdoption.wear}->${afterPaidMaintain.wear}`,
      !afterOperationsAdoption.sharedImport && !afterPaidMaintain.sharedImport &&
        afterPaidMaintain.wear < afterOperationsAdoption.wear && afterPaidMaintain.cash < afterOperationsAdoption.cash &&
        afterPaidMaintain.save !== afterOperationsAdoption.save && /maintenance completed/i.test(afterPaidMaintain.status)
    );

    // --- return to my park from shared preview restores the paid save ---
    await resetApp(urlArg);
    await setViewport(1366, 900);
    await clickSelector('[data-action="test"]');
    await sleep(900);
    await clickSelector('[data-action="open"]');
    await sleep(300);
    await clickSelector('[data-action="next-day"]');
    await sleep(400);
    const paidBeforeReturn = await snap();
    const rawSaveBeforeReturn = await evFn(() => localStorage.getItem('gravity-park.save'));
    const crowdBeforeReturn = await evFn(() => {
      const s = window.__gravityPark || {};
      return { count: s.crowd?.count ?? null, hasCrowd: !!s.crowd, name: s.name || '' };
    });
    const otherTrack = ['station', 'lift', 'drop', 'hill', 'brake', 'station'];
    const otherUrl = new URL(urlArg);
    otherUrl.searchParams.set('track', encodeTrack(otherTrack));
    otherUrl.searchParams.set('keep', '1');
    otherUrl.hash = '#preview-check';
    await navigate(otherUrl.toString());
    await sleep(800);
    await clickSelector('[data-action="test"]');
    await sleep(900);
    const previewBeforeReturn = await snap();
    const returnSelector = '[data-action="return-to-my-park"]';
    const buttonAtDesktop = await rectOf(returnSelector);
    await setViewport(320, 844);
    const buttonAt320 = await rectOf(returnSelector);
    await setViewport(390, 844);
    const buttonAt390 = await rectOf(returnSelector);
    const canTapReturn = !!(buttonAt390?.clickable && buttonAt390.inViewport);
    if (canTapReturn) await tapAt(Math.round(buttonAt390.x), Math.round(buttonAt390.y));
    await sleep(1800);
    const returned = await snap();
    const rawSaveAfterReturn = await evFn(() => localStorage.getItem('gravity-park.save'));
    const returnedState = await evFn(() => {
      const s = window.__gravityPark || {};
      const url = new URL(window.location.href);
      const btn = document.querySelector('[data-action="return-to-my-park"]');
      return {
        name: s.name || '',
        hasCrowd: !!s.crowd,
        crowdCount: s.crowd?.count ?? null,
        search: url.search,
        hash: url.hash,
        keep: url.searchParams.get('keep'),
        trackParam: url.searchParams.get('track'),
        returnButtonHidden: btn ? btn.hidden : null,
      };
    });
    const rawSavePreserved = rawSaveBeforeReturn != null && rawSaveAfterReturn === rawSaveBeforeReturn;
    record(
      'Return to my park leaves shared preview and restores the paid save',
      'after Test/Open/Next Day, visiting another shared design and testing it shows Return to my park (visible at 320/390/desktop); clicking it reloads without track but preserves other params/hash and restores the exact paid raw save/state including crowd',
      `preview shared=${previewBeforeReturn.sharedImport} track=${JSON.stringify(previewBeforeReturn.track)} tested=${previewBeforeReturn.rideStatus}; button desktop=${JSON.stringify(buttonAtDesktop)} 390=${JSON.stringify(buttonAt390)} 320=${JSON.stringify(buttonAt320)}; tap=${canTapReturn}; returned shared=${returned.sharedImport} open=${returned.open} day=${returned.day} cash=${returned.cash} guests=${returned.guests} wear=${returned.wear} track=${JSON.stringify(returned.track)} name=${returnedState.name} url=${JSON.stringify({ search: returnedState.search, hash: returnedState.hash, keep: returnedState.keep, track: returnedState.trackParam })} rawSame=${rawSavePreserved} crowd=${JSON.stringify({ before: crowdBeforeReturn, after: { hasCrowd: returnedState.hasCrowd, count: returnedState.crowdCount } })}`,
      canTapReturn &&
        previewBeforeReturn.sharedImport === true &&
        previewBeforeReturn.track.join() === otherTrack.join() &&
        previewBeforeReturn.rideStatus === 'complete' &&
        paidBeforeReturn.open && paidBeforeReturn.day === 2 && paidBeforeReturn.guests > 0 &&
        buttonAtDesktop?.clickable && buttonAtDesktop.inViewport &&
        buttonAt390?.clickable && buttonAt390.inViewport &&
        buttonAt320?.clickable && buttonAt320.inViewport &&
        returned.sharedImport === false &&
        returned.open === paidBeforeReturn.open &&
        returned.day === paidBeforeReturn.day &&
        returned.cash === paidBeforeReturn.cash &&
        returned.guests === paidBeforeReturn.guests &&
        returned.wear === paidBeforeReturn.wear &&
        returned.parkMessage === paidBeforeReturn.parkMessage &&
        JSON.stringify(returned.ledger) === JSON.stringify(paidBeforeReturn.ledger) &&
        JSON.stringify(returned.facilityList) === JSON.stringify(paidBeforeReturn.facilityList) &&
        returned.track.join() === paidBeforeReturn.track.join() &&
        returnedState.name === crowdBeforeReturn.name &&
        returnedState.trackParam == null &&
        returnedState.keep === '1' &&
        returnedState.hash === '#preview-check' &&
        rawSavePreserved &&
        returnedState.hasCrowd === crowdBeforeReturn.hasCrowd &&
        returnedState.crowdCount === crowdBeforeReturn.count &&
        returnedState.returnButtonHidden === true,
      `status="${returned.statusText}"`
    );

    // No saved park: return from preview restores starter defaults.
    await setViewport(1366, 900);
    await resetApp(urlArg);
    await navigate(otherUrl.toString());
    await sleep(800);
    const noSavePreview = await snap();
    const clickReturnNoSave = await clickSelector(returnSelector);
    await sleep(1800);
    const returnedNoSave = await snap();
    const noSaveUrl = await evFn(() => {
      const url = new URL(window.location.href);
      return { keep: url.searchParams.get('keep'), track: url.searchParams.get('track'), hash: url.hash };
    });
    record(
      'Return to my park with no saved park restores starter',
      'when no paid save exists, Return to my park leaves the preview and reloads to the starter park without the track query while preserving other params/hash',
      `preview shared=${noSavePreview.sharedImport} trackLen=${noSavePreview.track.length}; click=${JSON.stringify(clickReturnNoSave)}; returned shared=${returnedNoSave.sharedImport} open=${returnedNoSave.open} day=${returnedNoSave.day} cash=${returnedNoSave.cash} track=${JSON.stringify(returnedNoSave.track)} url=${JSON.stringify(noSaveUrl)}`,
      clickReturnNoSave.ok &&
        noSavePreview.sharedImport === true &&
        returnedNoSave.sharedImport === false &&
        returnedNoSave.open === false &&
        returnedNoSave.day === 1 &&
        returnedNoSave.cash === 2500 &&
        returnedNoSave.guests === 0 &&
        returnedNoSave.track.join() === 'station,lift,drop,hill,curve,hill,curve,hill,station' &&
        noSaveUrl.track == null && noSaveUrl.keep === '1' && noSaveUrl.hash === '#preview-check',
      `status="${returnedNoSave.statusText}"`
    );

  }

  async function groupClearance() {
    // --- rail clearance: safe vs conflicting real catalog route ---
    await resetApp(urlArg);
    const safeRouteIds = ['station', 'lift', 'drop', 'curve-left', 'hill', 'curve-left', 'straight', 'straight', 'curve-left', 'hill', 'curve-left', 'station'];
    const safeRouteUrl = new URL(urlArg);
    safeRouteUrl.searchParams.set('track', encodeTrack(safeRouteIds));
    await navigate(safeRouteUrl.toString());
    await sleep(800);
    await clickSelector('[data-action="test"]');
    await sleep(900);
    const safeClearance = await snap();
    const safeReadout = await evFn(() => (document.getElementById('route-readout')?.textContent || '').trim());
    const safeMarker = await evFn(() => {
      const audit = window.__gravityPark?.clearanceAudit;
      return { ok: audit?.ok === true, hasClosest: !!audit?.closest };
    });
    const safeOpenCashBefore = safeClearance.cash;
    await clickSelector('[data-action="open"]');
    await sleep(300);
    const safeOpened = await snap();
    record(
      'safe catalog route clears rail proximity and can open',
      'a real catalog route with no rail-proximity conflict tests, keeps telemetry, and opens after the normal preview settlement',
      `track=${JSON.stringify(safeClearance.track)} rideStatus=${safeClearance.rideStatus} samples=${safeClearance.rideSamples} metrics=${safeClearance.metricsPopulated}/10 open=${safeOpened.open} cash=${safeOpenCashBefore}->${safeOpened.cash} readout="${safeReadout}" status="${safeOpened.statusText}" marker=${JSON.stringify(safeMarker)}`,
      safeClearance.track.join() === safeRouteIds.join() &&
        safeClearance.rideStatus === 'complete' && safeClearance.rideSamples > 10 && safeClearance.metricsPopulated === 10 &&
        !/clearance conflict/i.test(safeClearance.statusText) && !/clearance conflict/i.test(safeReadout) &&
        safeOpened.open === true && !safeOpened.sharedImport &&
        safeMarker.ok === true && safeMarker.hasClosest === false
    );

    await resetApp(urlArg);
    const conflictRouteIds = ['station', 'lift', 'drop', 'curve-left', 'curve-left', 'straight', 'curve-left', 'curve-left', 'brake', 'station'];
    const conflictRouteUrl = new URL(urlArg);
    conflictRouteUrl.searchParams.set('track', encodeTrack(conflictRouteIds));
    await navigate(conflictRouteUrl.toString());
    await sleep(800);
    const conflictPreview = await snap();
    await clickSelector('[data-action="test"]');
    await sleep(900);
    const conflictTested = await snap();
    const clearanceChart = await evFn(() => {
      const caption = document.getElementById('chart-caption');
      return { caption: caption?.textContent || '', detail: caption?.title || '' };
    });
    const conflictMarker = await evFn(() => {
      const gp = window.__gravityPark;
      const audit = gp?.clearanceAudit;
      const closest = audit?.closest;
      const renderer = gp?.renderer;
      const canvas = document.getElementById('park-canvas');
      if (!closest?.pointA || !closest?.pointB || !renderer || !canvas) {
        return { present: false, reason: 'missing-state' };
      }
      // Midpoint of the actual 3-D closest points (same point the renderer marks).
      const mid = {
        x: (closest.pointA.x + closest.pointB.x) / 2,
        y: (closest.pointA.y + closest.pointB.y) / 2,
        z: (closest.pointA.z + closest.pointB.z) / 2,
      };
      const projected = renderer.projectWorld(mid.x, mid.z, mid.y);
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx || !Number.isFinite(projected.px) || !Number.isFinite(projected.py)) {
        return { present: false, reason: 'missing-projection' };
      }
      const cx = Math.round(projected.px);
      const cy = Math.round(projected.py);
      const r = 18;
      const x0 = Math.max(0, cx - r);
      const y0 = Math.max(0, cy - r);
      const x1 = Math.min(canvas.width, cx + r + 1);
      const y1 = Math.min(canvas.height, cy + r + 1);
      const data = ctx.getImageData(x0, y0, x1 - x0, y1 - y0).data;
      let redHits = 0;
      let paperHits = 0;
      for (let i = 0; i < data.length; i += 4) {
        const R = data[i], G = data[i + 1], B = data[i + 2], A = data[i + 3];
        if (A < 180) continue;
        // Count the marker's dark rust fill, distinct from the vermilion rail.
        if (Math.abs(R - 178) <= 3 && Math.abs(G - 73) <= 3 && Math.abs(B - 43) <= 3) redHits++;
        if (R > 225 && G > 220 && B > 200) paperHits++;
      }
      return {
        present: redHits >= 8 && paperHits >= 4,
        redHits,
        paperHits,
        cx,
        cy,
        partA: closest.a?.partIndex ?? null,
        partB: closest.b?.partIndex ?? null,
        distance: closest.distance,
      };
    });
    const conflictCashBeforeOpen = conflictTested.cash;
    await clickSelector('[data-action="open"]');
    await sleep(300);
    const conflictOpen = await snap();
    const conflictSave = await savedState();
    record(
      'conflicting catalog route shows actionable clearance feedback and refuses opening',
      'a real catalog route with under-2.5 m nonlocal rail proximity still tests for telemetry but reports implicated piece numbers and blocks opening without charging cash',
      `track=${JSON.stringify(conflictTested.track)} rideStatus=${conflictTested.rideStatus} samples=${conflictTested.rideSamples} metrics=${conflictTested.metricsPopulated}/10 chart=${JSON.stringify(clearanceChart)} status="${conflictTested.statusText}" open=${conflictOpen.open} cash=${conflictCashBeforeOpen}->${conflictOpen.cash} savedTrack=${JSON.stringify(conflictSave?.track || null)}`,
      conflictPreview.sharedImport === true &&
        conflictTested.track.join() === conflictRouteIds.join() &&
        conflictTested.rideStatus === 'complete' && conflictTested.rideSamples > 10 && conflictTested.metricsPopulated === 10 &&
        /clearance conflict/i.test(conflictTested.statusText) &&
        /#3/.test(conflictTested.statusText) && /#4/.test(conflictTested.statusText) && /#9/.test(conflictTested.statusText) && /#10/.test(conflictTested.statusText) &&
        /clearance warning/i.test(clearanceChart.caption) && /#3/.test(clearanceChart.detail) &&
        conflictOpen.open === false && conflictOpen.cash === conflictCashBeforeOpen &&
        conflictSave?.track?.join() !== conflictRouteIds.join()
    );

    record(
      'conflicting route shows a map marker at the actual closest encounter',
      'the conflicting tested route renders one compact conflict marker at the projected midpoint of the actual 3-D closest rail points; the safe route exposes no conflict marker data',
      `conflict=${JSON.stringify(conflictMarker)} safeAuditOk=${safeClearance.rideStatus === 'complete' && !/clearance conflict/i.test(safeClearance.statusText)}`,
      conflictMarker.present === true &&
        conflictMarker.redHits >= 8 && conflictMarker.paperHits >= 4 &&
        Number.isInteger(conflictMarker.partA) && Number.isInteger(conflictMarker.partB) &&
        conflictMarker.distance < 0.01
    );

  }

  async function groupFacilityPointer() {
    // --- keyboard facility placement at a real coordinate ---
    await resetApp(urlArg);
    // Wait for the renderer and chart to initialize before moving the pointer.
    for (let i = 0; i < 50; i += 1) {
      const ready = await evFn(() => !!(window.__gravityPark && window.__gravityPark.renderer && window.__gravityPark.chart));
      if (ready) break;
      await sleep(200);
    }
    // Select Path via real keyboard, then aim at a free tile with the live Park transform.
    await evFn(() => document.querySelector('[data-facility="path"]').focus());
    await pressEnter();
    await sleep(250);
    const selState = await evFn(() => ({
      facilityType: window.__gravityPark.facilityType,
      mode: window.__gravityPark.mode,
    }));
    const target = await evFn(() => {
      const state = window.__gravityPark;
      for (const [x, z] of [[3, 0], [0, -1], [-1, 0], [3, 1]]) {
        if (state.park.facilities.some((facility) => facility.x === x && facility.z === z)) continue;
        const projected = state.renderer.projectWorld(x, z);
        const px = Math.round(projected.x);
        const py = Math.round(projected.y);
        if (document.elementFromPoint(px, py) !== state.canvas) continue;
        const picked = state.renderer.pick(px, py);
        if (Math.round(picked.x) === x && Math.round(picked.z) === z) return { x, z, px, py };
      }
      return null;
    });
    if (target) await mouseMove(target.px, target.py);
    const placed = target && await evFn(() => ({ ...window.__gravityPark.hoverGrid }));
    let kbResult = null;
    if (placed) {
      const beforeKb = await snap();
      await evFn(() => document.getElementById('park-canvas').focus());
      await pressEnter();
      await sleep(300);
      const afterKb = await snap();
      const expected = { x: target.x, z: target.z };
      const found = afterKb.facilityList.find((f) => f.x === expected.x && f.z === expected.z && f.type === 'path');
      kbResult = {
        selected: selState.facilityType === 'path' && selState.mode === 'park',
        hover: placed, expected,
        before: beforeKb.facilities, after: afterKb.facilities,
        cashBefore: beforeKb.cash, cashAfter: afterKb.cash,
        placed: !!found, status: afterKb.statusText,
      };
    }
    record(
      'facility placement works via keyboard at the hovered coordinate',
      'Enter on the facility button selects Path; Enter on the focused park canvas places it at the real hovered grid tile and charges 10 €',
      kbResult ? `selected=${kbResult.selected} hover=(${kbResult.hover.x.toFixed(1)},${kbResult.hover.z.toFixed(1)})->(${kbResult.expected.x},${kbResult.expected.z}) facilities ${kbResult.before}->${kbResult.after} cash ${kbResult.cashBefore}->${kbResult.cashAfter} placed=${kbResult.placed} status="${kbResult.status}"` : `no visible free tile at the current camera transform`,
      !!kbResult && kbResult.selected && kbResult.placed && kbResult.after === kbResult.before + 1 && kbResult.cashAfter === round2(kbResult.cashBefore - 10)
    );

  }

  async function groupFacilityKeys() {
    // --- keyboard-only facility placement: arrows choose the tile, Enter places ---
    await resetApp(urlArg);
    for (let i = 0; i < 50; i += 1) {
      const ready = await evFn(() => !!(window.__gravityPark && window.__gravityPark.renderer && window.__gravityPark.chart));
      if (ready) break;
      await sleep(200);
    }
    await setViewport(1366, 900);
    // No pointer interaction: hoverGrid keeps its default (0,0) tile, which is
    // occupied by a starter path, so the keyboard walk below is purely keys.
    const kbBaseline = await snap();
    // Select Path purely by keyboard: focus the facility button, press Enter.
    // The app moves focus to the park canvas for the next keys.
    await evFn(() => document.querySelector('[data-facility="path"]').focus());
    await pressEnter();
    await sleep(250);
    const kbSelect = await evFn(() => ({
      facilityType: window.__gravityPark.facilityType,
      mode: window.__gravityPark.mode,
      active: document.activeElement ? (document.activeElement.id || document.activeElement.dataset?.facility || document.activeElement.tagName.toLowerCase()) : null,
      canvasLabel: document.getElementById('park-canvas')?.getAttribute('aria-label') || '',
      status: (document.getElementById('status')?.textContent || '').trim(),
    }));
    record(
      'keyboard facility selection moves focus to the park canvas with instructions',
      'Enter on the Path facility button selects it, switches to park mode, focuses the park canvas and exposes placement instructions plus the current tile state',
      `facilityType=${kbSelect.facilityType} mode=${kbSelect.mode} active=${kbSelect.active} label="${kbSelect.canvasLabel.slice(0, 120)}" status="${kbSelect.status.slice(0, 140)}"`,
      kbSelect.facilityType === 'path' && kbSelect.mode === 'park' &&
        kbSelect.active === 'park-canvas' &&
        /arrow keys/i.test(kbSelect.canvasLabel) && /esc/i.test(kbSelect.canvasLabel) &&
        /tile \(/i.test(kbSelect.status)
    );

    // Escape cancels placement; a following Enter on the still-focused canvas must not place.
    await pressKey('Escape', 'Escape', 27);
    await sleep(200);
    const kbEsc = await evFn(() => ({
      facilityType: window.__gravityPark.facilityType || null,
      facilities: window.__gravityPark.park.facilities.length,
      cash: window.__gravityPark.park.cash,
      status: (document.getElementById('status')?.textContent || '').trim(),
      label: document.getElementById('park-canvas')?.getAttribute('aria-label') || '',
    }));
    await pressEnter();
    await sleep(250);
    const kbAfterEscEnter = await snap();
    record(
      'Escape cancels facility placement and canvas Enter then places nothing',
      'Esc on the focused canvas clears the selected facility without charging; the next Enter on the canvas is a no-op (no tile, no cash change)',
      `afterEsc facilityType=${kbEsc.facilityType} facilities=${kbEsc.facilities} cash=${kbEsc.cash} status="${kbEsc.status.slice(0, 120)}"; afterEnter facilities=${kbAfterEscEnter.facilities} cash=${kbAfterEscEnter.cash} (baseline ${kbBaseline.facilities}/${kbBaseline.cash})`,
      kbEsc.facilityType === null && kbEsc.facilities === kbBaseline.facilities && kbEsc.cash === kbBaseline.cash &&
        /cancel/i.test(kbEsc.status) && /drag to pan/i.test(kbEsc.label) && !/enter or click/i.test(kbEsc.label) &&
        kbAfterEscEnter.facilities === kbBaseline.facilities && kbAfterEscEnter.cash === kbBaseline.cash
    );

    // Re-select Path by keyboard; Tab must move focus off the canvas so arrows
    // and Enter no longer steer or place on the map.
    await evFn(() => document.querySelector('[data-facility="path"]').focus());
    await pressEnter();
    await sleep(250);
    const kbRefocus = await evFn(() => document.activeElement?.id || null);
    const kbHoverBeforeTab = await evFn(() => ({ x: Math.round(window.__gravityPark.hoverGrid.x), z: Math.round(window.__gravityPark.hoverGrid.z) }));
    await pressKey('Tab', 'Tab', 9);
    await sleep(150);
    const kbTabActive = await evFn(() => document.activeElement?.id || document.activeElement?.dataset?.action || document.activeElement?.tagName.toLowerCase());
    await pressKey('ArrowRight', 'ArrowRight', 39);
    await pressEnter();
    await sleep(250);
    const kbTabState = await evFn(() => ({
      hover: { x: Math.round(window.__gravityPark.hoverGrid.x), z: Math.round(window.__gravityPark.hoverGrid.z) },
      facilities: window.__gravityPark.park.facilities.length,
      cash: window.__gravityPark.park.cash,
    }));
    record(
      'Tab away from the canvas suspends arrow steering and Enter placement',
      'with Path selected and the canvas focused, Tab moves focus to the next control; ArrowRight and Enter then change neither the tile cursor nor the park',
      `refocus=${kbRefocus} afterTab active=${kbTabActive} hover ${JSON.stringify(kbHoverBeforeTab)}->${JSON.stringify(kbTabState.hover)} facilities=${kbTabState.facilities} cash=${kbTabState.cash} (baseline ${kbBaseline.facilities}/${kbBaseline.cash})`,
      kbRefocus === 'park-canvas' && kbTabActive !== 'park-canvas' &&
        kbTabState.hover.x === kbHoverBeforeTab.x && kbTabState.hover.z === kbHoverBeforeTab.z &&
        kbTabState.facilities === kbBaseline.facilities && kbTabState.cash === kbBaseline.cash
    );

    // Back on the canvas: walk the logical grid with arrow keys to a free tile
    // next to the connected path network, announced by live feedback, then Enter.
    await evFn(() => document.getElementById('park-canvas').focus());
    const kbNav = await evFn(() => {
      const s = window.__gravityPark;
      const facs = (s.park && s.park.facilities) || [];
      const occupied = new Set(facs.map((f) => `${f.x},${f.z}`));
      const typeAt = new Map(facs.map((f) => [`${f.x},${f.z}`, f.type]));
      const connected = new Set();
      const queue = [];
      if (typeAt.get('0,0') === 'path') { connected.add('0,0'); queue.push([0, 0]); }
      while (queue.length) {
        const [x, z] = queue.shift();
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const k = `${x + dx},${z + dz}`;
          if (typeAt.get(k) === 'path' && !connected.has(k)) { connected.add(k); queue.push([x + dx, z + dz]); }
        }
      }
      const hx = Math.round(s.hoverGrid.x), hz = Math.round(s.hoverGrid.z);
      let best = null, bestScore = Infinity;
      for (const k of connected) {
        const [x, z] = k.split(',').map(Number);
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nx = x + dx, nz = z + dz;
          if (occupied.has(`${nx},${nz}`) || Math.abs(nx) > 38 || Math.abs(nz) > 38) continue;
          const dist = Math.abs(nx - hx) + Math.abs(nz - hz);
          if (dist === 0 || dist > 60) continue;
          // prefer a short multi-arrow walk over a single-step hop
          const score = Math.abs(dist - 3);
          if (score < bestScore) { bestScore = score; best = { x: nx, z: nz, dist }; }
        }
      }
      return best ? { target: best, from: { x: hx, z: hz }, presses: best.dist } : null;
    });
    let kbArrowsSent = 0;
    if (kbNav) {
      const dx = kbNav.target.x - kbNav.from.x;
      const dz = kbNav.target.z - kbNav.from.z;
      const keys = [];
      for (let i = 0; i < Math.abs(dx); i += 1) keys.push(dx > 0 ? 'ArrowRight' : 'ArrowLeft');
      for (let i = 0; i < Math.abs(dz); i += 1) keys.push(dz > 0 ? 'ArrowDown' : 'ArrowUp');
      for (const k of keys) { await pressKey(k, k, { ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 }[k]); kbArrowsSent += 1; }
    }
    await sleep(200);
    const kbAtTarget = await evFn(() => ({
      hover: { x: Math.round(window.__gravityPark.hoverGrid.x), z: Math.round(window.__gravityPark.hoverGrid.z) },
      active: document.activeElement?.id || null,
      status: (document.getElementById('status')?.textContent || '').trim(),
      label: document.getElementById('park-canvas')?.getAttribute('aria-label') || '',
    }));
    const kbNavOk = !!kbNav && kbNav.presses <= 60 &&
      kbAtTarget.hover.x === kbNav.target.x && kbAtTarget.hover.z === kbNav.target.z &&
      kbAtTarget.active === 'park-canvas' &&
      new RegExp(`tile \\(${kbNav.target.x}, ${kbNav.target.z}\\) is free`, 'i').test(kbAtTarget.status) &&
      /arrow keys/i.test(kbAtTarget.label);
    await shot('reg-keyboard-placement');
    const kbPlaceBefore = await snap();
    await pressEnter();
    await sleep(300);
    const kbPlaced = await snap();
    const kbPlacedOk = !!kbNav && kbNavOk &&
      kbPlaced.facilities === kbPlaceBefore.facilities + 1 &&
      kbPlaced.cash === round2(kbPlaceBefore.cash - 10) &&
      kbPlaced.facilityList.some((f) => f.type === 'path' && f.x === kbNav.target.x && f.z === kbNav.target.z);
    record(
      'arrow keys walk the tile cursor to a free connected tile and Enter places Path for 10 €',
      'with the canvas focused, arrow keys move the cursor one logical grid tile per press with coordinate/occupied feedback; Enter places Path on the free tile adjacent to the path network, charging exactly 10 €',
      `nav=${JSON.stringify(kbNav)} arrows=${kbArrowsSent} hover=${JSON.stringify(kbAtTarget.hover)} status="${kbAtTarget.status.slice(0, 140)}" facilities ${kbPlaceBefore.facilities}->${kbPlaced.facilities} cash ${kbPlaceBefore.cash}->${kbPlaced.cash} placed=${kbPlaced.facilityList.some((f) => f.type === 'path' && kbNav && f.x === kbNav.target.x && f.z === kbNav.target.z)}`,
      kbPlacedOk
    );

    // The placed tile must survive a reload through the normal autosave path.
    await evaluate(`(() => { location.reload(); return true; })()`);
    await sleep(1800);
    for (let i = 0; i < 50; i += 1) {
      const ready = await evFn(() => !!(window.__gravityPark && window.__gravityPark.renderer));
      if (ready) break;
      await sleep(200);
    }
    const kbReload = await snap();
    record(
      'keyboard-placed Path tile persists after reload',
      'after a full page reload the Path placed via arrow keys + Enter is still in the park facilities and the 10 € charge is still reflected in cash',
      `reload facilities=${kbReload.facilities} cash=${kbReload.cash} hasTarget=${!!kbNav && kbReload.facilityList.some((f) => f.type === 'path' && f.x === kbNav.target.x && f.z === kbNav.target.z)} status="${kbReload.statusText.slice(0, 100)}"`,
      !!kbNav && kbPlacedOk &&
        kbReload.facilityList.some((f) => f.type === 'path' && f.x === kbNav.target.x && f.z === kbNav.target.z) &&
        kbReload.cash === kbPlaced.cash && kbReload.facilities === kbPlaced.facilities
    );

    // --- demolition tool: keyboard place, demolish, salvage, protection, persistence ---
    await resetApp(urlArg);
    for (let i = 0; i < 50; i += 1) {
      const ready = await evFn(() => !!(window.__gravityPark && window.__gravityPark.renderer && window.__gravityPark.chart));
      if (ready) break;
      await sleep(200);
    }
    await setViewport(1366, 900);
    const demoBaseline = await snap();

    // Place a Path by trusted keyboard for exactly €10 (reuse keyboard flow).
    await evFn(() => document.querySelector('[data-facility="path"]')?.focus());
    await pressEnter();
    await sleep(250);
    const demoNav = await evFn(() => {
      const s = window.__gravityPark;
      const facs = (s.park && s.park.facilities) || [];
      const occupied = new Set(facs.map((f) => `${f.x},${f.z}`));
      const typeAt = new Map(facs.map((f) => [`${f.x},${f.z}`, f.type]));
      const connected = new Set();
      const queue = [];
      if (typeAt.get('0,0') === 'path') { connected.add('0,0'); queue.push([0, 0]); }
      while (queue.length) {
        const [x, z] = queue.shift();
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const k = `${x + dx},${z + dz}`;
          if (typeAt.get(k) === 'path' && !connected.has(k)) { connected.add(k); queue.push([x + dx, z + dz]); }
        }
      }
      const hx = Math.round(s.hoverGrid.x), hz = Math.round(s.hoverGrid.z);
      let best = null, bestScore = Infinity;
      for (const k of connected) {
        const [x, z] = k.split(',').map(Number);
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nx = x + dx, nz = z + dz;
          if (occupied.has(`${nx},${nz}`) || Math.abs(nx) > 38 || Math.abs(nz) > 38) continue;
          const dist = Math.abs(nx - hx) + Math.abs(nz - hz);
          if (dist === 0 || dist > 60) continue;
          const score = Math.abs(dist - 3);
          if (score < bestScore) { bestScore = score; best = { x: nx, z: nz, dist }; }
        }
      }
      return best ? { target: best, from: { x: hx, z: hz }, presses: best.dist } : null;
    });
    if (demoNav) {
      const dx = demoNav.target.x - demoNav.from.x;
      const dz = demoNav.target.z - demoNav.from.z;
      const keys = [];
      for (let i = 0; i < Math.abs(dx); i += 1) keys.push(dx > 0 ? 'ArrowRight' : 'ArrowLeft');
      for (let i = 0; i < Math.abs(dz); i += 1) keys.push(dz > 0 ? 'ArrowDown' : 'ArrowUp');
      for (const k of keys) { await pressKey(k, k, { ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 }[k]); }
    }
    await sleep(200);
    await pressEnter();
    await sleep(300);
    const demoPlaced = await snap();
    const demoPlacedOk = !!demoNav &&
      demoPlaced.facilities === demoBaseline.facilities + 1 &&
      demoPlaced.cash === round2(demoBaseline.cash - 10) &&
      demoPlaced.facilityList.some((f) => f.type === 'path' && f.x === demoNav.target.x && f.z === demoNav.target.z);
    record(
      'demolition setup: keyboard places Path for exactly €10',
      'trusted keyboard selects Path, arrow-keys to a free connected tile, Enter places it and charges exactly 10 €',
      `nav=${JSON.stringify(demoNav)} facilities ${demoBaseline.facilities}->${demoPlaced.facilities} cash ${demoBaseline.cash}->${demoPlaced.cash} placed=${demoPlacedOk}`,
      demoPlacedOk
    );

    // Select Demolish tool from the facility palette and remove the just-placed tile from existing cursor.
    await evFn(() => document.querySelector('[data-facility="demolish"]')?.focus());
    await pressEnter();
    await sleep(250);
    const demoSelect = await evFn(() => ({
      facilityType: window.__gravityPark?.facilityType || null,
      mode: window.__gravityPark?.mode || null,
      active: document.activeElement?.id || document.activeElement?.dataset?.facility || null,
      label: document.getElementById('park-canvas')?.getAttribute('aria-label') || '',
      status: (document.getElementById('status')?.textContent || '').trim(),
      demolishExists: !!document.querySelector('[data-facility="demolish"]'),
    }));
    // Cursor should still be on the placed tile (no pointer movement since placement).
    await evFn(() => document.getElementById('park-canvas')?.focus());
    await pressEnter();
    await sleep(300);
    const demoRemoved = await snap();
    const demoRemovedTileGone = !!demoNav && !demoRemoved.facilityList.some((f) => f.x === demoNav.target.x && f.z === demoNav.target.z);
    record(
      'demolish tool removes the targeted facility for 50% salvage while retaining mode',
      'selecting Demolish then pressing Enter on the existing cursor removes the placed Path, refunds 5 €, keeps park mode and demolish selection active',
      `select=${JSON.stringify(demoSelect)} facilities ${demoPlaced.facilities}->${demoRemoved.facilities} cash ${demoPlaced.cash}->${demoRemoved.cash} tileGone=${demoRemovedTileGone} status="${demoRemoved.statusText.slice(0, 140)}"`,
      demoSelect.demolishExists && demoSelect.facilityType === 'demolish' && demoSelect.mode === 'park' &&
        demoRemovedTileGone && demoRemoved.facilities === demoPlaced.facilities - 1 &&
        demoRemoved.cash === round2(demoPlaced.cash + 5) &&
        /demolish/i.test(demoRemoved.statusText) && /5/.test(demoRemoved.statusText),
      `activeAfter=${(await evFn(() => ({ facilityType: window.__gravityPark?.facilityType || null, mode: window.__gravityPark?.mode || null }))).facilityType}`
    );
    // Retaining mode/selection: demolish should still be active after removal.
    const demoStillActive = await evFn(() => ({
      facilityType: window.__gravityPark?.facilityType || null,
      mode: window.__gravityPark?.mode || null,
    }));
    record(
      'demolish selection remains active after a removal',
      'after demolishing a tile the demolish tool stays selected in park mode for follow-up removals',
      `facilityType=${demoStillActive.facilityType} mode=${demoStillActive.mode}`,
      demoStillActive.facilityType === 'demolish' && demoStillActive.mode === 'park'
    );

    // Repeated empty-tile demolish: no change.
    const beforeEmpty = await snap();
    await evFn(() => document.getElementById('park-canvas')?.focus());
    await pressEnter();
    await sleep(250);
    const afterEmpty = await snap();
    record(
      'demolish on empty tile makes no state change and gives explicit feedback',
      'pressing Enter on an already-empty tile leaves facilities/cash unchanged and reports no facility',
      `facilities ${beforeEmpty.facilities}->${afterEmpty.facilities} cash ${beforeEmpty.cash}->${afterEmpty.cash} status="${afterEmpty.statusText.slice(0, 140)}"`,
      afterEmpty.facilities === beforeEmpty.facilities && afterEmpty.cash === beforeEmpty.cash &&
        /no facility/i.test(afterEmpty.statusText)
    );

    // Return the keyboard cursor to the protected entrance.
    if (demoNav) {
      const { x, z } = demoNav.target;
      const horizontal = x > 0 ? ['ArrowLeft', 'ArrowLeft', 37] : ['ArrowRight', 'ArrowRight', 39];
      const vertical = z > 0 ? ['ArrowUp', 'ArrowUp', 38] : ['ArrowDown', 'ArrowDown', 40];
      for (let i = 0; i < Math.abs(x); i++) await pressKey(...horizontal);
      for (let i = 0; i < Math.abs(z); i++) await pressKey(...vertical);
    }
    const beforeEntrance = await snap();
    await evFn(() => document.getElementById('park-canvas')?.focus());
    await pressEnter();
    await sleep(250);
    const afterEntrance = await snap();
    const entranceStillThere = afterEntrance.facilityList.some((f) => f.type === 'path' && f.x === 0 && f.z === 0);
    record(
      'demolish protects the entrance walkway with explicit feedback',
      'attempting to demolish tile (0,0) leaves the entrance path and cash unchanged and reports protection',
      `entranceStillThere=${entranceStillThere} facilities ${beforeEntrance.facilities}->${afterEntrance.facilities} cash ${beforeEntrance.cash}->${afterEntrance.cash} status="${afterEntrance.statusText.slice(0, 160)}"`,
      entranceStillThere && afterEntrance.facilities === beforeEntrance.facilities && afterEntrance.cash === beforeEntrance.cash &&
        /entrance/i.test(afterEntrance.statusText) && /cannot/i.test(afterEntrance.statusText)
    );

    // Reload persists (no stray demolition state change beyond what was done).
    await evaluate(`(() => { location.reload(); return true; })()`);
    await sleep(1800);
    for (let i = 0; i < 50; i += 1) {
      const ready = await evFn(() => !!(window.__gravityPark && window.__gravityPark.renderer));
      if (ready) break;
      await sleep(200);
    }
    const demoReload = await snap();
    record(
      'demolition result persists after reload',
      'after reload the demolished tile stays removed, entrance remains, and cash reflects the net 5 € loss',
      `facilities=${demoReload.facilities} cash=${demoReload.cash} entrance=${demoReload.facilityList.some((f) => f.type === 'path' && f.x === 0 && f.z === 0)} targetGone=${!!demoNav && !demoReload.facilityList.some((f) => f.x === demoNav.target.x && f.z === demoNav.target.z)}`,
      !!demoNav && demoReload.facilities === demoRemoved.facilities && demoReload.cash === demoRemoved.cash &&
        demoReload.facilityList.some((f) => f.type === 'path' && f.x === 0 && f.z === 0) &&
        !demoReload.facilityList.some((f) => f.x === demoNav.target.x && f.z === demoNav.target.z)
    );

    // Practical: connected path cut removes a node from crowd after opening and operating day.
    await resetApp(urlArg);
    for (let i = 0; i < 50; i += 1) {
      const ready = await evFn(() => !!(window.__gravityPark && window.__gravityPark.renderer && window.__gravityPark.chart));
      if (ready) break;
      await sleep(200);
    }
    // Open park and advance day to get crowd.
    await clickSelector('[data-action="test"]');
    await sleep(900);
    await clickSelector('[data-action="open"]');
    await sleep(400);
    await clickSelector('[data-action="next-day"]');
    await sleep(700);
    const crowdBeforeCut = await evFn(() => {
      const s = window.__gravityPark;
      const c = s?.crowd;
      const hasNode10 = !!(c && Array.isArray(c.lanes) && c.lanes.some((lane) => Array.isArray(lane?.keys) && lane.keys.includes('1,0')));
      return {
        hasCrowd: !!c,
        count: c?.count ?? null,
        hasNode10,
        laneCount: c?.laneCount ?? null,
        mode: s?.mode ?? null,
        open: !!s?.park?.open,
        guests: s?.park?.guests ?? 0,
      };
    });
    // Drag over the path with Demolish selected, then click the relocated tile.
    await evFn(() => document.querySelector('[data-facility="demolish"]')?.focus());
    await pressEnter();
    for (let i = 0; i < 4; i++) await pressKey('+', 'Equal', 187, '+');
    const cutPoint = () => evFn(() => {
      const state = window.__gravityPark;
      const { x, y } = state.renderer.projectWorld(1, 0);
      const px = Math.round(x);
      const py = Math.round(y);
      const tile = state.renderer.pick(px, py);
      return { x: px, y: py, hit: Math.round(tile.x) === 1 && Math.round(tile.z) === 0 &&
        document.elementFromPoint(px, py) === state.canvas };
    });
    const beforeCut = await snap();
    const beforePan = await cutPoint();
    if (beforePan.hit) await mouseDrag(beforePan.x, beforePan.y, beforePan.x + 48, beforePan.y + 24);
    const afterDrag = await snap();
    const afterPan = await cutPoint();
    record(
      'dragging with Demolish selected preserves facilities and cash',
      'a trusted drag moves the camera while the underlying path tile, funds and facility ledger remain intact',
      `pixel ${beforePan.x},${beforePan.y}->${afterPan.x},${afterPan.y} facilities ${beforeCut.facilities}->${afterDrag.facilities} cash ${beforeCut.cash}->${afterDrag.cash}`,
      beforePan.hit && afterPan.hit && Math.hypot(afterPan.x - beforePan.x, afterPan.y - beforePan.y) > 20 &&
        JSON.stringify(beforeCut.facilityList) === JSON.stringify(afterDrag.facilityList) &&
        beforeCut.cash === afterDrag.cash && beforeCut.ledger.other === afterDrag.ledger.other
    );
    if (afterPan.hit) await mouseClickAt(afterPan.x, afterPan.y);
    await sleep(400);
    const crowdAfterCut = await evFn(() => {
      const s = window.__gravityPark;
      const c = s?.crowd;
      const hasNode10 = !!(c && Array.isArray(c.lanes) && c.lanes.some((lane) => Array.isArray(lane?.keys) && lane.keys.includes('1,0')));
      return {
        hasCrowd: !!c,
        count: c?.count ?? null,
        hasNode10,
        laneCount: c?.laneCount ?? null,
        tileGone: !(s?.park?.facilities || []).some((f) => f.x === 1 && f.z === 0),
        status: (document.getElementById('status')?.textContent || '').trim(),
      };
    });
    record(
      'connected path cut removes that node from crowd after operating day',
      'after opening/advancing day, demolishing a connected path tile rebuilds crowd so the cut node is no longer present',
      `before=${JSON.stringify(crowdBeforeCut)} after=${JSON.stringify(crowdAfterCut)}`,
      afterPan.hit && crowdBeforeCut.hasCrowd && crowdBeforeCut.hasNode10 === true &&
        crowdAfterCut.tileGone === true && crowdAfterCut.hasNode10 === false
    );

  }

  async function groupDisconnectedFacilitiesNotice() {
    const measureNotice = () => evFn(() => {
      const el = document.getElementById('facility-notice');
      if (!el) return { present: false, hidden: true, text: '', visible: false };
      const rect = el.getBoundingClientRect();
      const status = document.getElementById('status');
      const bottom = getComputedStyle(status).position === 'fixed'
        ? status.getBoundingClientRect().top
        : innerHeight;
      return {
        present: true,
        hidden: el.hidden,
        text: el.textContent.trim(),
        visible: !el.hidden && rect.width > 0 && rect.height > 0 &&
          rect.top >= 0 && rect.bottom <= bottom && el.scrollWidth <= el.clientWidth,
      };
    });
    // Reference economics: healthy starter park, day 1 then day 2.
    await resetApp(urlArg);
    await clickSelector('[data-action="test"]');
    await sleep(700);
    await clickSelector('[data-action="open"]');
    await sleep(300);
    await clickSelector('[data-action="next-day"]');
    await sleep(400);
    const refDay1 = await snap();
    await clickSelector('[data-action="next-day"]');
    await sleep(400);
    const refDay2 = await snap();

    // Operate a starter day, then cut (2,0) so existing snack (2,1) persists.
    await resetApp(urlArg);
    await clickSelector('[data-action="test"]');
    await sleep(700);
    await clickSelector('[data-action="open"]');
    await sleep(300);
    await clickSelector('[data-action="next-day"]');
    await sleep(400);
    const day1 = await snap();
    const noticeHealthy = await measureNotice();

    await evFn(() => document.querySelector('[data-facility="demolish"]').focus());
    await pressEnter();
    await sleep(250);
    for (const key of ['ArrowRight', 'ArrowRight']) {
      await pressKey(key, key, 39);
      await sleep(80);
    }
    await pressEnter();
    await sleep(350);
    const afterCut = await snap();
    const noticeAfterCut = await measureNotice();
    const snackStillThere = afterCut.facilityList.some((f) => f.type === 'snack' && f.x === 2 && f.z === 1);
    const path20Gone = !afterCut.facilityList.some((f) => f.type === 'path' && f.x === 2 && f.z === 0);
    const econ = (s) => ({ guests: s.guests, revenue: s.ledger.revenue, energy: s.ledger.energy, maintenance: s.ledger.maintenance, profit: s.ledger.profit, wear: s.wear, reputation: s.reputation });
    record(
      'starter day economics unchanged before disconnection cut',
      'the operated starter day matches the healthy reference before any facility is disconnected',
      `ref=${JSON.stringify(econ(refDay1))} actual=${JSON.stringify(econ(day1))} noticeHidden=${noticeHealthy.hidden}`,
      JSON.stringify(econ(refDay1)) === JSON.stringify(econ(day1)) && noticeHealthy.hidden
    );
    record(
      'cutting path (2,0) keeps snack (2,1) and shows a disconnected Facilities notice',
      'demolishing the bridge path leaves the snack in place and shows a persistent notice naming the disconnected snack tile with reconnection wording',
      `snack=${snackStillThere} path20Gone=${path20Gone} hidden=${noticeAfterCut.hidden} notice="${noticeAfterCut.text}"`,
      snackStillThere && path20Gone && !noticeAfterCut.hidden &&
        /disconnected/i.test(noticeAfterCut.text) && /snack stand/i.test(noticeAfterCut.text) &&
        /\(2,\s*1\)/.test(noticeAfterCut.text) && /reconnect/i.test(noticeAfterCut.text) &&
        !/demolish/i.test(noticeAfterCut.text) && !/tap to inspect/i.test(noticeAfterCut.text)
    );

    // Desktop screenshot with notice + finances/scene visible.
    await setViewport(1440, 900, { dpr: 2 });
    const desktopNotice = await measureNotice();
    const desktopCapture = await shot('disconnected-facility-desktop');
    record(
      'disconnected notice is visible on desktop',
      'at 1440x900 the Facilities notice fits alongside the park scene',
      `desktop=${JSON.stringify(desktopNotice)} shot=${desktopCapture?.file}`,
      desktopNotice.visible && Boolean(desktopCapture)
    );

    // Phone (390) shows notice.
    await setViewport(390, 844, { dpr: 2 });
    await evFn(() => {
      const el = document.getElementById('facility-notice') || document.getElementById('facility-palette');
      if (el) el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    });
    await sleep(150);
    const noticePhone = await measureNotice();
    const mobileCapture = await shot('disconnected-facility-phone');
    record(
      'disconnected notice is visible at 390px',
      'at 390x844 the Facilities notice is shown with the disconnected snack details',
      `phone=${JSON.stringify(noticePhone)} shot=${mobileCapture?.file}`,
      noticePhone.visible && noticePhone.text === noticeAfterCut.text && Boolean(mobileCapture)
    );

    // Reload restores notice.
    await evaluate(`(() => { location.reload(); return true; })()`);
    await sleep(1800);
    for (let i = 0; i < 50; i += 1) {
      const ready = await evFn(() => !!(window.__gravityPark && window.__gravityPark.renderer));
      if (ready) break;
      await sleep(200);
    }
    const afterReload = await snap();
    const noticeReload = await measureNotice();
    record(
      'disconnected Facilities notice restores on reload',
      'after reload the snack remains disconnected and the same notice is shown',
      `hidden=${noticeReload.hidden} notice="${noticeReload.text}" facilities=${afterReload.facilities}`,
      !noticeReload.hidden && /snack stand/i.test(noticeReload.text) && /\(2,\s*1\)/.test(noticeReload.text) &&
        afterReload.facilityList.some((f) => f.type === 'snack' && f.x === 2 && f.z === 1) &&
        !afterReload.facilityList.some((f) => f.type === 'path' && f.x === 2 && f.z === 0)
    );

    // Rebuild path (2,0), notice clears, following day uses same economics.
    await setViewport(1366, 900);
    await evFn(() => document.querySelector('[data-facility="path"]').focus());
    await pressEnter();
    await sleep(250);
    for (const key of ['ArrowRight', 'ArrowRight']) {
      await pressKey(key, key, 39);
      await sleep(80);
    }
    await pressEnter();
    await sleep(350);
    const afterRebuild = await snap();
    const noticeRebuilt = await measureNotice();
    record(
      'rebuilding the path clears the disconnected Facilities notice',
      'placing a path back at (2,0) reconnects the snack and hides the notice',
      `hidden=${noticeRebuilt.hidden} notice="${noticeRebuilt.text}" path20Back=${afterRebuild.facilityList.some((f) => f.type === 'path' && f.x === 2 && f.z === 0)}`,
      noticeRebuilt.present && noticeRebuilt.hidden && noticeRebuilt.text === '' &&
        afterRebuild.facilityList.some((f) => f.type === 'path' && f.x === 2 && f.z === 0)
    );

    // Following day uses same economics as healthy reference day 2.
    await clickSelector('[data-action="next-day"]');
    await sleep(400);
    const day2 = await snap();
    const opsEcon = (s) => ({ guests: s.guests, revenue: s.ledger.revenue, energy: s.ledger.energy, maintenance: s.ledger.maintenance, wear: s.wear, reputation: s.reputation });
    record(
      'following day after reconnect uses same economics as healthy park',
      'after rebuilding the disconnected path, the next operating day matches the healthy reference operating economics (guests, revenue, energy, maintenance, wear, reputation)',
      `refDay2=${JSON.stringify(opsEcon(refDay2))} actual=${JSON.stringify(opsEcon(day2))} cashDelta=${round2(day2.cash - refDay2.cash)} profitRef=${refDay2.ledger.profit} profitActual=${day2.ledger.profit}`,
      JSON.stringify(opsEcon(refDay2)) === JSON.stringify(opsEcon(day2)) &&
        day2.open === true && day2.guests > 0 && round2(day2.cash - refDay2.cash) === -5
    );

    await setViewport(1366, 900);
  }

  async function groupMobileFacility() {
    // --- mobile viewport: tap facility, tap canvas tile still places ---
    await resetApp(urlArg);
    await setViewport(390, 844);
    for (let i = 0; i < 50; i += 1) {
      const ready = await evFn(() => !!(window.__gravityPark && window.__gravityPark.renderer && window.__gravityPark.chart));
      if (ready) break;
      await sleep(200);
    }
    const mobBefore = await snap();
    const mobileFacilityRect = await rectOf('[data-facility="path"]', 'center');
    const mobFacilityClick = mobileFacilityRect?.clickable === true;
    if (mobFacilityClick) await tapAt(mobileFacilityRect.x, mobileFacilityRect.y);
    await sleep(250);
    // The post-navigation readiness wait above can pass on the outgoing
    // document, so re-check that the fresh app actually booted before reading.
    let mobSelected = null;
    for (let i = 0; i < 20 && !mobSelected; i += 1) {
      mobSelected = await evFn(() => (window.__gravityPark ? {
        facilityType: window.__gravityPark.facilityType || null,
        mode: window.__gravityPark.mode,
      } : null));
      if (!mobSelected) await sleep(250);
    }
    mobSelected = mobSelected || { facilityType: null, mode: null };
    // Selecting the facility moves focus to the canvas; bring it into view, then
    // sweep real pointer moves until the app's own hoverGrid reports a free,
    // in-bounds tile under a point that hit-tests onto the canvas. Tapping that
    // exact spot exercises the same pick() path a finger tap would, with no
    // inverse-projection math that could go stale between measure and click.
    await evFn(() => {
      const el = document.getElementById('park-canvas');
      if (el) el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    });
    await sleep(250);
    const mobRect = await evFn(() => {
      const r = document.getElementById('park-canvas')?.getBoundingClientRect();
      return r ? { left: r.left, top: r.top, width: r.width, height: r.height } : null;
    });
    let mobTilePoint = null;
    if (mobRect && mobRect.width > 0) {
      const fracs = [0.5, 0.38, 0.62, 0.3, 0.7, 0.44, 0.56, 0.34, 0.66, 0.5];
      const ffs = [0.5, 0.36, 0.64, 0.28, 0.72, 0.44, 0.56, 0.34, 0.66, 0.5];
      for (let i = 0; i < fracs.length && !mobTilePoint; i += 1) {
        const px = Math.round(mobRect.left + mobRect.width * fracs[i]);
        const py = Math.round(mobRect.top + mobRect.height * ffs[i]);
        await mouseMove(px, py);
        await sleep(40);
        const probe = await evFn((x, y) => {
          const s = window.__gravityPark;
          const canvas = document.getElementById('park-canvas');
          if (!s || !canvas) return null;
          const gx = Math.round(s.hoverGrid.x);
          const gz = Math.round(s.hoverGrid.z);
          const occupied = new Set(((s.park && s.park.facilities) || []).map((f) => `${f.x},${f.z}`));
          const hit = document.elementFromPoint(x, y);
          const onCanvas = hit === canvas || canvas.contains(hit);
          const free = Math.abs(gx) <= 38 && Math.abs(gz) <= 38 && !occupied.has(`${gx},${gz}`);
          return { gx, gz, free, onCanvas };
        }, px, py);
        if (probe && probe.free && probe.onCanvas) {
          mobTilePoint = { x: px, y: py, tile: { x: probe.gx, z: probe.gz } };
        }
      }
    }
    let mobPlaced = null;
    if (mobTilePoint && mobFacilityClick) {
      await tapAt(mobTilePoint.x, mobTilePoint.y);
      await sleep(350);
      mobPlaced = await snap();
    }
    const mobOk = !!mobTilePoint && mobFacilityClick && mobSelected.facilityType === 'path' && !!mobPlaced &&
      mobPlaced.facilities === mobBefore.facilities + 1 &&
      mobPlaced.cash === round2(mobBefore.cash - 10) &&
      mobPlaced.facilityList.some((f) => f.type === 'path' && f.x === mobTilePoint.tile.x && f.z === mobTilePoint.tile.z);
    record(
      'mobile viewport tap still places a facility on the tapped tile',
      'at 390x844 a tap on the Path facility button selects it and a tap on the computed free tile places Path there for 10 €',
      `point=${JSON.stringify(mobTilePoint)} facilityClick=${mobFacilityClick} selected=${JSON.stringify(mobSelected)} facilities ${mobBefore?.facilities}->${mobPlaced?.facilities} new=${JSON.stringify(mobPlaced?.facilityList.at(-1))} cash ${mobBefore?.cash}->${mobPlaced?.cash} status="${mobPlaced?.statusText.slice(0, 120)}"`,
      mobOk
    );
    await setViewport(1366, 900);

  }

  async function groupCrowd() {
    // --- crowd: open->next day without Park tab, motion, reload, edit clears, path uses new path ---
    await resetApp(urlArg);
    for (let i = 0; i < 50; i += 1) {
      const ready = await evFn(() => !!(window.__gravityPark && window.__gravityPark.renderer && window.__gravityPark.chart));
      if (ready) break;
      await sleep(200);
    }
    await clickSelector('[data-action="test"]');
    await sleep(900);
    await clickSelector('[data-action="open"]');
    await sleep(500);
    await clickSelector('[data-action="next-day"]');
    await sleep(700);

    const crowdOpen = await evFn(() => {
      const s = window.__gravityPark;
      const c = s && s.crowd;
      const mode = s && s.mode;
      const parkTabSelected = document.querySelector('#tab-bar [data-tab="park"]')?.getAttribute('aria-selected');
      const count = c && typeof c.count === 'number' ? c.count : null;
      const laneCount = c && typeof c.laneCount === 'number' ? c.laneCount : null;
      const sample = (idx) => (c && c.x && c.z && idx < c.count) ? { x: c.x[idx], z: c.z[idx] } : null;
      return {
        mode,
        parkTabSelected,
        parkOpen: !!(s && s.park && s.park.open),
        guests: s && s.park ? s.park.guests : null,
        hasCrowd: !!c,
        count,
        laneCount,
        visibility: document.visibilityState,
        reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
        animationTimer: s?.crowdAnimTimer,
        animating: s?.animating,
        pathCount: s?.park?.facilities?.filter((f) => f.type === 'path').length,
        advancedTotal: c && typeof c.advancedTotal === 'number' ? c.advancedTotal : null,
        parkCohortCounts: s && s.park ? s.park.cohortCounts : null,
        crowdHistogram: c?.cohort.reduce((counts, cohort) => {
          counts[cohort] += 1;
          return counts;
        }, [0, 0, 0, 0]) ?? null,
        p0: sample(0), p1: sample(1), p2: sample(2),
        p10: sample(10), p20: sample(20),
      };
    });
    // spaced browser frames (no injected crowd): wait for real rAF-driven draws
    await sleep(700);
    const crowdLater = await evFn(() => {
      const s = window.__gravityPark;
      const c = s && s.crowd;
      const sample = (idx) => (c && c.x && c.z && idx < c.count) ? { x: c.x[idx], z: c.z[idx] } : null;
      return {
        hasCrowd: !!c,
        count: c && typeof c.count === 'number' ? c.count : null,
        advancedTotal: c && typeof c.advancedTotal === 'number' ? c.advancedTotal : null,
        lastStepAdvanced: c && typeof c.lastStepAdvanced === 'number' ? c.lastStepAdvanced : null,
        p0: sample(0), p1: sample(1), p2: sample(2),
        p10: sample(10), p20: sample(20),
      };
    });

    const movedCount = [0, 1, 2, 10, 20].filter((i) => {
      const a = crowdOpen[`p${i}`];
      const b = crowdLater[`p${i}`];
      if (!a || !b) return false;
      return Math.abs(a.x - b.x) > 0.001 || Math.abs(a.z - b.z) > 0.001;
    }).length;
    const crowdMotionOk = crowdOpen.hasCrowd && crowdLater.hasCrowd
      && crowdOpen.count > 0 && crowdLater.count === crowdOpen.count
      && crowdOpen.parkOpen && crowdOpen.guests > 0
      && (movedCount >= 1 || (crowdLater.advancedTotal || 0) > (crowdOpen.advancedTotal || 0));
    record(
      'crowd appears after Test->Open->Next day without clicking Park tab and moves across browser frames',
      'fresh starter, real clicks Test/Open/Next day only (no Park tab), crowd exists with count==guests and sampled positions advance across spaced frames',
      `mode=${crowdOpen.mode} parkTabSelected=${crowdOpen.parkTabSelected} open=${crowdOpen.parkOpen} guests=${crowdOpen.guests} hasCrowd=${crowdOpen.hasCrowd}/${crowdLater.hasCrowd} count=${crowdOpen.count}/${crowdLater.count} moved=${movedCount}/5 adv=${crowdOpen.advancedTotal}->${crowdLater.advancedTotal} p0=${JSON.stringify(crowdOpen.p0)}->${JSON.stringify(crowdLater.p0)}`,
      crowdMotionOk && crowdOpen.mode !== 'park' && crowdOpen.parkTabSelected !== 'true',
      `visibility=${crowdOpen.visibility} reducedMotion=${crowdOpen.reducedMotion} timer=${crowdOpen.animationTimer} animating=${crowdOpen.animating} lanes=${crowdOpen.laneCount} paths=${crowdOpen.pathCount}`
    );

    const crowdHistogramOk = crowdOpen.hasCrowd && Array.isArray(crowdOpen.parkCohortCounts)
      && Array.isArray(crowdOpen.crowdHistogram)
      && JSON.stringify(crowdOpen.crowdHistogram) === JSON.stringify(crowdOpen.parkCohortCounts);
    record(
      'crowd histogram matches persisted latest-day counts',
      'after Test->Open->Next day, crowd histogram equals park.cohortCounts',
      `parkCounts=${JSON.stringify(crowdOpen.parkCohortCounts)} crowdCounts=${JSON.stringify(crowdOpen.crowdHistogram)}`,
      crowdHistogramOk
    );

    // open reload preserves crowd
    await send('Page.reload', {}, sessionId);
    await sleep(1800);
    for (let i = 0; i < 50; i += 1) {
      const ready = await evFn(() => !!(window.__gravityPark && window.__gravityPark.renderer && window.__gravityPark.chart));
      if (ready) break;
      await sleep(200);
    }
    const crowdReload = await evFn(() => {
      const s = window.__gravityPark;
      const c = s && s.crowd;
      return {
        parkOpen: !!(s && s.park && s.park.open),
        guests: s && s.park ? s.park.guests : null,
        hasCrowd: !!c,
        count: c && typeof c.count === 'number' ? c.count : null,
        laneCount: c && typeof c.laneCount === 'number' ? c.laneCount : null,
        parkCohortCounts: s && s.park ? s.park.cohortCounts : null,
        crowdHistogram: c?.cohort.reduce((counts, cohort) => {
          counts[cohort] += 1;
          return counts;
        }, [0, 0, 0, 0]) ?? null,
      };
    });
    record(
      'open park reload rebuilds active crowd',
      'after reload, park remains open and crowd is rebuilt with count matching guests (>0)',
      `open=${crowdReload.parkOpen} guests=${crowdReload.guests} hasCrowd=${crowdReload.hasCrowd} count=${crowdReload.count} lanes=${crowdReload.laneCount}`,
      crowdReload.parkOpen && crowdReload.hasCrowd && crowdReload.count > 0 && crowdReload.count === crowdReload.guests
      && Array.isArray(crowdReload.parkCohortCounts) && Array.isArray(crowdReload.crowdHistogram)
      && JSON.stringify(crowdReload.crowdHistogram) === JSON.stringify(crowdReload.parkCohortCounts)
    );

    // track edit closes and clears active crowd
    await clickSelector('[data-action="clear"]');
    await sleep(400);
    const crowdAfterEdit = await evFn(() => {
      const s = window.__gravityPark;
      const c = s && s.crowd;
      return {
        parkOpen: !!(s && s.park && s.park.open),
        hasCrowd: !!c,
        count: c && typeof c.count === 'number' ? c.count : null,
        trackLen: s && s.track ? s.track.length : null,
        renderedVisitors: s?.renderer?.renderedAgents,
      };
    });
    record(
      'track edit closes and clears active crowd',
      'clearing track closes the park and removes the active and visible crowd',
      `open=${crowdAfterEdit.parkOpen} hasCrowd=${crowdAfterEdit.hasCrowd} count=${crowdAfterEdit.count} rendered=${crowdAfterEdit.renderedVisitors} trackLen=${crowdAfterEdit.trackLen}`,
      !crowdAfterEdit.parkOpen && (!crowdAfterEdit.hasCrowd || crowdAfterEdit.count === 0)
        && crowdAfterEdit.renderedVisitors === 0
    );

  }

  async function groupPathCrowd() {
    // connected path placement uses new path and motion
    // rebuild a valid open park with crowd, then place a connected path tile
    await resetApp(urlArg);
    for (let i = 0; i < 50; i += 1) {
      const ready = await evFn(() => !!(window.__gravityPark && window.__gravityPark.renderer && window.__gravityPark.chart));
      if (ready) break;
      await sleep(200);
    }
    await clickSelector('[data-action="test"]');
    await sleep(900);
    await clickSelector('[data-action="open"]');
    await sleep(500);
    await clickSelector('[data-action="next-day"]');
    await sleep(700);

    // pick a free tile adjacent to an existing connected path (read-only) as the placement target
    const pathTarget = await evFn(() => {
      const s = window.__gravityPark;
      const facs = (s && s.park && s.park.facilities) || [];
      const occupied = new Set(facs.map((f) => `${f.x},${f.z}`));
      const paths = facs.filter((f) => f.type === 'path');
      // connected set from entrance (0,0)
      const byKey = new Map(paths.map((p) => [`${p.x},${p.z}`, p]));
      const connected = new Set();
      const q = [];
      if (byKey.has('0,0')) { connected.add('0,0'); q.push([0, 0]); }
      while (q.length) {
        const [x, z] = q.shift();
        for (const [dx, dz] of [[1,0],[-1,0],[0,1],[0,-1]]) {
          const k = `${x + dx},${z + dz}`;
          if (byKey.has(k) && !connected.has(k)) { connected.add(k); q.push([x + dx, z + dz]); }
        }
      }
      const candidates = [];
      for (const k of connected) {
        const [x, z] = k.split(',').map(Number);
        for (const [dx, dz] of [[1,0],[-1,0],[0,1],[0,-1]]) {
          const nx = x + dx, nz = z + dz;
          const nk = `${nx},${nz}`;
          if (occupied.has(nk)) continue;
          if (Math.abs(nx) > 30 || Math.abs(nz) > 30) continue;
          candidates.push({ x: nx, z: nz, key: nk });
        }
      }
      // prefer (3,0) if present, else first
      const target = candidates.find((c) => c.key === '3,0') || candidates[0] || null;
      const c = s && s.crowd;
      const laneKeys = c && Array.isArray(c.lanes) ? c.lanes.flatMap((l) => Array.isArray(l.keys) ? l.keys : []) : [];
      return {
        target,
        candidateKeys: candidates.map((c) => c.key),
        hasCrowd: !!c,
        count: c && typeof c.count === 'number' ? c.count : null,
        targetInLanes: target ? laneKeys.includes(target.key) : false,
        parkOpen: !!(s && s.park && s.park.open),
      };
    });

    // known desktop viewport, then bring the canvas into view
    await setViewport(1366, 900);
    await evFn(() => {
      const el = document.getElementById('park-canvas');
      if (el) el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    });
    await sleep(150);
    const canvasRect2 = await evFn(() => {
      const r = document.getElementById('park-canvas').getBoundingClientRect();
      return { x: r.left, y: r.top, w: r.width, h: r.height };
    });
    // real click focuses the canvas while no facility is selected (a no-op for placement)
    await mouseClickAt(canvasRect2.x + canvasRect2.w / 2, canvasRect2.y + canvasRect2.h / 2);
    await sleep(150);

    // select Path facility via real keyboard
    await evFn(() => document.querySelector('[data-facility="path"]').focus());
    await pressEnter();
    await sleep(250);

    // invert the renderer's affine world->client projection from read-only
    // pick() samples far apart, then aim a trusted mousemove at the exact tile
    const wantedTargets = [];
    if (pathTarget && pathTarget.target && Array.isArray(pathTarget.candidateKeys)) {
      const ordered = [pathTarget.target.key, ...pathTarget.candidateKeys.filter((k) => k !== pathTarget.target.key)];
      for (const k of ordered.slice(0, 12)) {
        const [x, z] = k.split(',').map(Number);
        wantedTargets.push({ x, z, key: k });
      }
    }
    let hoverTarget = null;
    let clientPoint = null;
    if (wantedTargets.length) {
      const pts = await evFn((targets) => {
        const s = window.__gravityPark;
        const r = s && s.renderer;
        const canvas = document.getElementById('park-canvas');
        if (!r || typeof r.pick !== 'function' || !canvas) return null;
        const rect = canvas.getBoundingClientRect();
        if (!rect || rect.width <= 0 || rect.height <= 0) return null;
        const fr = [0.15, 0.85, 0.15];
        const fs = [0.2, 0.2, 0.85];
        const samples = [];
        for (let i = 0; i < 3; i += 1) {
          const cx = rect.left + rect.width * fr[i];
          const cy = rect.top + rect.height * fs[i];
          const w = r.pick(cx, cy);
          if (!w || !Number.isFinite(w.x) || !Number.isFinite(w.z)) return null;
          samples.push({ cx, cy, wx: w.x, wz: w.z });
        }
        const solve3 = (rhs) => {
          const a = samples.map((s2, i) => [s2.wx, s2.wz, 1, rhs[i]]);
          for (let col = 0; col < 3; col += 1) {
            let piv = col;
            for (let rr = col + 1; rr < 3; rr += 1) if (Math.abs(a[rr][col]) > Math.abs(a[piv][col])) piv = rr;
            if (Math.abs(a[piv][col]) < 1e-12) return null;
            const tmp = a[col]; a[col] = a[piv]; a[piv] = tmp;
            for (let rr = 0; rr < 3; rr += 1) {
              if (rr === col) continue;
              const f = a[rr][col] / a[col][col];
              for (let cc = col; cc < 4; cc += 1) a[rr][cc] -= f * a[col][cc];
            }
          }
          return [a[0][3] / a[0][0], a[1][3] / a[1][1], a[2][3] / a[2][2]];
        };
        const cxC = solve3(samples.map((s2) => s2.cx));
        const cyC = solve3(samples.map((s2) => s2.cy));
        if (!cxC || !cyC) return null;
        return targets.map((t) => {
          const px = cxC[0] * t.x + cxC[1] * t.z + cxC[2];
          const py = cyC[0] * t.x + cyC[1] * t.z + cyC[2];
          const back = r.pick(px, py);
          const err = back ? Math.max(Math.abs(back.x - t.x), Math.abs(back.z - t.z)) : Infinity;
          return {
            x: px, y: py, err,
            inside: px >= rect.left + 1 && px <= rect.right - 1 && py >= rect.top + 1 && py <= rect.bottom - 1,
          };
        });
      }, wantedTargets);
      if (Array.isArray(pts)) {
        for (let i = 0; i < pts.length; i += 1) {
          const p = pts[i];
          const w = wantedTargets[i];
          if (!p || !p.inside || !Number.isFinite(p.err) || p.err > 0.02) continue;
          await mouseMove(p.x, p.y);
          await sleep(120);
          const g = await evFn(() => {
            const hg = window.__gravityPark.hoverGrid;
            return hg ? { x: Math.round(hg.x), z: Math.round(hg.z) } : null;
          });
          if (g && g.x === w.x && g.z === w.z) {
            hoverTarget = { x: g.x, z: g.z, key: w.key };
            clientPoint = { x: p.x, y: p.y, err: p.err };
            break;
          }
        }
      }
    }

    let pathPlaceResult = { before: pathTarget, hoverTarget, clientPoint, placed: false };
    if (hoverTarget && pathTarget && pathTarget.target) {
      pathPlaceResult.cashBefore = (await snap()).cash;
      await evFn(() => document.getElementById('park-canvas').focus());
      await pressEnter();
      await sleep(400);
      await sleep(500); // allow frames for motion
      const afterPathPlace = await evFn((t) => {
        const s = window.__gravityPark;
        const c = s && s.crowd;
        const laneKeys = c && Array.isArray(c.lanes) ? c.lanes.flatMap((l) => Array.isArray(l.keys) ? l.keys : []) : [];
        const sample = (idx) => (c && c.x && c.z && idx < c.count) ? { x: c.x[idx], z: c.z[idx] } : null;
        return {
          hasCrowd: !!c,
          count: c && typeof c.count === 'number' ? c.count : null,
          cash: s && s.park ? s.park.cash : null,
          targetInLanes: laneKeys.includes(t.key),
          facilityAtTarget: (s.park.facilities || []).some((f) => f.x === t.x && f.z === t.z && f.type === 'path'),
          parkOpen: !!(s && s.park && s.park.open),
          guests: s && s.park ? s.park.guests : null,
          status: (document.getElementById('status')?.textContent || '').trim(),
          advancedTotal: c && typeof c.advancedTotal === 'number' ? c.advancedTotal : null,
          p0: sample(0), p1: sample(1), p2: sample(2),
        };
      }, hoverTarget);
      await sleep(600);
      const afterPathLater = await evFn(() => {
        const s = window.__gravityPark;
        const c = s && s.crowd;
        const sample = (idx) => (c && c.x && c.z && idx < c.count) ? { x: c.x[idx], z: c.z[idx] } : null;
        return {
          advancedTotal: c && typeof c.advancedTotal === 'number' ? c.advancedTotal : null,
          p0: sample(0), p1: sample(1), p2: sample(2),
          count: c && typeof c.count === 'number' ? c.count : null,
        };
      });
      const movedAfterPlace = [0, 1, 2].filter((i) => {
        const a = afterPathPlace[`p${i}`];
        const b = afterPathLater[`p${i}`];
        if (!a || !b) return false;
        return Math.abs(a.x - b.x) > 0.001 || Math.abs(a.z - b.z) > 0.001;
      }).length;
      pathPlaceResult = { before: pathTarget, hoverTarget, clientPoint, cashBefore: pathPlaceResult.cashBefore, after: afterPathPlace, later: afterPathLater, movedAfterPlace, placed: true };
    }
    const pathPlaceOk = pathPlaceResult.placed
      && pathPlaceResult.before?.parkOpen
      && pathPlaceResult.after?.parkOpen
      && pathPlaceResult.after?.facilityAtTarget
      && pathPlaceResult.cashBefore != null
      && pathPlaceResult.after?.cash === round2(pathPlaceResult.cashBefore - 10)
      && pathPlaceResult.after?.hasCrowd
      && pathPlaceResult.after?.count > 0
      && pathPlaceResult.after?.targetInLanes
      && (pathPlaceResult.movedAfterPlace >= 1 || (pathPlaceResult.later?.advancedTotal || 0) > (pathPlaceResult.after?.advancedTotal || 0));
    record(
      'connected path placement uses new path and motion',
      'placing a connected path tile adjacent to existing connected path keeps park open, rebuilds crowd to include that node in lanes, and crowd keeps moving',
      `before=${JSON.stringify(pathPlaceResult.before)} client=${JSON.stringify(pathPlaceResult.clientPoint)} hover=${JSON.stringify(pathPlaceResult.hoverTarget)} cash=${pathPlaceResult.cashBefore}->${pathPlaceResult.after?.cash} after=${JSON.stringify(pathPlaceResult.after)} later=${JSON.stringify(pathPlaceResult.later)} moved=${pathPlaceResult.movedAfterPlace}`,
      pathPlaceOk
    );

    // facility buttons are native keyboard-reachable controls
    const a11y = await evFn(() => Array.from(document.querySelectorAll('[data-facility]')).map((b) => ({
      tag: b.tagName.toLowerCase(), tabIndex: b.tabIndex, disabled: b.disabled, label: !!(b.textContent || '').trim(),
      facility: b.dataset.facility || null,
    })));
    record(
      'facility palette controls are keyboard-focusable buttons',
      'every facility control (3 facilities + Demolish tool) is an enabled native button in the tab order with a label',
      `facilities=${JSON.stringify(a11y)}`,
      a11y.length === 4 && a11y.some((b) => b.facility === 'demolish') && a11y.every((b) => b.tag === 'button' && b.tabIndex === 0 && !b.disabled && b.label)
    );

  }

  async function groupTablist() {
    // --- tablist keyboard contract (roving tabindex, arrows wrap, Home/End) ---
    await resetApp(urlArg);
    const tabState = () => evFn(() => Array.from(document.querySelectorAll('#tab-bar button[data-tab]')).map((b) => ({
      tab: b.dataset.tab,
      selected: b.getAttribute('aria-selected') === 'true',
      tabIndex: b.tabIndex,
      focused: document.activeElement === b,
    })));
    const tabContractOk = (tabs, mode, { focusFollows = true } = {}) =>
      tabs.length === 3 &&
      tabs.every((t) => {
        const active = t.tab === mode;
        return t.selected === active && t.tabIndex === (active ? 0 : -1) &&
          (!focusFollows || t.focused === active);
      });

    await clickSelector('#tab-bar button[data-tab="build"]');
    await sleep(150);
    const tabsInitial = await tabState();
    await pressKey('ArrowRight', 'ArrowRight', 39);
    const tabsRight = await tabState();
    const modeRight = await evFn(() => window.__gravityPark.mode);
    await pressKey('ArrowRight', 'ArrowRight', 39);
    const tabsRight2 = await tabState();
    const modeRight2 = await evFn(() => window.__gravityPark.mode);
    await pressKey('ArrowRight', 'ArrowRight', 39); // wraps back to build
    const tabsWrap = await tabState();
    const modeWrap = await evFn(() => window.__gravityPark.mode);
    await pressKey('ArrowLeft', 'ArrowLeft', 37); // wraps forward to park
    const tabsLeftWrap = await tabState();
    const modeLeftWrap = await evFn(() => window.__gravityPark.mode);
    await pressKey('Home', 'Home', 36);
    const tabsHome = await tabState();
    const modeHome = await evFn(() => window.__gravityPark.mode);
    await pressKey('End', 'End', 35);
    const tabsEnd = await tabState();
    const modeEnd = await evFn(() => window.__gravityPark.mode);
    record(
      'tablist arrow keys wrap and Home/End move selection with focus',
      'with the selected tab focused, ArrowRight/ArrowLeft cycle build->test->park with wraparound, Home/End jump to first/last; each move selects the tab, focuses it and leaves exactly one tab stop',
      `initial=${JSON.stringify(tabsInitial)} right->${modeRight} ${JSON.stringify(tabsRight)} right2->${modeRight2} wrap->${modeWrap} leftWrap->${modeLeftWrap} home->${modeHome} end->${modeEnd}`,
      tabContractOk(tabsInitial, 'build') &&
        modeRight === 'test' && tabContractOk(tabsRight, 'test') &&
        modeRight2 === 'park' && tabContractOk(tabsRight2, 'park') &&
        modeWrap === 'build' && tabContractOk(tabsWrap, 'build') &&
        modeLeftWrap === 'park' && tabContractOk(tabsLeftWrap, 'park') &&
        modeHome === 'build' && tabContractOk(tabsHome, 'build') &&
        modeEnd === 'park' && tabContractOk(tabsEnd, 'park')
    );

    // click still selects; programmatic setWorkspaceMode keeps one tab stop
    await clickSelector('#tab-bar button[data-tab="test"]');
    await sleep(200);
    const tabsClick = await tabState();
    const modeClick = await evFn(() => window.__gravityPark.mode);
    await evFn(() => document.querySelector('[data-facility="path"]').focus());
    await pressEnter();
    await sleep(250);
    const tabsProg = await tabState();
    const modeProg = await evFn(() => window.__gravityPark.mode);
    record(
      'tablist click and programmatic mode keep a single selected tab stop',
      'clicking a tab selects it with focus; a programmatic setWorkspaceMode (facility pick -> park) keeps aria-selected/tabindex in sync without moving focus',
      `click mode=${modeClick} ${JSON.stringify(tabsClick)}; programmatic mode=${modeProg} ${JSON.stringify(tabsProg)}`,
      modeClick === 'test' && tabContractOk(tabsClick, 'test') &&
        modeProg === 'park' && tabContractOk(tabsProg, 'park', { focusFollows: false })
    );

  }

  async function groupTicketPrice() {
    // --- ticket price range matches the park model, incl. legacy saves ---
    await resetApp(urlArg);
    await evFn(() => {
      localStorage.setItem('gravity-park.save', JSON.stringify({
        version: 1,
        state: { park: { price: 80.5 }, track: ['station', 'lift'], name: 'Legacy Price' },
      }));
    });
    await navigate(urlArg);
    await sleep(900);
    const priceState = await evFn(() => {
      const input = document.getElementById('price');
      const out = document.getElementById('price-value');
      return {
        min: input?.getAttribute('min'), max: input?.getAttribute('max'), step: input?.getAttribute('step'),
        value: input?.value, output: out?.textContent?.trim(),
        model: window.__gravityPark?.park?.price ?? null,
      };
    });
    record(
      'ticket price range exposes model min/max/step and legacy cent values',
      'the native range spans the real 0-100 model with cent step; a legacy save at 80.5 shows 80.5 in the control, the readout and the model',
      `attrs min=${priceState.min} max=${priceState.max} step=${priceState.step} value=${priceState.value} output="${priceState.output}" model=${priceState.model}`,
      priceState.min === '0' && priceState.max === '100' && priceState.step === '0.01' &&
        priceState.model === 80.5 && Number(priceState.value) === 80.5 &&
        /80\.5/.test(priceState.output || '')
    );

    await evFn(() => document.getElementById('price').focus());
    await pressKey('End', 'End', 35);
    await sleep(300);
    const priceEnd = await evFn(() => ({
      model: window.__gravityPark.park.price,
      value: document.getElementById('price').value,
      output: document.getElementById('price-value').textContent.trim(),
      saved: (() => { try { return JSON.parse(localStorage.getItem('gravity-park.save'))?.state?.park?.price ?? null; } catch { return null; } })(),
    }));
    record(
      'End key on ticket price charges the real 100 max and autosaves',
      'pressing End on the focused range sets the charged ticket price to 100 through the normal transition, updates the readout and persists via autosave',
      `model=${priceEnd.model} value=${priceEnd.value} output="${priceEnd.output}" saved=${priceEnd.saved}`,
      priceEnd.model === 100 && Number(priceEnd.value) === 100 && priceEnd.saved === 100
    );

  }

  async function groupOverCapSaves() {
    // --- malformed-but-structural v1 save: over-cap daily guests normalize on load ---
    await resetApp(urlArg);
    await evFn(() => {
      const s = window.__gravityPark;
      const park = JSON.parse(JSON.stringify(s.park));
      park.guests = 5001;
      park.open = true;
      const payload = { version: 1, state: { park, track: s.track.slice(), name: s.name || 'Over-cap Fixture' } };
      localStorage.setItem('gravity-park.save', JSON.stringify(payload));
    });
    await navigate(urlArg);
    await sleep(1200);
    for (let i = 0; i < 50; i += 1) {
      const ready = await evFn(() => !!(window.__gravityPark && window.__gravityPark.renderer && window.__gravityPark.chart));
      if (ready) break;
      await sleep(200);
    }
    const overCapOpen = await evFn(() => {
      const s = window.__gravityPark;
      const c = s && s.crowd;
      return {
        open: !!(s && s.park && s.park.open),
        guests: s && s.park ? s.park.guests : null,
        hasCrowd: !!c,
        crowdCount: c && typeof c.count === 'number' ? c.count : null,
        savedGuests: (() => { try { return JSON.parse(localStorage.getItem('gravity-park.save'))?.state?.park?.guests ?? null; } catch { return null; } })(),
      };
    });
    record(
      'over-cap v1 open save normalizes attendance and crowd on reload',
      'a trusted v1 save with 5001 daily guests reloads as an open park with attendance and visitor count capped at the real 450 model limit',
      `open=${overCapOpen.open} guests=${overCapOpen.guests} crowd=${overCapOpen.crowdCount} saved=${overCapOpen.savedGuests}`,
      overCapOpen.open === true && overCapOpen.guests <= 450 && overCapOpen.guests >= 0 &&
        overCapOpen.hasCrowd && overCapOpen.crowdCount <= 450 && overCapOpen.crowdCount === overCapOpen.guests
    );

    // closed over-cap save preserves closed state and no crowd
    await resetApp(urlArg);
    await evFn(() => {
      const s = window.__gravityPark;
      const park = JSON.parse(JSON.stringify(s.park));
      park.guests = 5001;
      park.open = false;
      const payload = { version: 1, state: { park, track: s.track.slice(), name: s.name || 'Closed Over-cap Fixture' } };
      localStorage.setItem('gravity-park.save', JSON.stringify(payload));
    });
    await navigate(urlArg);
    await sleep(1200);
    for (let i = 0; i < 50; i += 1) {
      const ready = await evFn(() => !!(window.__gravityPark && window.__gravityPark.renderer && window.__gravityPark.chart));
      if (ready) break;
      await sleep(200);
    }
    const overCapClosed = await evFn(() => {
      const s = window.__gravityPark;
      const c = s && s.crowd;
      return {
        open: !!(s && s.park && s.park.open),
        guests: s && s.park ? s.park.guests : null,
        hasCrowd: !!c,
        crowdCount: c && typeof c.count === 'number' ? c.count : 0,
      };
    });
    record(
      'over-cap v1 closed save preserves closed state without crowd',
      'a trusted v1 save with 5001 daily guests and closed park reloads closed, with normalized attendance and no crowd agents',
      `open=${overCapClosed.open} guests=${overCapClosed.guests} crowd=${overCapClosed.crowdCount}`,
      overCapClosed.open === false && overCapClosed.guests <= 450 && !overCapClosed.hasCrowd
    );

  }

  async function groupCircuit() {
    // --- circuit readout: shared joined circuit ---
    const baseUrl = urlArg.split('?')[0];
    await navigate(`${baseUrl}?track=1snLLttttLLs`);
    await sleep(900);
    const circuitReadout = await evFn(() => (document.getElementById('route-readout')?.textContent || '').trim());
    await clickSelector('[data-action="test"]');
    await sleep(900);
    const circuitTest = await evFn(() => {
      const s = window.__gravityPark || {};
      const samples = Array.isArray(s.rideSamples) ? s.rideSamples : [];
      const first = samples.length ? samples[0] : null;
      const last = samples.length ? samples[samples.length - 1] : null;
      const dist = (first && last) ? Math.hypot(last.x - first.x, last.y - first.y, last.z - first.z) : null;
      return {
        track: (s.track || []).slice(),
        readout: (document.getElementById('route-readout')?.textContent || '').trim(),
        rideStatus: s.rideStatus ?? null,
        samples: samples.length,
        lastSpeed: last ? last.speed : null,
        seamDistance: dist,
      };
    });
    record(
      'shared joined circuit readout and 3 m/s return',
      '?track=1snLLttttLLs imports the 460 m joined circuit, readout reports joined seam and 44 m return, and Test ride completes returning near 3 m/s at the seam',
      `track=${JSON.stringify(circuitTest.track)} readout="${circuitTest.readout}" rideStatus=${circuitTest.rideStatus} samples=${circuitTest.samples} lastSpeed=${circuitTest.lastSpeed} seam=${circuitTest.seamDistance}`,
      circuitTest.track.join() === 'station,launch,curve-left,curve-left,straight,straight,straight,straight,curve-left,curve-left,station'.split(',').join(',') &&
        /joined/i.test(circuitReadout) && /460/.test(circuitReadout) && /44/.test(circuitReadout) &&
        circuitTest.rideStatus === 'complete' && circuitTest.samples > 10 &&
        circuitTest.lastSpeed != null && Math.abs(circuitTest.lastSpeed - 3) < 1e-4 &&
        circuitTest.seamDistance != null && circuitTest.seamDistance < 1e-6
    );

    // mirrored joined circuit
    await navigate(`${baseUrl}?track=1snRRttttRRs`);
    await sleep(900);
    const mirroredReadout = await evFn(() => (document.getElementById('route-readout')?.textContent || '').trim());
    await clickSelector('[data-action="test"]');
    await sleep(900);
    const mirroredTest = await evFn(() => {
      const s = window.__gravityPark || {};
      const samples = Array.isArray(s.rideSamples) ? s.rideSamples : [];
      const last = samples.length ? samples[samples.length - 1] : null;
      return { rideStatus: s.rideStatus ?? null, samples: samples.length, lastSpeed: last ? last.speed : null, readout: (document.getElementById('route-readout')?.textContent || '').trim() };
    });
    record(
      'mirrored joined circuit readout and return',
      '?track=1snRRttttRRs imports the mirrored joined circuit with joined readout and completes near 3 m/s',
      `readout="${mirroredReadout}" rideStatus=${mirroredTest.rideStatus} samples=${mirroredTest.samples} lastSpeed=${mirroredTest.lastSpeed}`,
      /joined/i.test(mirroredReadout) && /460/.test(mirroredReadout) && /44/.test(mirroredReadout) &&
        mirroredTest.rideStatus === 'complete' && mirroredTest.samples > 10 &&
        mirroredTest.lastSpeed != null && Math.abs(mirroredTest.lastSpeed - 3) < 1e-4
    );

    // geometrically open starter stays one-way and testable
    await resetApp(urlArg);
    await sleep(600);
    const starterReadout = await evFn(() => (document.getElementById('route-readout')?.textContent || '').trim());
    await clickSelector('[data-action="test"]');
    await sleep(900);
    const starterTest = await evFn(() => {
      const s = window.__gravityPark || {};
      return { rideStatus: s.rideStatus ?? null, samples: Array.isArray(s.rideSamples) ? s.rideSamples.length : 0, readout: (document.getElementById('route-readout')?.textContent || '').trim() };
    });
    record(
      'open starter route stays one-way and testable',
      'starter track readout stays one-way (not joined) while Test ride still completes',
      `readout="${starterReadout}" rideStatus=${starterTest.rideStatus} samples=${starterTest.samples}`,
      /one-way/i.test(starterReadout) && !/joined/i.test(starterReadout) &&
        starterTest.rideStatus != null && starterTest.samples > 10
    );

    await setViewport(1440, 900);
    const paletteLayout = await evFn(() => {
      const palette = document.getElementById('pieces');
      const builder = palette?.closest('.panel__body');
      if (!builder) return null;
      const boundary = builder.getBoundingClientRect().bottom;
      const bottom = Math.max(...Array.from(palette.querySelectorAll('[data-part]'), (piece) => piece.getBoundingClientRect().bottom));
      return { bottom, boundary };
    });
    record(
      'the measured route leaves the entire piece palette visible at 1440x900',
      'the builder body fits all four piece rows above the separate timeline',
      `paletteBottom=${paletteLayout?.bottom} builderBottom=${paletteLayout?.boundary}`,
      !!paletteLayout && paletteLayout.bottom <= paletteLayout.boundary + 0.5
    );

    // desktop/mobile layout for circuit page
    await setViewport(1366, 900);
    const ovDeskC = await overflow();
    await setViewport(390, 844);
    const ovMobC = await overflow();
    await setViewport(1366, 900);
    record(
      'circuit page has no horizontal overflow on desktop or mobile',
      'document scrollWidth fits clientWidth at 1366px and 390px for the joined circuit',
      `desktop ${ovDeskC.scrollWidth}>${ovDeskC.clientWidth} overflow=${ovDeskC.overflow}; mobile ${ovMobC.scrollWidth}>${ovMobC.clientWidth} overflow=${ovMobC.overflow}`,
      !ovDeskC.overflow && !ovMobC.overflow
    );

  }

  async function groupAirtime() {
    // --- airtime challenge route: build, test, reload, and unpaid shared preview ---
    await resetApp(urlArg);
    await setViewport(1366, 900);
    const airtimeGuide = await evFn(() => {
      const guide = document.querySelector('[data-airtime-goal]') || document.querySelector('[data-scenario]');
      const rect = guide.getBoundingClientRect();
      const panel = guide.closest('.panel__body');
      return {
        text: guide.textContent,
        visible: rect.top >= 0 && rect.bottom <= innerHeight &&
          (!panel || rect.bottom <= panel.getBoundingClientRect().bottom),
      };
    });
    record(
      'the airtime requirements are visible before testing',
      'the full airtime, energy, and force requirements are in view without scrolling the park panel',
      `visible=${airtimeGuide.visible} text="${airtimeGuide.text}"`,
      airtimeGuide.visible && /3 moments/.test(airtimeGuide.text) && /2\.5 s/.test(airtimeGuide.text) &&
        /0\.08 kWh/.test(airtimeGuide.text) && /G limits/.test(airtimeGuide.text)
    );
    await clickSelector('[data-action="clear"]');
    await sleep(400);
    for (const part of ['lift', 'drop', 'hill', 'hill', 'straight', 'hill', 'hill', 'station']) {
      await clickSelector(`[data-part="${part}"]`);
      await sleep(250);
    }
    await sleep(800);
    const airBuilt = await evFn(() => {
      const s = window.__gravityPark || {};
      return { track: (s.track || []).slice(), cash: s.park?.cash ?? null, open: s.park?.open ?? null };
    });
    await clickSelector('[data-action="test"]');
    await sleep(1200);
    const airTest = await evFn(() => {
      const s = window.__gravityPark || {};
      const p = s.park || {};
      return {
        rideStatus: s.rideStatus ?? null,
        samples: Array.isArray(s.rideSamples) ? s.rideSamples.length : 0,
        summary: s.rideSummary || null,
        airtimeText: (document.querySelector('[data-airtime-goal]')?.textContent || '').trim(),
        completed: Array.isArray(p.scenario?.completed) ? p.scenario.completed.slice() : [],
        open: p.open ?? null,
        sharedImport: !!s.sharedImport,
      };
    });
    const airSummary = airTest.summary || {};
    const airGFinite = Number.isFinite(airSummary.minG) && Number.isFinite(airSummary.maxG) && Number.isFinite(airSummary.maxLateralG);
    record(
      'airtime route builds and tests complete',
      'station/lift/drop/hill/hill/straight/hill/hill/station runs a complete test with >=3 moments, >=2.5 s, <=0.08 kWh and finite G',
      `track=${JSON.stringify(airBuilt.track)} status=${airTest.rideStatus} samples=${airTest.samples} moments=${airSummary.airtimeCount} airtime=${Number(airSummary.airtime).toFixed(3)} gridKWh=${Number(airSummary.gridEnergyKWh).toFixed(4)} minG=${airSummary.minG} maxG=${airSummary.maxG} lateral=${airSummary.maxLateralG}`,
      airTest.rideStatus === 'complete' && airTest.samples > 0 &&
        Number(airSummary.airtimeCount) >= 3 && Number(airSummary.airtime) >= 2.5 &&
        Number(airSummary.gridEnergyKWh) <= 0.08 && airGFinite
    );
    record(
      'airtime goal is awarded for the paid test',
      'the paid test awards and exposes the airtime milestone alongside the ride summary',
      `completed=${JSON.stringify(airTest.completed)} scenario="${airTest.airtimeText.slice(0, 160)}"`,
      Array.isArray(airTest.completed) && airTest.completed.includes('airtime-goal') &&
        /Airtime Goal complete/i.test(airTest.airtimeText)
    );
    await shot('airtime-paid-test');

    // reload: award persists (even with closed park)
    await navigate(urlArg);
    await sleep(1000);
    const airReload = await evFn(() => {
      const s = window.__gravityPark || {};
      const p = s.park || {};
      return {
        track: (s.track || []).slice(),
        completed: Array.isArray(p.scenario?.completed) ? p.scenario.completed.slice() : [],
        open: p.open ?? null,
        airtimeText: (document.querySelector('[data-airtime-goal]')?.textContent || '').trim(),
      };
    });
    record(
      'airtime goal persists after reload',
      'reloading keeps the awarded airtime milestone in the saved park',
      `track=${JSON.stringify(airReload.track)} completed=${JSON.stringify(airReload.completed)} open=${airReload.open}`,
      airReload.open === false && airReload.completed.includes('airtime-goal') && /Airtime Goal complete/i.test(airReload.airtimeText)
    );
    await shot('airtime-paid-reload');

    // unpaid shared preview of the same route: measurements visible, no award
    const airEnc = encodeTrack(['station', 'lift', 'drop', 'hill', 'hill', 'straight', 'hill', 'hill', 'station']);
    await resetApp(urlArg);
    const paidSetupRemoved = await clickSelector('[data-action="remove"][data-index="8"]');
    const paidSetupRestored = await clickSelector('[data-part="station"]');
    const paidBeforeAirtimePreview = await savedState();
    const airShareUrl = new URL(urlArg);
    airShareUrl.searchParams.set('track', airEnc);
    await navigate(airShareUrl.toString());
    await sleep(1000);
    const airPreview = await evFn(() => {
      const s = window.__gravityPark || {};
      const p = s.park || {};
      return {
        track: (s.track || []).slice(),
        sharedImport: !!s.sharedImport,
        cash: p.cash ?? null,
        completed: Array.isArray(p.scenario?.completed) ? p.scenario.completed.slice() : [],
        airtimeText: (document.querySelector('[data-airtime-goal]')?.textContent || '').trim(),
      };
    });
    await clickSelector('[data-action="test"]');
    await sleep(1200);
    const airPreviewTest = await evFn(() => {
      const s = window.__gravityPark || {};
      const p = s.park || {};
      return {
        rideStatus: s.rideStatus ?? null,
        samples: Array.isArray(s.rideSamples) ? s.rideSamples.length : 0,
        summary: s.rideSummary || null,
        sharedImport: !!s.sharedImport,
        cash: p.cash ?? null,
        completed: Array.isArray(p.scenario?.completed) ? p.scenario.completed.slice() : [],
        airtimeText: (document.querySelector('[data-airtime-goal]')?.textContent || '').trim(),
      };
    });
    const pvSummary = airPreviewTest.summary || {};
    const pvGFinite = Number.isFinite(pvSummary.minG) && Number.isFinite(pvSummary.maxG) && Number.isFinite(pvSummary.maxLateralG);
    record(
      'unpaid shared preview shows measurements without award',
      'the same route can be tested for free in preview mode, displaying finite G and measurements, but without awarding or showing the milestone completed',
      `sharedImport=${airPreviewTest.sharedImport} status=${airPreviewTest.rideStatus} samples=${airPreviewTest.samples} moments=${pvSummary.airtimeCount} airtime=${Number(pvSummary.airtime).toFixed(3)} gridKWh=${Number(pvSummary.gridEnergyKWh).toFixed(4)} minG=${pvSummary.minG} maxG=${pvSummary.maxG} lateral=${pvSummary.maxLateralG} completed=${JSON.stringify(airPreviewTest.completed)} scenario="${airPreviewTest.airtimeText.slice(0, 180)}"`,
      airPreviewTest.sharedImport === true && airPreviewTest.rideStatus === 'complete' &&
        airPreviewTest.samples > 0 && Number(pvSummary.airtimeCount) >= 3 &&
        Number(pvSummary.airtime) >= 2.5 && Number(pvSummary.gridEnergyKWh) <= 0.08 && pvGFinite &&
        !airPreviewTest.completed.includes('airtime-goal') &&
        airPreview.cash === airPreviewTest.cash && /Preview only/.test(airPreviewTest.airtimeText) &&
        /4 moments, 2\.96 s, 0\.076 kWh/.test(airPreviewTest.airtimeText) &&
        !/Airtime Goal complete/i.test(airPreviewTest.airtimeText)
    );
    await shot('airtime-unpaid-preview');

    const previewEstimate = await gridEstimate();
    const pvPeak = Number(pvSummary.peakGridKW);
    record(
      'shared preview labels the grid estimate as preview only',
      'an unpaid shared test shows the same peak-based estimate prefixed with Preview only',
      `estimate="${previewEstimate.text}" hidden=${previewEstimate.hidden} peak=${Number.isFinite(pvPeak) ? pvPeak.toFixed(1) : null}`,
      !previewEstimate.hidden && Number.isFinite(pvPeak) &&
        previewEstimate.text.startsWith(`Preview only · Grid peak ${pvPeak.toFixed(1)} kW · `) &&
        /(capacity included|[\d.]+ € capacity per day with dispatches)$/.test(previewEstimate.text)
    );

    const previewDayState = () => evFn(() => {
      const { park, sharedImport } = window.__gravityPark;
      return {
        day: park.day,
        cash: park.cash,
        sharedImport,
        completed: park.scenario.completed,
        saved: localStorage.getItem('gravity-park.save'),
        status: document.getElementById('status').textContent,
      };
    });
    const beforePreviewDay = await previewDayState();
    const clickedPreviewDay = await clickSelector('[data-action="next-day"]');
    const afterPreviewDay = await previewDayState();
    record(
      'advancing an unpaid preview preserves the paid park and airtime milestone',
      'Next day requests adoption and leaves day, cash, the milestone and the saved park alone',
      `day ${beforePreviewDay.day}→${afterPreviewDay.day} cash ${beforePreviewDay.cash}→${afterPreviewDay.cash} completed=${JSON.stringify(afterPreviewDay.completed)} sameSave=${beforePreviewDay.saved === afterPreviewDay.saved} status="${afterPreviewDay.status}"`,
      paidSetupRemoved.ok && paidSetupRestored.ok && paidBeforeAirtimePreview?.track.length === 9 &&
        beforePreviewDay.saved !== null && clickedPreviewDay.ok && afterPreviewDay.sharedImport && beforePreviewDay.day === afterPreviewDay.day &&
        beforePreviewDay.cash === afterPreviewDay.cash && beforePreviewDay.saved === afterPreviewDay.saved &&
        !afterPreviewDay.completed.includes('airtime-goal') && /Adopt the shared design/.test(afterPreviewDay.status)
    );

  }

  async function groupMilestones() {
    const click = async (selector) => {
      const result = await clickSelector(selector);
      if (!result.ok) throw new Error(result.reason);
    };
    const completed = () => evFn(() => window.__gravityPark.park.scenario.completed);
    const rawSave = () => evFn(() => localStorage.getItem('gravity-park.save'));
    await resetApp(urlArg);
    const route = ['station', 'lift', 'drop', 'hill', 'hill', 'curve', 'hill', 'curve', 'hill', 'station'];
    await click('[data-action="clear"]');
    for (const part of route.slice(1)) await click(`[data-part="${part}"]`);

    // Build the documented connected park with the ordinary keyboard controls.
    const placements = [
      { type: 'path', xs: [3, 4, 5, 6, 7, 8, 9, 10], z: 0 },
      { type: 'snack', xs: [3, 5, 7, 9], z: 1 },
      { type: 'thrill', xs: [4, 6], z: 1 },
    ];
    const move = async (difference, forward, backward) => {
      const key = difference >= 0 ? forward : backward;
      for (let n = 0; n < Math.abs(difference); n++) await pressKey(key[0], key[0], key[1]);
    };
    for (const { type, xs, z } of placements) {
      await evFn((tool) => document.querySelector(`[data-facility="${tool}"]`)?.focus(), type);
      await pressEnter();
      for (const x of xs) {
        const cursor = await evFn(() => {
          const { x, z } = window.__gravityPark.hoverGrid;
          return { x: Math.round(x), z: Math.round(z) };
        });
        await move(x - cursor.x, ['ArrowRight', 39], ['ArrowLeft', 37]);
        await move(z - cursor.z, ['ArrowDown', 40], ['ArrowUp', 38]);
        await pressEnter();
      }
    }
    await pressKey('Escape', 'Escape', 27);
    const built = await snap();
    const allPlaced = placements.every(({ type, xs, z }) =>
      xs.every((x) => built.facilityList.some((f) => f.type === type && f.x === x && f.z === z)));
    record(
      'four park milestones start from a keyboard-built paid track and connected park',
      'the documented route and 14 facilities are placed through normal controls at a €10 ticket price with €20 remaining',
      `track=${built.track.join()} facilities=${built.facilities} allPlaced=${allPlaced} cash=${built.cash} price=${built.price}`,
      !built.sharedImport && built.track.join() === route.join() && built.facilities === 18 &&
        allPlaced && built.cash === 20 && built.price === 10
    );

    await click('[data-action="test"]');
    const tested = await evFn(() => {
      const s = window.__gravityPark;
      return { status: s.rideStatus, summary: s.rideSummary, speed: s.rideSamples?.at(-1)?.speed,
        clearance: s.clearanceAudit?.ok, completed: s.park.scenario.completed.slice() };
    });
    await click('[data-action="open"]');
    const opened = await snap();
    const stats = tested.summary;
    record(
      'paid milestone route earns Airtime Goal and safely opens',
      'real Test completes within the airtime, energy, force and terminal limits, awards Airtime Goal, then Open preserves the starting park cash',
      `tested=${tested.status} moments=${stats?.airtimeCount} seconds=${stats?.airtime} kWh=${stats?.gridEnergyKWh} terminal=${tested.speed} clearance=${tested.clearance} open=${opened.open}`,
      tested.status === 'complete' && stats?.airtimeCount === 4 && stats.airtime >= 2.5 && stats.gridEnergyKWh <= 0.08 &&
        stats.minG >= -2 && stats.maxG <= 6 && stats.maxLateralG <= 4 && tested.speed === 3 && tested.clearance &&
        tested.completed.join() === 'airtime-goal' && opened.open && opened.cash === 20
    );

    const attendance = [];
    for (let i = 0; i < 5; i++) {
      await click('[data-action="next-day"]');
      attendance.push((await snap()).guests);
    }
    const beforeMaintenance = await snap();
    await click('[data-action="maintain"]');
    const maintained = await snap();
    await click('[data-action="next-day"]');
    const final = await snap();
    const ids = await completed();
    const maintenance = round2(beforeMaintenance.cash - maintained.cash);
    record(
      'the same ordinary park completes all four milestones by its sixth operating day',
      'maintain once after five days with wear above 50, then the sixth day records 235 guests, €11,429.06 cash and all four goal IDs',
      `attendance=${attendance.join(',')} wear=${beforeMaintenance.wear}→${maintained.wear} upkeep=${maintenance} day=${final.day} guests=${final.guests} cash=${final.cash} goals=${ids.join(',')}`,
      attendance.join() === '112,149,146,140,133' && beforeMaintenance.wear > 50 && maintained.wear < beforeMaintenance.wear &&
        maintenance === 143.80 && final.day === 7 && final.guests === 235 && final.cash === 11429.06 && final.open &&
        ids.join() === 'opening-day,crowd-pleaser,park-tycoon,airtime-goal'
    );

    const saved = await rawSave();
    await send('Page.reload', {}, sessionId);
    await sleep(1000);
    const restored = await snap();
    const restoredGoals = await completed();
    await click('[data-tab="park"]');
    await setViewport(1440, 900, { dpr: 2 });
    await rectOf('#scenario-details', 'end');
    const desktop = await shot('four-milestones-desktop');
    await setViewport(390, 844, { dpr: 2 });
    await rectOf('#scenario-details', 'end');
    const phone = await shot('four-milestones-mobile');
    const sameSave = saved !== null && (await rawSave()) === saved;
    record(
      'the park reloads with all four goals, finances and the same paid save',
      'reload restores the exact track, park day, cash, guests, ledger, and four awarded goals with desktop and mobile captures',
      `sameSave=${sameSave} day=${restored.day} cash=${restored.cash} guests=${restored.guests} goals=${restoredGoals.join(',')} desktop=${desktop?.file} mobile=${phone?.file}`,
      sameSave && restored.open && restored.track.join() === route.join() && restored.cash === final.cash &&
        restored.day === final.day && restored.guests === final.guests && restoredGoals.join() === ids.join() &&
        JSON.stringify(restored.ledger) === JSON.stringify(final.ledger) && Boolean(desktop) && Boolean(phone)
    );
    await setViewport(1366, 900);
  }

  async function groupParkBalance() {
    const click = async (selector) => {
      const result = await clickSelector(selector);
      if (!result.ok) throw new Error(result.reason);
    };
    const readPark = () => evFn(() => {
      const { park, track, sharedImport } = window.__gravityPark;
      return { park, track, sharedImport };
    });
    const rawSave = () => evFn(() => localStorage.getItem('gravity-park.save'));

    async function playPark(label, route) {
      await resetApp(urlArg);
      await click('[data-action="clear"]');
      for (const part of route.slice(1)) await click(`[data-part="${part}"]`);
      await click('[data-action="test"]');
      const tested = await evFn(() => {
        const s = window.__gravityPark;
        return {
          status: s.rideStatus,
          clearance: s.clearanceAudit?.ok,
          speed: s.rideSamples?.at(-1)?.speed,
          maxG: s.rideSummary?.maxG,
        };
      });
      await click('[data-action="open"]');
      const opened = await readPark();
      const start = opened.park;
      record(
        `${label} park opens after a paid build and a safe measured ride`,
        'a paid catalog route completes with clearance and 3 m/s terminal speed, then opens at the default €10',
        `track=${opened.track.join()} tested=${JSON.stringify(tested)} open=${start.open} cash=${start.cash} price=${start.price}`,
        !opened.sharedImport && opened.track.join() === route.join() && start.open && start.day === 1 &&
          start.price === 10 && tested.status === 'complete' && tested.clearance === true &&
          tested.speed === 3 && Number.isFinite(tested.maxG)
      );

      const days = [];
      for (let i = 0; i < 14; i += 1) {
        await click('[data-action="next-day"]');
        const operated = (await readPark()).park;
        let maintenance = null;
        if (operated.wear > 55) {
          await click('[data-action="maintain"]');
          maintenance = (await readPark()).park;
        }
        days.push({
          day: operated.day,
          guests: operated.guests,
          wear: operated.wear,
          maintainedWear: maintenance?.wear ?? null,
          upkeep: maintenance ? round2(operated.cash - maintenance.cash) : 0,
        });
      }

      const finish = (await readPark()).park;
      const attendance = days.reduce((total, day) => total + day.guests, 0);
      const visits = days.map((day) => day.guests);
      const operatingProfit = round2(finish.cash - start.cash);
      const ledgerProfit = round2(finish.ledger.profit - start.ledger.profit);
      const upkeep = round2(finish.ledger.maintenance - start.ledger.maintenance);
      const plannedMaintenance = days.filter((day) => day.wear > 55);
      record(
        `${label} park operates for 14 days with upkeep and balanced finances`,
        'fourteen distinct operating days count all daily admissions and maintenance above 55% wear. Cash and ledger record the same operating gain',
        `day=${finish.day} dailyGuests=${visits} totalAdmissions=${attendance} finalGuests=${finish.guests} cash=${finish.cash} operatingProfit=${operatingProfit} ledgerDelta=${ledgerProfit} upkeep=${upkeep} maintenance=${JSON.stringify(plannedMaintenance)}`,
        finish.open && finish.price === 10 && finish.day === 15 &&
          days.every((day, i) => day.day === i + 2 && day.guests > 0) &&
          plannedMaintenance.length > 0 && plannedMaintenance.every((day) => day.maintainedWear < day.wear && day.upkeep > 0) &&
          finish.ledger.other === start.ledger.other && operatingProfit > 0 && operatingProfit === ledgerProfit
      );

      const saved = await rawSave();
      await send('Page.reload', {}, sessionId);
      await sleep(1250);
      const reloaded = await readPark();
      const sameSave = saved !== null && saved === await rawSave();
      record(
        `${label} park retains final operating state after reload`,
        'the same raw save restores the route, price, money, guest count, wear, invoice and ledger from the played park',
        `day=${reloaded.park.day} cash=${reloaded.park.cash} guests=${reloaded.park.guests} wear=${reloaded.park.wear} sameSave=${sameSave}`,
        sameSave && reloaded.track.join() === route.join() && reloaded.park.open &&
          ['day', 'cash', 'guests', 'wear', 'price', 'lastDayMessage'].every((key) => reloaded.park[key] === finish[key]) &&
          JSON.stringify(reloaded.park.ledger) === JSON.stringify(finish.ledger)
      );

      await setViewport(1440, 900, { dpr: 2 });
      await click('[data-tab="park"]');
      await evFn(() => document.querySelector('#park-details')?.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await sleep(150);
      await shot(`park-balance-${label}-desktop`);
      await setViewport(390, 844, { dpr: 2, mobile: true });
      await evFn(() => document.querySelector('#park-details')?.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await sleep(150);
      await shot(`park-balance-${label}-mobile`);
      await setViewport(1366, 900);

      return { attendance, operatingProfit, upkeep, maxG: tested.maxG };
    }

    const moderate = await playPark('moderate', ['station', 'lift', 'drop', 'hill', 'hill', 'curve', 'hill', 'hill', 'curve', 'hill', 'station']);
    const highG = await playPark('high-g', ['station', 'lift', 'drop', 'hill', 'loop', 'hill', 'curve', 'hill', 'station']);
    record(
      'higher vertical G reduces admissions and operating profit at the same price',
      'over the same 14 days and upkeep rules the higher-G park has fewer admissions, greater upkeep and at least 15% less operating profit',
      `moderate=${JSON.stringify(moderate)} highG=${JSON.stringify(highG)}`,
      highG.maxG > moderate.maxG && highG.attendance < moderate.attendance &&
        highG.upkeep > moderate.upkeep && highG.operatingProfit <= moderate.operatingProfit * 0.85
    );
  }

  async function groupTerminalGate() {
    // --- terminal route gate: opening needs a safe arrival at a terminal station ---
    async function buildTrackFromParts(parts) {
      await resetApp(urlArg);
      await clickSelector('[data-action="clear"]');
      await sleep(250);
      for (const part of parts) {
        await clickSelector(`[data-part="${part}"]`);
        await sleep(120);
      }
      await sleep(250);
    }

    async function runTerminalAuditCase(name, parts, expectOpen, fragments) {
      await buildTrackFromParts(parts);
      await clickSelector('[data-action="test"]');
      await sleep(700);
      let s = await snap();
      const tested = s.rideStatus === 'complete' && s.rideSamples > 0;
      const finalSpeed = await evFn(() => {
        const rows = window.__gravityPark && window.__gravityPark.rideSamples;
        return Array.isArray(rows) && rows.length ? rows[rows.length - 1].speed : null;
      });
      const estimateBeforeOpen = await gridEstimate();
      await clickSelector('[data-action="open"]');
      await sleep(300);
      s = await snap();
      const openOk = expectOpen ? s.open === true : s.open === false;
      const missing = (fragments || []).filter((f) => !(s.statusText || '').includes(f));
      record(
        name,
        expectOpen
          ? 'the draft tests and the park opens'
          : `the draft still tests but opening is refused with status showing: ${(fragments || []).join(' / ')}`,
        `track=${JSON.stringify(s.track)} tested=${tested} finalSpeed=${finalSpeed} open=${s.open} status="${s.statusText}"`,
        tested && openOk && missing.length === 0,
        `missing=${JSON.stringify(missing)} parkMessage="${s.parkMessage}"`
      );
      return { tested, finalSpeed, openOk, missing, estimateBeforeOpen };
    }

    await runTerminalAuditCase('station-only draft tests but open is refused', [], false, ['ride element']);
    await runTerminalAuditCase('launch draft without terminal station tests but open is refused', ['launch'], false, ['end at a station']);
    await runTerminalAuditCase('launch into station finishing above 3 m/s tests but open is refused', ['launch', 'station'], false, ['12.11 m/s']);
    await runTerminalAuditCase('launch + brake + station finishes at 3 m/s and opens', ['launch', 'brake', 'station'], true, []);
    const launchGate = await runTerminalAuditCase('launch + hill + brake + station finishes at 3 m/s and opens', ['launch', 'hill', 'brake', 'station'], true, []);
    record(
      'launch estimate before opening forecasts the capacity fee',
      'a complete launch test shows its 200.4 kW grid peak and the 14.04 € per-day capacity fee before the park opens',
      `estimate="${launchGate.estimateBeforeOpen.text}" hidden=${launchGate.estimateBeforeOpen.hidden}`,
      !launchGate.estimateBeforeOpen.hidden &&
        launchGate.estimateBeforeOpen.text === 'Grid peak 200.4 kW · 14.04 € capacity per day with dispatches'
    );

    const poweredPark = await snap();
    const poweredEstimate = await gridEstimate();
    await clickSelector('[data-action="next-day"]');
    const poweredDay = await snap();
    const billedCapacity = (poweredDay.parkMessage || '').match(/capacity ([\d.]+) €/)?.[1] ?? null;
    const estimatedCapacity = poweredEstimate.text.match(/([\d.]+) € capacity/)?.[1] ?? null;
    const poweredProfitDelta = round2(Number.parseFloat(poweredDay.ledger.profit) - Number.parseFloat(poweredPark.ledger.profit));
    record(
      'powered launch includes the measured capacity fee in the daily energy bill',
      'the cleared starter and launch build leave a 2200 € construction credit in Other, so the operated day bills 14.04 € of capacity in 14.21 € energy, matches the shown estimate exactly, and its 579.42 € profit lifts cumulative profit to 2779.42 € while cash rises by the daily profit',
      `cash ${poweredPark.cash}→${poweredDay.cash} other=${poweredPark.ledger.other}→${poweredDay.ledger.other} profit=${poweredPark.ledger.profit}→${poweredDay.ledger.profit} (day +${poweredProfitDelta}) message="${poweredDay.parkMessage}" estimate="${poweredEstimate.text}"`,
      poweredDay.open && poweredDay.day === poweredPark.day + 1 && poweredDay.ledger.energy === '14.21 €' &&
        poweredPark.ledger.other === '-2200.00 €' && poweredDay.ledger.other === '-2200.00 €' &&
        poweredProfitDelta === 579.42 && poweredDay.ledger.profit === '2779.42 €' &&
        Math.abs(poweredDay.cash - poweredPark.cash - poweredProfitDelta) < 0.005 &&
        /energy 14\.21 € \(capacity 14\.04 €\)/.test(poweredDay.parkMessage) &&
        !poweredEstimate.hidden && estimatedCapacity !== null && estimatedCapacity === billedCapacity && billedCapacity === '14.04'
    );
    await shot('capacity-day-one');

    const lastDayReceipt = () => evFn(() => document.querySelector('#park-details .empty').textContent);
    const dayReceipt = await lastDayReceipt();
    const daySave = await evFn(() => localStorage.getItem('gravity-park.save'));
    const priceClick = await clickSelector('#price');
    const priceUpdated = await snap();
    const receiptAfterPrice = await lastDayReceipt();
    const maintainClick = await clickSelector('[data-action="maintain"]');
    const maintainedLaunchPark = await snap();
    const receiptAfterMaintenance = await lastDayReceipt();
    await navigate(urlArg);
    const reloadedLaunchPark = await snap();
    const receiptAfterReload = await lastDayReceipt();
    record(
      'the last operating-day invoice survives price, maintenance, and reload',
      'the actual 14.04 € capacity bill remains visible through a real price change, maintenance, and reload while the cumulative ledger drops from 2779.42 € to 2718.74 € for the 60.68 € maintenance',
      `invoice=${JSON.stringify(dayReceipt)} afterPrice=${JSON.stringify(receiptAfterPrice)} afterMaintain=${JSON.stringify(receiptAfterMaintenance)} afterReload=${JSON.stringify(receiptAfterReload)} price=${poweredDay.price}→${priceUpdated.price} maintenance=${poweredDay.ledger.maintenance}→${maintainedLaunchPark.ledger.maintenance} profit=${poweredDay.ledger.profit}→${maintainedLaunchPark.ledger.profit} cash=${poweredDay.cash}→${maintainedLaunchPark.cash}`,
      dayReceipt === poweredDay.parkMessage && dayReceipt.includes('energy 14.21 € (capacity 14.04 €)') &&
        priceClick.ok && priceUpdated.price !== poweredDay.price && /ticket price set/i.test(priceUpdated.statusText) &&
        maintainClick.ok && /maintenance completed/i.test(maintainedLaunchPark.statusText) &&
        maintainedLaunchPark.ledger.maintenance === '91.98 €' && maintainedLaunchPark.ledger.profit === '2718.74 €' &&
        maintainedLaunchPark.ledger.other === '-2200.00 €' &&
        round2(Number.parseFloat(maintainedLaunchPark.ledger.maintenance) - Number.parseFloat(poweredDay.ledger.maintenance)) === 60.68 &&
        Math.abs(poweredDay.cash - maintainedLaunchPark.cash - 60.68) < 0.005 &&
        reloadedLaunchPark.open && reloadedLaunchPark.price === priceUpdated.price &&
        reloadedLaunchPark.cash === maintainedLaunchPark.cash &&
        JSON.stringify(reloadedLaunchPark.ledger) === JSON.stringify(maintainedLaunchPark.ledger) &&
        receiptAfterPrice === dayReceipt && receiptAfterMaintenance === dayReceipt && receiptAfterReload === dayReceipt
    );

    const legacyInvoiceSeeded = await evFn((raw) => {
      if (!raw) return false;
      const save = JSON.parse(raw);
      delete save.state.park.lastDayMessage;
      localStorage.setItem('gravity-park.save', JSON.stringify(save));
      return true;
    }, daySave);
    await navigate(urlArg);
    const legacyPriceClick = await clickSelector('#price');
    const legacyReceipt = await lastDayReceipt();
    record(
      'an existing save keeps the operating invoice already stored in the park message',
      'after loading a save from the old format, a subsequent price change preserves its last operating-day invoice',
      `seeded=${legacyInvoiceSeeded} clicked=${legacyPriceClick.ok} invoice=${JSON.stringify(legacyReceipt)}`,
      legacyInvoiceSeeded && legacyPriceClick.ok && legacyReceipt === dayReceipt
    );

    const estimateFit = [];
    for (const width of [390, 320]) {
      await setViewport(width, 844);
      estimateFit.push(await evFn(() => {
        const el = document.querySelector('[data-grid-estimate]');
        const de = document.documentElement;
        const rect = el ? el.getBoundingClientRect() : null;
        return {
          width: innerWidth,
          docOverflow: de.scrollWidth > de.clientWidth + 1,
          estimateOverflow: el ? el.scrollWidth > el.clientWidth + 1 : null,
          right: rect ? Math.round(rect.right) : null,
          text: (el?.textContent || '').trim(),
        };
      }));
    }
    await setViewport(1366, 900);
    record(
      'grid estimate fits at 390 and 320 widths',
      'the estimate line stays inside its box and the document at 390px and 320px without horizontal overflow',
      estimateFit.map((f) => `${f.width}px docOverflow=${f.docOverflow} estimateOverflow=${f.estimateOverflow} right=${f.right}`).join('; '),
      estimateFit.every((f) => !f.docOverflow && f.estimateOverflow === false && f.text.length > 0)
    );

    const launchLastIndex = (await snap()).track.length - 1;
    await clickSelector(`#timeline button[data-action="remove"][data-index="${launchLastIndex}"]`);
    await sleep(300);
    const editedEstimate = await gridEstimate();
    record(
      'editing the track hides the stale grid estimate',
      'after a track edit the previous estimate disappears together with the invalidated test summary',
      `before="${poweredEstimate.text}" after="${editedEstimate.text}" hidden=${editedEstimate.hidden} rideStatus=${(await snap()).rideStatus}`,
      !poweredEstimate.hidden && editedEstimate.hidden && editedEstimate.text === ''
    );

    await resetApp(urlArg);
    await clickSelector('[data-action="test"]');
    const paidTerminalPark = await snap();
    const paidTerminalSave = await savedState();
    const rawPaidTerminalSave = await evFn(() => localStorage.getItem('gravity-park.save'));
    const paidTerminalEconomy = await evFn(() => ({
      cash: window.__gravityPark.park.cash,
      ledger: window.__gravityPark.park.ledger,
    }));
    const positiveExtremeExplanation = 'The tested ride is too extreme to open. Vertical G +6.212 at 187.5 m (step 5, Vertical loop). Limit +6 G.';
    const negativeExtremeExplanation = 'The tested ride is too extreme to open. Vertical G -3.627 at 378.5 m (step 9, Air-time hill). Limit -2 G.';
    const rawSaveNow = () => evFn(() => localStorage.getItem('gravity-park.save'));
    const extremeState = () => evFn(() => {
      const s = window.__gravityPark;
      return {
        track: (s.track || []).slice(),
        rideStatus: s.rideStatus ?? null,
        rideSamples: Array.isArray(s.rideSamples) ? s.rideSamples.length : 0,
        terminalSpeed: s.rideSamples?.at(-1)?.speed ?? null,
        clearance: s.clearanceAudit?.ok === true,
        preview: s.sharedImport === true,
        open: s.park.open === true,
        cash: s.park.cash,
        ledger: s.park.ledger,
        statusText: (document.getElementById('status')?.textContent || '').trim(),
        parkMessage: s.park.message || '',
        sampleText: (document.getElementById('sample-readout')?.textContent || '').trim(),
        chartLabel: document.getElementById('telemetry-canvas')?.getAttribute('aria-label') || '',
      };
    });
    const runMeasuredExtremePreview = async ({ label, track, explanation }) => {
      const previewUrl = new URL(urlArg);
      previewUrl.searchParams.set('track', encodeTrack(track));
      await navigate(previewUrl.toString());
      await clickSelector('[data-action="test"]');
      await sleep(900);
      const tested = await extremeState();
      const rawAfterTest = await rawSaveNow();
      let desktop = null;
      let phone = null;
      if (label === 'positive') {
        await setViewport(1440, 900, { dpr: 2 });
        await evFn(() => document.querySelector('.telemetry')?.scrollIntoView({ block: 'center', behavior: 'instant' }));
        const peak = await scrubPeak('positive measured G refusal');
        await sleep(180);
        desktop = await shot('terminal-gate-positive-measured-desktop');
        console.log(`[measured-g-capture] ${peak}`);
        await setViewport(390, 844, { dpr: 2, mobile: true });
        await evFn(() => document.querySelector('.telemetry')?.scrollIntoView({ block: 'center', behavior: 'instant' }));
        await sleep(180);
        phone = await shot('terminal-gate-positive-measured-mobile');
        const { sampleText } = await extremeState();
        if (!sampleText.startsWith('187.5 m · +6.21 G vertical')) {
          throw new Error(`Expected the measured peak to remain selected in both captures, got "${sampleText}"`);
        }
        await setViewport(1366, 900);
      }
      await clickSelector('[data-action="open"]');
      await sleep(350);
      const opened = await extremeState();
      const rawAfterOpen = await rawSaveNow();
      const economyUnchanged = (state) => state.cash === paidTerminalEconomy.cash &&
        JSON.stringify(state.ledger) === JSON.stringify(paidTerminalEconomy.ledger);
      const invariants = (state) => state.track.join() === track.join() &&
        state.rideStatus === 'complete' && state.terminalSpeed === 3 && state.clearance &&
        state.preview && !state.open && state.rideSamples > 0 && economyUnchanged(state);
      record(
        `${label} measured extreme-G preview refuses Test and Open without touching the paid park`,
        `complete catalog ride at 3 m/s with clearance; Test and Open both show exactly "${explanation}"; preview, measured samples, cash, ledger and byte-identical raw save remain`,
        `test="${tested.statusText}" open="${opened.statusText}" terminal=${opened.terminalSpeed} clearance=${opened.clearance} samples=${tested.rideSamples}->${opened.rideSamples} rawTest=${rawAfterTest === rawPaidTerminalSave} rawOpen=${rawAfterOpen === rawPaidTerminalSave} cash=${paidTerminalEconomy.cash}->${opened.cash} desktop=${desktop?.file} mobile=${phone?.file}`,
        tested.statusText === `Test ride: complete. ${explanation}` &&
          opened.statusText === explanation &&
          invariants(tested) && invariants(opened) &&
          rawPaidTerminalSave != null && rawAfterTest === rawPaidTerminalSave && rawAfterOpen === rawPaidTerminalSave &&
          (label !== 'positive' || (Boolean(desktop) && Boolean(phone) &&
            /vertical and lateral G/i.test(tested.chartLabel) && /[+-]\d+\.\d{2} G vertical/.test(tested.sampleText)))
      );
      return { tested, opened, desktop, phone };
    };
    const unsafePreviewUrl = new URL(urlArg);
    unsafePreviewUrl.searchParams.set('track', encodeTrack(['station', 'launch', 'station']));
    await navigate(unsafePreviewUrl.toString());
    await clickSelector('[data-action="test"]');
    const refusedPreviewTest = await snap();
    record(
      'completed unsafe terminal test reports the opening refusal before Open',
      'station/launch/station completes at 12.11 m/s and the test status already names that opening is refused, while the measured trace stays available for preview',
      `status="${refusedPreviewTest.statusText}" rideStatus=${refusedPreviewTest.rideStatus} samples=${refusedPreviewTest.rideSamples} open=${refusedPreviewTest.open} preview=${refusedPreviewTest.sharedImport}`,
      refusedPreviewTest.rideStatus === 'complete' && refusedPreviewTest.rideSamples > 0 &&
        refusedPreviewTest.open === false && refusedPreviewTest.sharedImport === true &&
        refusedPreviewTest.statusText.includes('Test ride: complete.') &&
        refusedPreviewTest.statusText.includes('12.11 m/s') &&
        /cannot open|finish at 3 m\/s/i.test(refusedPreviewTest.statusText)
    );
    await clickSelector('[data-action="open"]');
    const refusedPreview = await snap();
    const saveAfterRefusal = await savedState();
    const rawSaveAfterRefusal = await evFn(() => localStorage.getItem('gravity-park.save'));
    record(
      'unsafe shared terminal cannot adopt the design or change the paid park',
      'the test completes but refused opening leaves the preview, cash, ledger and raw autosave byte-for-byte intact with no settlement',
      `status="${refusedPreview.statusText}" open=${refusedPreview.open} preview=${refusedPreview.sharedImport} cash=${paidTerminalSave?.cash}->${refusedPreview.cash} ledger=${JSON.stringify(paidTerminalPark.ledger)}->${JSON.stringify(refusedPreview.ledger)} rawSaveSame=${rawPaidTerminalSave != null && rawSaveAfterRefusal === rawPaidTerminalSave}`,
      refusedPreview.rideStatus === 'complete' && refusedPreview.open === false &&
        refusedPreview.sharedImport === true && refusedPreview.statusText.includes('12.11 m/s') &&
        paidTerminalSave != null && refusedPreview.cash === paidTerminalSave.cash &&
        JSON.stringify(refusedPreview.ledger) === JSON.stringify(paidTerminalPark.ledger) &&
        rawPaidTerminalSave != null && rawSaveAfterRefusal === rawPaidTerminalSave &&
        JSON.stringify(saveAfterRefusal) === JSON.stringify(paidTerminalSave)
    );

    await runMeasuredExtremePreview({
      label: 'positive',
      track: ['station', 'lift', 'lift', 'launch', 'loop', 'brake', 'station'],
      explanation: positiveExtremeExplanation,
    });
    await runMeasuredExtremePreview({
      label: 'negative',
      track: ['station', 'straight', 'lift', 'curve-left', 'straight', 'curve', 'launch', 'drop', 'hill', 'straight', 'brake', 'station'],
      explanation: negativeExtremeExplanation,
    });

    await resetApp(urlArg);
    await clickSelector('[data-action="test"]');
    await sleep(700);
    await clickSelector('[data-action="open"]');
    await sleep(300);
    const sStarterGate = await snap();
    record(
      'starter route still tests and opens under the terminal gate',
      'the default starter route completes its test and the park opens',
      `rideStatus=${sStarterGate.rideStatus} open=${sStarterGate.open} status="${sStarterGate.statusText}"`,
      sStarterGate.rideStatus === 'complete' && sStarterGate.open === true
    );

    await resetApp(urlArg);
    await clickSelector('[data-action="next-day"]');
    await sleep(400);
    const sClosedDay = await snap();
    record(
      'closed park next day still just advances the day',
      'with the park closed, Next day increments the day without guests and keeps the park closed',
      `day=${sClosedDay.day} guests=${sClosedDay.guests} open=${sClosedDay.open} status="${sClosedDay.statusText}"`,
      sClosedDay.open === false && sClosedDay.day === 2 && sClosedDay.guests === 0
    );

    // legacy save marked open whose tested route ends above the terminal speed
    await resetApp(urlArg);
    await clickSelector('[data-action="test"]');
    await sleep(700);
    await clickSelector('[data-action="open"]');
    await sleep(300);
    const beforeUnsafe = await snap();
    await evFn(() => {
      const raw = localStorage.getItem('gravity-park.save');
      const j = JSON.parse(raw);
      j.state.track = ['station', 'launch', 'station'];
      j.state.park = { ...j.state.park, open: true };
      localStorage.setItem('gravity-park.save', JSON.stringify(j));
      return true;
    });
    await evaluate(`(() => { location.reload(); return true; })()`);
    await sleep(1800);
    const sUnsafe = await snap();
    const savedAfterUnsafe = await evFn(() => {
      try { return JSON.parse(localStorage.getItem('gravity-park.save'))?.state?.park?.open ?? null; } catch { return null; }
    });
    record(
      'legacy open save with unsafe terminal closes on recovery',
      'a saved open park whose tested route finishes above 3 m/s is closed on load while track, cash, day and guests are preserved',
      `open=${sUnsafe.open} savedOpen=${JSON.stringify(savedAfterUnsafe)} parkMessage="${sUnsafe.parkMessage}" track=${JSON.stringify(sUnsafe.track)} cash ${beforeUnsafe.cash}->${sUnsafe.cash} day ${beforeUnsafe.day}->${sUnsafe.day} guests ${beforeUnsafe.guests}->${sUnsafe.guests}`,
      sUnsafe.open === false && savedAfterUnsafe === false &&
        sUnsafe.track.join() === 'station,launch,station' &&
        sUnsafe.cash === beforeUnsafe.cash && sUnsafe.day === beforeUnsafe.day && sUnsafe.guests === beforeUnsafe.guests &&
        String(sUnsafe.parkMessage || '').includes('3 m/s') &&
        String(sUnsafe.parkMessage || '').startsWith('Park closed')
    );

    // legacy save marked open whose route is extreme-G (rejected by operate) but completes/passes clearance
    await resetApp(urlArg);
    await evFn(() => {
      const raw = localStorage.getItem('gravity-park.save');
      const j = raw ? JSON.parse(raw) : { version: 1, state: { park: { cash: 2500, day: 1, guests: 0, open: false }, track: ['station','lift','drop','hill','curve','hill','curve','hill','station'], name: 'Gravity Park Coaster' } };
      j.state = j.state || {};
      j.state.track = ['station', 'lift', 'lift', 'launch', 'loop', 'brake', 'station'];
      j.state.park = { ...(j.state.park || {}), open: true, cash: 2500, day: 1, guests: 0 };
      localStorage.setItem('gravity-park.save', JSON.stringify(j));
      return true;
    });
    await evaluate(`(() => { location.reload(); return true; })()`);
    await sleep(1800);
    const sExtreme = await snap();
    const savedAfterExtreme = await evFn(() => {
      try {
        const j = JSON.parse(localStorage.getItem('gravity-park.save'));
        return { open: j?.state?.park?.open ?? null, track: j?.state?.track ?? null, cash: j?.state?.park?.cash ?? null, day: j?.state?.park?.day ?? null };
      } catch { return null; }
    });
    record(
      'legacy open save with extreme G closes on recovery',
      `a saved open park whose route completes/passes clearance but exceeds safe G is closed on load with exactly "Park closed. ${positiveExtremeExplanation}" and persisted closed; track/cash/day unchanged`,
      `open=${sExtreme.open} savedOpen=${JSON.stringify(savedAfterExtreme?.open)} parkMessage="${sExtreme.parkMessage}" track=${JSON.stringify(sExtreme.track)} cash=${sExtreme.cash} day=${sExtreme.day} savedTrack=${JSON.stringify(savedAfterExtreme?.track)}`,
      sExtreme.open === false && savedAfterExtreme?.open === false &&
        sExtreme.track.join() === 'station,lift,lift,launch,loop,brake,station' &&
        JSON.stringify(savedAfterExtreme?.track) === JSON.stringify(['station','lift','lift','launch','loop','brake','station']) &&
        sExtreme.cash === savedAfterExtreme?.cash && sExtreme.day === savedAfterExtreme?.day &&
        sExtreme.parkMessage === `Park closed. ${positiveExtremeExplanation}` &&
        sExtreme.parkMessage.length < 160
    );

    // A paid airtime milestone can complete during recovery of an unsafe station arrival.
    await resetApp(urlArg);
    await evFn(() => {
      localStorage.setItem('gravity-park.save', JSON.stringify({
        version: 1,
        state: {
          name: 'Gravity Park Coaster',
          track: ['station', 'lift', 'drop', 'hill', 'hill', 'straight', 'hill', 'hill', 'station'],
          park: { open: true, cash: 2500, day: 1 },
        },
      }));
    });
    await navigate(urlArg);
    const recoveredAirtime = await evFn(() => {
      const s = window.__gravityPark;
      const saved = JSON.parse(localStorage.getItem('gravity-park.save')).state.park;
      return { open: s.park.open, savedOpen: saved.open, message: saved.message,
        airtime: saved.scenario.completed.includes('airtime-goal'), finalSpeed: s.rideSamples.at(-1).speed };
    });
    record(
      'recovery saves the closure reason when the same test completes the airtime goal',
      'a paid test may earn the airtime goal while the parked save retains its terminal-speed closure reason',
      JSON.stringify(recoveredAirtime),
      recoveredAirtime.open === false && recoveredAirtime.savedOpen === false && recoveredAirtime.airtime &&
        recoveredAirtime.finalSpeed > 3 && /Park closed.*3 m\/s/.test(recoveredAirtime.message)
    );

    // safe open save stays open on reload
    await resetApp(urlArg);
    await clickSelector('[data-action="test"]');
    await sleep(700);
    await clickSelector('[data-action="open"]');
    await sleep(300);
    const beforeSafeReload = await snap();
    await evaluate(`(() => { location.reload(); return true; })()`);
    await sleep(1800);
    const afterSafeReload = await snap();
    const savedAfterSafeReload = await evFn(() => {
      try { return JSON.parse(localStorage.getItem('gravity-park.save'))?.state?.park?.open ?? null; } catch { return null; }
    });
    record(
      'safe open save stays open on reload',
      'a valid safe open park remains open after reload with track/cash/day unchanged and no rejection autosave side effect',
      `beforeOpen=${beforeSafeReload.open} afterOpen=${afterSafeReload.open} savedOpen=${JSON.stringify(savedAfterSafeReload)} trackBefore=${JSON.stringify(beforeSafeReload.track)} trackAfter=${JSON.stringify(afterSafeReload.track)} cash ${beforeSafeReload.cash}->${afterSafeReload.cash} day ${beforeSafeReload.day}->${afterSafeReload.day}`,
      beforeSafeReload.open === true && afterSafeReload.open === true && savedAfterSafeReload === true &&
        JSON.stringify(afterSafeReload.track) === JSON.stringify(beforeSafeReload.track) &&
        afterSafeReload.cash === beforeSafeReload.cash && afterSafeReload.day === beforeSafeReload.day
    );

    // repeated Run test on signed-open app state (explicit test fixture; no ordinary edit)
    await resetApp(urlArg);
    await clickSelector('[data-action="test"]');
    await sleep(700);
    await clickSelector('[data-action="open"]');
    await sleep(300);
    const beforeFixtureRun = await snap();
    await evFn(() => {
      const s = window.__gravityPark;
      // Explicit test fixture: place an unsafe-but-complete route into the signed-open app state
      // without using ordinary edit controls (edits would close park by design).
      s.track = ['station', 'lift', 'lift', 'launch', 'loop', 'brake', 'station'];
      s.paidTrack = s.track.slice();
      s.rideSamples = null;
      s.rideStatus = null;
      s.rideSummary = null;
      s.testedTrackKey = null;
      s.clearanceAudit = null;
      s.park = { ...s.park, open: true };
      return true;
    });
    await clickSelector('[data-action="test"]');
    await sleep(1200);
    const afterFixtureRun = await snap();
    const savedAfterFixtureRun = await evFn(() => {
      try { return JSON.parse(localStorage.getItem('gravity-park.save'))?.state?.park?.open ?? null; } catch { return null; }
    });
    record(
      'repeated Run test closes signed-open unsafe state (explicit fixture)',
      `a Run test on an explicitly fixtured signed-open state with an extreme-G complete route closes the park with exactly "Park closed. ${positiveExtremeExplanation}" and persists the closure (no ordinary editing)`,
      `beforeOpen=${beforeFixtureRun.open} afterOpen=${afterFixtureRun.open} savedOpen=${JSON.stringify(savedAfterFixtureRun)} rideStatus=${afterFixtureRun.rideStatus} parkMessage="${afterFixtureRun.parkMessage}" track=${JSON.stringify(afterFixtureRun.track)}`,
      beforeFixtureRun.open === true && afterFixtureRun.open === false && savedAfterFixtureRun === false &&
        afterFixtureRun.rideStatus === 'complete' &&
        afterFixtureRun.track.join() === 'station,lift,lift,launch,loop,brake,station' &&
        afterFixtureRun.parkMessage === `Park closed. ${positiveExtremeExplanation}` &&
        afterFixtureRun.parkMessage.length < 160
    );

  }

  async function groupMobileStatus() {
    const statusGeometry = () => evFn(() => {
      const status = document.querySelector('#status');
      const r = status.getBoundingClientRect();
      const fits = r.top >= 0 && r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
      return { fits, top: r.top, bottom: r.bottom, height: r.height, text: status.textContent.trim() };
    });
    const readSave = () => evFn(() => localStorage.getItem('gravity-park.save'));
    await resetApp(urlArg);
    await clickSelector('[data-action="test"]');
    await clickSelector('[data-action="open"]');
    await clickSelector('[data-action="next-day"]');
    const paidSave = await readSave();
    const shared = new URL(urlArg);
    shared.searchParams.set('track', encodeTrack(['station', 'lift', 'drop', 'hill', 'brake', 'station']));
    for (const width of [390, 320]) {
      await setViewport(width, 844, { dpr: 2 });
      await navigate(shared.toString());
      const before = await snap();
      const target = await rectOf('[data-facility="demolish"]', 'center');
      if (target?.clickable && target.inViewport) await tapAt(Math.round(target.x), Math.round(target.y));
      await sleep(250);
      const after = await snap();
      const bar = await statusGeometry();
      if (width === 390) await shot('mobile-status-preview-refusal');
      const savePreserved = paidSave !== null && (await readSave()) === paidSave;
      record(
        `mobile unpaid-preview Demolish keeps state and shows status at ${width}px`,
        'a real tap on Demolish leaves the paid save, cash and facilities intact and keeps the complete refusal visible',
        `button=${JSON.stringify(target)} bar=${JSON.stringify(bar)} cash=${before.cash}→${after.cash} paidSavePreserved=${savePreserved}`,
        target?.clickable && target.inViewport && before.day === 2 && before.sharedImport && after.sharedImport &&
          before.cash === after.cash && JSON.stringify(before.facilityList) === JSON.stringify(after.facilityList) &&
          savePreserved && !after.facilityType && /adopt.*facilit/i.test(bar.text) && bar.fits
      );
    }

    const unsafe = new URL(urlArg);
    unsafe.searchParams.set('track', encodeTrack(['station', 'launch', 'station']));
    await navigate(unsafe.toString());
    await clickSelector('[data-action="test"]');
    const openTarget = await rectOf('[data-action="open"]', 'center');
    if (openTarget?.clickable && openTarget.inViewport) await tapAt(Math.round(openTarget.x), Math.round(openTarget.y));
    await sleep(250);
    const refusal = await snap();
    const refusalBar = await statusGeometry();
    await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 12, y: 720, deltaX: 0, deltaY: 5000 }, sessionId);
    await sleep(250);
    const scrollEnd = await evFn(() => {
      const goal = document.querySelector('#scenario-details').getBoundingClientRect();
      const panel = document.querySelector('.panel--park').getBoundingClientRect();
      const page = document.scrollingElement;
      return {
        reachedEnd: page.scrollHeight - page.clientHeight - page.scrollTop <= 2,
        goalTop: goal.top, goalBottom: goal.bottom, panelBottom: panel.bottom,
      };
    });
    const bottomBar = await statusGeometry();
    await shot('mobile-status-terminal-scroll-end');
    record(
      'mobile long terminal-refusal status stays visible and bottom content remains reachable',
      'the full terminal-speed refusal is visible at 320px and a real scroll to the bottom clears the Park Goal and its panel above it',
      `refusal=${JSON.stringify(refusalBar)} scrollEnd=${JSON.stringify(scrollEnd)} bottomBar=${JSON.stringify(bottomBar)}`,
      openTarget?.clickable && openTarget.inViewport && !refusal.open && refusal.rideStatus === 'complete' &&
        /train must finish at 3 m\/s or less/i.test(refusalBar.text) && refusalBar.fits && refusalBar.height > 44 &&
        scrollEnd.reachedEnd && scrollEnd.goalTop >= 0 && scrollEnd.goalBottom <= bottomBar.top &&
        scrollEnd.panelBottom <= bottomBar.top && bottomBar.fits
    );
    await setViewport(1366, 900);
  }

  async function groupCrowdOffscreen() {
    await resetApp(urlArg);
    await setViewport(390, 844, { dpr: 2 });
    for (const action of ['test', 'open', 'next-day']) await clickSelector(`[data-action="${action}"]`);
    await clickSelector('[data-tab="park"]');
    await rectOf('#park-canvas', 'center');
    const crowdSnapshot = () => evFn(() => {
      const game = window.__gravityPark;
      const bounds = document.querySelector('#park-canvas').getBoundingClientRect();
      return {
        visible: bounds.bottom > 0 && bounds.top < innerHeight,
        advanced: game.crowd?.advancedTotal ?? 0, guests: game.crowd?.count ?? 0,
        cash: game.park.cash, day: game.park.day, open: game.park.open,
      };
    });
    await sleep(300);
    const before = await crowdSnapshot();
    await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 12, y: 720, deltaX: 0, deltaY: 4500 }, sessionId);
    await sleep(350);
    const hidden = await crowdSnapshot();
    await sleep(500);
    const stillHidden = await crowdSnapshot();
    await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 12, y: 640, deltaX: 0, deltaY: -4500 }, sessionId);
    await sleep(350);
    const visibleAgain = await crowdSnapshot();
    await sleep(300);
    const resumed = await crowdSnapshot();

    record(
      'the moving park crowd rests offscreen and resumes when the map returns',
      'a played park at 390px keeps the same guests, cash and day; a real scroll away freezes simulation and scrolling back resumes it',
      `before=${JSON.stringify(before)} hidden=${JSON.stringify(hidden)} held=${JSON.stringify(stillHidden)} returned=${JSON.stringify(visibleAgain)} resumed=${JSON.stringify(resumed)}`,
      before.visible && before.open && before.guests === 75 && before.advanced > 0 &&
        !hidden.visible && !stillHidden.visible && hidden.advanced === stillHidden.advanced &&
        visibleAgain.visible && resumed.visible && resumed.advanced > visibleAgain.advanced &&
        [hidden, stillHidden, visibleAgain, resumed].every((step) =>
          step.open === before.open && step.guests === before.guests && step.cash === before.cash && step.day === before.day
        )
    );
    await setViewport(1366, 900);
  }

  async function groupAmenityStops() {
    await resetApp(urlArg);
    await setViewport(1440, 900, { dpr: 2 });
    for (const action of ['test', 'open', 'next-day']) await clickSelector(`[data-action="${action}"]`);
    await clickSelector('[data-tab="park"]');
    await evFn(() => { window.__originalParkCrowd = window.__gravityPark.crowd; });

    const readCrowd = () => evFn(() => {
      const { crowd, park } = window.__gravityPark;
      const queue = Array.from(crowd?.queueDepth ?? []);
      return {
        exactCrowd: crowd === window.__originalParkCrowd,
        guests: park.guests, day: park.day, cash: park.cash,
        cohorts: Array.from(crowd?.cohortCounts ?? []),
        stopped: crowd?.state.reduce((count, state) => count + (state !== 0), 0) ?? 0,
        queue, heroes: window.__gravityPark.renderer?.heroAgents,
        snack: park.facilities.some((f) => f.type === 'snack' && f.x === 2 && f.z === 1),
      };
    });
    const waitForStop = async () => {
      let crowd = await readCrowd();
      for (let i = 0; i < 25 && !(crowd.stopped > 0 && crowd.heroes > 0); i += 1) {
        await sleep(120);
        crowd = await readCrowd();
      }
      return crowd;
    };
    const before = await waitForStop();
    if (before.stopped > 0) await shot('amenity-stop-desktop');
    await clickSelector('[data-facility="demolish"]');
    await pressKey('ArrowRight', 'ArrowRight', 39);
    await pressKey('ArrowRight', 'ArrowRight', 39);
    await pressKey('ArrowDown', 'ArrowDown', 40);
    await pressEnter();
    const demolished = await readCrowd();

    await clickSelector('[data-facility="snack"]');
    await pressEnter();
    const restored = await waitForStop();
    if (restored.stopped > 0) {
      await setViewport(390, 844, { dpr: 2 });
      await rectOf('#park-canvas', 'center');
      await waitForStop();
      await shot('amenity-stop-mobile');
    }
    record(
      'connected snack stops appear and clear through ordinary park changes',
      'a real operating day has visible stop markers; demolishing the snack clears them without resetting the crowd; rebuilding restores the stops and charges the usual facility prices',
      `before=${JSON.stringify(before)} demolished=${JSON.stringify(demolished)} restored=${JSON.stringify(restored)}`,
      before.snack && before.stopped > 0 && before.heroes > 0 && before.queue[0] === before.stopped &&
        !demolished.snack && demolished.queue.length === 0 && demolished.stopped === 0 && demolished.heroes === 0 &&
        restored.snack && restored.stopped > 0 && restored.heroes > 0 && restored.queue[0] === restored.stopped &&
        demolished.cash === Math.round((before.cash + 125) * 100) / 100 &&
        restored.cash === Math.round((demolished.cash - 250) * 100) / 100 &&
        [demolished, restored].every((crowd) => crowd.exactCrowd && crowd.day === before.day &&
          crowd.guests === 75 && crowd.cohorts.join() === before.cohorts.join())
    );
    await setViewport(1366, 900);
  }

  async function groupCamera() {
    // --- camera pan / anchored zoom inspection (trusted pointer + keyboard) ---
    await resetApp(urlArg);
    for (let i = 0; i < 50; i += 1) {
      const ready = await evFn(() => !!(window.__gravityPark && window.__gravityPark.renderer && window.__gravityPark.chart));
      if (ready) break;
      await sleep(200);
    }
    await setViewport(1366, 900);
    const camCanvas = await evFn(() => {
      const r = document.getElementById('park-canvas').getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, left: r.left, top: r.top };
    });
    const camStart = await evFn(() => {
      const s = window.__gravityPark;
      const cam = s.renderer.getCamera();
      const t = s.renderer.getTransform();
      const station = s.renderer.projectWorld(0, 0, 0);
      return { cam, t, station, trackLen: s.track.length, facilities: s.park.facilities.length, cash: s.park.cash };
    });

    // Hover the station/start area so anchored zoom has a meaningful target.
    await mouseMove(camStart.station.x, camStart.station.y);
    await sleep(120);

    // Keyboard zoom-in anchored to hovered station. Station should remain near the cursor.
    await evFn(() => document.getElementById('park-canvas').focus());
    for (let i = 0; i < 4; i++) {
      await pressKey('+', 'Equal', 187, '+');
      await sleep(60);
    }
    await sleep(200);
    const camZoomed = await evFn(() => {
      const s = window.__gravityPark;
      const cam = s.renderer.getCamera();
      const station = s.renderer.projectWorld(0, 0, 0);
      return { cam, station };
    });
    const stationDelta = Math.hypot(camZoomed.station.x - camStart.station.x, camZoomed.station.y - camStart.station.y);

    // Trusted pointer drag pans the map.
    const dragFromX = camCanvas.x;
    const dragFromY = camCanvas.y;
    const dragToX = camCanvas.x + 180;
    const dragToY = camCanvas.y + 90;
    await dragPointer(dragFromX, dragFromY, dragToX, dragToY, 12);
    const camPanned = await evFn(() => {
      const s = window.__gravityPark;
      const cam = s.renderer.getCamera();
      const t = s.renderer.getTransform();
      return { cam, t, trackLen: s.track.length, facilities: s.park.facilities.length, cash: s.park.cash };
    });

    // pick() must agree with the camera after pan/zoom (same world point projects back).
    const pickRoundTrip = await evFn(() => {
      const s = window.__gravityPark;
      const rect = document.getElementById('park-canvas').getBoundingClientRect();
      const world = { x: 0, z: 0 };
      const projected = s.renderer.projectWorld(world.x, world.z, 0);
      const picked = s.renderer.pick(projected.x, projected.y);
      // Also verify a second point away from origin.
      const world2 = { x: 18, z: 10 };
      const projected2 = s.renderer.projectWorld(world2.x, world2.z, 0);
      const picked2 = s.renderer.pick(projected2.x, projected2.y);
      return {
        projected, picked, projected2, picked2,
        inBounds: projected.x >= rect.left - 2 && projected.x <= rect.right + 2 && projected.y >= rect.top - 2 && projected.y <= rect.bottom + 2,
      };
    });
    const pickOk = pickRoundTrip.picked && pickRoundTrip.picked2 &&
      Math.abs(pickRoundTrip.picked.x - 0) < 0.05 && Math.abs(pickRoundTrip.picked.z - 0) < 0.05 &&
      Math.abs(pickRoundTrip.picked2.x - 18) < 0.05 && Math.abs(pickRoundTrip.picked2.z - 10) < 0.05;

    // Keyboard pan also moves the view (Arrow keys).
    await evFn(() => document.getElementById('park-canvas').focus());
    await pressKey('ArrowLeft', 'ArrowLeft', 37);
    await pressKey('ArrowUp', 'ArrowUp', 38);
    await sleep(150);
    const camArrow = await evFn(() => {
      const s = window.__gravityPark;
      return { cam: s.renderer.getCamera(), t: s.renderer.getTransform() };
    });

    // Reset returns to fit.
    await clickSelector('[data-action="zoom-reset"]');
    await sleep(200);
    const camReset = await evFn(() => {
      const s = window.__gravityPark;
      return { cam: s.renderer.getCamera(), t: s.renderer.getTransform() };
    });
    const resetOk = Math.abs(camReset.cam.zoom - 1) < 0.001 &&
      Math.abs(camReset.cam.panX) < 0.001 && Math.abs(camReset.cam.panY) < 0.001 &&
      Math.abs(camReset.t.cx - camStart.t.cx) < 1 && Math.abs(camReset.t.cy - camStart.t.cy) < 1 &&
      Math.abs(camReset.t.scale - camStart.t.scale) < 0.01;

    record(
      'camera drag pans the isometric park without mutating the design',
      'trusted pointer drag moves the rendered view and does not place facilities or change the track/cash',
      `zoomed zoom=${camZoomed.cam.zoom.toFixed(3)} pan=(${camZoomed.cam.panX.toFixed(1)},${camZoomed.cam.panY.toFixed(1)}) station screen delta=${stationDelta.toFixed(2)}px; after drag pan=(${camPanned.cam.panX.toFixed(1)},${camPanned.cam.panY.toFixed(1)}) track ${camStart.trackLen}->${camPanned.trackLen} facilities ${camStart.facilities}->${camPanned.facilities} cash ${camStart.cash}->${camPanned.cash}`,
      camZoomed.cam.zoom > 1.6 &&
        stationDelta < 40 &&
        (Math.abs(camPanned.cam.panX - camZoomed.cam.panX) > 40 || Math.abs(camPanned.cam.panY - camZoomed.cam.panY) > 20) &&
        camPanned.trackLen === camStart.trackLen && camPanned.facilities === camStart.facilities && camPanned.cash === camStart.cash
    );

    record(
      'pick maps screen to world consistently after pan/zoom',
      'after panning/zooming, projectWorld/pick round-trip stays accurate at DPR-adjusted coordinates',
      `origin projected=(${pickRoundTrip.projected?.x?.toFixed(1)},${pickRoundTrip.projected?.y?.toFixed(1)}) picked=(${pickRoundTrip.picked?.x?.toFixed(3)},${pickRoundTrip.picked?.z?.toFixed(3)}) second=(${pickRoundTrip.picked2?.x?.toFixed(3)},${pickRoundTrip.picked2?.z?.toFixed(3)})`,
      pickOk
    );

    record(
      'keyboard pan and Reset view restore fit',
      'arrow keys pan the camera; Reset view returns to the default fit transform',
      `after arrows pan=(${camArrow.cam.panX.toFixed(1)},${camArrow.cam.panY.toFixed(1)}) zoom=${camArrow.cam.zoom.toFixed(3)}; reset zoom=${camReset.cam.zoom.toFixed(3)} pan=(${camReset.cam.panX.toFixed(1)},${camReset.cam.panY.toFixed(1)}) scale ${camStart.t.scale.toFixed(3)}->${camReset.t.scale.toFixed(3)}`,
      (Math.abs(camArrow.cam.panX - camPanned.cam.panX) > 10 || Math.abs(camArrow.cam.panY - camPanned.cam.panY) > 10) && resetOk
    );

    // --- exact center/edge pointer anchors across zooms (incl. DPR 2) ---
    // Trusted input: real mouse move sets hover, real '+' key zoom uses the hovered focus point.
    // Assertions read renderer state only.
    const anchorMeasurements = [];
    for (const dpr of [1, 2]) {
      await setViewport(1000, 600, { dpr });
      await sleep(250);
      const anchors = await evFn(() => {
        const rect = document.getElementById('park-canvas').getBoundingClientRect();
        return [
          { name: 'center', x: rect.left + rect.width * 0.5, y: rect.top + rect.height * 0.5 },
          { name: 'edge-left', x: rect.left + rect.width * 0.12, y: rect.top + rect.height * 0.5 },
          { name: 'edge-right', x: rect.left + rect.width * 0.88, y: rect.top + rect.height * 0.5 },
          { name: 'top-edge', x: rect.left + rect.width * 0.5, y: rect.top + rect.height * 0.18 },
        ];
      });
      for (const anchor of anchors) {
        await clickSelector('[data-action="zoom-reset"]');
        await sleep(120);
        // Hover the anchor so keyboard zoom anchors to this world point.
        await mouseMove(anchor.x, anchor.y);
        await sleep(120);
        const before = await evFn((ax, ay) => {
          const st = window.__gravityPark;
          const world = st.renderer.pick(ax, ay);
          const screen = st.renderer.projectWorld(world.x, world.z, 0);
          return { world, screen, cam: st.renderer.getCamera() };
        }, anchor.x, anchor.y);

        let maxDrift = 0;
        let lastScreen = null;
        let lastCam = null;
        let stayedOnScreen = true;
        for (let i = 0; i < 12; i++) {
          await evFn(() => document.getElementById('park-canvas').focus());
          await pressKey('+', 'Equal', 187, '+');
          await sleep(40);
          const step = await evFn((ax, ay, wx, wz) => {
            const st = window.__gravityPark;
            const after = st.renderer.projectWorld(wx, wz, 0);
            const cam = st.renderer.getCamera();
            const rect = document.getElementById('park-canvas').getBoundingClientRect();
            const onScreen = after.x >= rect.left - 1 && after.x <= rect.right + 1 && after.y >= rect.top - 1 && after.y <= rect.bottom + 1;
            return { after, cam, drift: Math.hypot(after.x - ax, after.y - ay), onScreen };
          }, anchor.x, anchor.y, before.world.x, before.world.z);
          if (step.drift > maxDrift) maxDrift = step.drift;
          lastScreen = step.after;
          lastCam = step.cam;
          stayedOnScreen &&= step.onScreen;
        }

        // Also pan a bit with trusted drag, then verify the same anchor world point still projects consistently.
        await dragPointer(anchor.x, anchor.y, anchor.x + 60, anchor.y + 30, 8);
        const afterDrag = await evFn((wx, wz) => {
          const st = window.__gravityPark;
          const after = st.renderer.projectWorld(wx, wz, 0);
          const pickedBack = st.renderer.pick(after.x, after.y);
          return { after, pickedBack, cam: st.renderer.getCamera() };
        }, before.world.x, before.world.z);
        const roundTrip = Math.hypot(afterDrag.pickedBack.x - before.world.x, afterDrag.pickedBack.z - before.world.z);

        anchorMeasurements.push({
          dpr,
          name: anchor.name,
          maxDrift,
          zoom: lastCam?.zoom ?? 0,
          panX: lastCam?.panX ?? 0,
          panY: lastCam?.panY ?? 0,
          onScreen: stayedOnScreen,
          lastScreen,
          beforeWorld: before.world,
          beforeScreen: before.screen,
          roundTripAfterDrag: roundTrip,
        });
      }
    }

    for (const m of anchorMeasurements) {
      record(
        `zoom anchor stays fixed (${m.name}, DPR ${m.dpr}, 1000x600)`,
        'zooming repeatedly at the anchor keeps the same world point under the cursor (drift < 1 CSS px) and the anchor remains on screen',
        `drift=${m.maxDrift.toFixed(3)}px zoom=${m.zoom.toFixed(2)} pan=(${m.panX.toFixed(1)},${m.panY.toFixed(1)}) onScreen=${m.onScreen} beforeWorld=(${m.beforeWorld.x.toFixed(2)},${m.beforeWorld.z.toFixed(2)}) afterScreen=(${m.lastScreen.x.toFixed(2)},${m.lastScreen.y.toFixed(2)}) roundTrip=${m.roundTripAfterDrag.toExponential(2)}`,
        m.maxDrift < 1 && m.onScreen && m.zoom > 5.9 && m.roundTripAfterDrag < 1e-6
      );
    }
    await setViewport(1366, 900, 1);
    await sleep(150);
    await clickSelector('[data-action="zoom-reset"]');

    // Cancel an active real drag, then place one path with a new pointer gesture.
    await resetApp(urlArg);
    const cancelPathSelected = await clickSelector('[data-facility="path"]');
    const cancelCanvas = await rectOf('#park-canvas', 'center');
    const cancelBefore = await snap();
    await mouseDownAt(cancelCanvas.x, cancelCanvas.y);
    const cancelEnd = { x: cancelCanvas.x + 52, y: cancelCanvas.y + 32 };
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...cancelEnd, buttons: 1 }, sessionId);
    const dragId = await evFn(() => {
      const drag = window.__gravityPark.cameraDrag;
      return drag?.dragging ? drag.pointerId : null;
    });
    if (dragId !== null) {
      await evFn((pointerId) => {
        document.getElementById('park-canvas').dispatchEvent(new PointerEvent('pointercancel', {
          pointerId, bubbles: true, pointerType: 'mouse', isPrimary: true,
        }));
      }, dragId);
    }
    await mouseUpAt(cancelEnd.x, cancelEnd.y);
    const cancelAfter = await snap();
    const cancelTarget = await evFn(() => {
      const state = window.__gravityPark;
      for (const [x, z] of [[3, 0], [4, 0], [0, -1], [4, 4]]) {
        if (state.park.facilities.some((f) => f.x === x && f.z === z)) continue;
        const projected = state.renderer.projectWorld(x, z);
        const client = { x: Math.round(projected.x), y: Math.round(projected.y) };
        const picked = state.renderer.pick(client.x, client.y);
        if (document.elementFromPoint(client.x, client.y) === state.canvas &&
            Math.round(picked.x) === x && Math.round(picked.z) === z) return { x, z, client };
      }
      return null;
    });
    if (cancelTarget) await mouseClickAt(cancelTarget.client.x, cancelTarget.client.y);
    const cancelPlaced = await snap();
    const cancelPlacedTile = cancelTarget && cancelPlaced.facilityList.some((f) =>
      f.type === 'path' && f.x === cancelTarget.x && f.z === cancelTarget.z);
    record(
      'cancelled drag does not place a facility or suppress the next genuine click',
      'cancelling a captured drag leaves the balance and map intact, then a new trusted click places exactly one path on the intended tile',
      `drag=${dragId} cash ${cancelBefore.cash}→${cancelAfter.cash}→${cancelPlaced.cash} facilities ${cancelBefore.facilities}→${cancelAfter.facilities}→${cancelPlaced.facilities} target=${JSON.stringify(cancelTarget)} placed=${cancelPlacedTile}`,
      cancelPathSelected.ok && dragId !== null && cancelBefore.cash === cancelAfter.cash &&
        cancelBefore.facilities === cancelAfter.facilities && cancelPlacedTile &&
        cancelPlaced.facilities === cancelAfter.facilities + 1 && cancelPlaced.cash === cancelAfter.cash - 10
    );

    await resetApp(urlArg);
    const arrowPathSelected = await clickSelector('[data-facility="path"]');
    const cameraBeforeTileKeys = await evFn(() => window.__gravityPark.renderer.getCamera());
    for (let i = 0; i < 3; i += 1) await pressKey('ArrowRight', 'ArrowRight', 39);
    const cameraAfterTileKeys = await evFn(() => {
      const state = window.__gravityPark;
      return { camera: state.renderer.getCamera(), hover: state.hoverGrid };
    });
    await pressEnter();
    const arrowPlaced = await snap();
    record(
      'arrow keys nudge facility target instead of panning camera during placement',
      'three ArrowRight presses on the selected facility tile move it to (3, 0) without moving the camera, then Enter builds it',
      `target=${JSON.stringify(cameraAfterTileKeys.hover)} pan=${cameraAfterTileKeys.camera.panX},${cameraAfterTileKeys.camera.panY} cash=${arrowPlaced.cash}`,
      arrowPathSelected.ok && cameraAfterTileKeys.hover.x === 3 && cameraAfterTileKeys.hover.z === 0 &&
        cameraAfterTileKeys.camera.panX === cameraBeforeTileKeys.panX && cameraAfterTileKeys.camera.panY === cameraBeforeTileKeys.panY &&
        arrowPlaced.facilityList.some((f) => f.type === 'path' && f.x === 3 && f.z === 0) && arrowPlaced.cash === 2490
    );

  }

  // Strictly ordered groups. Normal mode runs them back-to-back in one Chrome
  // session; --groups (or --group <name>) runs each in its own fresh profile.
  //
  // Group seams are intentionally narrow:
  // - Shared track encoder/cost model live above this list, never in a group.
  // - Grouped mode resets the fixture and the desktop viewport before each
  //   group; normal mode keeps its original state hand-offs between groups.
  // - Every group shares one base URL (static dist or dev server) per run.
  const GROUPS = [
    { name: 'boot', run: groupBoot },
    { name: 'contrast', run: groupContrast },
    { name: 'chart', run: groupChart },
    { name: 'chart-accessibility', run: groupChartAccessibility },
    { name: 'turns', run: groupTurns },
    { name: 'timeline', run: groupTimeline },
    { name: 'dialog-history', run: groupDialogHistory },
    { name: 'starter-day', run: groupStarterDay },
    { name: 'save-quota', run: groupSaveQuota },
    { name: 'share', run: groupShare },
    { name: 'shared-edit-receipt', run: groupSharedEditReceipt },
    { name: 'overpriced', run: groupOverpriced },
    { name: 'safe-preview', run: groupSafePreview },
    { name: 'clearance', run: groupClearance },
    { name: 'facility-pointer', run: groupFacilityPointer },
    { name: 'facility-keys', run: groupFacilityKeys },
    { name: 'disconnected-facilities-notice', run: groupDisconnectedFacilitiesNotice },
    { name: 'mobile-facility', run: groupMobileFacility },
    { name: 'mobile-status', run: groupMobileStatus },
    { name: 'crowd', run: groupCrowd },
    { name: 'path-crowd', run: groupPathCrowd },
    { name: 'tablist', run: groupTablist },
    { name: 'ticket-price', run: groupTicketPrice },
    { name: 'over-cap-saves', run: groupOverCapSaves },
    { name: 'circuit', run: groupCircuit },
    { name: 'airtime', run: groupAirtime },
    { name: 'milestones', run: groupMilestones },
    { name: 'park-balance', run: groupParkBalance },
    { name: 'terminal-gate', run: groupTerminalGate },
    { name: 'crowd-offscreen', run: groupCrowdOffscreen },
    { name: 'amenity-stops', run: groupAmenityStops },
    { name: 'camera', run: groupCamera },
  ];
  const selectedGroups = GROUP_FILTER ? GROUPS.filter((g) => g.name === GROUP_FILTER) : GROUPS;
  if (GROUP_FILTER && selectedGroups.length === 0) {
    throw new Error(`unknown group "${GROUP_FILTER}" (known: ${GROUPS.map((g) => g.name).join(', ')})`);
  }

  const groupReceipts = [];

  // One fresh Chrome profile per group, strictly in GROUPS order. A group that
  // throws (for example a CDP timeout) is receipted as incomplete and the run
  // continues with the next group; it can never be summarized as green.
  async function runGroupsSeparately() {
    const profileRoot = path.join(SHOTS, 'chrome-profiles', `${process.pid}-${Date.now()}`);
    try {
      for (let i = 0; i < selectedGroups.length; i += 1) {
        const group = selectedGroups[i];
        const checksBefore = results.length;
        const errorsBefore = pageErrors.length;
        const startedAt = new Date().toISOString();
        let error = null;
        let runtimeObservation = null;
        let resetRuntimeObservation = null;
        try {
          await openBrowserSession(path.join(profileRoot, `${String(i + 1).padStart(2, '0')}-${group.name}`), group.name);
          // Fresh profile and fresh page: every group starts from the same
          // fixture, including the desktop viewport that normal mode inherits
          // from the boot group (device metrics are per CDP target).
          await resetApp(urlArg, async () => {
            runtimeObservation = await observeRuntimeGraph();
          });
          await setViewport(1366, 900);
          resetRuntimeObservation = await observeRuntimeGraph();
          await group.run();
          if (EXPECTED_RUNTIME_DIGEST !== null) {
            record(
              `runtime digest matches expected (${group.name})`,
              `the first and reset page loads both load the complete runtime graph under ${EXPECTED_RUNTIME_DIGEST}`,
              `first=${JSON.stringify(runtimeObservation)} reset=${JSON.stringify(resetRuntimeObservation)}`,
              runtimeObservation.digest === EXPECTED_RUNTIME_DIGEST && resetRuntimeObservation.digest === EXPECTED_RUNTIME_DIGEST
            );
          }
        } catch (err) {
          error = err?.message || String(err);
          console.error(`[browser-regressions] group ${group.name} incomplete: ${error}`);
        } finally {
          await closeBrowserSession();
        }
        const checks = results.slice(checksBefore);
        const receipt = {
          index: i + 1,
          name: group.name,
          status: error ? 'incomplete' : 'complete',
          checks: checks.length,
          pass: checks.filter((c) => c.ok).length,
          fail: checks.filter((c) => !c.ok).length,
          consoleErrors: pageErrors.length - errorsBefore,
          error,
          runtimeObservation,
          resetRuntimeObservation,
          startedAt,
          finishedAt: new Date().toISOString(),
        };
        groupReceipts.push(receipt);
        console.log(`[browser-regressions] group ${receipt.index}/${selectedGroups.length} ${receipt.name}: ${receipt.status} (${receipt.checks} checks, ${receipt.pass} pass, ${receipt.fail} fail${error ? `, error: ${error}` : ''})`);
      }
    } finally {
      try { fs.rmSync(profileRoot, { recursive: true, force: true }); } catch {}
    }
  }

  function recordPageErrors() {
    const incomplete = groupReceipts.filter((g) => g.status !== 'complete');
    record(
      'page console/runtime errors',
      'no exceptions or console errors during the regression run',
      pageErrors.length ? pageErrors.slice(0, 6).join(' || ') : (incomplete.length ? `${incomplete.length} incomplete group(s); see GROUPS_JSON` : '(none)'),
      pageErrors.length === 0 && incomplete.length === 0,
      incomplete.length ? incomplete.map((g) => `${g.name}: ${g.error}`).join(' | ') : ''
    );
  }

  try {
    if (RELEASE_CACHE) {
      try {
        await openBrowserSession(PROFILE, 'release-cache');
        await runReleaseCacheCheck();
      } finally {
        await closeBrowserSession();
      }
      return;
    }
    if (REFERENCE_PACK) {
      try {
        await openBrowserSession(PROFILE, 'reference-pack');
        await runReferencePack();
      } finally {
        await closeBrowserSession();
      }
      return;
    }

    if (GROUPED) {
      await runGroupsSeparately();
    } else {
      try {
        await openBrowserSession(PROFILE, 'normal');
        await resetApp(urlArg);
        for (const group of GROUPS) await group.run();
      } finally {
        await closeBrowserSession();
      }
    }
    recordPageErrors();
  } finally {
    if (!REFERENCE_PACK && (GROUPED || results.length > 0)) {
      const pass = results.filter((r) => r.ok).length;
      const failCount = results.length - pass;
      const incomplete = groupReceipts.filter((g) => g.status !== 'complete').length;
      console.log('\n=== BROWSER REGRESSION SUMMARY ===');
      console.log(`total: ${results.length}  pass: ${pass}  fail: ${failCount}`);
      if (GROUPED) {
        const seen = new Map();
        for (const r of results) seen.set(r.name, (seen.get(r.name) || 0) + 1);
        const duplicates = [...seen].filter(([, count]) => count > 1).map(([name]) => name);
        console.log(`groups: ${groupReceipts.length} ordered  complete: ${groupReceipts.length - incomplete}  incomplete: ${incomplete}`);
        for (const g of groupReceipts) {
          console.log(` - ${g.index}. ${g.name}: ${g.status} (${g.checks} checks, ${g.pass} pass, ${g.fail} fail)${g.error ? ` error: ${g.error}` : ''}`);
        }
        if (duplicates.length) console.log(`duplicate checks: ${duplicates.join(' | ')}`);
        const firstDigest = groupReceipts[0]?.runtimeObservation?.digest ?? null;
        const observedRuntimeDigest = incomplete === 0 &&
          groupReceipts.every((group) => group.runtimeObservation?.digest === firstDigest &&
            group.resetRuntimeObservation?.digest === firstDigest)
          ? firstDigest : null;
        console.log('GROUPS_JSON=' + JSON.stringify({
          ok: incomplete === 0 && failCount === 0 && duplicates.length === 0,
          mode: GROUP_FILTER ? 'group' : 'groups',
          url: urlArg,
          staticDir: STATIC_DIR ? (path.relative(ROOT, STATIC_DIR) || '.') : null,
          servedRuntimeDigest: groupedRuntime?.ok ? groupedRuntime.digest : null,
          servedIndexSha256: groupedRuntime?.indexSha256 ?? null,
          expectedRuntimeDigest: EXPECTED_RUNTIME_DIGEST,
          observedRuntimeDigest,
          totalGroups: groupReceipts.length,
          completeGroups: groupReceipts.length - incomplete,
          incompleteGroups: incomplete,
          checks: results.length,
          pass,
          fail: failCount,
          duplicates,
          groups: groupReceipts,
        }));
        if (incomplete > 0 || duplicates.length > 0) process.exitCode = 1;
      }
      console.log('RESULTS_JSON=' + JSON.stringify(results));
      if (failCount > 0) process.exitCode = 1;
    }
    if (devProc) devProc.kill();
    if (staticServer) try { staticServer.close(); } catch {}
  }
}

function round2(v) { return Math.round((v + Number.EPSILON) * 100) / 100; }

main().catch((e) => { console.error(e); process.exit(1); });
