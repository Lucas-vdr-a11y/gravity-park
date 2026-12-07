import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';

import { REQUIRED_RUNTIME_FILES } from '../scripts/runtime-files.mjs';

const PROJECT_ROOT = path.resolve(import.meta.dirname, '..');
const NIGHT = path.join(PROJECT_ROOT, '.night');
const BUILD = path.join(PROJECT_ROOT, 'scripts', 'build.mjs');
const DEV = path.join(PROJECT_ROOT, 'scripts', 'dev.mjs');
const MAX_TOTAL_BYTES = 1_000_000;

function scratch() {
  fs.mkdirSync(NIGHT, { recursive: true });
  return fs.mkdtempSync(path.join(NIGHT, 'release-runtime-test-'));
}

function copySource(dest) {
  for (const rel of REQUIRED_RUNTIME_FILES) {
    const target = path.join(dest, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(PROJECT_ROOT, rel), target);
  }
}

function runBuild(cwd) {
  const result = spawnSync(process.execPath, [BUILD], { cwd, encoding: 'utf8', timeout: 60_000 });
  assert.equal(result.status, 0, `build failed in ${cwd}: ${result.stderr || result.stdout}`);
  return result;
}

function dirBytes(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    total += entry.isDirectory() ? dirBytes(full) : fs.statSync(full).size;
  }
  return total;
}

async function releaseModule() {
  return import('../scripts/release-runtime.mjs');
}

function httpStatus(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.setTimeout(5000, () => req.destroy(new Error(`timeout: ${url}`)));
  });
}

function startDev(root) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [DEV, '--root', root, '--port', '0'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      proc.kill('SIGTERM');
      reject(new Error(`dev server did not start: ${stdout}${stderr}`));
    }, 15_000);
    proc.stdout.on('data', (chunk) => {
      stdout += chunk;
      const match = /dev server listening on (http:\/\/[^\s]+)/.exec(stdout);
      if (match) {
        clearTimeout(timer);
        resolve({ proc, url: match[1].replace(/\/$/, '') });
      }
    });
    proc.stderr.on('data', (chunk) => { stderr += chunk; });
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`dev server exited early (${code}): ${stdout}${stderr}`));
    });
  });
}

function stopDev(proc) {
  return new Promise((resolve) => {
    if (proc.exitCode !== null) { resolve(); return; }
    proc.once('exit', resolve);
    proc.kill('SIGTERM');
    setTimeout(() => { try { proc.kill('SIGKILL'); } catch {} }, 5000).unref();
  });
}

test('build emits one deterministic versioned runtime with a rewritten root index', async (t) => {
  const root = scratch();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  copySource(root);
  runBuild(root);

  const dist = path.join(root, 'dist');
  const { inspectRelease, RUNTIME_DIGEST_HEX } = await releaseModule();
  const first = inspectRelease({ distRoot: dist, sourceRoot: root });
  assert.equal(first.ok, true, first.errors.join('\n'));
  assert.match(first.digest, new RegExp(`^[0-9a-f]{${RUNTIME_DIGEST_HEX}}$`));

  const index = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
  assert.ok(index.includes(`href="./runtime/${first.digest}/style.css"`), 'index must reference the versioned stylesheet');
  assert.ok(index.includes(`src="./runtime/${first.digest}/src/app.js"`), 'index must reference the versioned ES entry');
  assert.ok(!index.includes('href="./style.css"'), 'index must not keep the unversioned stylesheet path');
  assert.ok(!index.includes('src="./src/app.js"'), 'index must not keep the unversioned entry path');

  for (const rel of REQUIRED_RUNTIME_FILES.filter((file) => file !== 'index.html')) {
    assert.deepEqual(
      fs.readFileSync(path.join(dist, 'runtime', first.digest, rel)),
      fs.readFileSync(path.join(root, rel)),
      `${rel} must be byte-identical inside the versioned runtime`
    );
  }
  assert.ok(dirBytes(dist) < MAX_TOTAL_BYTES, `default build must stay under 1 MB, got ${dirBytes(dist)} bytes`);

  runBuild(root);
  const second = inspectRelease({ distRoot: dist, sourceRoot: root });
  assert.equal(second.ok, true, second.errors.join('\n'));
  assert.equal(second.digest, first.digest, 'two builds of the same source must share one digest');
  assert.deepEqual(second.activeFiles, first.activeFiles, 'two builds of the same source must be byte-identical');
});

