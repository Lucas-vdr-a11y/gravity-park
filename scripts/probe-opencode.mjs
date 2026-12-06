#!/usr/bin/env node
// Read-first probe for named OpenCode routes: exact catalog ∩ CLI ids,
// fail-closed zero-price text checks, then one no-tool inference per route.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const NIGHT_DIR = path.join(ROOT, ".night");
const SCRATCH_DIR = path.join(NIGHT_DIR, "probe-opencode-scratch");
const DEFAULT_OUT = path.join(NIGHT_DIR, "probe-opencode.jsonl");
const ROUTES = [
  { provider: "opencode", catalog: "https://opencode.ai/inference/v1/models" },
  { provider: "opencode-go", catalog: "https://opencode.ai/inference/go/v1/models" },
];
const PROMPT = "Reply exactly GRAVITY_OK";
const EXPECTED = "GRAVITY_OK";
const DENY_RE = /deepseek/i;
const TIMEOUT_MS = { fetch: 15_000, list: 15_000, probe: 60_000 };
const MAX_CAPTURE = 200_000;
const ESCAPE_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

function parseArgs(argv) {
  const options = { list: false, only: null, out: DEFAULT_OUT };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--list") options.list = true;
    else if (arg === "--help" || arg === "-h") options.help = true;
    else if (arg === "--only" || arg === "--out") {
      const value = argv[i + 1];
      if (!value) throw new Error(`${arg} requires a value`);
      i += 1;
      if (arg === "--only") options.only = value;
      else options.out = value;
    } else throw new Error(`unknown argument: ${arg}`);
  }
  if (options.out !== "-") {
    const resolved = path.resolve(ROOT, options.out);
    const relative = path.relative(ROOT, resolved);
    if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("--out must stay inside the workspace (or use -)");
    options.out = resolved;
  }
  return options;
}

// No CI=1: opencode waits on stdin in CI mode. Never touches auth or account state.
function run(command, args, { cwd = ROOT, timeoutMs = 15_000 } = {}) {
  const started = performance.now();
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd,
      env: { ...process.env, NO_COLOR: "1", TERM: "dumb" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    let killTimer = null;
    const capture = (target, chunk) => target.length >= MAX_CAPTURE
      ? target
      : target + chunk.toString("utf8").slice(0, MAX_CAPTURE - target.length);
    const finish = (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      resolve({ code, signal, stdout, stderr, timedOut, durationMs: Math.round(performance.now() - started) });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      killTimer = setTimeout(() => child.kill("SIGKILL"), 1_500);
      killTimer.unref?.();
    }, timeoutMs);
    child.stdout.on("data", (chunk) => { stdout = capture(stdout, chunk); });
    child.stderr.on("data", (chunk) => { stderr = capture(stderr, chunk); });
    child.on("error", (error) => { stderr += String(error.message || error); finish(null, null); });
    child.on("close", finish);
  });
}

async function fetchCatalog(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS.fetch);
  try {
    const response = await fetch(url, { signal: controller.signal, headers: { accept: "application/json" } });
    if (!response.ok) return { ok: false, reason: `http_${response.status}`, data: [] };
    const json = await response.json();
    const data = Array.isArray(json?.data) ? json.data : Array.isArray(json) ? json : null;
    return data ? { ok: true, reason: null, data } : { ok: false, reason: "invalid_catalog", data: [] };
  } catch (error) {
    return { ok: false, reason: error?.name === "AbortError" ? "timeout" : "fetch_error", data: [] };
  } finally {
    clearTimeout(timer);
  }
}

function parseInstalled(stdout) {
  const ids = new Set();
  for (const line of String(stdout || "").replace(ESCAPE_RE, "").split(/\r?\n/)) {
    const match = line.trim().match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.:-]+)$/);
    if (match) ids.add(`${match[1]}/${match[2]}`);
  }
  return ids;
}

function textCheck(model) {
  const { input, output } = model?.modalities || {};
  if (model?.type !== "chat") return "non_text_model";
  if (!Array.isArray(input) || !input.includes("text")) return "non_text_model";
  if (!Array.isArray(output) || output.length === 0 || output.some((item) => item !== "text")) return "non_text_model";
  return null;
}

