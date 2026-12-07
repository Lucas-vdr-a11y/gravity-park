#!/usr/bin/env node
/**
 * Shared deterministic release helper for Gravity Park.
 *
 * One directory version names the whole imported runtime graph:
 *   dist/index.html                       -> rewritten CSS + ES entry paths
 *   dist/runtime/<digest>/style.css       -> byte-identical to source
 *   dist/runtime/<digest>/src/*.js        -> byte-identical to source
 *
 * The digest is a single SHA-256 over length-framed leaves (path + content),
 * so changing any dependency invalidates every versioned URL at once. There
 * are no per-file hashes and no import-specifier rewriting.
 *
 * Reused by build.mjs, the browser reference pack, startup-benchmark.mjs and
 * guest-benchmark.mjs. Node 22, no dependencies.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { REQUIRED_RUNTIME_FILES } from './runtime-files.mjs';

export const RUNTIME_DIR = 'runtime';
// 64 bits of the whole-runtime SHA-256: short URLs, one version for the graph.
export const RUNTIME_DIGEST_HEX = 16;
export const MAX_RELEASE_BYTES = 1_000_000;
/**
 * Pages retention bound. The deployed artifact holds the active release plus
 * at most two prior distinct runtime graphs (during the first versioned
 * deployment one unversioned legacy set counts as one of them). The whole
 * artifact must obey the same 1,000,000 decimal-byte cap as the active
 * runtime; a CLI-provided limit may tighten that cap but cannot bypass it.
 */
export const MAX_RETAINED_RUNTIME_GRAPHS = 2;
export const MAX_PAGES_BYTES = MAX_RELEASE_BYTES;
const FRAME_DOMAIN = 'gravity-park-runtime-v1\n';
const DIGEST_DIR_RE = /^[0-9a-f]{16,64}$/;

export function runtimeAssetPaths() {
  return REQUIRED_RUNTIME_FILES.filter((rel) => rel !== 'index.html');
}

export function isRuntimeVersionName(name) {
  return DIGEST_DIR_RE.test(name);
}

function runtimeModulePaths(assetPaths = runtimeAssetPaths()) {
  return assetPaths.filter((rel) => rel.endsWith('.js'));
}

function isRuntimeModulePath(rel) {
  const segments = rel.split('/');
  return segments.length >= 2 && segments[0] === 'src' && rel.endsWith('.js') &&
    segments.every((segment) => segment && !segment.startsWith('.') && !/[\\\u0000-\u001f\u007f]/.test(segment));
}

function modulePreloadHref(digest, rel) {
  const urlPath = rel.split('/').map(encodeURIComponent).join('/');
  return `./${RUNTIME_DIR}/${digest}/${urlPath}`;
}

export function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

function frameLeaf(rel, data) {
  const pathBytes = Buffer.from(rel, 'utf8');
  return Buffer.concat([
    Buffer.from(`${pathBytes.length}:`, 'utf8'),
    pathBytes,
    Buffer.from(`${data.length}:`, 'utf8'),
    data,
  ]);
}

function digestForBuffers(buffers, assetPaths = runtimeAssetPaths()) {
  const hash = createHash('sha256');
  hash.update(FRAME_DOMAIN);
  for (const rel of assetPaths) {
    const data = buffers.get(rel);
    if (!data) throw new Error(`missing runtime leaf ${rel}`);
    hash.update(frameLeaf(rel, data));
  }
  return hash.digest('hex').slice(0, RUNTIME_DIGEST_HEX);
}

/** Whole-runtime digest over in-memory leaves in the canonical asset order. */
export function digestRuntimeLeaves(leaves, assetPaths = runtimeAssetPaths()) {
  const map = leaves instanceof Map ? leaves : new Map(Object.entries(leaves || {}));
  return digestForBuffers(map, assetPaths);
}

/** Single whole-runtime source digest plus per-leaf evidence. */
export function computeRuntimeDigest(sourceRoot) {
  const buffers = new Map();
  const leaves = [];
  for (const rel of runtimeAssetPaths()) {
    const data = fs.readFileSync(path.join(sourceRoot, rel));
    buffers.set(rel, data);
    leaves.push({ path: rel, bytes: data.length, sha256: sha256(data) });
  }
  return { digest: digestForBuffers(buffers), leaves };
}