test('build emits modulepreload hints for every JS module from the canonical runtime list', async (t) => {
  const root = scratch();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  copySource(root);
  runBuild(root);

  const dist = path.join(root, 'dist');
  const { inspectRelease, readIndexReferences, runtimeAssetPaths } = await releaseModule();
  const release = inspectRelease({ distRoot: dist, sourceRoot: root });
  assert.equal(release.ok, true, release.errors.join('\n'));

  const jsModules = runtimeAssetPaths().filter((rel) => rel.endsWith('.js'));
  assert.ok(jsModules.length >= 2, 'test expects multiple JS modules');
  const index = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
  const preloads = [...index.matchAll(/<link\s+rel="modulepreload"\s+href="(\.\/runtime\/([0-9a-f]{16,64})\/(src\/[^"]+\.js))"\s*>/g)];

  assert.equal(preloads.length, jsModules.length, 'one modulepreload per JS module');
  assert.deepEqual(preloads.map((m) => m[3]), jsModules, 'preloads follow the canonical JS module list in order');
  assert.equal(new Set(preloads.map((m) => m[1])).size, preloads.length, 'preload hrefs are unique');
  for (const m of preloads) assert.equal(m[2], release.digest, 'preload digest must match the active runtime');
  assert.ok(!index.match(/<link\s+rel="modulepreload"[^>]*href="[^"]*style\.css"/), 'stylesheet is not a modulepreload');

  const entrySrc = `src="./runtime/${release.digest}/src/app.js"`;
  const firstPreload = index.indexOf('<link rel="modulepreload"');
  const entryPos = index.indexOf(entrySrc);
  const headEnd = index.indexOf('</head>');
  assert.ok(firstPreload > -1 && firstPreload < entryPos, 'preloads must appear before the entry module script');
  assert.ok(headEnd > -1 && firstPreload < headEnd, 'preloads must be discovered in the head');

  // Source dev index stays unversioned and has no modulepreloads.
  const sourceIndex = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.ok(!sourceIndex.includes('modulepreload'), 'source index must not contain modulepreloads');
  assert.ok(sourceIndex.includes('src="./src/app.js"'));
  assert.ok(sourceIndex.includes('href="./style.css"'));

  // References remain strict and expose the preload set.
  const refs = readIndexReferences(index);
  assert.equal(refs.digest, release.digest);
  assert.deepEqual(refs.modulePreloads, jsModules.map((rel) => `./runtime/${release.digest}/${rel}`));
});

