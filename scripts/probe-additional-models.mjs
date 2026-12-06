#!/usr/bin/env node
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = process.cwd();
const NIGHT_DIR = path.join(ROOT, ".night");
const EMPTY_WORKDIR = path.join(NIGHT_DIR, "probe-additional-empty-workdir");
const DEVIN_PROBE_CONFIG = path.join(NIGHT_DIR, "probe-additional-devin-config.json");
const DEFAULT_REPORT = path.join(NIGHT_DIR, "probe-additional-models-report.json");
const PRICING_URL = "https://commandcode.ai/docs/resources/pricing-limits";
const PROMPT = "Reply exactly GRAVITY_OK";
const EXPECTED_OUTPUT = "GRAVITY_OK";
const VERIFY_TIMEOUT_MS = 20_000;
const PROBE_TIMEOUT_MS = 45_000;
const PROBE_CONCURRENCY = 6;
const MAX_CAPTURE_CHARS = 1_500_000;

const COMMAND_CODE_MODELS = [
  {
    id: "stealth/glyph-cluster:free",
    label: "Glyph Cluster",
    shortId: "glyph-cluster:free",
  },
  {
    id: "recursive/flint-v1.1:free",
    label: "Flint 1.1",
    shortId: "flint-v1.1:free",
  },
  {
    id: "reflection/beam-contributor:free",
    label: "Beam 1.0 Contributor",
    shortId: "beam-contributor:free",
  },
  {
    id: "stealth/tinsel-alpha:free",
    label: "Tinsel Alpha",
    shortId: "tinsel-alpha:free",
  },
];

// Exact free standard emission model IDs (fail-closed allowlist).
const EXPECTED_DEVIN_STANDARD_IDS = ["swe-2-1-medium", "swe-2-flash-medium"];
const EXPECTED_DEVIN_STANDARD_ID_SET = new Set(EXPECTED_DEVIN_STANDARD_IDS);
const DEVIN_FORBIDDEN_RE = /deepseek|ultrafast|lightning|fusion|cloud|priority|fast/i;

function isExactDevinStandardEmissionId(modelUid) {
  return EXPECTED_DEVIN_STANDARD_ID_SET.has(String(modelUid || ""));
}

function usage() {
  return `Usage: node scripts/probe-additional-models.mjs [--out PATH] [--verify-only]\n\nVerifies free-model claims, then runs at most one no-tool inference per verified model.\nThe report defaults to ${path.relative(ROOT, DEFAULT_REPORT)}.\n`;
}

function parseArgs(argv) {
  const options = { out: DEFAULT_REPORT, verifyOnly: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") return { help: true };
    if (arg === "--verify-only") {
      options.verifyOnly = true;
      continue;
    }
    if (arg === "--out") {
      const value = argv[i + 1];
      if (!value) throw new Error("--out requires a path");
      i += 1;
      options.out = path.resolve(ROOT, value);
      continue;
    }
    throw new Error(`unknown argument: ${arg}`);
  }
  const relative = path.relative(ROOT, options.out);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("--out must stay inside the workspace");
  }
  return options;
}

function stripAnsi(value) {
  return String(value || "").replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "");
}

function truncateMiddle(value, max = 180) {
  const text = String(value || "");
  if (text.length <= max) return text;
  const keep = Math.max(1, Math.floor((max - 1) / 2));
  return `${text.slice(0, keep)}…${text.slice(-keep)}`;
}

function sanitizeDiagnostic(text) {
  const firstLine = stripAnsi(text)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean) || "";
  let safe = firstLine;
  const home = os.homedir();
  if (home) safe = safe.split(home).join("~");
  safe = safe
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "[redacted-email]")
    .replace(/bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]")
    .replace(/\b(?:sk|ak|pk|token|key|secret)[-_]?[A-Za-z0-9][A-Za-z0-9._~+/=-]{12,}\b/gi, "[redacted]")
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "[redacted]");
  return truncateMiddle(safe, 180);
}

