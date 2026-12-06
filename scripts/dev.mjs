#!/usr/bin/env node
import { createServer } from "node:http";
import { createReadStream, realpathSync, statSync } from "node:fs";
import path from "node:path";

const DEFAULT_PORT = 5173;
const DEFAULT_HOST = "127.0.0.1";
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);
const MAX_URL_LENGTH = 2048;

// Only the game runtime is served, even if --root points at a build output
// directory (e.g. dist). Anything else is a 404.
// A release root (one with runtime/) is stricter: only index.html plus
// versioned runtime assets are reachable; stale unversioned copies stay 404.
const TOP_LEVEL_FILES = new Set(["index.html", "style.css"]);
const SRC_DIR = "src";
const RUNTIME_DIR = "runtime";
const RUNTIME_VERSION_RE = /^[0-9a-f]{16,64}$/;
const SCRIPT_EXTENSIONS = new Set([".js", ".mjs"]);

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
};

function usage() {
  return "usage: node scripts/dev.mjs [--port 5173] [--root DIR] [--host 127.0.0.1]";
}

function parseArgs(argv) {
  let port = DEFAULT_PORT;
  let host = DEFAULT_HOST;
  let root = process.cwd();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--port" || arg === "-p") {
      const value = argv[++i];
      if (value === undefined || !/^\d+$/.test(value)) {
        console.error("error: --port expects a port number");
        process.exit(1);
      }
      port = Number(value);
    } else if (arg.startsWith("--port=")) {
      const value = arg.slice("--port=".length);
      if (!/^\d+$/.test(value)) {
        console.error("error: --port expects a port number");
        process.exit(1);
      }
      port = Number(value);
    } else if (arg === "--host") {
      const value = argv[++i];
      if (value === undefined) {
        console.error("error: --host expects an address");
        process.exit(1);
      }
      host = value;
    } else if (arg.startsWith("--host=")) {
      host = arg.slice("--host=".length);
    } else if (arg === "--root") {
      const value = argv[++i];
      if (value === undefined) {
        console.error("error: --root expects a directory");
        process.exit(1);
      }
      root = path.resolve(value);
    } else if (arg.startsWith("--root=")) {
      const value = arg.slice("--root=".length);
      if (value === "") {
        console.error("error: --root expects a directory");
        process.exit(1);
      }
      root = path.resolve(value);
    } else if (arg === "--help" || arg === "-h") {
      console.log(usage());
      process.exit(0);
    } else {
      console.error(`error: unknown argument ${arg}`);
      console.error(usage());
      process.exit(1);
    }
  }
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    console.error("error: invalid port");
    process.exit(1);
  }
  // Keep the dev server on loopback: it must never be reachable from the LAN.
  if (!LOOPBACK_HOSTS.has(host.toLowerCase())) {
    console.error("error: --host must be a loopback address (127.0.0.1, ::1, localhost)");
    process.exit(1);
  }
  return { port, host, root };
}

function send(req, res, status, headers, body) {
  const payload = body === undefined || body === null ? null : Buffer.from(body);
  const finalHeaders = { "cache-control": "no-cache", ...headers };
  if (payload) finalHeaders["content-length"] = String(payload.length);
  res.writeHead(status, finalHeaders);
  if (req.method === "HEAD" || !payload) {
    res.end();
  } else {
    res.end(payload);
  }
}

function sendText(req, res, status, text, extraHeaders = {}) {
  send(
    req,
    res,
    status,
    {
      "content-type": "text/plain; charset=utf-8",
      "x-content-type-options": "nosniff",
      ...extraHeaders,
    },
    text
  );
}

function isInside(root, candidate) {
  return candidate === root || candidate.startsWith(root + path.sep);
}

/**
 * Turn a request pathname into an allowlisted relative file path, or null.
 * Decoding and validation happen per segment so encoded slashes or dot
 * segments cannot smuggle a path outside the allowlist.
 */