test('release index parser accepts legacy no-preload indexes but rejects malformed or cross-version preloads', async (t) => {
  const root = scratch();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  copySource(root);
  runBuild(root);

  const dist = path.join(root, 'dist');
  const { readIndexReferences, renderIndex, runtimeAssetPaths } = await releaseModule();
  const sourceIndex = fs.readFileSync(path.join(root, 'index.html'));
  const digest = readIndexReferences(fs.readFileSync(path.join(dist, 'index.html'), 'utf8')).digest;
  const jsModules = runtimeAssetPaths().filter((rel) => rel.endsWith('.js'));

  // Legacy versioned built indexes without preloads remain readable for historical compatibility.
  const legacy = renderIndex(sourceIndex, digest).replace(/\s*<link rel="modulepreload"[^>]*>\n?/g, '');
  const legacyRefs = readIndexReferences(legacy);
  assert.equal(legacyRefs.digest, digest);
  assert.deepEqual(legacyRefs.modulePreloads, []);

  const good = renderIndex(sourceIndex, digest);
  const other = '0'.repeat(digest.length);
  const badCases = [
    ['unversioned modulepreload', good.replace('</head>', '<link rel="modulepreload" href="./src/physics.js">\n</head>')],
    ['last preload after entry', (() => {
      const last = `  <link rel="modulepreload" href="./runtime/${digest}/${jsModules.at(-1)}">\n`;
      return good.replace(last, '').replace('</body>', last + '</body>');
    })()],
    ['cross-version preload', good.replace(`href="./runtime/${digest}/${jsModules[1]}"`, `href="./runtime/${other}/${jsModules[1]}"`)],
    ['duplicate preload', good.replace('</head>', `  <link rel="modulepreload" href="./runtime/${digest}/${jsModules[0]}">\n</head>`)],
    ['missing preload', good.replace(/\s*<link rel="modulepreload"[^>]*src\/chart\.js"[^>]*>\n?/, '\n')],
    ['arbitrary runtime ref', good.replace('</head>', `  <link rel="modulepreload" href="./runtime/${digest}/src/extra.js">\n</head>`)],
    ['unclosed preload tag', good.replace(`href="./runtime/${digest}/${jsModules[0]}">`, `href="./runtime/${digest}/${jsModules[0]}"`)],
    ['non-canonical preload order', good.replace(
      `  <link rel="modulepreload" href="./runtime/${digest}/${jsModules[0]}">\n  <link rel="modulepreload" href="./runtime/${digest}/${jsModules[1]}">`,
      `  <link rel="modulepreload" href="./runtime/${digest}/${jsModules[1]}">\n  <link rel="modulepreload" href="./runtime/${digest}/${jsModules[0]}">`
    )],
  ];
  for (const [name, broken] of badCases) {
    assert.throws(() => readIndexReferences(broken), /runtime|modulepreload|digest|mention/i, name);
  }
});


test('an explicit runtime module list generates readable hints for nested paths', async () => {
  const { readIndexReferences, renderIndex } = await releaseModule();
  const src = fs.readFileSync(path.join(PROJECT_ROOT, 'index.html'));
  const digest = 'a'.repeat(16);
  const modules = ['src/app.js', 'src/ride/effects.js'];
  const expected = modules.map((rel) => `./runtime/${digest}/${rel}`);
  const index = renderIndex(src, digest, modules);
  assert.deepEqual(readIndexReferences(index, modules).modulePreloads, expected);
});


test('changing one dependency invalidates the whole runtime directory, not a single file', async (t) => {
  const rootA = scratch();
  const rootB = scratch();
  t.after(() => fs.rmSync(rootA, { recursive: true, force: true }));
  t.after(() => fs.rmSync(rootB, { recursive: true, force: true }));
  copySource(rootA);
  copySource(rootB);
  fs.appendFileSync(path.join(rootB, 'src', 'physics.js'), '\n// dependency-only change\n');
  runBuild(rootA);
  runBuild(rootB);

  const { inspectRelease } = await releaseModule();
  const a = inspectRelease({ distRoot: path.join(rootA, 'dist'), sourceRoot: rootA });
  const b = inspectRelease({ distRoot: path.join(rootB, 'dist'), sourceRoot: rootB });
  assert.equal(a.ok, true, a.errors.join('\n'));
  assert.equal(b.ok, true, b.errors.join('\n'));
  assert.notEqual(a.digest, b.digest, 'a dependency change must change the shared runtime digest');
  assert.deepEqual(fs.readdirSync(path.join(rootB, 'dist', 'runtime')), [b.digest], 'only the new version may be emitted');

  const appA = fs.readFileSync(path.join(rootA, 'dist', 'runtime', a.digest, 'src', 'app.js'));
  const appB = fs.readFileSync(path.join(rootB, 'dist', 'runtime', b.digest, 'src', 'app.js'));
  assert.deepEqual(appA, appB, 'the entry itself is unchanged; the dependency must still invalidate it');
});

test('inspection fails red on tampered, missing and extra release files', async (t) => {
  const root = scratch();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  copySource(root);
  runBuild(root);
  const dist = path.join(root, 'dist');
  const { inspectRelease } = await releaseModule();
  const clean = inspectRelease({ distRoot: dist, sourceRoot: root });
  assert.equal(clean.ok, true, clean.errors.join('\n'));

  const style = path.join(dist, 'runtime', clean.digest, 'style.css');
  const originalStyle = fs.readFileSync(style);
  fs.appendFileSync(style, '\n/* tampered */\n');
  const tampered = inspectRelease({ distRoot: dist, sourceRoot: root });
  assert.equal(tampered.ok, false, 'a tampered runtime file must fail inspection');
  assert.match(tampered.errors.join('\n'), /style\.css/);
  fs.writeFileSync(style, originalStyle);

  const chart = path.join(dist, 'runtime', clean.digest, 'src', 'chart.js');
  const originalChart = fs.readFileSync(chart);
  fs.rmSync(chart);
  const missing = inspectRelease({ distRoot: dist, sourceRoot: root });
  assert.equal(missing.ok, false, 'a missing runtime file must fail inspection');
  assert.match(missing.errors.join('\n'), /chart\.js/);
  fs.writeFileSync(chart, originalChart);

  const extra = path.join(dist, 'runtime', clean.digest, 'src', 'extra.js');
  fs.writeFileSync(extra, 'export const extra = true;\n');
  const withExtra = inspectRelease({ distRoot: dist, sourceRoot: root });
  assert.equal(withExtra.ok, false, 'an extra file inside the active runtime must fail inspection');
  fs.rmSync(extra);

  fs.writeFileSync(path.join(dist, 'stale.txt'), 'leftover\n');
  const withStale = inspectRelease({ distRoot: dist, sourceRoot: root });
  assert.equal(withStale.ok, false, 'an extra top-level file must fail inspection');
});

test('retained versions are reported, allowed and prunable without touching the active set', async (t) => {
  const root = scratch();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  copySource(root);
  runBuild(root);
  const dist = path.join(root, 'dist');
  const { inspectRelease, pruneRuntimeVersions } = await releaseModule();
  const first = inspectRelease({ distRoot: dist, sourceRoot: root });
  const saved = fs.mkdtempSync(path.join(root, 'saved-'));
  fs.cpSync(path.join(dist, 'runtime', first.digest), path.join(saved, first.digest), { recursive: true });

  fs.appendFileSync(path.join(root, 'src', 'guests.js'), '\n// next release\n');
  runBuild(root);
  const second = inspectRelease({ distRoot: dist, sourceRoot: root });
  assert.notEqual(second.digest, first.digest);
  fs.cpSync(path.join(saved, first.digest), path.join(dist, 'runtime', first.digest), { recursive: true });

  const retained = inspectRelease({ distRoot: dist, sourceRoot: root });
  assert.equal(retained.ok, true, retained.errors.join('\n'));
  assert.deepEqual(retained.retainedDigests, [first.digest], 'the old version must be reported as retained');
  assert.equal(retained.digest, second.digest, 'the active version must stay the one referenced by index.html');

  const removed = pruneRuntimeVersions(dist, [second.digest]);
  assert.deepEqual(removed, [first.digest]);
  assert.deepEqual(fs.readdirSync(path.join(dist, 'runtime')), [second.digest]);
});

test('dev --root dist serves only the versioned runtime allowlist', async (t) => {
  const root = scratch();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  copySource(root);
  runBuild(root);
  const dist = path.join(root, 'dist');
  const { inspectRelease } = await releaseModule();
  const release = inspectRelease({ distRoot: dist, sourceRoot: root });
  assert.equal(release.ok, true, release.errors.join('\n'));

  const dev = await startDev(dist);
  try {
    assert.equal(await httpStatus(`${dev.url}/`), 200);
    assert.equal(await httpStatus(`${dev.url}/runtime/${release.digest}/style.css`), 200);
    assert.equal(await httpStatus(`${dev.url}/runtime/${release.digest}/src/app.js`), 200);

    // A stale unversioned file must stay unreachable even when it exists on disk.
    fs.copyFileSync(path.join(root, 'style.css'), path.join(dist, 'style.css'));
    fs.mkdirSync(path.join(dist, 'src'), { recursive: true });
    fs.copyFileSync(path.join(root, 'src', 'app.js'), path.join(dist, 'src', 'app.js'));
    assert.equal(await httpStatus(`${dev.url}/style.css`), 404, 'unversioned stylesheet must not be served from a release root');
    assert.equal(await httpStatus(`${dev.url}/src/app.js`), 404, 'unversioned entry must not be served from a release root');
    assert.equal(await httpStatus(`${dev.url}/runtime/${release.digest}/index.html`), 404, 'only CSS and JS runtime assets are served');
    assert.equal(await httpStatus(`${dev.url}/runtime/not-a-digest/style.css`), 404, 'runtime directories must be hex digests');
    assert.equal(await httpStatus(`${dev.url}/runtime/${release.digest}/src/%2e%2e/app.js`), 404, 'encoded traversal must be rejected');
    assert.equal(await httpStatus(`${dev.url}/runtime/${release.digest}/../index.html`), 404, 'dot segments must not escape the runtime');
  } finally {
    await stopDev(dev.proc);
  }
});

test('dev from the source root keeps serving index, stylesheet and src modules', async (t) => {
  const root = scratch();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  copySource(root);
  const dev = await startDev(root);
  try {
    assert.equal(await httpStatus(`${dev.url}/`), 200);
    assert.equal(await httpStatus(`${dev.url}/style.css`), 200);
    assert.equal(await httpStatus(`${dev.url}/src/app.js`), 200);
    assert.equal(await httpStatus(`${dev.url}/package.json`), 404);
  } finally {
    await stopDev(dev.proc);
  }
});

test('build stops before writing dist when a required runtime artifact is missing', async (t) => {
  const root = scratch();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  copySource(root);
  fs.rmSync(path.join(root, 'src', 'track.js'));
  const result = spawnSync(process.execPath, [BUILD], { cwd: root, encoding: 'utf8', timeout: 60_000 });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /missing required runtime artifact src\/track\.js/);
  assert.equal(fs.existsSync(path.join(root, 'dist')), false, 'a failed build must not emit a partial dist');
});

// ---- bounded Pages artifact retention ----

const RETAIN = path.join(PROJECT_ROOT, 'scripts', 'retain-page-runtime.mjs');

function walkFiles(dir, base = dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walkFiles(full, base) : [path.relative(base, full).split(path.sep).join('/')];
  }).sort();
}