function appendLimited(target, chunk, maxChars) {
  if (target.text.length >= maxChars) {
    target.truncated = true;
    return;
  }
  const text = chunk.toString("utf8");
  const remaining = maxChars - target.text.length;
  if (text.length > remaining) {
    target.text += text.slice(0, remaining);
    target.truncated = true;
  } else {
    target.text += text;
  }
}

function runProcess(command, args, options = {}) {
  const {
    timeoutMs,
    cwd = ROOT,
    env = {},
    stripEnv = [],
    maxCaptureChars = MAX_CAPTURE_CHARS,
  } = options;
  const started = performance.now();
  return new Promise((resolve) => {
    const childEnv = {
      ...process.env,
      CI: "1",
      NO_COLOR: "1",
      TERM: "dumb",
      ...env,
    };
    for (const key of stripEnv) delete childEnv[key];

    let child;
    try {
      child = spawn(command, args, {
        cwd,
        env: childEnv,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      resolve({
        ok: false,
        spawnError: true,
        errorType: "spawn_error",
        diagnostic: sanitizeDiagnostic(error.message),
        durationMs: Math.round(performance.now() - started),
      });
      return;
    }

    const stdout = { text: "", truncated: false };
    const stderr = { text: "", truncated: false };
    let timedOut = false;
    let settled = false;
    let killTimer = null;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      resolve({
        exitCode: result.exitCode ?? null,
        signal: result.signal ?? null,
        stdout: stdout.text,
        stderr: stderr.text,
        stdoutTruncated: stdout.truncated,
        stderrTruncated: stderr.truncated,
        timedOut,
        durationMs: Math.round(performance.now() - started),
        ...result.extra,
      });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGTERM");
      } catch {}
      killTimer = setTimeout(() => {
        if (!settled) {
          try {
            child.kill("SIGKILL");
          } catch {}
        }
      }, 1_500);
      killTimer.unref?.();
    }, timeoutMs);

    child.stdout.on("data", (chunk) => appendLimited(stdout, chunk, maxCaptureChars));
    child.stderr.on("data", (chunk) => appendLimited(stderr, chunk, maxCaptureChars));
    child.on("error", (error) => {
      finish({
        exitCode: null,
        extra: {
          spawnError: true,
          errorType: "spawn_error",
          diagnostic: sanitizeDiagnostic(error.message),
        },
      });
    });
    child.on("close", (exitCode, signal) => finish({ exitCode, signal }));
  });
}

async function fetchText(url, timeoutMs) {
  const started = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { accept: "text/html,application/xhtml+xml" },
      redirect: "follow",
    });
    const body = await response.text();
    return {
      ok: response.ok,
      status: response.status,
      body,
      durationMs: Math.round(performance.now() - started),
    };
  } catch (error) {
    return {
      ok: false,
      status: null,
      body: "",
      errorType: error.name === "AbortError" ? "timeout" : "fetch_error",
      durationMs: Math.round(performance.now() - started),
    };
  } finally {
    clearTimeout(timer);
  }
}

function classifyCommandFailure(result) {
  if (result.errorType) return result.errorType;
  if (result.timedOut) return "timeout";
  const combined = `${result.stderr || ""}\n${result.stdout || ""}`.toLowerCase();
  if (/\b(401|403)\b|unauthorized|forbidden|not logged in|login required|auth(?:entication)? failed/.test(combined)) {
    return "auth_or_permission";
  }
  if (/\b429\b|rate.?limit|quota|insufficient credits?|billing|payment required/.test(combined)) {
    return "provider_limit_or_billing";
  }
  if (/unknown model|model not found|model .*not available|not available in your plan|no access/.test(combined)) {
    return "model_unavailable";
  }
  if (result.spawnError) return "spawn_error";
  if (result.exitCode !== 0) return "cli_exit";
  return "invalid_cli_output";
}

