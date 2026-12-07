import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const root = path.resolve(import.meta.dirname, '..');

const failedDebugger = `
import childProcess from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const originalExists = fs.existsSync;
fs.existsSync = (file) => String(file).endsWith('/Google Chrome') || originalExists(file);
const originalSpawn = childProcess.spawn;
childProcess.spawn = (command, args, options) => {
  const port = args.find((arg) => arg.startsWith('--remote-debugging-port='))?.split('=')[1];
  if (!port) return originalSpawn(command, args, options);
  const script = \"const http = require('node:http'); const fs = require('node:fs'); \" +
    \"const server = http.createServer((req, res) => res.end(JSON.stringify({ webSocketDebuggerUrl: 'ws://127.0.0.1:' + process.argv[1] }))); \" +
    \"server.listen(Number(process.argv[1]), '127.0.0.1'); \" +
    \"process.on('SIGTERM', () => { fs.writeFileSync('browser-stopped', 'SIGTERM'); server.close(() => process.exit(0)); });\";
  const browser = originalSpawn(process.execPath, ['-e', script, port], options);
  fs.writeFileSync('browser-pid', String(browser.pid));
  return browser;
};
syncBuiltinESMExports();
globalThis.WebSocket = class {
  constructor() { queueMicrotask(() => this.onerror(new Error('fixture debugger handshake failed'))); }
  close() {}
};
`;

test('the browser suite stops its owned browser when the debugger handshake fails', (t) => {
  const scratchRoot = path.join(root, '.night');
  fs.mkdirSync(scratchRoot, { recursive: true });
  const fixture = fs.mkdtempSync(path.join(scratchRoot, 'browser-handshake-'));
  const pidFile = path.join(fixture, 'browser-pid');
  const stoppedFile = path.join(fixture, 'browser-stopped');
  t.after(() => {
    if (fs.existsSync(pidFile) && !fs.existsSync(stoppedFile)) {
      try { process.kill(Number(fs.readFileSync(pidFile, 'utf8')), 'SIGKILL'); } catch (error) {
        if (error.code !== 'ESRCH') throw error;
      }
    }
    fs.rmSync(fixture, { recursive: true, force: true });
  });
  fs.cpSync(path.join(root, 'src'), path.join(fixture, 'src'), { recursive: true });
  const debuggerModule = path.join(fixture, 'failed-debugger.mjs');
  fs.writeFileSync(debuggerModule, failedDebugger);
  const bin = path.join(root, 'scripts', 'browser-regressions.mjs');
  const run = spawnSync(process.execPath, ['--import', debuggerModule, bin, '--static-dir', root], {
    cwd: fixture,
    encoding: 'utf8',
    timeout: 20_000,
  });
  assert.equal(run.status, 1, run.stderr || run.error?.message);
  assert.match(run.stderr, /fixture debugger handshake failed/);
  assert.ok(fs.existsSync(pidFile), 'the fixture must have started a browser process');
  assert.ok(fs.existsSync(stoppedFile), 'the harness must stop its own browser before reporting failure');
});