function git(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 });
  assert.equal(result.status, 0, `git ${args.join(' ')} failed in ${cwd}: ${result.stderr}`);
  return result.stdout;
}

function gitText(cwd, args) { return git(cwd, args).toString('utf8').trim(); }

function historyRoot() {
  const root = scratch();
  copySource(root);
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  for (const rel of ['runtime-files.mjs', 'release-runtime.mjs']) {
    fs.copyFileSync(path.join(PROJECT_ROOT, 'scripts', rel), path.join(root, 'scripts', rel));
  }
  gitText(root, ['init', '-q', '-b', 'main']);
  gitText(root, ['config', 'user.email', 'gravity-park@example.invalid']);
  gitText(root, ['config', 'user.name', 'Gravity Park Tests']);
  gitText(root, ['config', 'commit.gpgsign', 'false']);
  return root;
}

function commitAll(root, message) {
  gitText(root, ['add', '-A']);
  gitText(root, ['commit', '-qm', message]);
  return gitText(root, ['rev-parse', 'HEAD']);
}

function runRetain(root, extra = []) {
  return spawnSync(process.execPath, [
    RETAIN,
    '--repo', root,
    '--dist', path.join(root, 'dist'),
    '--out', path.join(root, 'pages'),
    ...extra,
  ], { cwd: root, encoding: 'utf8', timeout: 120_000 });
}

