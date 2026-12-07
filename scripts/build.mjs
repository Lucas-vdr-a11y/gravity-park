#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { REQUIRED_RUNTIME_FILES } from "./runtime-files.mjs";
import { buildRelease, MAX_RELEASE_BYTES } from "./release-runtime.mjs";

const ROOT = process.cwd();
const DIST = path.join(ROOT, "dist");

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

try {
  const release = buildRelease({ sourceRoot: ROOT, outRoot: DIST, maxBytes: MAX_RELEASE_BYTES });
  console.log(
    `build: verified ${REQUIRED_RUNTIME_FILES.length} runtime artifacts; wrote runtime/${release.digest} ` +
      `(${release.totalBytes} byte(s), ${(release.totalBytes / MAX_RELEASE_BYTES).toFixed(1)} MB of 1.0 MB cap)`
  );
  console.log(`build: output in ${DIST}`);
} catch (error) {
  console.error(`error: ${error && error.message ? error.message : error}`);
  process.exit(1);
}
