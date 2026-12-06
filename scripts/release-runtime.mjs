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
const FRAME_DOMAIN = 'gravity-park-runtime-v1\n';
const DIGEST_DIR_RE = /^[0-9a-f]{16,64}$/;

export function runtimeAssetPaths() {
  return REQUIRED_RUNTIME_FILES.filter((rel) => rel !== 'index.html');
}

export function isRuntimeVersionName(name) {
  return DIGEST_DIR_RE.test(name);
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

function digestForBuffers(buffers) {
  const hash = createHash('sha256');
  hash.update(FRAME_DOMAIN);
  for (const rel of runtimeAssetPaths()) {
    const data = buffers.get(rel);
    if (!data) throw new Error(`missing runtime leaf ${rel}`);
    hash.update(frameLeaf(rel, data));
  }
  return hash.digest('hex').slice(0, RUNTIME_DIGEST_HEX);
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

/** Rewrite exactly the stylesheet and ES entry references in the root index. */
export function renderIndex(sourceIndex, digest) {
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
  return text
    .replace(styleRef, `href="./${RUNTIME_DIR}/${digest}/style.css"`)
    .replace(entryRef, `src="./${RUNTIME_DIR}/${digest}/src/app.js"`);
}

/** Parse and validate the two versioned references in a built root index. */
export function readIndexReferences(indexText) {
  const text = String(indexText);
  const style = [...text.matchAll(/href="(\.\/runtime\/([0-9a-f]{16,64})\/style\.css)"/g)];
  const entry = [...text.matchAll(/src="(\.\/runtime\/([0-9a-f]{16,64})\/src\/app\.js)"/g)];
  const mentions = [...text.matchAll(/\.\/runtime\//g)];
  if (style.length !== 1) throw new Error(`root index must reference exactly one runtime stylesheet (found ${style.length})`);
  if (entry.length !== 1) throw new Error(`root index must reference exactly one runtime ES entry (found ${entry.length})`);
  if (mentions.length !== 2) throw new Error(`root index must mention ./runtime/ exactly twice (found ${mentions.length})`);
  if (style[0][2] !== entry[0][2]) {
    throw new Error(`root index mixes runtime versions: css=${style[0][2]} entry=${entry[0][2]}`);
  }
  return {
    digest: style[0][2],
    styleUrl: style[0][1],
    entryUrl: entry[0][1],
  };
}

function walkFiles(dir, base = dir) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walkFiles(full, base));
    else if (entry.isFile()) files.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return files.sort();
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
 * Inspect a release directory. With sourceRoot it also proves the active
 * runtime and generated index exactly match the current source (tamper and
 * missing files fail). Retained old version directories are allowed when
 * allowRetained is true and are validated on their own.
 */
export function inspectRelease({ distRoot, sourceRoot = null, allowRetained = true }) {
  const errors = [];
  const result = {
    ok: false,
    distRoot,
    digest: null,
    indexPath: 'index.html',
    indexSha256: null,
    activeFiles: [],
    retainedDigests: [],
    activeBytes: 0,
    totalBytes: 0,
    errors,
  };
  if (!fs.existsSync(distRoot) || !fs.statSync(distRoot).isDirectory()) {
    errors.push(`release root is not a directory: ${distRoot}`);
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
    const present = walkFiles(dir);
    const presentSet = new Set(present);
    const missing = expectedAssets.filter((rel) => !presentSet.has(rel));
    const extra = present.filter((rel) => !expectedSet.has(rel));
    for (const rel of missing) errors.push(`retained runtime ${RUNTIME_DIR}/${name} is missing ${rel}`);
    for (const rel of extra) errors.push(`retained runtime ${RUNTIME_DIR}/${name} has unexpected ${rel}`);
    if (missing.length === 0 && extra.length === 0) {
      const buffers = new Map(expectedAssets.map((rel) => [rel, fs.readFileSync(path.join(dir, rel))]));
      const computed = digestForBuffers(buffers);
      if (computed !== name) {
        errors.push(`retained runtime ${RUNTIME_DIR}/${name} content digest is ${computed}`);
      } else {
        result.retainedDigests.push(name);
      }
    }
  }

  for (const rel of walkFiles(distRoot)) {
    if (rel === 'index.html') continue;
    const parts = rel.split('/');
    if (parts[0] === RUNTIME_DIR && parts.length >= 3 && isRuntimeVersionName(parts[1])) continue;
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