async function graphDigestAt(root, revision) {
  const { digestRuntimeLeaves, runtimeAssetPaths } = await releaseModule();
  const leaves = new Map(runtimeAssetPaths().map((rel) => [rel, git(root, ['show', `${revision}:${rel}`])]));
  return digestRuntimeLeaves(leaves);
}

async function historicalGraphDigest(root, revision) {
  const { digestRuntimeLeaves } = await releaseModule();
  const source = git(root, ['show', `${revision}:scripts/runtime-files.mjs`]).toString('utf8');
  const match = /REQUIRED_RUNTIME_FILES\s*=\s*Object\.freeze\(\s*\[([\s\S]*?)\]\s*\)/.exec(source);
  assert.ok(match, 'historical runtime-files.mjs must be parseable');
  const assetPaths = [...match[1].matchAll(/'([^']+)'/g)].map((entry) => entry[1]).filter((rel) => rel !== 'index.html');
  const leaves = new Map(assetPaths.map((rel) => [rel, git(root, ['show', `${revision}:${rel}`])]));
  return digestRuntimeLeaves(leaves, assetPaths);
}

test('Pages packaging keeps the active graph plus two verified previous versioned graphs', async (t) => {
  const root = historyRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const revisions = [commitAll(root, 'r0')];
  for (const marker of ['r1', 'r2', 'r3']) {
    fs.appendFileSync(path.join(root, 'src', 'physics.js'), `\n// ${marker}\n`);
    revisions.push(commitAll(root, marker));
  }
  runBuild(root);
  const result = runRetain(root);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const pages = path.join(root, 'pages');
  const { inspectRelease } = await releaseModule();
  const release = inspectRelease({ distRoot: pages, sourceRoot: root });
  assert.equal(release.ok, true, release.errors.join('\n'));
  assert.equal(release.retainedDigests.length, 2, 'two prior distinct graphs are retained');
  const expected = [await graphDigestAt(root, revisions[1]), await graphDigestAt(root, revisions[2])].sort();
  assert.deepEqual([...release.retainedDigests].sort(), expected);
  assert.deepEqual(fs.readdirSync(path.join(pages, 'runtime')).sort(), [release.digest, ...expected].sort());
  assert.deepEqual(walkFiles(pages).filter((rel) => rel.endsWith('.html')), ['index.html'], 'no old HTML may be deployed');
  assert.deepEqual(fs.readdirSync(path.join(root, 'dist', 'runtime')), [release.digest], 'npm build output stays active-only');
});

test('Pages packaging keeps one legacy unversioned set for the first versioned transition', async (t) => {
  const root = historyRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.rmSync(path.join(root, 'scripts', 'release-runtime.mjs'));
  const legacyRevision = commitAll(root, 'legacy unversioned release');
  const legacyLeaves = new Map(REQUIRED_RUNTIME_FILES.filter((rel) => rel !== 'index.html')
    .map((rel) => [rel, git(root, ['show', `${legacyRevision}:${rel}`])]));
  fs.copyFileSync(path.join(PROJECT_ROOT, 'scripts', 'release-runtime.mjs'), path.join(root, 'scripts', 'release-runtime.mjs'));
  fs.appendFileSync(path.join(root, 'src', 'physics.js'), '\n// versioned release\n');
  commitAll(root, 'versioned release');
  runBuild(root);
  const result = runRetain(root);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const pages = path.join(root, 'pages');
  const { inspectRelease } = await releaseModule();
  const release = inspectRelease({ distRoot: pages, sourceRoot: root, allowLegacy: true });
  assert.equal(release.ok, true, release.errors.join('\n'));
  assert.deepEqual(release.retainedDigests, [], 'there is no versioned predecessor yet');
  assert.deepEqual(release.legacyFiles.map((file) => file.path).sort(), [...legacyLeaves.keys()].sort());
  for (const [rel, data] of legacyLeaves) {
    assert.deepEqual(fs.readFileSync(path.join(pages, rel)), data, `${rel} must be byte-identical to the legacy release`);
  }
  assert.deepEqual(walkFiles(pages).filter((rel) => rel.endsWith('.html')), ['index.html'], 'no old HTML may be deployed');
});

