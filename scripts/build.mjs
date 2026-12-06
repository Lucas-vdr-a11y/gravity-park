#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const DIST = path.join(ROOT, "dist");
const MAX_TOTAL_BYTES = 1_000_000; // 1.0 decimal MB (10^6 bytes), not 1 MiB

// The complete runtime: index.html, style.css and the named src modules
// (app, chart, clearance, guests, park, physics, render, save, track). All
// artifacts are verified before anything is removed from or copied into dist/.
const REQUIRED_RUNTIME_FILES = [
  "index.html",
  "style.css",
  "src/app.js",
  "src/chart.js",
  "src/clearance.js",
  "src/guests.js",
  "src/park.js",
  "src/physics.js",
  "src/render.js",
  "src/save.js",
  "src/track.js",
];

const missing = REQUIRED_RUNTIME_FILES.filter((rel) => {
  const from = path.join(ROOT, rel);
  return !fs.existsSync(from) || !fs.statSync(from).isFile();
});
if (missing.length > 0) {
  for (const rel of missing) {
    console.error(`error: missing required runtime artifact ${rel}`);
  }
  console.error(
    `error: ${missing.length} of ${REQUIRED_RUNTIME_FILES.length} runtime artifacts missing; build aborted before copying`
  );
  process.exit(1);
}

const totalBytes = REQUIRED_RUNTIME_FILES.reduce(
  (sum, rel) => sum + fs.statSync(path.join(ROOT, rel)).size,
  0
);
if (totalBytes > MAX_TOTAL_BYTES) {
  console.error(
    `error: runtime size ${totalBytes} byte(s) (${(totalBytes / MAX_TOTAL_BYTES).toFixed(1)} MB) exceeds cap 1.0 MB (${MAX_TOTAL_BYTES} bytes)`
  );
  process.exit(1);
}

fs.rmSync(DIST, { recursive: true, force: true });
for (const rel of REQUIRED_RUNTIME_FILES) {
  const target = path.join(DIST, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(path.join(ROOT, rel), target);
}
console.log(
  `build: verified ${REQUIRED_RUNTIME_FILES.length} runtime artifacts; copied ${totalBytes} byte(s) (${(totalBytes / MAX_TOTAL_BYTES).toFixed(1)} MB of 1.0 MB cap)`
);
console.log(`build: output in ${DIST}`);