/** Generate the active index with the versioned stylesheet, modules, and entry. */
export function renderIndex(sourceIndex, digest, modulePaths = runtimeModulePaths()) {
  if (!DIGEST_DIR_RE.test(String(digest))) throw new Error(`invalid runtime digest: ${digest}`);
  const text = Buffer.isBuffer(sourceIndex) ? sourceIndex.toString('utf8') : String(sourceIndex);
  const styleRef = 'href="./style.css"';
  const entryRef = 'src="./src/app.js"';
  for (const [needle, label] of [[styleRef, 'stylesheet'], [entryRef, 'ES entry']]) {
    const count = text.split(needle).length - 1;
    if (count !== 1) {
      throw new Error(`index.html must reference the ${label} exactly once via ${needle} (found ${count})`);
    }
  }
  const modulePreloads = modulePaths
    .map((rel) => {
      if (!isRuntimeModulePath(rel)) throw new Error(`unexpected runtime module path ${rel}`);
      return `  <link rel="modulepreload" href="${modulePreloadHref(digest, rel)}">`;
    })
    .join('\n');
  const versionedStyleRef = `href="./${RUNTIME_DIR}/${digest}/style.css"`;
  const versionedEntry = `src="./${RUNTIME_DIR}/${digest}/src/app.js"`;
  const styleTag = `<link rel="stylesheet" ${styleRef}>`;
  if (!text.includes(styleTag)) {
    throw new Error(`index.html must contain an exact stylesheet link tag (${styleTag})`);
  }
  return text
    .replace(styleTag, `<link rel="stylesheet" ${versionedStyleRef}>\n${modulePreloads}`)
    .replace(entryRef, versionedEntry);
}

