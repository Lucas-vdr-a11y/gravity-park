import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { measureDiskBytes } from '../scripts/night-loop.mjs';

const execFileAsync = promisify(execFile);

const PROJECT_ROOT = path.resolve(import.meta.dirname, '..');
const NIGHT_DIR = path.join(PROJECT_ROOT, '.night');
const CLI = path.join(PROJECT_ROOT, 'scripts', 'night-loop.mjs');

async function git(cwd, args) {
  const { stdout } = await execFileAsync('git', args, { cwd, encoding: 'utf8' });
  return stdout;
}

async function dirBytes(root) {
  let total = 0;
  const seen = new Set();
  async function walk(dir) {
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      let st;
      try { st = await fs.lstat(full); } catch { continue; }
      if (st.isSymbolicLink()) {
        total += typeof st.size === 'number' ? st.size : 0;
      } else if (st.isDirectory()) {
        const key = st.dev + ':' + st.ino;
        if (seen.has(key)) continue;
        seen.add(key);
        await walk(full);
      } else if (st.isFile()) {
        total += st.size;
      } else if (typeof st.size === 'number' && st.size > 0) {
        total += st.size;
      }
    }
  }
  const st = await fs.lstat(root);
  if (st.isSymbolicLink()) return typeof st.size === 'number' ? st.size : 0;
  if (st.isFile()) return st.size;
  if (st.isDirectory()) {
    seen.add(st.dev + ':' + st.ino);
    await walk(root);
  }
  return total;
}


test('night-loop --once keeps the first worktree-modified path intact', async (t) => {
  // Project-local scratch fixture; never touches the checkout outside it.
  await fs.mkdir(NIGHT_DIR, { recursive: true });
  const fixture = await fs.mkdtemp(path.join(NIGHT_DIR, 'night-loop-regression-'));
  t.after(() => fs.rm(fixture, { recursive: true, force: true }));

  await git(fixture, ['init', '-q']);
  await git(fixture, ['config', 'user.name', 'Night Loop Regression']);
  await git(fixture, ['config', 'user.email', 'night-loop@example.invalid']);
  await git(fixture, ['config', 'commit.gpgsign', 'false']);
  await fs.writeFile(path.join(fixture, '.gitignore'), '.night/\n');
  await fs.writeFile(path.join(fixture, 'alpha.txt'), 'committed\n');
  await git(fixture, ['add', '.gitignore', 'alpha.txt']);
  await git(fixture, ['commit', '-q', '-m', 'fixture']);

  // Unstaged edit: the first porcelain entry is ' M alpha.txt'.
  await fs.writeFile(path.join(fixture, 'alpha.txt'), 'modified\n');
  const porcelain = await git(fixture, ['status', '--porcelain=v1']);
  const firstEntry = porcelain.split('\n')[0];
  assert.ok(firstEntry.startsWith(' M '), `fixture must start with a worktree-modified entry, got ${JSON.stringify(firstEntry)}`);

  // In this fixture the run reports baseline-incomplete (exit 1); the JSONL record is the contract.
  try {
    await execFileAsync(process.execPath, [CLI, '--once', '--root', fixture], {
      cwd: PROJECT_ROOT,
      encoding: 'utf8',
      timeout: 60_000,
    });
  } catch (err) {
    assert.equal(err.code, 1, `night-loop CLI failed unexpectedly: ${err.stderr || err.message}`);
  }

  const jsonl = await fs.readFile(path.join(fixture, '.night', 'cycles.jsonl'), 'utf8');
  const records = jsonl.trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(records.length, 1, 'one --once cycle should append one record');
  assert.deepEqual(records[0].git.changed, ['alpha.txt'], 'reported path must match the modified file exactly');
  assert.equal(records[0].git.changedCount, 1);
});

