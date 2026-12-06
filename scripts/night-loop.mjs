#!/usr/bin/env node
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, promises as fs } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const DEFAULT_END = '2026-12-07T08:00:00+01:00';
const DEFAULT_INTERVAL_MS = 45000;
const MIN_INTERVAL_MS = 30000;
const MAX_INTERVAL_MS = 60000;
const DISK_CAP_BYTES = 50 * 1000 * 1000 * 1000;
const BASELINE_FILES = ['index.html', 'src/track.js', 'src/physics.js', 'src/park.js', 'src/save.js', 'src/render.js', 'src/chart.js', 'src/app.js'];
const CANDIDATE_PATHS = ['index.html', 'style.css', 'package.json', 'src', 'scripts', 'tests'];
const MAX_CHANGED = 20;
const MAX_OUTPUT_CHARS = 4000;
const MAX_CMD_MS = 120000;
const GIT_TIMEOUT_MS = 30000;
const MAX_HASH_FILE_BYTES = 8 * 1024 * 1024;

function usage() {
  return [
    'Usage: node scripts/night-loop.mjs [--once] [--interval <ms>] [--end <iso>] [--root <dir>]',
    '',
    'Checks git status, project disk bytes and candidate fingerprint every 30-60s until --end.',
    'Default interval 45000ms; default end ' + DEFAULT_END + '. --once runs a single cycle.',
  ].join('\n');
}

function parseArgs(argv) {
  const opts = { once: false, intervalMs: null, end: null, root: null, help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--once') opts.once = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--interval') {
      const value = argv[++i];
      if (value === undefined || !/^\d+$/.test(value)) throw new Error('--interval needs a positive millisecond value');
      opts.intervalMs = Number(value);
    } else if (arg === '--end') {
      const value = argv[++i];
      if (value === undefined) throw new Error('--end needs an ISO timestamp');
      opts.end = value;
    } else if (arg === '--root') {
      const value = argv[++i];
      if (value === undefined) throw new Error('--root needs a directory');
      opts.root = value;
    } else {
      throw new Error('unknown argument: ' + arg);
    }
  }
  return opts;
}

function findProjectRoot(start) {
  let dir = path.resolve(start);
  for (;;) {
    if (existsSync(path.join(dir, '.git'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return path.resolve(start);
    dir = parent;
  }
}

function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n));
}

function truncate(str, max) {
  if (typeof str !== 'string') str = String(str ?? '');
  if (str.length <= max) return str;
  if (max <= 40) return str.slice(0, max);
  const marker = '\n...[truncated]\n';
  const keep = max - marker.length;
  if (keep <= 20) return str.slice(0, max);
  const head = Math.ceil(keep * 0.7);
  const tail = keep - head;
  return str.slice(0, head) + marker + str.slice(str.length - tail);
}

function runCommand(cmd, args, { cwd, timeoutMs }) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd, args, {
        cwd,
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      resolve({ ok: false, code: null, signal: null, timedOut: false, output: truncate(String(err), MAX_OUTPUT_CHARS) });
      return;
    }
    let out = '';
    let totalSeen = 0;
    let timedOut = false;
    const append = (chunk) => {
      const text = String(chunk);
      totalSeen += text.length;
      if (out.length < MAX_OUTPUT_CHARS) {
        out += text;
        if (out.length > MAX_OUTPUT_CHARS) out = out.slice(0, MAX_OUTPUT_CHARS);
      } else {
        // Keep a rolling tail so the test/build summary remains available.
        const keepTail = Math.min(1200, MAX_OUTPUT_CHARS);
        const tail = (out.slice(-keepTail) + text).slice(-keepTail);
        out = out.slice(0, Math.max(0, MAX_OUTPUT_CHARS - keepTail - 20)) + '\n...[truncated]...\n' + tail;
        if (out.length > MAX_OUTPUT_CHARS) out = out.slice(0, MAX_OUTPUT_CHARS);
      }
    };
    child.stdout.on('data', append);
    child.stderr.on('data', append);
    let timer = null;
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        try { child.kill('SIGKILL'); } catch {}
      }, timeoutMs);
    }
    child.on('error', (err) => {
      if (timer) clearTimeout(timer);
      append(String(err));
      resolve({ ok: false, code: null, signal: null, timedOut, output: truncate(out, MAX_OUTPUT_CHARS) });
    });
    child.on('close', (code, signal) => {
      if (timer) clearTimeout(timer);
      const output = truncate(out.trimEnd(), MAX_OUTPUT_CHARS);
      resolve({ ok: !timedOut && code === 0, code, signal, timedOut, output, totalOutputChars: totalSeen });
    });
  });
}

