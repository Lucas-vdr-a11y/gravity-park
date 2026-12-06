import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const PROJECT_ROOT = path.resolve(import.meta.dirname, '..');
const NIGHT_DIR = path.join(PROJECT_ROOT, '.night');
const CLI = path.join(PROJECT_ROOT, 'scripts', 'night-loop.mjs');

async function git(cwd, args) {
  const { stdout } = await execFileAsync('git', args, { cwd, encoding: 'utf8' });
  return stdout;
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