/** Parse and validate versioned references in a built root index. */
export function readIndexReferences(indexText, modulePaths = runtimeModulePaths()) {
  const text = String(indexText);
  const style = [...text.matchAll(/href="(\.\/runtime\/([0-9a-f]{16,64})\/style\.css)"/g)];
  const entry = [...text.matchAll(/src="(\.\/runtime\/([0-9a-f]{16,64})\/src\/app\.js)"/g)];
  const preloads = [...text.matchAll(/<link\s+rel="modulepreload"\s+href="(\.\/runtime\/([0-9a-f]{16,64})\/(src\/[^"]+\.js))"\s*>/g)];
  const mentions = [...text.matchAll(/\.\/runtime\//g)];
  const declaredPreloads = [...text.matchAll(/<link\b[^>]*\brel\s*=\s*(?:"modulepreload"|'modulepreload'|modulepreload(?=[\s/>]))[^>]*>/gi)];
  if (declaredPreloads.length !== preloads.length) {
    throw new Error('root index links a modulepreload outside the active runtime format');
  }

  if (style.length !== 1) throw new Error(`root index must reference exactly one runtime stylesheet (found ${style.length})`);
  if (entry.length !== 1) throw new Error(`root index must reference exactly one runtime ES entry (found ${entry.length})`);
  if (style[0][2] !== entry[0][2]) {
    throw new Error(`root index mixes runtime versions: css=${style[0][2]} entry=${entry[0][2]}`);
  }

  const digest = style[0][2];
  const expectedHrefs = modulePaths.map((rel) => modulePreloadHref(digest, rel));
  const preloadHrefs = preloads.map((match) => match[1]);
  const modulePreloads = [];

  if (preloads.length > 0) {
    for (const match of preloads) {
      if (match[2] !== digest) {
        throw new Error(`root index mixes runtime versions: preload=${match[2]} active=${digest}`);
      }
    }
    if (new Set(preloadHrefs).size !== preloadHrefs.length) {
      throw new Error('root index must not repeat modulepreload hrefs');
    }
    if (preloadHrefs.length !== expectedHrefs.length) {
      throw new Error(`root index must modulepreload every JS module exactly once (found ${preloadHrefs.length}, expected ${expectedHrefs.length})`);
    }
    for (let i = 0; i < expectedHrefs.length; i++) {
      if (preloadHrefs[i] !== expectedHrefs[i]) {
        throw new Error(`root index modulepreload ${i} must be ${expectedHrefs[i]} (found ${preloadHrefs[i] || '(missing)'})`);
      }
      modulePreloads.push(preloadHrefs[i]);
    }
    if (preloads.some((match) => match.index > entry[0].index)) {
      throw new Error('root index must emit modulepreloads before the entry module script');
    }
  }

  const expectedMentions = 2 + modulePreloads.length;
  if (mentions.length !== expectedMentions) {
    throw new Error(`root index must mention ./runtime/ exactly ${expectedMentions} time(s) (found ${mentions.length})`);
  }

  return {
    digest,
    styleUrl: style[0][1],
    entryUrl: entry[0][1],
    modulePreloads,
  };
}

function asBuffer(value, label) {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  throw new Error(`${label} must be bytes`);
}

function normalizeRuntimeLeaves(leaves) {
  const source = leaves instanceof Map ? leaves : new Map(Object.entries(leaves || {}));
  const normalized = new Map();
  for (const [rel, data] of source) {
    if (rel === 'index.html') throw new Error('runtime leaves must not include index.html');
    if (rel !== 'style.css' && !isRuntimeModulePath(rel)) throw new Error(`unexpected runtime leaf ${rel}`);
    normalized.set(rel, asBuffer(data, rel));
  }
  if (!normalized.has('style.css')) throw new Error('runtime leaves must include style.css');
  if (!normalized.has('src/app.js')) throw new Error('runtime leaves must include src/app.js');
  return normalized;
}

/**
 * Verify one historical runtime reconstruction without executing old source.
 * A versioned graph must hash to its index directory over that revision's own
 * ordered runtime list; a legacy graph must be exactly what the old
 * unversioned index requests (style.css plus the ES modules).
 */
export function verifyRuntimeGraph({ revision = null, versioned, index, leaves, assetPaths = null }) {
  const where = revision ? ` at ${String(revision).slice(0, 12)}` : '';
  const indexBuffer = asBuffer(index, 'index');
  const indexText = indexBuffer.toString('utf8');
  const normalized = normalizeRuntimeLeaves(leaves);
  if (!versioned) {
    const styleCount = indexText.split('href="./style.css"').length - 1;
    const entryCount = indexText.split('src="./src/app.js"').length - 1;
    if (styleCount !== 1 || entryCount !== 1 || indexText.includes('./runtime/')) {
      throw new Error(`legacy index${where} must reference ./style.css and ./src/app.js exactly once`);
    }
    return { revision, kind: 'legacy', digest: null, index: indexBuffer, leaves: normalized, assetPaths: null };
  }
  const paths = assetPaths ? [...assetPaths] : runtimeAssetPaths();
  if (paths.includes('index.html')) throw new Error('runtime asset paths must not include index.html');
  if (new Set(paths).size !== paths.length) throw new Error('runtime asset paths must be unique');
  const expected = new Set(paths);
  for (const rel of normalized.keys()) if (!expected.has(rel)) throw new Error(`unexpected runtime leaf ${rel}${where}`);
  for (const rel of paths) if (!normalized.has(rel)) throw new Error(`missing runtime leaf ${rel}${where}`);
  const digest = digestForBuffers(normalized, paths);
  // The historical source index must be exactly what produces this graph.
  renderIndex(indexBuffer, digest, runtimeModulePaths(paths));
  return { revision, kind: 'versioned', digest, index: indexBuffer, leaves: normalized, assetPaths: paths };
}

function walkFiles(dir, base = dir) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walkFiles(full, base));
    else if (entry.isFile()) files.push(path.relative(base, full).split(path.sep).join('/'));
    else throw new Error(`unsupported release entry: ${path.relative(base, full)}`);
  }
  return files.sort();
}

/** Canonical runtime leaf order: the current runtime file order, unknown files last. */
function orderRuntimePaths(paths) {
  const order = new Map(runtimeAssetPaths().map((rel, index) => [rel, index]));
  return [...paths].sort((a, b) => {
    const rankA = order.has(a) ? order.get(a) : order.size;
    const rankB = order.has(b) ? order.get(b) : order.size;
    if (rankA !== rankB) return rankA - rankB;
    return a < b ? -1 : a > b ? 1 : 0;
  });
}

function dirBytes(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    total += entry.isDirectory() ? dirBytes(full) : fs.statSync(full).size;
  }
  return total;
}

/**
 * Write the release for sourceRoot into outRoot. Cleans outRoot first so the
 * emitted set is exact. Throws before writing when the size cap is exceeded.
 */