async function gitExec(args, root, timeoutMs = GIT_TIMEOUT_MS) {
  const res = await runCommand('git', args, { cwd: root, timeoutMs });
  if (!res.ok) {
    const err = new Error('git ' + args.join(' ') + ' failed');
    err.result = res;
    throw err;
  }
  return res.output;
}

function parsePorcelain(output) {
  const files = [];
  for (const line of String(output).split('\n')) {
    if (!line.trim()) continue;
    let body = line.length > 3 ? line.slice(3) : line.trim();
    const arrow = body.indexOf(' -> ');
    if (arrow !== -1) body = body.slice(arrow + 4);
    body = body.trim();
    if (body) files.push(body);
  }
  return files;
}

async function collectGit(root) {
  let sha = null;
  let changed = null;
  try { sha = (await gitExec(['rev-parse', 'HEAD'], root)).trim() || null; } catch { sha = null; }
  try { changed = parsePorcelain(await gitExec(['status', '--porcelain=v1'], root)); } catch { changed = null; }
  return {
    sha,
    dirty: changed ? changed.length > 0 : null,
    changed: changed ? changed.slice(0, MAX_CHANGED) : null,
    changedCount: changed ? changed.length : null,
  };
}

async function pathExists(p) {
  try { await fs.access(p); return true; } catch { return false; }
}

