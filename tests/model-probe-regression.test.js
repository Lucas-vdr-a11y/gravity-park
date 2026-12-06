import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

test('OpenCode probe reports an unavailable CLI as a failed discovery', async (t) => {
  const scratch = path.resolve(import.meta.dirname, '../.night');
  const script = path.resolve(import.meta.dirname, '../scripts/probe-opencode.mjs');
  await mkdir(scratch, { recursive: true });
  const cwd = await mkdtemp(path.join(scratch, 'probe-no-cli-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));

  const offlineCatalog = 'globalThis.fetch = async () => Response.json({ data: [] });';
  const mockImport = `data:text/javascript,${encodeURIComponent(offlineCatalog)}`;
  for (const args of [['--list'], ['--out', '-']]) {
    const result = spawnSync(process.execPath, ['--import', mockImport, script, ...args], {
      cwd,
      env: { ...process.env, PATH: cwd },
      encoding: 'utf8',
      timeout: 10_000,
    });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 2, `${args.join(' ')} must fail when opencode models is unavailable`);
    assert.match(result.stderr, /opencode models.*failed/i);
  }
});