function resolveRelativePath(rawUrl, releaseMode = false) {
  let pathname;
  try {
    pathname = new URL(rawUrl, "http://localhost").pathname;
  } catch {
    return null;
  }
  const segments = [];
  for (const raw of pathname.split("/")) {
    let segment;
    try {
      segment = decodeURIComponent(raw);
    } catch {
      return null;
    }
    if (segment === "" || segment === ".") continue;
    if (segment === ".." || segment.startsWith(".")) return null;
    if (/[/\\\u0000-\u001f\u007f]/.test(segment)) return null;
    segments.push(segment);
  }
  if (segments.length === 0) return "index.html";
  if (releaseMode) {
    if (segments.length === 1 && segments[0] === "index.html") return "index.html";
    if (segments[0] !== RUNTIME_DIR || segments.length < 3) return null;
    if (!RUNTIME_VERSION_RE.test(segments[1])) return null;
    const rest = segments.slice(2);
    if (rest.length === 1 && rest[0] === "style.css") return segments.join("/");
    if (rest.length >= 2 && rest[0] === SRC_DIR) {
      const ext = path.extname(rest[rest.length - 1]).toLowerCase();
      if (SCRIPT_EXTENSIONS.has(ext)) return segments.join("/");
    }
    return null;
  }
  if (segments.length === 1 && TOP_LEVEL_FILES.has(segments[0])) return segments[0];
  if (segments.length >= 2 && segments[0] === SRC_DIR) {
    const ext = path.extname(segments[segments.length - 1]).toLowerCase();
    if (SCRIPT_EXTENSIONS.has(ext)) return segments.join("/");
  }
  return null;
}

/**
 * Resolve an allowlisted relative path to a real file inside the root.
 * Symlinks are resolved first; anything that escapes the root is dropped.
 */
function resolveRealFile(realRoot, relativePath) {
  const candidate = path.resolve(realRoot, relativePath);
  if (!isInside(realRoot, candidate)) return null;
  let realFile;
  try {
    realFile = realpathSync(candidate);
  } catch {
    return null;
  }
  if (!isInside(realRoot, realFile)) return null;
  let stats;
  try {
    stats = statSync(realFile);
  } catch {
    return null;
  }
  if (!stats.isFile()) return null;
  return { file: realFile, size: stats.size };
}

function sendFile(req, res, file) {
  const type = MIME_TYPES[path.extname(file.file).toLowerCase()];
  if (!type) {
    sendText(req, res, 404, "Not Found");
    return;
  }
  const headers = {
    "content-type": type,
    "content-length": String(file.size),
    "cache-control": "no-cache",
    "x-content-type-options": "nosniff",
  };
  if (req.method === "HEAD") {
    res.writeHead(200, headers);
    res.end();
    return;
  }
  const stream = createReadStream(file.file);
  stream.on("open", () => {
    res.writeHead(200, headers);
  });
  stream.on("error", () => {
    if (!res.headersSent) {
      sendText(req, res, 500, "Internal Server Error");
    } else {
      res.destroy();
    }
  });
  res.on("close", () => {
    stream.destroy();
  });
  stream.pipe(res);
}

const { port, host, root: rootPath } = parseArgs(process.argv.slice(2));

let realRoot;
try {
  realRoot = realpathSync(rootPath);
  if (!statSync(realRoot).isDirectory()) throw new Error("not a directory");
} catch {
  console.error(`error: root is not a readable directory: ${rootPath}`);
  process.exit(1);
}

// A root with runtime/ is a release output; serve only its versioned assets.
let releaseMode = false;
try {
  releaseMode = statSync(path.join(realRoot, RUNTIME_DIR)).isDirectory();
} catch {}

const server = createServer((req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    sendText(req, res, 405, "Method Not Allowed", { allow: "GET, HEAD" });
    return;
  }
  if (typeof req.url !== "string" || req.url.length > MAX_URL_LENGTH) {
    sendText(req, res, 414, "URI Too Long");
    return;
  }
  const relativePath = resolveRelativePath(req.url, releaseMode);
  if (relativePath === null) {
    sendText(req, res, 404, "Not Found");
    return;
  }
  const file = resolveRealFile(realRoot, relativePath);
  if (!file) {
    sendText(req, res, 404, "Not Found");
    return;
  }
  sendFile(req, res, file);
});

server.headersTimeout = 10_000;
server.requestTimeout = 15_000;
server.keepAliveTimeout = 5_000;

server.on("clientError", (err, socket) => {
  if (socket.writable) {
    socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
  } else {
    socket.destroy();
  }
});

server.on("error", (err) => {
  if (err && err.code === "EADDRINUSE") {
    console.error(`error: port ${port} is already in use on ${host}`);
  } else {
    console.error(`error: ${err && err.message ? err.message : String(err)}`);
  }
  process.exit(1);
});

server.listen(port, host, () => {
  const address = server.address();
  const actualPort = address && typeof address === "object" ? address.port : port;
  const displayHost = host === "::1" ? "[::1]" : host;
  console.log(`dev server listening on http://${displayHost}:${actualPort}/ (root: ${realRoot})`);
});

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\ndev server shutting down (${signal})`);
  const forceTimer = setTimeout(() => {
    if (typeof server.closeAllConnections === "function") server.closeAllConnections();
    process.exit(0);
  }, 3000);
  forceTimer.unref();
  server.close(() => {
    clearTimeout(forceTimer);
    process.exit(0);
  });
  if (typeof server.closeIdleConnections === "function") server.closeIdleConnections();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