function decodeEntities(text) {
  const named = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: " ",
    ndash: "-",
    mdash: "-",
  };
  return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, entity) => {
    const lower = entity.toLowerCase();
    if (lower[0] === "#") {
      const hex = lower[1] === "x";
      const code = Number.parseInt(lower.slice(hex ? 2 : 1), hex ? 16 : 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return Object.prototype.hasOwnProperty.call(named, lower) ? named[lower] : whole;
  });
}

function htmlToText(html) {
  return decodeEntities(
    html
      .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
      .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " "),
  ).replace(/\s+/g, " ").trim();
}

function extractArticles(html) {
  const starts = [...html.matchAll(/<article\b[^>]*\bid=["']([^"']+)["'][^>]*>/gi)];
  return starts.map((match, index) => {
    const close = html.indexOf("</article>", match.index);
    const next = starts[index + 1]?.index ?? html.length;
    const end = close >= 0 ? close + "</article>".length : next;
    const articleHtml = html.slice(match.index, end);
    return { id: match[1], html: articleHtml, text: htmlToText(articleHtml) };
  });
}

function extractCommandCodeLimits(text) {
  const limits = {};
  const term = text.match(/\bTerm\s+(.+?)\s+Details\b/i);
  if (term) limits.term = term[1].trim();

  const daily = text.match(/([\d,]+)\s+requests\s+a\s+day\s*,\s*per\s+account/i);
  if (daily) {
    limits.dailyRequestLimit = `${daily[1]} requests/day per account`;
    if (/quota\s+resets\s+at\s+midnight\s+UTC/i.test(text)) {
      limits.quotaReset = "midnight UTC";
    }
  } else if (/no\s+daily\s+request\s+limit/i.test(text)) {
    limits.dailyRequestLimit = "none advertised";
  }

  if (/need\s+to\s+have\s+\$1\s+of\s+credits\s+in\s+your\s+account\s+to\s+start\s+a\s+session/i.test(text)) {
    limits.sessionStartRequirement = "$1 of credits in account";
  }

  const dataNotice = text.match(/(?:the\s+provider\s+may\s+keep|Reflection\s+AI\s+may\s+keep).*?\.(?=\s|$)/i);
  if (dataNotice) limits.dataUseNotice = dataNotice[0].replace(/\s+/g, " ").trim();
  return limits;
}

function commandCodeOutputDoesNotCost(text) {
  return /\bInput\s+\$0\.00\s+Output\s+\$0\.00\b/i.test(text);
}

function parseCommandCodeListedModels(text) {
  const ids = new Set();
  for (const line of stripAnsi(text).split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const first = trimmed.split(/\s+/)[0];
    if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.:-]+$/.test(first)) ids.add(first);
  }
  return ids;
}

function verifyCommandCode(listResult, pricingResult) {
  const listOk = Boolean(listResult.exitCode === 0 && !listResult.timedOut && listResult.stdout);
  const pricingOk = Boolean(pricingResult.ok && pricingResult.body);
  const listedIds = listOk ? parseCommandCodeListedModels(listResult.stdout) : new Set();
  const articles = pricingOk ? extractArticles(pricingResult.body) : [];

  const entries = COMMAND_CODE_MODELS.map((model) => {
    const cliListed = listedIds.has(model.id);
    const explicitFreeId = model.id.endsWith(":free") && !/deepseek/i.test(model.id);
    const article = articles.find((item) => item.text.includes(`when you pick ${model.shortId}`));
    const docsInputOutputFree = article ? commandCodeOutputDoesNotCost(article.text) : false;
    const verified = Boolean(cliListed && explicitFreeId && article && docsInputOutputFree);
    const failures = [];
    if (!listOk) failures.push("cli_model_list_unavailable");
    if (!pricingOk) failures.push("pricing_documentation_unavailable");
    if (!cliListed) failures.push("cli_exact_free_id_missing");
    if (!explicitFreeId) failures.push("candidate_not_explicit_free_or_excluded");
    if (!article) failures.push("pricing_deal_missing");
    if (article && !docsInputOutputFree) failures.push("pricing_input_output_not_zero");

    return {
      provider: "commandcode",
      id: model.id,
      label: model.label,
      verified,
      verification: {
        cliListed,
        explicitFreeId,
        pricingArticle: article?.id ?? null,
        docsInputOutputFree,
        failureType: verified ? null : failures[0],
        failures,
      },
      providerLimitsAdvertised: article ? extractCommandCodeLimits(article.text) : {},
    };
  });

  return {
    entries,
    diagnostics: {
      cliList: {
        ok: listOk,
        durationMs: listResult.durationMs,
        failureType: listOk ? null : classifyCommandFailure(listResult),
        diagnostic: listOk ? null : sanitizeDiagnostic(listResult.stderr || listResult.stdout),
      },
      pricingDocumentation: {
        ok: pricingOk,
        status: pricingResult.status,
        durationMs: pricingResult.durationMs,
        failureType: pricingOk ? null : pricingResult.errorType || `http_${pricingResult.status}`,
      },
      url: PRICING_URL,
    },
  };
}

