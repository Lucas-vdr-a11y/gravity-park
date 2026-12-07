#!/usr/bin/env node
/**
 * Package the GitHub Pages artifact with bounded runtime retention.
 *
 * Pages serves the index with max-age=600, so a client can keep using the
 * previous index for up to 10 minutes after a deployment. This step keeps the
 * active graph plus at most MAX_RETAINED_RUNTIME_GRAPHS previous distinct
 * runtime graphs; the whole artifact must obey the same 1,000,000 decimal-byte
 * cap as the active runtime. During the first versioned deployment exactly
 * one legacy unversioned set is retained instead, and it counts against the
 * same bound. Old index.html files are never deployed: only runtime leaves
 * and the one active index.
 *
 * History starts at the previous main tip supplied by Pages CI. Subsequent
 * candidates follow its first parents. Git reads repository blobs with
 * `git show`/`git ls-tree`
 * only: no checkout, no worktree and no old source is executed. A revision is
 * treated as versioned when its tree contains scripts/release-runtime.mjs;
 * otherwise it is the legacy unversioned layout. The walk is bounded by
 * MAX_FIRST_PARENTS (matching the workflow checkout depth) and fails closed
 * when a shallow checkout cannot reach the required previous graph: the
 * retention needs the second prior runtime graph or a real legacy terminus
 * before it may package.
 *
 * Node 22, no dependencies.
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';

import {
  MAX_PAGES_BYTES,
  MAX_RETAINED_RUNTIME_GRAPHS,
  inspectRelease,
  packPagesRelease,
  verifyRuntimeGraph,
} from './release-runtime.mjs';

// Keep in sync with the Pages workflow checkout fetch-depth.
const MAX_FIRST_PARENTS = 32;

function usage() {
  return 'usage: node scripts/retain-page-runtime.mjs [--repo DIR] [--dist DIR] [--out DIR] [--previous-head SHA] [--max-bytes N] [--max-retained N] [--max-first-parents N]';
}

function parseCount(name, value) {
  if (!/^\d+$/.test(String(value))) throw new Error(`${name} expects a whole number`);
  return Number(value);
}

function parseArgs(argv) {
  const options = {
    repo: process.cwd(),
    dist: null,
    out: null,
    previousHead: null,
    maxBytes: MAX_PAGES_BYTES,
    maxRetained: MAX_RETAINED_RUNTIME_GRAPHS,
    maxFirstParents: MAX_FIRST_PARENTS,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const take = () => {
      const value = argv[++i];
      if (value === undefined || value.startsWith('--')) throw new Error(`${arg} expects a value`);
      return value;
    };
    if (arg === '--repo') options.repo = take();
    else if (arg === '--dist') options.dist = take();
    else if (arg === '--out') options.out = take();
    else if (arg === '--previous-head') options.previousHead = take();
    else if (arg === '--max-bytes') options.maxBytes = parseCount(arg, take());
    else if (arg === '--max-retained') options.maxRetained = parseCount(arg, take());
    else if (arg === '--max-first-parents') options.maxFirstParents = parseCount(arg, take());
    else if (arg === '--help' || arg === '-h') { console.log(usage()); process.exit(0); }
    else throw new Error(`unknown argument ${arg}`);
  }
  if (options.previousHead !== null && !/^[0-9a-f]{40}$/.test(options.previousHead)) {
    throw new Error('--previous-head expects a full Git commit SHA');
  }
  if (options.maxFirstParents < 1) throw new Error('--max-first-parents must be at least 1');
  if (options.maxRetained < 1) throw new Error('--max-retained must be at least 1');
  if (options.maxRetained > MAX_RETAINED_RUNTIME_GRAPHS) {
    throw new Error(`--max-retained must be at most ${MAX_RETAINED_RUNTIME_GRAPHS}`);
  }
  return options;
}

function git(repo, args) {
  const result = spawnSync('git', args, { cwd: repo, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 });
  if (result.error) throw new Error(`git ${args.join(' ')} failed: ${result.error.message}`);
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${(result.stderr || '').toString().trim()}`);
  }
  return result.stdout;
}

function gitText(repo, args) {
  return git(repo, args).toString('utf8').trim();
}

function gitShow(repo, revision, rel) {
  return git(repo, ['show', `${revision}:${rel}`]);
}

function gitHas(repo, revision, rel) {
  return spawnSync('git', ['cat-file', '-e', `${revision}:${rel}`], { cwd: repo }).status === 0;
}

function gitTree(repo, revision, dir) {
  const text = gitText(repo, ['ls-tree', '-r', '--name-only', revision, '--', dir]);
  return text ? text.split('\n').filter(Boolean) : [];
}

/** Read a historical runtime-files list without executing the old module. */
function parseRuntimeFiles(source) {
  const array = /REQUIRED_RUNTIME_FILES\s*=\s*Object\.freeze\(\s*\[([\s\S]*?)\]\s*\)/.exec(String(source));
  if (!array) throw new Error('cannot read REQUIRED_RUNTIME_FILES from a historical scripts/runtime-files.mjs');
  const body = array[1];
  const files = [...body.matchAll(/'([^']+)'/g)].map((match) => match[1]);
  const leftovers = body.replace(/'[^']+'/g, '').replace(/[\s,]/g, '');
  if (!files.length || leftovers) throw new Error('historical REQUIRED_RUNTIME_FILES is not a simple string list');
  return files;
}