export function buildRelease({ sourceRoot, outRoot, maxBytes = MAX_RELEASE_BYTES }) {
  if (path.resolve(sourceRoot) === path.resolve(outRoot)) {
    throw new Error('source and output directories must differ');
  }
  const { digest, leaves } = computeRuntimeDigest(sourceRoot);
  const index = renderIndex(fs.readFileSync(path.join(sourceRoot, 'index.html')), digest);
  const indexBytes = Buffer.byteLength(index);
  const runtimeBytes = leaves.reduce((sum, leaf) => sum + leaf.bytes, 0);
  const totalBytes = indexBytes + runtimeBytes;
  if (totalBytes > maxBytes) {
    throw new Error(
      `runtime size ${totalBytes} byte(s) (${(totalBytes / maxBytes).toFixed(1)} MB) exceeds cap 1.0 MB (${maxBytes} bytes)`
    );
  }

  fs.rmSync(outRoot, { recursive: true, force: true });
  const runtimeRoot = path.join(outRoot, RUNTIME_DIR, digest);
  for (const leaf of leaves) {
    const target = path.join(runtimeRoot, leaf.path);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(sourceRoot, leaf.path), target);
  }
  fs.writeFileSync(path.join(outRoot, 'index.html'), index);

  const inspection = inspectRelease({ distRoot: outRoot, sourceRoot });
  if (!inspection.ok) {
    throw new Error(`built release failed inspection: ${inspection.errors.join('; ')}`);
  }
  return {
    digest,
    runtimeRoot,
    indexBytes,
    runtimeBytes,
    totalBytes,
    files: inspection.activeFiles,
  };
}

/**
 * The Pages artifact cap: the shared 1,000,000 decimal-byte runtime cap. A
 * CLI-provided limit may tighten that cap but cannot bypass it.
 */
function resolvePagesByteCap(maxBytes) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    throw new Error('Pages byte cap must be a nonnegative safe integer');
  }
  return Math.min(maxBytes, MAX_RELEASE_BYTES);
}

/**
 * Stage the Pages artifact: the exact active release plus already-verified
 * previous runtime graphs. Nothing is written until every graph, the size cap
 * and the retention bound have passed, so a failed package never leaves a
 * partial artifact behind.
 */