function parseDevinTextRows(text) {
  const rows = new Map();
  for (const line of stripAnsi(text).split(/\r?\n/)) {
    const match = line.match(/^\s+([^\s]+)\s+(.+?)\s+\[([^\]]+)\]\s*$/);
    if (!match) continue;
    const [, id, label, bracket] = match;
    rows.set(id, {
      label: label.trim(),
      bracket: bracket.trim(),
      free: /(?:^|,\s*)Free(?:\s*,|\s*$)/.test(bracket),
    });
  }
  return rows;
}

function verifyDevin(textResult, jsonResult) {
  const textOk = Boolean(textResult.exitCode === 0 && !textResult.timedOut && textResult.stdout);
  const jsonOk = Boolean(jsonResult.exitCode === 0 && !jsonResult.timedOut && jsonResult.stdout);
  const textRows = textOk ? parseDevinTextRows(textResult.stdout) : new Map();
  let catalog = null;
  let jsonParseError = false;
  if (jsonOk) {
    try {
      catalog = JSON.parse(jsonResult.stdout);
    } catch {
      jsonParseError = true;
    }
  }

  const variants = [];
  let exactStandardRows = 0;
  let freeExactStandardRows = 0;
  let freeNonStandardRows = 0;
  let forbiddenFreeRows = 0;

  for (const family of catalog?.families || []) {
    for (const variant of family.variants || []) {
      if (!variant?.model_uid) continue;
      variants.push({ family, variant });
      const isExactStandard = isExactDevinStandardEmissionId(variant.model_uid);
      const isFree = String(variant.cost_tier || "").trim().toLowerCase() === "free";
      const forbidden = DEVIN_FORBIDDEN_RE.test(`${variant.model_uid} ${variant.label || ""} ${family.family_uid || ""}`);
      if (isExactStandard) exactStandardRows += 1;
      if (isFree && isExactStandard) freeExactStandardRows += 1;
      if (isFree && !isExactStandard) freeNonStandardRows += 1;
      if (isFree && forbidden) forbiddenFreeRows += 1;
    }
  }

  // Fail-closed: only the explicit standard emission IDs are candidates.
  const candidateIds = [...EXPECTED_DEVIN_STANDARD_IDS];

  const entries = candidateIds.map((id) => {
    const found = variants.find(({ variant }) => variant.model_uid === id);
    const family = found?.family;
    const variant = found?.variant;
    const exactStandardRow = isExactDevinStandardEmissionId(id) && Boolean(variant);
    const jsonFree = String(variant?.cost_tier || "").trim().toLowerCase() === "free";
    const textRow = textRows.get(id) || null;
    const textFree = Boolean(textRow?.free);
    const forbidden = DEVIN_FORBIDDEN_RE.test(`${id} ${variant?.label || ""} ${family?.family_uid || ""}`);
    const deepseekExcluded = !/deepseek/i.test(id);
    const verified = Boolean(exactStandardRow && jsonFree && textFree && !forbidden && deepseekExcluded);
    const failures = [];
    if (!textOk || !jsonOk || jsonParseError) failures.push("devin_model_catalog_unavailable");
    if (!variant) failures.push("devin_exact_standard_row_missing");
    if (variant && !exactStandardRow) failures.push("devin_row_not_exact_standard");
    if (variant && !jsonFree) failures.push("devin_json_row_not_free");
    if (!textRow) failures.push("devin_text_row_missing");
    if (textRow && !textFree) failures.push("devin_text_row_not_free");
    if (forbidden || !deepseekExcluded) failures.push("devin_forbidden_or_excluded_variant");

    return {
      provider: "devin",
      id,
      label: variant?.label || id,
      verified,
      verification: {
        exactStandardRow,
        jsonFree,
        textFree,
        forbiddenFreeVariantExcluded: forbidden,
        failureType: verified ? null : failures[0],
        failures,
      },
      providerLimitsAdvertised: variant ? {
        costTier: variant.cost_tier || null,
        maxContextTokens: variant.max_context_tokens ?? null,
        maxOutputTokens: variant.max_output_tokens ?? null,
      } : {},
    };
  });

  return {
    entries,
    diagnostics: {
      textCatalog: {
        ok: textOk,
        durationMs: textResult.durationMs,
        failureType: textOk ? null : classifyCommandFailure(textResult),
        diagnostic: textOk ? null : sanitizeDiagnostic(textResult.stderr || textResult.stdout),
      },
      jsonCatalog: {
        ok: Boolean(jsonOk && catalog && !jsonParseError),
        durationMs: jsonResult.durationMs,
        failureType: jsonParseError ? "invalid_json" : (jsonOk ? null : classifyCommandFailure(jsonResult)),
        diagnostic: jsonOk ? null : sanitizeDiagnostic(jsonResult.stderr || jsonResult.stdout),
      },
      counts: {
        exactStandardRows,
        freeExactStandardRows,
        freeNonStandardRowsExcluded: freeNonStandardRows,
        forbiddenFreeRowsExcluded: forbiddenFreeRows,
      },
      expectedStandardEmissionIds: [...EXPECTED_DEVIN_STANDARD_IDS],
    },
  };
}