test('Pages packaging walks past unchanged first parents without duplicating a graph', async (t) => {
  const root = historyRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const base = commitAll(root, 'base');
  fs.appendFileSync(path.join(root, 'src', 'physics.js'), '\n// change one\n');
  const changed = commitAll(root, 'change one');
  fs.writeFileSync(path.join(root, 'NOTES.md'), 'docs only\n');
  commitAll(root, 'docs only');
  fs.appendFileSync(path.join(root, 'src', 'physics.js'), '\n// change two\n');
  commitAll(root, 'change two');
  runBuild(root);
  const result = runRetain(root);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const { inspectRelease } = await releaseModule();
  const release = inspectRelease({ distRoot: path.join(root, 'pages') });
  assert.equal(release.ok, true, release.errors.join('\n'));
  assert.equal(release.retainedDigests.length, 2);
  assert.deepEqual(
    [...release.retainedDigests].sort(),
    [await graphDigestAt(root, base), await graphDigestAt(root, changed)].sort(),
    'the unchanged first parent is skipped, not retained twice'
  );
});

test('Pages packaging fails closed when a shallow checkout cannot reach the previous graph', async (t) => {
  const root = historyRoot();
  const cloneParent = scratch();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  t.after(() => fs.rmSync(cloneParent, { recursive: true, force: true }));
  commitAll(root, 'only release');
  const clone = path.join(cloneParent, 'shallow');
  gitText(cloneParent, ['clone', '-q', '--depth', '1', `file://${root}`, clone]);
  runBuild(clone);
  const result = runRetain(clone);
  assert.equal(result.status, 1, 'a checkout without history must not deploy unretained');
  assert.match(result.stderr, /fetch-depth|shallow/i);
});

test('Pages packaging fails closed before writing when the artifact cap would be exceeded', async (t) => {
  const root = historyRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  commitAll(root, 'r0');
  fs.appendFileSync(path.join(root, 'src', 'physics.js'), '\n// r1\n');
  commitAll(root, 'r1');
  runBuild(root);
  const result = runRetain(root, ['--max-bytes', '1000']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /cap|exceeds|size/i);
  assert.equal(fs.existsSync(path.join(root, 'pages')), false, 'a failed package must not write a partial artifact');
});

test('Pages packaging rejects unverified, duplicate or over-budget graphs', async (t) => {
  const root = historyRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  commitAll(root, 'release');
  runBuild(root);
  const { packPagesRelease, verifyRuntimeGraph, runtimeAssetPaths } = await releaseModule();
  const activeLeaves = new Map(runtimeAssetPaths().map((rel) => [rel, fs.readFileSync(path.join(root, rel))]));
  const priorLeaves = new Map(activeLeaves);
  priorLeaves.set('src/physics.js', Buffer.concat([activeLeaves.get('src/physics.js'), Buffer.from('\n// prior\n')]));
  const graph = verifyRuntimeGraph({ versioned: true, index: fs.readFileSync(path.join(root, 'index.html')), leaves: priorLeaves });
  const distRoot = path.join(root, 'dist');
  const outRoot = path.join(root, 'pages');
  assert.throws(() => packPagesRelease({ distRoot, outRoot, graphs: [{ ...graph, digest: 'deadbeefdeadbeef' }] }), /digest/i);
  assert.throws(() => packPagesRelease({ distRoot, outRoot, graphs: [graph, graph] }), /duplicate/i);
  assert.throws(() => packPagesRelease({ distRoot, outRoot, graphs: [graph], maxRetained: 0 }), /retention|bound/i);
  assert.throws(() => packPagesRelease({ distRoot, outRoot, graphs: [graph], maxBytes: 1000 }), /cap|exceeds/i);
  assert.equal(fs.existsSync(outRoot), false, 'rejected packages must not write an artifact');
});

test('Pages packaging fails closed when a previous revision does not contain a complete runtime', async (t) => {
  const root = historyRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.rmSync(path.join(root, 'src', 'track.js'));
  commitAll(root, 'incomplete historical runtime');
  fs.copyFileSync(path.join(PROJECT_ROOT, 'src', 'track.js'), path.join(root, 'src', 'track.js'));
  commitAll(root, 'complete runtime');
  runBuild(root);
  const result = runRetain(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /missing runtime leaf src\/track\.js/);
});