function priceCheck(model) {
  const input = model?.cost?.text?.input?.price;
  const output = model?.cost?.text?.output?.price;
  if (!Number.isFinite(input) || !Number.isFinite(output) || input < 0 || output < 0) return "price_missing_or_ambiguous";
  if (Array.isArray(model?.cost?.multipliers) && model.cost.multipliers.length > 0) return "price_missing_or_ambiguous";
  return input === 0 && output === 0 ? null : "nonzero_price";
}

function resolveRoutes(catalogs, installed, installedOk, candidateIds = []) {
  const rows = [];
  for (const full of candidateIds) {
    const provider = String(full).split("/")[0];
    const id = String(full).slice(provider.length + 1);
    const catalog = catalogs.find((entry) => entry.provider === provider) || null;
    const model = catalog?.data?.find((entry) => entry?.id === id) || null;
    rows.push({ id, full, provider, model, installed: installed.has(full), catalogOk: Boolean(catalog?.ok), installedOk });
  }
  return rows.sort((a, b) => a.full.localeCompare(b.full));
}

function evaluate(row) {
  const label = row.model?.name || row.id;
  const reject = (reason) => ({ label, eligible: false, reason });
  if (!row.installedOk) return reject("cli_models_unavailable");
  if (!row.catalogOk) return reject("catalog_unavailable");
  if (!row.model) return reject("catalog_missing");
  if (!row.installed) return reject("not_installed");
  if (DENY_RE.test([row.full, row.id, row.model?.id, row.model?.name, row.model?.family].filter(Boolean).join(" "))) return reject("denied_deepseek");
  const textReason = textCheck(row.model);
  if (textReason) return reject(textReason);
  const priceReason = priceCheck(row.model);
  if (priceReason) return reject(priceReason);
  return { label, eligible: true, reason: null, alias: row.id.endsWith("-free") ? null : row.model.name };
}

function parseEvents(stdout) {
  const texts = [];
  const suspicious = [];
  const finishes = [];
  let malformed = 0;
  for (const line of String(stdout || "").split(/\r?\n/)) {
    if (!line.trim()) continue;
    let parsed;
    try { parsed = JSON.parse(line); } catch { malformed += 1; continue; }
    const type = String(parsed?.type || "");
    const partType = String(parsed?.part?.type || "");
    if (/tool|retry|fallback|error/i.test(`${type} ${partType}`)) suspicious.push(`${type}${partType ? `:${partType}` : ""}`);
    if (partType === "text" && typeof parsed?.part?.text === "string") texts.push(parsed.part.text);
    if (type === "step_finish") finishes.push(parsed.part || {});
  }
  return { texts, suspicious, finishes, malformed };
}

function classifyFailure(text) {
  const lower = String(text || "").toLowerCase();
  if (/429|rate.?limit|quota|usage limit|too many requests|credits?|billing|payment required|capacity/.test(lower)) return "quota";
  if (/401|403|unauthorized|forbidden|login|auth(?:entication)?/.test(lower)) return "auth";
  if (/model.*(not found|not available|no access|unknown|unsupported)|no such model|404|not supported/.test(lower)) return "availability";
  return "cli_error";
}

async function probe(route) {
  const result = await run("opencode", ["run", "--format", "json", "--archived", "-m", route.full, PROMPT], {
    cwd: SCRATCH_DIR,
    timeoutMs: TIMEOUT_MS.probe,
  });
  const events = parseEvents(result.stdout);
  const exactOutput = events.texts.join("").trim() === EXPECTED;
  const toolUse = events.suspicious.some((item) => /tool/i.test(item));
  const retryOrFallback = events.suspicious.some((item) => /retry|fallback|error/i.test(item));
  const finish = events.finishes.at(-1) || null;
  const finishReason = finish?.reason ? String(finish.reason) : null;
  const cost = typeof finish?.cost === "number" ? finish.cost : null;

  let reason = null;
  let category = null;
  if (result.timedOut) { reason = "timeout"; category = "availability"; }
  else if (result.code !== 0) { reason = "cli_failed"; category = classifyFailure(`${result.stdout}\n${result.stderr}`); }
  else if (toolUse) reason = "tool_use_detected";
  else if (retryOrFallback) reason = "retry_or_fallback_detected";
  else if (events.malformed > 0) reason = "malformed_output";
  else if (!finish) reason = "missing_step_finish";
  else if (finishReason !== "stop") reason = `finish_${finishReason || "unknown"}`;
  else if (!exactOutput) reason = "exact_output_mismatch";
  else if (cost === null) reason = "missing_cost";
  else if (cost !== 0) { reason = "nonzero_cost_fallback"; category = "availability"; }

  return {
    id: route.full,
    label: route.label,
    ...(route.alias ? { alias: route.alias } : {}),
    status: reason ? "fail" : "pass",
    ...(category ? { category } : {}),
    reason,
    durationMs: result.durationMs,
    toolUse,
    exactOutput,
    cost,
  };
}