function parseCommandCodeNdjson(stdout) {
  const events = [];
  const toolNames = new Set();
  const malformedLines = [];
  let result = null;
  stripAnsi(stdout).split(/\r?\n/).forEach((line, index) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed.type === "result") {
        result = parsed;
      } else if (parsed.type === "event") {
        events.push(parsed.event?.type || "event");
        const eventType = String(parsed.event?.type || "");
        if (/tool/i.test(eventType) || parsed.event?.toolName) {
          toolNames.add(String(parsed.event?.toolName || parsed.event?.type || "unknown_tool"));
        }
      }
    } catch {
      malformedLines.push(index + 1);
    }
  });
  return { result, events, toolNames: [...toolNames], malformedLines };
}

function baseProbeResult(status, extra = {}) {
  return {
    status,
    durationMs: null,
    failureType: null,
    exactOutput: false,
    toolUseDetected: false,
    ...extra,
  };
}

async function probeCommandCodeModel(id) {
  const args = [
    "-p", PROMPT,
    "--model", id,
    "--max-turns", "1",
    "--output-format", "json",
    "--no-session",
    "--skip-onboarding",
    "--safe-mode",
    "--no-skills",
    "--no-plugins",
    "--no-auto-update",
    "--permission-mode", "dont-ask",
  ];
  const result = await runProcess("cmd", args, {
    timeoutMs: PROBE_TIMEOUT_MS,
    cwd: EMPTY_WORKDIR,
    env: {
      COMMANDCODE_SKIP_UPDATES: "1",
      CMD_DISABLE_NOTICES: "1",
    },
    maxCaptureChars: 500_000,
  });
  const parsed = parseCommandCodeNdjson(result.stdout);
  const finalText = typeof parsed.result?.finalText === "string" ? parsed.result.finalText.trim() : "";
  const exactOutput = finalText === EXPECTED_OUTPUT;
  const toolUseDetected = parsed.toolNames.length > 0;
  const success = Boolean(
    result.exitCode === 0
    && !result.timedOut
    && parsed.result
    && parsed.result.subtype === "success"
    && exactOutput
    && parsed.malformedLines.length === 0
    && !toolUseDetected,
  );

  let failureType = null;
  if (!success) {
    if (toolUseDetected) failureType = "tool_use_detected";
    else if (result.exitCode !== 0 || result.timedOut || result.spawnError) failureType = classifyCommandFailure(result);
    else if (!parsed.result) failureType = "missing_result_frame";
    else if (parsed.result.subtype !== "success") failureType = `result_${parsed.result.subtype || "not_success"}`;
    else if (!exactOutput) failureType = "exact_output_mismatch";
    else failureType = "invalid_cli_output";
  }

  return baseProbeResult(success ? "pass" : "fail", {
    durationMs: result.durationMs,
    failureType,
    exactOutput,
    toolUseDetected,
    cliDurationMs: typeof parsed.result?.durationMs === "number" ? parsed.result.durationMs : null,
    outputLength: finalText.length,
    toolEventCount: parsed.toolNames.length,
    malformedOutputLines: parsed.malformedLines.length,
    diagnostic: success ? null : sanitizeDiagnostic(result.stderr),
  });
}