test('inspection gates the legacy unversioned set behind the Pages transition flag', async (t) => {
  const root = scratch();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  copySource(root);
  runBuild(root);
  const dist = path.join(root, 'dist');
  const { inspectRelease } = await releaseModule();
  fs.copyFileSync(path.join(root, 'style.css'), path.join(dist, 'style.css'));
  const partial = inspectRelease({ distRoot: dist, allowLegacy: true });
  assert.equal(partial.ok, false, 'style.css without the ES entry is not a usable legacy set');
  assert.match(partial.errors.join('\n'), /src\/app\.js/);
  fs.mkdirSync(path.join(dist, 'src'), { recursive: true });
  for (const entry of fs.readdirSync(path.join(root, 'src'))) {
    fs.copyFileSync(path.join(root, 'src', entry), path.join(dist, 'src', entry));
  }
  const allowed = inspectRelease({ distRoot: dist, allowLegacy: true });
  assert.equal(allowed.ok, true, allowed.errors.join('\n'));
  assert.equal(allowed.legacyFiles.length, REQUIRED_RUNTIME_FILES.length - 1);
  const strict = inspectRelease({ distRoot: dist });
  assert.equal(strict.ok, false, 'a plain release root must reject unversioned leftovers');
});

test('Pages artifact cap is the shared 1,000,000-byte runtime cap', async (t) => {
  const root = historyRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  commitAll(root, 'release');
  runBuild(root);
  const { packPagesRelease, verifyRuntimeGraph, runtimeAssetPaths, inspectRelease } = await releaseModule();
  const distRoot = path.join(root, 'dist');
  const outRoot = path.join(root, 'pages');
  const active = inspectRelease({ distRoot });
  assert.equal(active.ok, true, active.errors.join('\n'));
  const index = fs.readFileSync(path.join(root, 'index.html'));
  const leaves = new Map(runtimeAssetPaths().map((rel) => [rel, fs.readFileSync(path.join(distRoot, 'runtime', active.digest, rel))]));
  const graphs = [0, 1].map((offset) => {
    const padded = new Map(leaves);
    padded.set('style.css', Buffer.concat([leaves.get('style.css'), Buffer.alloc(400_000 + offset * 1000, 0x78)]));
    return verifyRuntimeGraph({ versioned: true, index, leaves: padded });
  });
  assert.throws(() => packPagesRelease({ distRoot, outRoot, graphs }), /cap|exceeds/);
  assert.throws(() => packPagesRelease({ distRoot, outRoot, graphs, maxBytes: 5_000_000 }), /cap|exceeds/);
  assert.equal(fs.existsSync(outRoot), false, 'rejected packages must not write an artifact');
});

test('Pages packaging retains a historical graph whose runtime file list changed after the prior release', async (t) => {
  const root = historyRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.rmSync(path.join(root, 'src', 'chart.js'));
  const runtimeFilesPath = path.join(root, 'scripts', 'runtime-files.mjs');
  fs.writeFileSync(runtimeFilesPath, fs.readFileSync(runtimeFilesPath, 'utf8').replace(/  'src\/chart\.js',\n/, ''));
  const priorRevision = commitAll(root, 'r0 without chart.js');
  fs.copyFileSync(path.join(PROJECT_ROOT, 'src', 'chart.js'), path.join(root, 'src', 'chart.js'));
  fs.copyFileSync(path.join(PROJECT_ROOT, 'scripts', 'runtime-files.mjs'), runtimeFilesPath);
  commitAll(root, 'r1 with chart.js');
  runBuild(root);
  const result = runRetain(root);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const pages = path.join(root, 'pages');
  const { inspectRelease } = await releaseModule();
  const release = inspectRelease({ distRoot: pages, sourceRoot: root });
  assert.equal(release.ok, true, release.errors.join('\n'));
  const expected = await historicalGraphDigest(root, priorRevision);
  assert.equal(release.retainedDigests.length, 1, 'the changed historical graph is retained');
  assert.equal(release.retainedDigests[0], expected, 'the retained graph keeps its historical digest');
  assert.equal(fs.existsSync(path.join(pages, 'runtime', expected, 'src', 'chart.js')), false, 'the historical graph must not gain the later module');
  assert.equal(fs.existsSync(path.join(pages, 'runtime', release.digest, 'src', 'chart.js')), true, 'the active graph keeps the current module');
  assert.deepEqual(walkFiles(pages).filter((rel) => rel.endsWith('.html')), ['index.html'], 'no old HTML may be deployed');
});