async function statIfPresent(file) {
  try {
    return await fs.lstat(file);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}

async function listRegisteredWorktrees(root) {
  if (!await statIfPresent(path.join(root, '.git'))) return [];
  let stdout;
  try {
    ({ stdout } = await execFileAsync('git', ['worktree', 'list', '--porcelain', '-z'], {
      cwd: root,
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: 256 * 1024,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
    }));
  } catch (error) {
    throw new Error(`Could not list registered Git worktrees (${error.code ?? 'subprocess error'})`);
  }
  const records = stdout.split('\0\0');
  if (records.pop() !== '' || records.length === 0 || records.some((record) => !record.startsWith('worktree '))) {
    throw new Error('Git returned an incomplete worktree list');
  }
  return records.map((record) => path.resolve(root, record.split('\0', 1)[0].slice('worktree '.length)));
}

function isWithin(parent, child) {
  const relative = path.relative(parent, child);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

async function measureDiskBytes(root, { maxEntries = 500000 } = {}) {
  let total = 0;
  let entriesSeen = 0;
  const seenDirectories = new Set();

  async function measure(target, knownStat) {
    if (++entriesSeen > maxEntries) throw new Error('Disk scan exceeded its entry limit');
    const stat = knownStat ?? await statIfPresent(target);
    if (!stat) return;
    if (!stat.isDirectory()) {
      total += stat.size;
      return;
    }
    const inode = `${stat.dev}:${stat.ino}`;
    if (seenDirectories.has(inode)) return;
    seenDirectories.add(inode);
    let children;
    try {
      children = await fs.readdir(target);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return;
    }
    for (const child of children) await measure(path.join(target, child));
  }

  const resolvedRoot = path.resolve(root);
  const rootStat = await statIfPresent(resolvedRoot);
  if (!rootStat?.isDirectory()) return rootStat?.size ?? 0;
  const canonicalRoot = await fs.realpath(resolvedRoot);
  await measure(resolvedRoot, rootStat);
  for (const worktree of await listRegisteredWorktrees(resolvedRoot)) {
    if (isWithin(resolvedRoot, worktree)) continue;
    const stat = await statIfPresent(worktree);
    if (!stat) continue;
    // A replaced worktree root contributes only its symlink entry.
    if (stat.isDirectory() && isWithin(canonicalRoot, await fs.realpath(worktree))) continue;
    await measure(worktree, stat);
  }
  return total;
}

async function checkBaseline(root) {
  const missing = [];
  for (const file of BASELINE_FILES) {
    if (!(await pathExists(path.join(root, file)))) missing.push(file);
  }
  return { complete: missing.length === 0, missing };
}

async function listGitNames(root, args) {
  try {
    const out = await gitExec(args, root);
    return out ? out.split('\n').map((s) => s.trim()).filter(Boolean) : [];
  } catch {
    return null;
  }
}

async function safeRelPath(root, rel) {
  if (typeof rel !== 'string' || rel.length === 0) return null;
  if (path.isAbsolute(rel)) return null;
  const normalized = path.normalize(rel);
  if (normalized === '..' || normalized.startsWith('..' + path.sep)) return null;
  const full = path.resolve(root, normalized);
  const rootResolved = path.resolve(root);
  if (full !== rootResolved && !full.startsWith(rootResolved + path.sep)) return null;
  return { full, rel: normalized.split(path.sep).join('/') };
}

async function hashFile(hash, root, rel) {
  const safe = await safeRelPath(root, rel);
  if (!safe) {
    hash.update(String(rel));
    hash.update('\0INVALID\0');
    return;
  }
  const { full, rel: normRel } = safe;
  try {
    const st = await fs.lstat(full);
    if (st.isSymbolicLink()) {
      let target = '';
      try { target = await fs.readlink(full); } catch { target = ''; }
      hash.update(normRel);
      hash.update('\0SYMLINK\0');
      hash.update(target);
      hash.update('\0');
      return;
    }
    if (!st.isFile()) {
      hash.update(normRel);
      hash.update('\0NONFILE\0');
      return;
    }
    if (st.size > MAX_HASH_FILE_BYTES) {
      // Bound reads: hash metadata + prefix + suffix instead of full content.
      const fd = await fs.open(full, 'r');
      try {
        const headLen = Math.min(64 * 1024, st.size);
        const tailLen = Math.min(64 * 1024, Math.max(0, st.size - headLen));
        const head = Buffer.alloc(headLen);
        const tail = Buffer.alloc(tailLen);
        await fd.read(head, 0, headLen, 0);
        if (tailLen > 0) await fd.read(tail, 0, tailLen, st.size - tailLen);
        hash.update(normRel);
        hash.update('\0LARGE\0');
        hash.update(String(st.size));
        hash.update('\0');
        hash.update(String(st.mtimeMs));
        hash.update('\0');
        hash.update(head);
        hash.update('\0');
        hash.update(tail);
        hash.update('\0');
      } finally {
        await fd.close();
      }
      return;
    }
    const data = await fs.readFile(full);
    hash.update(normRel);
    hash.update('\0');
    hash.update(data);
    hash.update('\0');
  } catch {
    hash.update(normRel);
    hash.update('\0MISSING\0');
  }
}

async function collectCandidateFingerprint(root) {
  const tracked = await listGitNames(root, ['ls-files', '--', ...CANDIDATE_PATHS]);
  const untracked = await listGitNames(root, ['ls-files', '--others', '--exclude-standard', '--', ...CANDIDATE_PATHS]);
  const hash = createHash('sha256');
  if (tracked === null || untracked === null) {
    // Git unavailable: fall back to walking candidate paths.
    hash.update('nogit\0');
    const seenInodes = new Set();
    for (const rel of CANDIDATE_PATHS) {
      const safe = await safeRelPath(root, rel);
      if (!safe) continue;
      const full = safe.full;
      let st;
      try { st = await fs.lstat(full); } catch { continue; }
      if (st.isSymbolicLink()) {
        await hashFile(hash, root, rel);
      } else if (st.isFile()) {
        await hashFile(hash, root, rel);
      } else if (st.isDirectory()) {
        const names = [];
        async function walk(dir, base) {
          let entries;
          try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
          for (const e of entries) {
            if (e.name === '.git' || e.name === '.night' || e.name === 'node_modules') continue;
            const p = path.join(dir, e.name);
            const r = path.join(base, e.name);
            let est;
            try { est = await fs.lstat(p); } catch { continue; }
            if (est.isSymbolicLink()) {
              // Record symlink itself, never traverse.
              names.push(r);
            } else if (est.isDirectory()) {
              const key = est.dev + ':' + est.ino;
              if (seenInodes.has(key)) continue;
              seenInodes.add(key);
              await walk(p, r);
            } else if (est.isFile()) {
              names.push(r);
            }
          }
        }
        const dirKey = st.dev + ':' + st.ino;
        if (!seenInodes.has(dirKey)) {
          seenInodes.add(dirKey);
          await walk(full, rel);
        }
        names.sort();
        for (const n of names) await hashFile(hash, root, n);
      }
    }
    return { fingerprint: hash.digest('hex'), tracked: null, untracked: null };
  }
  const trackedSorted = [...tracked].sort();
  const untrackedSorted = [...untracked].sort();
  hash.update('tracked\0');
  for (const rel of trackedSorted) await hashFile(hash, root, rel);
  hash.update('untracked\0');
  // Include untracked file content/metadata so edits to new files trigger a rerun.
  for (const rel of untrackedSorted) await hashFile(hash, root, rel);
  return { fingerprint: hash.digest('hex'), tracked: trackedSorted.length, untracked: untrackedSorted };
}

async function readState(root) {
  try {
    return JSON.parse(await fs.readFile(path.join(root, '.night', 'state.json'), 'utf8'));
  } catch {
    return null;
  }
}

async function writeState(root, state) {
  await fs.mkdir(path.join(root, '.night'), { recursive: true });
  const tmp = path.join(root, '.night', 'state.json.tmp');
  await fs.writeFile(tmp, JSON.stringify(state) + '\n');
  await fs.rename(tmp, path.join(root, '.night', 'state.json'));
}

async function maybeRunBuildTests(root, baseline, diskOk) {
  if (!diskOk) return { ran: false, reason: 'disk cap exceeded', ok: false };
  if (!baseline.complete) return { ran: false, reason: 'baseline incomplete', ok: false, missing: baseline.missing };
  let pkg;
  try {
    pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
  } catch (err) {
    return { ran: false, reason: 'package.json unavailable: ' + String(err.message || err), ok: false };
  }
  const scripts = pkg && typeof pkg.scripts === 'object' && pkg.scripts ? pkg.scripts : {};
  const tasks = [];
  if (typeof scripts.test === 'string' && scripts.test.trim()) tasks.push({ name: 'test', cmd: 'npm', args: ['run', 'test'] });
  if (typeof scripts.build === 'string' && scripts.build.trim()) tasks.push({ name: 'build', cmd: 'npm', args: ['run', 'build'] });
  if (tasks.length === 0) return { ran: false, reason: 'no test/build scripts', ok: false };
  const results = [];
  for (const task of tasks) {
    const res = await runCommand(task.cmd, task.args, { cwd: root, timeoutMs: MAX_CMD_MS });
    results.push({
      name: task.name,
      ok: res.ok,
      exitCode: res.code,
      signal: res.signal,
      timedOut: res.timedOut,
      output: truncate(res.output, MAX_OUTPUT_CHARS),
    });
  }
  return { ran: true, ok: results.every((r) => r.ok), results };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

function isPlainObject(value) {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

function truncateMiddle(str, max) {
  if (typeof str !== 'string') str = String(str ?? '');
  if (str.length <= max) return str;
  if (max <= 40) return str.slice(0, max);
  const marker = '\n...[truncated ' + (str.length - max + 30) + ' chars]...\n';
  const keep = max - marker.length;
  if (keep <= 20) return str.slice(0, max);
  const head = Math.ceil(keep * 0.7);
  const tail = keep - head;
  return str.slice(0, head) + marker + str.slice(str.length - tail);
}

function boundValue(value, opts, depth = 0) {
  const {
    maxString = MAX_OUTPUT_CHARS,
    maxArray = 60,
    maxObjectKeys = 60,
    maxDepth = 6,
  } = opts || {};

  if (value == null || typeof value === 'boolean' || typeof value === 'number') return value;
  if (typeof value === 'bigint') return String(value);
  if (typeof value === 'string') return truncateMiddle(value, maxString);
  if (depth >= maxDepth) return '[MaxDepth]';
  if (Array.isArray(value)) {
    const out = [];
    const limit = Math.min(value.length, maxArray);
    for (let i = 0; i < limit; i++) out.push(boundValue(value[i], opts, depth + 1));
    if (value.length > limit) out.push({ truncated: true, omitted: value.length - limit });
    return out;
  }
  if (isPlainObject(value)) {
    const out = {};
    const entries = Object.entries(value);
    const limit = Math.min(entries.length, maxObjectKeys);
    for (let i = 0; i < limit; i++) {
      const [k, v] = entries[i];
      out[k] = boundValue(v, opts, depth + 1);
    }
    if (entries.length > limit) out.__truncatedKeys__ = entries.length - limit;
    return out;
  }
  return String(value);
}

function boundBuildForRecord(build) {
  if (!isPlainObject(build)) return build;
  const out = { ...build };
  if (Array.isArray(build.results)) {
    out.results = build.results.map((r) => {
      if (!isPlainObject(r)) return r;
      const rr = { ...r };
      if (typeof rr.output === 'string') {
        // Keep head+tail so test/build summary at the end remains visible.
        rr.output = truncateMiddle(rr.output, MAX_OUTPUT_CHARS);
      } else if (rr.output != null) {
        rr.output = truncateMiddle(String(rr.output), MAX_OUTPUT_CHARS);
      }
      return rr;
    });
  }
  if (typeof out.reason === 'string') out.reason = truncateMiddle(out.reason, MAX_OUTPUT_CHARS);
  return out;
}

function sanitizeRecordForLog(record) {
  if (!isPlainObject(record)) return { value: boundValue(record, { maxString: MAX_OUTPUT_CHARS }) };
  const out = {};
  for (const [k, v] of Object.entries(record)) {
    if (k === 'build') {
      out.build = boundBuildForRecord(v);
      continue;
    }
    if (k === 'git' && isPlainObject(v)) {
      const git = { ...v };
      if (Array.isArray(git.changed)) git.changed = git.changed.slice(0, MAX_CHANGED).map((s) => truncateMiddle(String(s), 500));
      out.git = git;
      continue;
    }
    if (k === 'baseline' && isPlainObject(v)) {
      const baseline = { ...v };
      if (Array.isArray(baseline.missing)) baseline.missing = baseline.missing.slice(0, MAX_CHANGED).map((s) => truncateMiddle(String(s), 500));
      out.baseline = baseline;
      continue;
    }
    if (k === 'candidate' && isPlainObject(v)) {
      const candidate = { ...v };
      if (Array.isArray(candidate.untracked)) {
        candidate.untrackedCount = candidate.untracked.length;
        candidate.untracked = candidate.untracked.slice(0, MAX_CHANGED).map((s) => truncateMiddle(String(s), 500));
      }
      if (typeof candidate.fingerprint === 'string') candidate.fingerprint = candidate.fingerprint;
      out.candidate = candidate;
      continue;
    }
    out[k] = boundValue(v, { maxString: MAX_OUTPUT_CHARS, maxArray: 200, maxObjectKeys: 200, maxDepth: 8 }, 0);
  }
  return out;
}

function safeJsonLine(value) {
  let line;
  try {
    line = JSON.stringify(value);
  } catch (err) {
    line = JSON.stringify({ ts: new Date().toISOString(), status: 'log-serialization-error', error: truncateMiddle(String(err && err.message ? err.message : err), 1000) });
  }
  // Should already be bounded, but never emit invalid JSON.
  if (typeof line !== 'string') line = String(line);
  if (line.length > 200000) {
    // Extreme fallback: keep a tiny valid record.
    line = JSON.stringify({
      ts: value && value.ts ? value.ts : new Date().toISOString(),
      status: value && value.status ? value.status : 'oversize',
      truncated: true,
      originalLength: line.length,
    });
  }
  return line;
}

async function appendJsonLine(file, record) {
  let boundedRecord;
  try {
    boundedRecord = sanitizeRecordForLog(record);
  } catch (err) {
    boundedRecord = {
      ts: record && record.ts ? record.ts : new Date().toISOString(),
      status: record && record.status ? record.status : 'log-sanitize-error',
      error: truncateMiddle(String(err && err.message ? err.message : err), 1000),
    };
  }
  const line = safeJsonLine(boundedRecord);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.appendFile(file, line + '\n');
}

function formatHeartbeat(record) {
  const changed = record.git.changedCount ?? 'na';
  const base = record.baseline.complete ? 'ok' : 'missing';
  const build = record.build.ran ? (record.build.ok ? 'pass' : 'fail') : ('skip:' + (record.build.reason || 'unknown'));
  const fp = record.candidate.fingerprint ? record.candidate.fingerprint.slice(0, 12) : 'none';
  return [
    record.ts,
    'status=' + record.status,
    'disk=' + (record.diskBytes ?? 'unknown'),
    'diskOk=' + record.diskOk,
    'changed=' + changed,
    'baseline=' + base,
    'fingerprint=' + fp,
    'reused=' + record.candidate.reused,
    'build=' + build,
  ].join(' ');
}

async function appendHeartbeat(root, record) {
  await fs.mkdir(path.join(root, '.night'), { recursive: true });
  await fs.appendFile(path.join(root, '.night', 'heartbeat'), formatHeartbeat(record) + '\n');
}

function evaluateStatus(record) {
  if (record.diskError) return 'disk-unverified';
  if (!record.diskOk) return 'disk-cap';
  if (!record.baseline.complete) return 'baseline-incomplete';
  if (!record.build.ran) return record.build.reason === 'disk cap exceeded' ? 'disk-cap' : (record.build.reason === 'baseline incomplete' ? 'baseline-incomplete' : 'skipped');
  return record.build.ok ? 'ok' : 'failed';
}

async function runCycle(ctx, prevState) {
  const { root, endIso, intervalMs } = ctx;
  await fs.mkdir(path.join(root, '.night'), { recursive: true });
  const git = await collectGit(root);
  let diskBytes = null;
  let diskError = null;
  try {
    diskBytes = await measureDiskBytes(root);
  } catch (error) {
    diskError = error.message;
  }
  const baseline = await checkBaseline(root);
  const candidate = await collectCandidateFingerprint(root);
  const diskOk = diskBytes !== null && diskBytes <= DISK_CAP_BYTES;

  let build;
  let reused = false;
  const prevFp = prevState && prevState.fingerprint;
  const prevBuild = prevState && prevState.build;
  const canReuse = Boolean(prevFp && prevFp === candidate.fingerprint && prevBuild && prevBuild.ran);
  if (diskError) {
    build = { ran: false, reason: 'disk usage could not be verified', ok: false, reused: false };
  } else if (canReuse && diskOk) {
    build = { ...prevBuild, reused: true };
    reused = true;
  } else {
    build = await maybeRunBuildTests(root, baseline, diskOk);
    build.reused = false;
  }

  const record = {
    ts: new Date().toISOString(),
    end: endIso,
    intervalMs,
    git: { sha: git.sha, dirty: git.dirty, changed: git.changed, changedCount: git.changedCount },
    diskBytes,
    diskError,
    diskCapBytes: DISK_CAP_BYTES,
    diskOk,
    baseline,
    candidate: {
      fingerprint: candidate.fingerprint,
      tracked: candidate.tracked,
      untracked: candidate.untracked,
      reused,
    },
    build,
    status: 'pending',
  };
  record.status = evaluateStatus(record);

  await appendJsonLine(path.join(root, '.night', 'cycles.jsonl'), record);
  await appendHeartbeat(root, record);
  await writeState(root, {
    fingerprint: candidate.fingerprint,
    lastStatus: record.status,
    lastRunAt: record.ts,
    build: record.build,
  });
  return record;
}

function printSummary(record) {
  console.log(formatHeartbeat(record));
}

function isDue(endMs, nowMs) {
  return nowMs < endMs;
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(String(err && err.message ? err.message : err));
    console.error(usage());
    process.exit(2);
  }
  if (opts.help) {
    console.log(usage());
    return;
  }

  const root = opts.root ? path.resolve(opts.root) : findProjectRoot(path.dirname(fileURLToPath(import.meta.url)));
  const endIso = opts.end || DEFAULT_END;
  const endMs = Date.parse(endIso);
  if (!Number.isFinite(endMs)) {
    console.error('invalid --end: ' + endIso);
    process.exit(2);
  }
  const intervalMs = opts.intervalMs == null ? DEFAULT_INTERVAL_MS : clamp(opts.intervalMs, MIN_INTERVAL_MS, MAX_INTERVAL_MS);

  const ctx = { root, endIso, intervalMs };
  let state = await readState(root);

  if (opts.once) {
    const record = await runCycle(ctx, state);
    printSummary(record);
    process.exit(record.status === 'ok' ? 0 : 1);
  }

  for (;;) {
    const before = Date.now();
    if (!isDue(endMs, before)) break;
    const record = await runCycle(ctx, state);
    printSummary(record);
    state = { fingerprint: record.candidate.fingerprint, build: record.build, lastStatus: record.status, lastRunAt: record.ts };
    const now = Date.now();
    if (!isDue(endMs, now)) break;
    const waitMs = Math.min(intervalMs, endMs - now);
    if (waitMs > 0) await sleep(waitMs);
  }
}

const isDirect = (() => {
  try {
    const argv1 = process.argv[1] ? path.resolve(process.argv[1]) : null;
    const self = path.resolve(fileURLToPath(import.meta.url));
    return argv1 === self;
  } catch {
    return false;
  }
})();

if (isDirect) {
  main().catch((err) => {
    const msg = err && err.stack ? err.stack : String(err);
    console.error(truncate(msg, MAX_OUTPUT_CHARS));
    process.exit(1);
  });
}

export {
  parseArgs,
  findProjectRoot,
  parsePorcelain,
  collectCandidateFingerprint,
  checkBaseline,
  measureDiskBytes,
  evaluateStatus,
  runCycle,
  formatHeartbeat,
  appendJsonLine,
  sanitizeRecordForLog,
  safeJsonLine,
  truncateMiddle,
  boundValue,
  DISK_CAP_BYTES,
  MAX_OUTPUT_CHARS,
};