function inspectDevinExport(exportPath) {
  if (!fs.existsSync(exportPath)) return { present: false };
  let trajectory;
  try {
    trajectory = JSON.parse(fs.readFileSync(exportPath, "utf8"));
  } catch {
    return { present: true, parseError: true };
  }

  const generationModels = new Set();
  const stepModels = new Set();
  let toolCallCount = 0;
  let toolObservationCount = 0;
  let assistantStepCount = 0;

  for (const step of Array.isArray(trajectory?.steps) ? trajectory.steps : []) {
    const generationModel = step?.metadata?.generation_model || step?.extra?.generation_model;
    if (typeof generationModel === "string" && generationModel) {
      generationModels.add(generationModel);
      assistantStepCount += 1;
    }
    if (typeof step?.model_name === "string" && step.model_name) stepModels.add(step.model_name);
    if (Array.isArray(step?.tool_calls)) toolCallCount += step.tool_calls.length;
    if (Array.isArray(step?.observation?.results)) toolObservationCount += step.observation.results.length;
    if (step?.source === "assistant" && !generationModel) assistantStepCount += 1;
  }

  const actualModels = generationModels.size > 0 ? [...generationModels] : [...stepModels];
  return {
    present: true,
    parseError: false,
    agentModelName: typeof trajectory?.agent?.model_name === "string" ? trajectory.agent.model_name : null,
    actualModels,
    usedGenerationModels: generationModels.size > 0,
    toolCallCount,
    toolObservationCount,
    assistantStepCount,
  };
}

