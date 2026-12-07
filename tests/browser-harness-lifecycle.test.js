import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import test from 'node:test';

const root = path.resolve(import.meta.dirname, '..');
const bin = path.join(root, 'scripts', 'browser-regressions.mjs');

const debuggerFixture = (stallResponse) => `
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
    \"const server = http.createServer((req, res) => { \" +
    (${stallResponse} ? \"fs.writeFileSync('debugger-request', req.url); \" :
      \"res.end(JSON.stringify({ webSocketDebuggerUrl: 'ws://127.0.0.1:' + process.argv[1] })); \") +
    \"}); \" +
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

const httpsProbe = `
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';

const record = (file, line) => fs.appendFileSync(file, line + '\\n');
const fakeRequest = () => {
  const req = new EventEmitter();
  req.destroy = () => {};
  return req;
};

https.get = (url, _options, callback) => {
  record('https-probes', String(url));
  const req = fakeRequest();
  queueMicrotask(() => {
    const res = new EventEmitter();
    res.statusCode = 200;
    res.setEncoding = () => {};
    callback(res);
    queueMicrotask(() => { res.emit('data', 'ok'); res.emit('end'); });
  });
  return req;
};

const originalHttpGet = http.get;
http.get = (url, ...rest) => {
  const href = typeof url === 'string' ? url : (url?.href || String(url));
  if (href.startsWith('https://')) {
    record('http-probes', href);
    const req = fakeRequest();
    queueMicrotask(() => req.emit('error', new Error('http transport cannot fetch ' + href)));
    return req;
  }
  return originalHttpGet(url, ...rest);
};

const originalExists = fs.existsSync;
fs.existsSync = (file) => String(file).endsWith('/Google Chrome') || originalExists(file);
const originalSpawn = childProcess.spawn;
childProcess.spawn = (command, args, options) => {
  if (command === 'npm') throw new Error('local dev server spawned');
  const port = args.find((arg) => arg.startsWith('--remote-debugging-port='))?.split('=')[1];
  if (!port) return originalSpawn(command, args, options);
  const script = "const http = require('node:http'); " +
    "const server = http.createServer((req, res) => res.end(JSON.stringify({ webSocketDebuggerUrl: 'ws://127.0.0.1:' + process.argv[1] }))); " +
    "server.listen(Number(process.argv[1]), '127.0.0.1');";
  return originalSpawn(process.execPath, ['-e', script, port], options);
};
syncBuiltinESMExports();
globalThis.WebSocket = class {
  constructor() { queueMicrotask(() => this.onerror(new Error('fixture debugger handshake failed'))); }
  close() {}
};
`;

const unreachableTarget = `
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';

https.get = () => {
  const req = new EventEmitter();
  req.destroy = () => {};
  queueMicrotask(() => req.emit('error', new Error('fixture: target unavailable')));
  return req;
};
const originalSpawn = childProcess.spawn;
childProcess.spawn = (command, args, options) => {
  if (command === 'npm') {
    fs.writeFileSync('dev-server-spawned', JSON.stringify(args));
    throw new Error('local dev server spawned for an external target');
  }
  return originalSpawn(command, args, options);
};
syncBuiltinESMExports();
`;

const localDevServer = `
import childProcess from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