/** Rebuild one revision's runtime from Git blobs and verify it. */
function readGraph(repo, revision) {
  const index = gitShow(repo, revision, 'index.html');
  const versioned = gitHas(repo, revision, 'scripts/release-runtime.mjs');
  const assetPaths = versioned || gitHas(repo, revision, 'scripts/runtime-files.mjs')
    ? parseRuntimeFiles(gitShow(repo, revision, 'scripts/runtime-files.mjs')).filter((rel) => rel !== 'index.html')
    : null;
  const paths = assetPaths ?? ['style.css', ...gitTree(repo, revision, 'src').filter((rel) => rel.endsWith('.js'))];
  const leaves = new Map();
  for (const rel of paths) {
    if (!gitHas(repo, revision, rel)) {
      throw new Error(`missing runtime leaf ${rel} at ${revision.slice(0, 12)}`);
    }
    leaves.set(rel, gitShow(repo, revision, rel));
  }
  return verifyRuntimeGraph({ revision, versioned, index, leaves, assetPaths });
}

function previousRevisions(repo, head, options) {
  const { previousHead, maxFirstParents } = options;
  if (previousHead === '0'.repeat(40)) return [];
  if (previousHead !== null) {
    if (previousHead === head) throw new Error('previous main head must differ from the current head');
    git(repo, ['merge-base', '--is-ancestor', previousHead, head]);
  }
  const limit = maxFirstParents + (previousHead === null ? 1 : 0);
  const revisions = gitText(repo, ['rev-list', '--first-parent', `--max-count=${limit}`, previousHead ?? head])
    .split('\n')
    .filter(Boolean);
  return previousHead === null ? revisions.slice(1) : revisions;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const repo = path.resolve(options.repo);
  const dist = path.resolve(options.dist || path.join(repo, 'dist'));
  const out = path.resolve(options.out || path.join(repo, '.night', 'pages-artifact'));

  const active = inspectRelease({ distRoot: dist, sourceRoot: repo });
  if (!active.ok) {
    throw new Error(`active dist is not the exact current release: ${active.errors.join('; ')}`);
  }

  const head = gitText(repo, ['rev-parse', 'HEAD']);
  const shallow = gitText(repo, ['rev-parse', '--is-shallow-repository']) === 'true';
  const parents = previousRevisions(repo, head, options);
  const firstPush = options.previousHead === '0'.repeat(40);

  const graphs = [];
  let terminus = false;
  for (const revision of parents) {
    const graph = readGraph(repo, revision);
    if (graph.kind === 'legacy') {
      // Only the newest legacy set can still be cached; nothing older can be versioned.
      if (!graphs.some((item) => item.kind === 'legacy')) graphs.push(graph);
      terminus = true;
      break;
    }
    if (graph.digest === active.digest) continue;
    if (graphs.some((item) => item.kind === 'versioned' && item.digest === graph.digest)) continue;
    graphs.push(graph);
    if (graphs.length >= options.maxRetained) {
      terminus = true;
      break;
    }
  }

  if (parents.length === 0 && shallow && !firstPush) {
    throw new Error('shallow checkout has no first parent; set the Pages checkout fetch-depth to at least 2');
  }
  if (shallow && !terminus && !firstPush) {
    throw new Error(
      `shallow checkout can only reach ${parents.length} first parent(s); ` +
      `it cannot establish the second prior runtime graph or a real legacy terminus; increase fetch-depth`
    );
  }

  const summary = packPagesRelease({
    distRoot: dist,
    outRoot: out,
    graphs,
    sourceRoot: repo,
    maxBytes: options.maxBytes,
    maxRetained: options.maxRetained,
  });

  console.log(`pages: active runtime/${summary.digest}`);
  if (graphs.length === 0) console.log(`pages: no distinct previous runtime graph within ${parents.length} first parent(s)`);
  for (const graph of graphs) {
    const label = graph.kind === 'legacy' ? 'legacy unversioned set' : `runtime/${graph.digest}`;
    console.log(`pages: retained ${label} from ${graph.revision.slice(0, 12)}`);
  }
  console.log(`pages: ${summary.totalBytes} byte(s) total of ${options.maxBytes} cap; artifact in ${out}`);
}

try {
  main();
} catch (error) {
  console.error(`error: ${error && error.message ? error.message : error}`);
  process.exit(1);
}