test('night-loop disk measurement counts registered external worktrees but not nested or unrelated paths', async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'night-loop-wt-'));
  let root;
  t.after(async () => {
    if (root) {
      try { await git(root, ['worktree', 'prune']); } catch {}
    }
    await fs.rm(tmp, { recursive: true, force: true });
  });

  root = path.join(tmp, 'main');
  await fs.mkdir(root);
  await git(root, ['init', '-q']);
  await git(root, ['config', 'user.name', 'Night Loop Regression']);
  await git(root, ['config', 'user.email', 'night-loop@example.invalid']);
  await git(root, ['config', 'commit.gpgsign', 'false']);
  await fs.writeFile(path.join(root, 'tracked.txt'), 'R'.repeat(128));
  await git(root, ['add', 'tracked.txt']);
  await git(root, ['commit', '-q', '-m', 'fixture']);

  // External registered worktree outside root: must be counted in the budget total.
  // Path includes a space to prove porcelain -z parsing is space-safe.
  const external = path.join(tmp, 'external wt');
  await git(root, ['worktree', 'add', '-q', '-b', 'external', external, 'HEAD']);
  await fs.writeFile(path.join(external, 'extra.txt'), 'E'.repeat(4096));

  // Nested registered worktree inside root: root scan already covers it, so do not double-count.
  const nested = path.join(root, 'nested-wt');
  await git(root, ['worktree', 'add', '-q', '-b', 'nested', nested, 'HEAD']);
  await fs.writeFile(path.join(nested, 'nested.txt'), 'N'.repeat(2048));

  // Symlink inside root pointing outside: count the symlink entry, never follow target bytes.
  const outsideTarget = path.join(tmp, 'outside-target');
  await fs.mkdir(outsideTarget);
  await fs.writeFile(path.join(outsideTarget, 'big.bin'), 'X'.repeat(8192));
  await fs.symlink(outsideTarget, path.join(root, 'linked-outside'));

  // Unrelated out-of-project dir (not a registered worktree): must not be counted.
  const unrelated = path.join(tmp, 'unrelated');
  await fs.mkdir(unrelated);
  await fs.writeFile(path.join(unrelated, 'big.bin'), 'U'.repeat(8192));

  // Registered worktree path replaced by a symlink to outside target: must not be followed.
  const symlinkWt = path.join(tmp, 'symlink-wt');
  await git(root, ['worktree', 'add', '-q', '-b', 'symlink-wt', symlinkWt, 'HEAD']);
  await fs.rm(symlinkWt, { recursive: true, force: true });
  await fs.symlink(outsideTarget, symlinkWt);

  const rootBytes = await dirBytes(root);
  const externalBytes = await dirBytes(external);
  const symlinkWtBytes = await dirBytes(symlinkWt);
  const outsideBytes = await dirBytes(outsideTarget);
  const unrelatedBytes = await dirBytes(unrelated);
  const total = await measureDiskBytes(root);

  // Expected = root (includes nested worktree files + root symlink entry) + external worktree.
  // The nested worktree lives inside root so its bytes are already in rootBytes.
  // The replaced-worktree symlink is outside root and registered; count the symlink entry only.
  // Unrelated dir is not registered and not under root: excluded.
  const expected = rootBytes + externalBytes + symlinkWtBytes;

  assert.ok(externalBytes >= 4096, 'external worktree fixture must contribute known bytes');
  assert.ok(outsideBytes >= 8192, 'outside target must be large enough to detect accidental follow');
  assert.ok(unrelatedBytes >= 8192, 'unrelated dir must be large enough to detect accidental scan');
  assert.equal(total, expected);
  assert.equal(total - rootBytes - symlinkWtBytes, externalBytes, 'only the external worktree adds bytes beyond root');
  assert.ok(total <= expected, 'must not double-count nested worktree or follow/count unrelated paths');
});

test('night-loop --once fails its disk check when a repository worktree listing fails', async (t) => {
  const fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'night-loop-disk-unverified-'));
  t.after(() => fs.rm(fixture, { recursive: true, force: true }));
  const root = path.join(fixture, 'repo');
  const bin = path.join(fixture, 'bin');
  await fs.mkdir(root);
  await fs.mkdir(bin);
  await git(root, ['init', '-q']);
  await fs.writeFile(path.join(bin, 'git'), '#!/bin/sh\nexit 1\n', { mode: 0o700 });

  await assert.rejects(execFileAsync(process.execPath, [CLI, '--once', '--root', root], {
    env: { ...process.env, PATH: bin + path.delimiter + process.env.PATH },
    timeout: 10_000,
  }), { code: 1 });
  const record = JSON.parse((await fs.readFile(path.join(root, '.night', 'cycles.jsonl'), 'utf8')).trim());
  assert.equal(record.status, 'disk-unverified');
  assert.equal(record.diskOk, false);
  assert.equal(record.diskBytes, null);
  assert.match(record.diskError, /worktree/i);
  assert.equal(record.build.ran, false);
});