export function packPagesRelease({
  distRoot,
  outRoot,
  graphs = [],
  sourceRoot = null,
  maxBytes = MAX_PAGES_BYTES,
  maxRetained = MAX_RETAINED_RUNTIME_GRAPHS,
}) {
  const dist = path.resolve(distRoot);
  const out = path.resolve(outRoot);
  if (dist === out) throw new Error('dist and Pages output must differ');
  if (out.startsWith(dist + path.sep) || dist.startsWith(out + path.sep)) {
    throw new Error('dist and Pages output must not contain each other');
  }
  if (!Number.isInteger(maxRetained) || maxRetained < 0 || maxRetained > MAX_RETAINED_RUNTIME_GRAPHS) {
    throw new Error(`Pages retention bound must be between 0 and ${MAX_RETAINED_RUNTIME_GRAPHS}`);
  }
  if (graphs.length > maxRetained) {
    throw new Error(`${graphs.length} runtime graph(s) exceed the retention bound of ${maxRetained}`);
  }
  const cap = resolvePagesByteCap(maxBytes);
  const active = inspectRelease({ distRoot: dist });
  if (!active.ok) throw new Error(`active release is invalid: ${active.errors.join('; ')}`);
  if (active.retainedDigests.length > 0) throw new Error('input release must be active-only');

  const checked = graphs.map((graph) => {
    const verified = verifyRuntimeGraph({
      revision: graph.revision ?? null,
      versioned: graph.kind === 'versioned',
      index: graph.index,
      leaves: graph.leaves,
      assetPaths: graph.assetPaths ?? null,
    });
    if (verified.kind === 'versioned' && verified.digest !== graph.digest) {
      throw new Error(`runtime graph digest ${graph.digest} does not match its bytes (${verified.digest})`);
    }
    return verified;
  });
  const legacyGraphs = checked.filter((graph) => graph.kind === 'legacy');
  if (legacyGraphs.length > 1) throw new Error('at most one legacy unversioned set may be retained');
  const digests = checked.filter((graph) => graph.kind === 'versioned').map((graph) => graph.digest);
  if (new Set(digests).size !== digests.length) throw new Error('duplicate retained runtime graph');
  if (digests.includes(active.digest)) throw new Error('a retained graph duplicates the active runtime');

  const activeBytes = dirBytes(dist);
  const retainedBytes = checked.reduce(
    (sum, graph) => sum + [...graph.leaves.values()].reduce((n, data) => n + data.length, 0),
    0
  );
  const plannedBytes = activeBytes + retainedBytes;
  if (plannedBytes > cap) {
    throw new Error(
      `Pages artifact would be ${plannedBytes} byte(s) (${(plannedBytes / cap).toFixed(1)} MB) and exceeds the ${cap}-byte cap`
    );
  }

  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.cpSync(dist, out, { recursive: true });
  for (const graph of checked) {
    const base = graph.kind === 'versioned' ? path.join(out, RUNTIME_DIR, graph.digest) : out;
    for (const [rel, data] of graph.leaves) {
      const target = path.join(base, rel);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, data);
    }
  }

  const fail = (message) => {
    fs.rmSync(out, { recursive: true, force: true });
    throw new Error(message);
  };
  const versionAssetPaths = new Map();
  for (const graph of checked) {
    if (graph.kind === 'versioned') versionAssetPaths.set(graph.digest, graph.assetPaths);
  }
  const final = inspectRelease({ distRoot: out, sourceRoot, allowLegacy: legacyGraphs.length > 0, versionAssetPaths });
  if (!final.ok) return fail(`packaged Pages artifact failed inspection: ${final.errors.join('; ')}`);
  if (final.digest !== active.digest) return fail(`packaged active digest ${final.digest} does not match ${active.digest}`);
  const actualRetained = [...final.retainedDigests].sort();
  const expectedRetained = [...digests].sort();
  if (JSON.stringify(actualRetained) !== JSON.stringify(expectedRetained)) {
    return fail(`packaged retained graphs ${actualRetained.join(', ') || '(none)'} do not match ${expectedRetained.join(', ') || '(none)'}`);
  }
  if (legacyGraphs.length === 1) {
    const actual = new Map(final.legacyFiles.map((file) => [file.path, file.sha256]));
    for (const [rel, data] of legacyGraphs[0].leaves) {
      if (actual.get(rel) !== sha256(data)) return fail(`packaged legacy asset ${rel} is not byte-identical`);
    }
    if (actual.size !== legacyGraphs[0].leaves.size) return fail('packaged legacy set has unexpected files');
  }
  const totalBytes = dirBytes(out);
  if (totalBytes > cap) return fail(`packaged Pages artifact is ${totalBytes} byte(s), above the ${cap}-byte cap`);
  return {
    ok: true,
    digest: final.digest,
    indexSha256: final.indexSha256,
    activeBytes,
    retainedBytes,
    totalBytes,
    retainedDigests: actualRetained,
    legacyFiles: final.legacyFiles.map((file) => file.path),
  };
}

/**
 * Inspect a release directory. With sourceRoot it also proves the active
 * runtime and generated index exactly match the current source (tamper and
 * missing files fail). Retained old version directories are allowed when
 * allowRetained is true and are validated on their own, against their own
 * verified path order (versionAssetPaths) or, without it, against the files
 * they actually contain. allowLegacy accepts the one bounded unversioned set
 * an old cached index may still request.
 */