test('Pages retains the published legacy head when a push advances past unpublished runtime versions', async (t) => {
  const root = historyRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const releaseScript = path.join(root, 'scripts', 'release-runtime.mjs');
  fs.rmSync(releaseScript);
  const previous = commitAll(root, 'last published unversioned page');
  const legacyPhysics = git(root, ['show', `${previous}:src/physics.js`]);
  fs.copyFileSync(path.join(PROJECT_ROOT, 'scripts', 'release-runtime.mjs'), releaseScript);
  for (const marker of ['first draft', 'second draft', 'published version']) {
    fs.appendFileSync(path.join(root, 'src', 'physics.js'), `\n// ${marker}\n`);
    commitAll(root, marker);
  }
  runBuild(root);
  const result = runRetain(root, ['--previous-head', previous]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const pages = path.join(root, 'pages');
  const { inspectRelease } = await releaseModule();
  const release = inspectRelease({ distRoot: pages, sourceRoot: root, allowLegacy: true });
  assert.equal(release.ok, true, release.errors.join('\n'));
  assert.deepEqual(release.retainedDigests, []);
  assert.deepEqual(fs.readFileSync(path.join(pages, 'src', 'physics.js')), legacyPhysics);
  assert.match(result.stdout, new RegExp(`legacy unversioned set from ${previous.slice(0, 12)}`));
});

test('Pages retains listed nested modules and excludes unrelated historical JavaScript', async (t) => {
  const root = historyRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const runtimeList = path.join(root, 'scripts', 'runtime-files.mjs');
  const listed = 'src/ride/effects.js';
  const unlisted = 'src/ride/tool.js';
  fs.mkdirSync(path.join(root, 'src', 'ride'));
  fs.writeFileSync(path.join(root, listed), 'export const effect = 1;\n');
  fs.writeFileSync(path.join(root, unlisted), 'export const developmentOnly = true;\n');
  fs.copyFileSync(path.join(PROJECT_ROOT, 'scripts', 'runtime-files.mjs'), runtimeList);
  fs.appendFileSync(path.join(root, 'src', 'app.js'), "\nimport './ride/effects.js';\n");
  fs.writeFileSync(runtimeList, fs.readFileSync(runtimeList, 'utf8').replace(']);', `  '${listed}',\n]);`));
  const previous = commitAll(root, 'historical release with one nested module');
  fs.copyFileSync(path.join(PROJECT_ROOT, 'src', 'app.js'), path.join(root, 'src', 'app.js'));
  fs.copyFileSync(path.join(PROJECT_ROOT, 'scripts', 'runtime-files.mjs'), runtimeList);
  commitAll(root, 'new release removes the nested dependency');
  runBuild(root);
  const result = runRetain(root);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const pages = path.join(root, 'pages');
  const priorDigest = await historicalGraphDigest(root, previous);
  const retained = path.join(pages, 'runtime', priorDigest);
  assert.deepEqual(fs.readFileSync(path.join(retained, listed)), git(root, ['show', `${previous}:${listed}`]));
  assert.equal(fs.existsSync(path.join(retained, unlisted)), false);
});

test('Pages packaging fails closed when a shallow checkout finds one prior version', async (t) => {
  const root = historyRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  commitAll(root, 'r0');
  fs.appendFileSync(path.join(root, 'src', 'physics.js'), '\n// r1\n');
  commitAll(root, 'r1');
  const cloneParent = scratch();
  t.after(() => fs.rmSync(cloneParent, { recursive: true, force: true }));
  const clone = path.join(cloneParent, 'shallow');
  gitText(cloneParent, ['clone', '-q', '--depth', '2', `file://${root}`, clone]);
  runBuild(clone);
  const result = runRetain(clone);
  assert.equal(result.status, 1, result.stderr || result.stdout);
  assert.match(result.stderr, /shallow|fetch-depth/);
});

test('Pages packaging allows a genuinely short full history', async (t) => {
  const root = historyRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  commitAll(root, 'only release');
  runBuild(root);
  const result = runRetain(root);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const pages = path.join(root, 'pages');
  const { inspectRelease } = await releaseModule();
  const release = inspectRelease({ distRoot: pages, sourceRoot: root });
  assert.equal(release.ok, true, release.errors.join('\n'));
  assert.equal(release.retainedDigests.length, 0, 'a genuinely short full history has no prior graph');
  assert.deepEqual(fs.readdirSync(path.join(pages, 'runtime')), [release.digest]);
});

test('Pages cannot upload a build containing a symbolic link outside the runtime', async (t) => {
  const root = scratch();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  copySource(root);
  runBuild(root);
  const distRoot = path.join(root, 'dist');
  const outRoot = path.join(root, 'pages');
  const { inspectRelease, packPagesRelease } = await releaseModule();
  const { digest } = inspectRelease({ distRoot, sourceRoot: root });
  fs.symlinkSync(path.join(root, 'style.css'), path.join(distRoot, 'runtime', digest, 'outside.css'));
  assert.throws(() => packPagesRelease({ distRoot, outRoot, sourceRoot: root }), /unsupported release entry.*outside\.css/i);
  assert.equal(fs.existsSync(outRoot), false);
});

test('the Pages CLI cannot raise the two-graph retention bound', (t) => {
  const root = historyRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  commitAll(root, 'release');
  runBuild(root);
  const result = runRetain(root, ['--max-retained', '3']);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /max-retained.*at most 2/i);
  assert.equal(fs.existsSync(path.join(root, 'pages')), false);
});