async function probeDevinModel(id) {
  const exportPath = path.join(EMPTY_WORKDIR, `devin-atif-${process.pid}-${randomUUID()}.json`);
  const args = [
    "--model", id,
    "--permission-mode", "normal",
    "--process-model", "in-process",
    "--respect-workspace-trust", "false",
    "--config", DEVIN_PROBE_CONFIG,
    "--export", exportPath,
    "-p", PROMPT,
  ];
  const result = await runProcess("devin", args, {
    timeoutMs: PROBE_TIMEOUT_MS,
    cwd: EMPTY_WORKDIR,
    stripEnv: ["DEVIN_MODEL", "DEVIN_PERMISSION_MODE"],
    maxCaptureChars: 500_000,
  });
  const exportInfo = inspectDevinExport(exportPath);
  try {
    fs.rmSync(exportPath, { force: true });
  } catch {}

  const output = stripAnsi(result.stdout).trim();
  const exactOutput = output === EXPECTED_OUTPUT;
  const toolUseDetected = Boolean((exportInfo.toolCallCount || 0) > 0 || (exportInfo.toolObservationCount || 0) > 0);
  const actualModels = exportInfo.actualModels || [];
  const observedForbiddenModel = actualModels.some((model) => DEVIN_FORBIDDEN_RE.test(model));
  const exactModelObserved = actualModels.length > 0 && actualModels.every((model) => model === id);
  const success = Boolean(
    result.exitCode === 0
    && !result.timedOut
    && exactOutput
    && exportInfo.present
    && !exportInfo.parseError
    && !toolUseDetected
    && exactModelObserved,
  );

  let failureType = null;
  if (!success) {
    if (result.exitCode !== 0 || result.timedOut || result.spawnError) failureType = classifyCommandFailure(result);
    else if (!exactOutput) failureType = "exact_output_mismatch";
    else if (!exportInfo.present) failureType = "missing_atif_export";
    else if (exportInfo.parseError) failureType = "invalid_atif_export";
    else if (toolUseDetected) failureType = "tool_use_detected";
    else if (actualModels.length === 0) failureType = "generation_model_missing";
    else if (observedForbiddenModel) failureType = "forbidden_fallback_detected";
    else if (!exactModelObserved) failureType = "generation_model_mismatch";
    else failureType = "invalid_cli_output";
  }

  return baseProbeResult(success ? "pass" : "fail", {
    durationMs: result.durationMs,
    failureType,
    exactOutput,
    toolUseDetected,
    outputLength: output.length,
    observedModels: actualModels,
    usesGenerationModels: Boolean(exportInfo.usedGenerationModels),
    toolCallCount: exportInfo.toolCallCount ?? 0,
    toolObservationCount: exportInfo.toolObservationCount ?? 0,
    diagnostic: success ? null : sanitizeDiagnostic(result.stderr),
  });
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
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => lane()));
  return output;
}

function prepareWorkspaceArtifacts() {
  fs.mkdirSync(EMPTY_WORKDIR, { recursive: true });
  const devinConfig = {
    auto_update: false,
    subagents_enabled: false,
    permissions: {
      allow: [],
      ask: [],
      deny: ["read", "write", "edit", "grep", "glob", "exec", "mcp__*"],
    },
    read_config_from: {
      agents_standard: false,
      cursor: false,
      windsurf: false,
      claude: false,
      copilot: false,
      codex: false,
      kiro: false,
      opencode: false,
      zed: false,
      cloud: false,
    },
  };
  fs.writeFileSync(DEVIN_PROBE_CONFIG, `${JSON.stringify(devinConfig, null, 2)}\n`, { mode: 0o600 });
}

function writeReport(reportPath, report) {
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  const temporary = `${reportPath}.tmp-${process.pid}`;
  fs.writeFileSync(temporary, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temporary, reportPath);
}