export function inspectRelease({ distRoot, sourceRoot = null, allowRetained = true, allowLegacy = false, versionAssetPaths = null }) {
  const errors = [];
  const result = {
    ok: false,
    distRoot,
    digest: null,
    indexPath: 'index.html',
    indexSha256: null,
    activeFiles: [],
    retainedDigests: [],
    legacyFiles: [],
    activeBytes: 0,
    totalBytes: 0,
    errors,
  };
  if (!fs.lstatSync(distRoot, { throwIfNoEntry: false })?.isDirectory()) {
    errors.push(`release root is not a directory: ${distRoot}`);
    return result;
  }

  let releaseFiles;
  try {
    releaseFiles = walkFiles(distRoot);
  } catch (error) {
    errors.push(error.message);
    return result;
  }

  let indexText;
  try {
    indexText = fs.readFileSync(path.join(distRoot, 'index.html'), 'utf8');
  } catch {
    errors.push('release root is missing index.html');
    return result;
  }
  result.indexSha256 = sha256(Buffer.from(indexText));

  let refs;
  try {
    refs = readIndexReferences(indexText);
  } catch (error) {
    errors.push(error.message);
    return result;
  }
  result.digest = refs.digest;

  const runtimeRoot = path.join(distRoot, RUNTIME_DIR);
  const activeDir = path.join(runtimeRoot, refs.digest);
  const expectedAssets = runtimeAssetPaths();
  const expectedSet = new Set(expectedAssets);

  if (!fs.existsSync(activeDir) || !fs.statSync(activeDir).isDirectory()) {
    errors.push(`active runtime directory is missing: ${RUNTIME_DIR}/${refs.digest}`);
  } else {
    const present = walkFiles(activeDir);
    const presentSet = new Set(present);
    for (const rel of expectedAssets) {
      if (!presentSet.has(rel)) errors.push(`missing runtime asset ${RUNTIME_DIR}/${refs.digest}/${rel}`);
    }
    for (const rel of present) {
      if (!expectedSet.has(rel)) errors.push(`unexpected runtime asset ${RUNTIME_DIR}/${refs.digest}/${rel}`);
    }
    const buffers = new Map();
    for (const rel of expectedAssets) {
      if (!presentSet.has(rel)) continue;
      const data = fs.readFileSync(path.join(activeDir, rel));
      buffers.set(rel, data);
      result.activeFiles.push({
        path: `${RUNTIME_DIR}/${refs.digest}/${rel}`,
        rel,
        bytes: data.length,
        sha256: sha256(data),
      });
    }
    if (buffers.size === expectedAssets.length) {
      const computed = digestForBuffers(buffers);
      if (computed !== refs.digest) {
        errors.push(`active runtime ${RUNTIME_DIR}/${refs.digest} content digest is ${computed}`);
      }
    }
  }

  if (sourceRoot) {
    let sourceDigest = null;
    try {
      sourceDigest = computeRuntimeDigest(sourceRoot).digest;
    } catch (error) {
      errors.push(`cannot read source runtime: ${error.message}`);
    }
    if (sourceDigest && sourceDigest !== refs.digest) {
      errors.push(`active runtime digest ${refs.digest} does not match source digest ${sourceDigest}`);
    }
    for (const rel of expectedAssets) {
      const built = path.join(activeDir, rel);
      const source = path.join(sourceRoot, rel);
      if (!fs.existsSync(built)) continue;
      if (!fs.readFileSync(built).equals(fs.readFileSync(source))) {
        errors.push(`runtime asset differs from source: ${RUNTIME_DIR}/${refs.digest}/${rel}`);
      }
    }
    try {
      const expectedIndex = renderIndex(fs.readFileSync(path.join(sourceRoot, 'index.html')), refs.digest);
      if (expectedIndex !== indexText) errors.push('root index.html is not the expected generated index');
    } catch (error) {
      errors.push(error.message);
    }
  }

  let versionDirs = [];
  try {
    versionDirs = fs.readdirSync(runtimeRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch {}
  for (const name of versionDirs) {
    if (!isRuntimeVersionName(name)) {
      errors.push(`invalid runtime version directory: ${RUNTIME_DIR}/${name}`);
      continue;
    }
    if (name === refs.digest) continue;
    if (!allowRetained) {
      errors.push(`retained runtime version is not allowed: ${RUNTIME_DIR}/${name}`);
      continue;
    }
    const dir = path.join(runtimeRoot, name);
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
      errors.push(`retained runtime ${RUNTIME_DIR}/${name} directory is missing`);
      continue;
    }
    const present = walkFiles(dir);
    const presentSet = new Set(present);
    // A retained graph is checked against its own verified path order; when
    // that metadata is not supplied, the directory's own files define it.
    const expectedPaths = versionAssetPaths && versionAssetPaths.has(name)
      ? versionAssetPaths.get(name)
      : orderRuntimePaths(present);
    const expectedSet = new Set(expectedPaths);
    const missing = expectedPaths.filter((rel) => !presentSet.has(rel));
    const extra = present.filter((rel) => !expectedSet.has(rel));
    for (const rel of missing) errors.push(`retained runtime ${RUNTIME_DIR}/${name} is missing ${rel}`);
    for (const rel of extra) errors.push(`retained runtime ${RUNTIME_DIR}/${name} has unexpected ${rel}`);
    if (missing.length === 0 && extra.length === 0) {
      const buffers = new Map(expectedPaths.map((rel) => [rel, fs.readFileSync(path.join(dir, rel))]));
      const computed = digestForBuffers(buffers, expectedPaths);
      if (computed !== name) {
        errors.push(`retained runtime ${RUNTIME_DIR}/${name} content digest is ${computed}`);
      } else {
        result.retainedDigests.push(name);
      }
    }
  }

  const legacyAllowed = new Set();
  if (allowLegacy) {
    const legacyPaths = [];
    const stylePath = path.join(distRoot, 'style.css');
    if (fs.existsSync(stylePath)) {
      if (fs.statSync(stylePath).isFile()) legacyPaths.push('style.css');
      else errors.push('legacy style.css is not a file');
    }
    const legacySrc = path.join(distRoot, 'src');
    if (fs.existsSync(legacySrc)) {
      if (!fs.statSync(legacySrc).isDirectory()) {
        errors.push('legacy src is not a directory');
      } else {
        for (const rel of walkFiles(legacySrc)) {
          if (rel.endsWith('.js')) legacyPaths.push(`src/${rel}`);
          else errors.push(`unexpected legacy asset src/${rel}`);
        }
      }
    }
    if (legacyPaths.length > 0 && (!legacyPaths.includes('style.css') || !legacyPaths.includes('src/app.js'))) {
      errors.push('legacy unversioned set must contain style.css and src/app.js together');
    }
    for (const rel of legacyPaths) {
      legacyAllowed.add(rel);
      const data = fs.readFileSync(path.join(distRoot, rel));
      result.legacyFiles.push({ path: rel, bytes: data.length, sha256: sha256(data) });
    }
  }

  for (const rel of releaseFiles) {
    if (rel === 'index.html') continue;
    const parts = rel.split('/');
    if (parts[0] === RUNTIME_DIR && parts.length >= 3 && isRuntimeVersionName(parts[1])) continue;
    if (legacyAllowed.has(rel)) continue;
    errors.push(`unexpected file in release root: ${rel}`);
  }

  result.totalBytes = dirBytes(distRoot);
  result.activeBytes = Buffer.byteLength(indexText) + result.activeFiles.reduce((sum, file) => sum + file.bytes, 0);
  result.ok = errors.length === 0;
  return result;
}

export function assertRelease(options) {
  const result = inspectRelease(options);
  if (!result.ok) throw new Error(`release inspection failed: ${result.errors.join('; ')}`);
  return result;
}

/** Remove version directories other than keepDigests. Refuses to remove the active one. */
export function pruneRuntimeVersions(distRoot, keepDigests = []) {
  const runtimeRoot = path.join(distRoot, RUNTIME_DIR);
  if (!fs.existsSync(runtimeRoot)) return [];
  const refs = readIndexReferences(fs.readFileSync(path.join(distRoot, 'index.html'), 'utf8'));
  const keep = new Set(keepDigests);
  if (!keep.has(refs.digest)) {
    throw new Error(`cannot prune the active runtime version ${refs.digest}; include it in keepDigests`);
  }
  const removed = [];
  for (const entry of fs.readdirSync(runtimeRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || keep.has(entry.name)) continue;
    fs.rmSync(path.join(runtimeRoot, entry.name), { recursive: true, force: true });
    removed.push(entry.name);
  }
  return removed.sort();
}

/**
 * Actual served-file provenance for a root: a release root is read through
 * its versioned index; a plain source root keeps the documented source layout.
 */
export function describeServedRoot(root) {
  const runtimeRoot = path.join(root, RUNTIME_DIR);
  if (fs.existsSync(runtimeRoot) && fs.statSync(runtimeRoot).isDirectory()) {
    const inspection = inspectRelease({ distRoot: root });
    if (!inspection.ok) throw new Error(`release root is invalid: ${inspection.errors.join('; ')}`);
    const index = fs.readFileSync(path.join(root, 'index.html'));
    return {
      kind: 'release',
      digest: inspection.digest,
      files: [
        { file: 'index.html', bytes: index.length, sha256: sha256(index) },
        ...inspection.activeFiles.map((file) => ({ file: file.path, bytes: file.bytes, sha256: file.sha256 })),
      ],
    };
  }
  const files = ['index.html', 'style.css'];
  const srcDir = path.join(root, 'src');
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.isFile() && entry.name.endsWith('.js')) files.push(`src/${entry.name}`);
  }
  return {
    kind: 'source',
    digest: null,
    files: files.map((file) => {
      const data = fs.readFileSync(path.join(root, file));
      return { file, bytes: data.length, sha256: sha256(data) };
    }),
  };
}