function emit(lines, out) {
  const text = `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`;
  if (out === "-") process.stdout.write(text);
  else {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, text, { mode: 0o600 });
  }
}

async function mapLimit(items, limit, worker) {
  const output = new Array(items.length);
  let cursor = 0;
  async function lane() {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      output[index] = await worker(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length || 1) }, () => lane()));
  return output;
}

async function main() {
  let options;
  try { options = parseArgs(process.argv.slice(2)); } catch (error) {
    console.error(`[probe-opencode] FAIL: ${error.message}`);
    process.exitCode = 2;
    return;
  }
  if (options.help) { process.stdout.write("Usage: node scripts/probe-opencode.mjs [--list] [--only provider/model] [--out PATH|-]\n"); return; }
  if (options.only && !options.only.includes("/")) throw new Error("--only needs an exact provider/model id");

  fs.mkdirSync(SCRATCH_DIR, { recursive: true });
  const [catalogs, models] = await Promise.all([
    Promise.all(ROUTES.map(async (route) => ({ ...route, ...(await fetchCatalog(route.catalog)) }))),
    run("opencode", ["models"], { timeoutMs: TIMEOUT_MS.list }),
  ]);
  const installedOk = models.code === 0 && !models.timedOut;
  if (!installedOk) throw new Error("opencode models failed; free routes could not be verified");
  if (catalogs.every((catalog) => !catalog.ok)) throw new Error("Both OpenCode catalogs are unavailable");
  const installed = parseInstalled(models.stdout);
  const candidateIds = [...installed].filter((full) => full.startsWith("opencode/") || full.startsWith("opencode-go/"));
  if (candidateIds.length === 0) throw new Error("opencode models listed no OpenCode routes");
  let rows = resolveRoutes(catalogs, installed, installedOk, candidateIds).map((row) => ({ ...row, ...evaluate(row) }));

  if (options.only) {
    rows = rows.filter((row) => row.full === options.only);
    if (rows.length === 0) throw new Error(`--only matched no target route: ${options.only}`);
  }
  if (options.list) {
    for (const row of rows) console.log(`${row.full}\t${row.label}\t${row.eligible ? "eligible" : `reject:${row.reason}`}`);
    return;
  }

  const lines = new Array(rows.length);
  const eligibleRows = rows.filter((row) => row.eligible);
  const probeResults = await mapLimit(eligibleRows, 4, async (row) => [row.full, await probe(row)]);
  const byFull = new Map(probeResults);
  rows.forEach((row, index) => {
    lines[index] = row.eligible
      ? byFull.get(row.full)
      : { id: row.full, label: row.label, status: "reject", reason: row.reason };
  });
  const summary = {
    routes: rows.length,
    eligible: rows.filter((row) => row.eligible).length,
    passed: lines.filter((line) => line.status === "pass").length,
    failed: lines.filter((line) => line.status === "fail").length,
    rejected: lines.filter((line) => line.status === "reject").length,
  };
  lines.push({ summary });
  emit(lines, options.out);
  console.error(`[probe-opencode] ${JSON.stringify(summary)} -> ${options.out === "-" ? "stdout" : path.relative(ROOT, options.out)}`);
  if (summary.failed > 0 || summary.rejected > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`[probe-opencode] FAIL: ${String(error?.message || error).split(/\r?\n/)[0]}`);
  process.exitCode = 2;
});