function summarizeEntries(entries) {
  return {
    candidates: entries.length,
    verified: entries.filter((entry) => entry.verified).length,
    probed: entries.filter((entry) => entry.probe?.status === "pass" || entry.probe?.status === "fail").length,
    passed: entries.filter((entry) => entry.probe?.status === "pass").length,
    failed: entries.filter((entry) => entry.probe?.status === "fail").length,
    notRun: entries.filter((entry) => entry.probe?.status === "not_run").length,
  };
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`[probe-additional] FAIL: ${error.message}`);
    process.exitCode = 2;
    return;
  }
  if (options.help) {
    process.stdout.write(usage());
    return;
  }

  const started = performance.now();
  prepareWorkspaceArtifacts();

  const [commandCodeList, pricingPage, devinText, devinJson] = await Promise.all([
    runProcess("cmd", ["--list-models"], { timeoutMs: VERIFY_TIMEOUT_MS, cwd: EMPTY_WORKDIR }),
    fetchText(PRICING_URL, VERIFY_TIMEOUT_MS),
    runProcess("devin", ["models"], { timeoutMs: VERIFY_TIMEOUT_MS, cwd: EMPTY_WORKDIR }),
    runProcess("devin", ["models", "list", "--format", "json"], { timeoutMs: VERIFY_TIMEOUT_MS, cwd: EMPTY_WORKDIR }),
  ]);

  const commandCode = verifyCommandCode(commandCodeList, pricingPage);
  const devin = verifyDevin(devinText, devinJson);
  const entries = [...commandCode.entries, ...devin.entries];

  const commandCodeZdrBlocked = /^(1|true|yes)$/i.test(process.env.CMD_ZDR || "");
  const verifiedEntries = entries.filter((entry) => entry.verified);

  if (!options.verifyOnly) {
    const probeResults = await mapLimit(verifiedEntries, PROBE_CONCURRENCY, async (entry) => {
      if (entry.provider === "commandcode" && commandCodeZdrBlocked) {
        return [entry, baseProbeResult("not_run", { failureType: "zdr_incompatible_free_provider" })];
      }
      const probe = entry.provider === "commandcode"
        ? await probeCommandCodeModel(entry.id)
        : await probeDevinModel(entry.id);
      return [entry, probe];
    });
    const byEntry = new Map(probeResults);
    for (const entry of entries) {
      if (byEntry.has(entry)) {
        entry.probe = byEntry.get(entry);
      } else {
        entry.probe = baseProbeResult("not_run", { failureType: entry.verified ? "not_probed" : "verification_failed" });
      }
    }
  } else {
    for (const entry of entries) {
      entry.probe = baseProbeResult("not_run", { failureType: "verify_only" });
    }
  }

  const finishedMs = Math.round(performance.now() - started);
  const summary = summarizeEntries(entries);
  const report = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    durationMs: finishedMs,
    constraints: {
      prompt: PROMPT,
      expectedOutput: EXPECTED_OUTPUT,
      oneInferencePerVerifiedModel: true,
      noRetries: true,
      concurrentProbes: !options.verifyOnly,
      probeConcurrency: PROBE_CONCURRENCY,
      probeTimeoutMs: PROBE_TIMEOUT_MS,
      verificationTimeoutMs: VERIFY_TIMEOUT_MS,
      deepseekExcluded: true,
      devinExpectedStandardEmissionIds: [...EXPECTED_DEVIN_STANDARD_IDS],
      devinForbiddenVariantsExcluded: ["ultrafast", "lightning", "fusion", "cloud", "paid", "deepseek", "priority", "fast"],
      rawCliOutputRecorded: false,
      authTokensOrUserConfigRecorded: false,
      commandCodeToolEventsChecked: true,
      devinAtifModelAndToolUseChecked: true,
      tokenUsageRecorded: false,
    },
    verification: {
      commandcode: commandCode.diagnostics,
      devin: devin.diagnostics,
    },
    summary,
    results: entries,
  };

  writeReport(options.out, report);

  const relativeReport = path.relative(ROOT, options.out) || path.basename(options.out);
  for (const entry of entries) {
    const state = entry.probe.status === "pass" ? "PASS" : entry.probe.status === "fail" ? "FAIL" : "SKIP";
    const reason = entry.probe.status === "pass"
      ? `${entry.probe.durationMs}ms`
      : ((!entry.verified && entry.verification.failureType) || entry.probe.failureType || "unknown");
    console.log(`[probe-additional] ${state} ${entry.provider} ${entry.id} ${reason}`);
  }
  console.log(`[probe-additional] verified ${summary.verified}/${summary.candidates}; passed ${summary.passed}/${summary.probed}; report ${relativeReport}`);

  const hasFailure = entries.some((entry) => !entry.verified || entry.probe.status !== "pass");
  if (!options.verifyOnly && hasFailure) process.exitCode = 1;
  if (options.verifyOnly && entries.some((entry) => !entry.verified)) process.exitCode = 1;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain || process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`[probe-additional] FAIL: ${sanitizeDiagnostic(error.stack || error.message) || "unexpected error"}`);
    process.exitCode = 2;
  });
}