const originalExists = fs.existsSync;
fs.existsSync = (file) => String(file).endsWith('/Google Chrome') || originalExists(file);
const originalSpawn = childProcess.spawn;
childProcess.spawn = (command, args, options) => {
  if (command === 'npm') {
    fs.writeFileSync('dev-server-spawned', JSON.stringify(args));
    const port = args[args.indexOf('--port') + 1];
    const script = "const http = require('node:http'); " +
      "const server = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<title>fixture</title>'); }); " +
      "server.listen(Number(process.argv[1]), '127.0.0.1');";
    return originalSpawn(process.execPath, ['-e', script, port], options);
  }
  const port = args.find((arg) => arg.startsWith('--remote-debugging-port='))?.split('=')[1];
  if (!port) return originalSpawn(command, args, options);
  const script = "const http = require('node:http'); " +
    "const server = http.createServer((req, res) => res.end(JSON.stringify({ webSocketDebuggerUrl: 'ws://127.0.0.1:' + process.argv[1] }))); " +
    "server.listen(Number(process.argv[1]), '127.0.0.1');";
  return originalSpawn(process.execPath, ['-e', script, port], options);
};
syncBuiltinESMExports();
globalThis.WebSocket = class {
  constructor() { queueMicrotask(() => this.onerror(new Error('fixture debugger handshake failed'))); }
  close() {}
};
`;

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
    server.on('error', reject);
  });
}

function httpsFixture(t, name, preload) {
  const scratchRoot = path.join(root, '.night');
  fs.mkdirSync(scratchRoot, { recursive: true });
  const fixture = fs.mkdtempSync(path.join(scratchRoot, `${name}-`));
  t.after(() => fs.rmSync(fixture, { recursive: true, force: true }));
  fs.cpSync(path.join(root, 'src'), path.join(fixture, 'src'), { recursive: true });
  const preloadModule = path.join(fixture, 'preload.mjs');
  fs.writeFileSync(preloadModule, preload);
  return { fixture, preloadModule };
}

test('the browser suite probes a public HTTPS URL over HTTPS at its full application path', (t) => {
  const { fixture, preloadModule } = httpsFixture(t, 'browser-https-probe', httpsProbe);
  const target = 'https://gravity-park.example/gravity-park/?release=fixture';
  const run = spawnSync(process.execPath, ['--import', preloadModule, bin, '--url', target], {
    cwd: fixture,
    encoding: 'utf8',
    timeout: 20_000,
  });
  assert.equal(run.status, 1, run.stderr || run.error?.message);
  assert.match(run.stderr, /fixture debugger handshake failed/);
  const probes = fs.existsSync(path.join(fixture, 'https-probes'))
    ? fs.readFileSync(path.join(fixture, 'https-probes'), 'utf8').trim().split('\n')
    : [];
  assert.deepEqual(probes, [target], 'the probe must use the HTTPS transport and the full application URL');
  assert.ok(!fs.existsSync(path.join(fixture, 'http-probes')), 'an HTTPS URL must never be requested through node:http');
  assert.doesNotMatch(run.stderr, /starting dev server/);
});

test('the browser suite refuses to start a dev server for an unreachable non-loopback target', (t) => {
  const { fixture, preloadModule } = httpsFixture(t, 'browser-external-unreachable', unreachableTarget);
  const run = spawnSync(process.execPath, ['--import', preloadModule, bin, '--url', 'https://gravity-park.example/gravity-park/?release=fixture'], {
    cwd: fixture,
    encoding: 'utf8',
    timeout: 15_000,
  });
  assert.equal(run.status, 1, run.stderr || run.error?.message);
  assert.match(run.stderr, /target not reachable at https:\/\/gravity-park\.example\/gravity-park\//);
  assert.doesNotMatch(run.stderr, /starting dev server/);
  assert.ok(!fs.existsSync(path.join(fixture, 'dev-server-spawned')), 'the harness must not spawn a local dev server for an external target');
});

test('the browser suite still starts a local dev server for a loopback target', async (t) => {
  const { fixture, preloadModule } = httpsFixture(t, 'browser-local-dev-server', localDevServer);
  const port = await freePort();
  const run = spawnSync(process.execPath, ['--import', preloadModule, bin, '--url', `http://127.0.0.1:${port}`], {
    cwd: fixture,
    encoding: 'utf8',
    timeout: 20_000,
  });
  assert.equal(run.status, 1, run.stderr || run.error?.message);
  assert.match(run.stdout, /starting dev server on/);
  assert.match(run.stderr, /fixture debugger handshake failed/);
  assert.ok(fs.existsSync(path.join(fixture, 'dev-server-spawned')), 'the harness must start the dev server for a loopback target');
});

for (const { scenario, stallResponse, expectedError } of [
  { scenario: 'the debugger handshake fails', stallResponse: false, expectedError: /fixture debugger handshake failed/ },
  { scenario: 'the debug endpoint accepts a request without answering', stallResponse: true, expectedError: /chrome debug endpoint unavailable/ },
]) {
  test('the browser suite stops its owned browser when ' + scenario, (t) => {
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
    fs.writeFileSync(debuggerModule, debuggerFixture(stallResponse));
    const run = spawnSync(process.execPath, ['--import', debuggerModule, bin, '--static-dir', root], {
      cwd: fixture,
      encoding: 'utf8',
      timeout: 25_000,
    });
    assert.equal(run.status, 1, run.stderr || run.error?.message);
    assert.match(run.stderr, expectedError);
    if (stallResponse) assert.equal(fs.readFileSync(path.join(fixture, 'debugger-request'), 'utf8'), '/json/version');
    assert.ok(fs.existsSync(pidFile), 'the fixture must have started a browser process');
    assert.ok(fs.existsSync(stoppedFile), 'the harness must stop its own browser before reporting failure');
  });
}
