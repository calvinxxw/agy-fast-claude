// agy-fast PostToolUse work-log Hook (bundled zero-dependency ESM)


// src/utils/claude-host.ts
import os from "node:os";
import path from "node:path";
var DEFAULT_INLINE_MAX_BYTES = 3800;
var MAX_INLINE_MAX_BYTES = 8800;
var MIN_INLINE_MAX_BYTES = 2e3;
var ALWAYS_LOAD_DEFAULT = Object.freeze(["apply_edits", "run_checks"]);
function resolveInlineMaxBytes(env = process.env) {
  const raw = env.AGY_FAST_INLINE_MAX_BYTES?.trim();
  if (raw) {
    const n = Number(raw);
    if (Number.isFinite(n)) {
      return Math.max(MIN_INLINE_MAX_BYTES, Math.min(MAX_INLINE_MAX_BYTES, Math.trunc(n)));
    }
  }
  return DEFAULT_INLINE_MAX_BYTES;
}
function homeDir(env) {
  const fromEnv = process.platform === "win32" ? env.USERPROFILE || env.HOME : env.HOME || env.USERPROFILE;
  if (fromEnv && fromEnv.trim()) return fromEnv.trim();
  try {
    return os.homedir();
  } catch {
    return "";
  }
}
function isUsableAbsolute(p) {
  return typeof p === "string" && p.trim() !== "" && !p.includes("${") && path.isAbsolute(p.trim());
}
function isOwnPluginDataDir(p) {
  const base = path.basename(path.resolve(p));
  return /agy-fast/i.test(base);
}
function defaultCacheDir(env = process.env) {
  const data = env.CLAUDE_PLUGIN_DATA?.trim();
  if (isUsableAbsolute(data) && isOwnPluginDataDir(data)) return data;
  const home = homeDir(env);
  return home ? path.join(home, ".claude", "cache", "agy-fast") : void 0;
}
function applyClaudeCodeEnvDefaults(env = process.env) {
  if (!isUsableAbsolute(env.AGY_FAST_CACHE_DIR)) {
    const dir = defaultCacheDir(env);
    if (dir) env.AGY_FAST_CACHE_DIR = dir;
    else delete env.AGY_FAST_CACHE_DIR;
  }
}
function resolveHostTerms(env = process.env) {
  const inlineMaxBytes = resolveInlineMaxBytes(env);
  const capLabel = `${(inlineMaxBytes / 1e3).toFixed(1)}KB`;
  const rangedReadAdvice = "parallel Read(offset, limit) of ~120-200 lines (ranged Read bypasses context-mode's 4KB cap)";
  return {
    inlineMaxBytes,
    capLabel,
    rangedRead: "Read(offset, limit)",
    shell: "Bash",
    cwdNote: "cwd defaults to the project root; set it for paths outside",
    bulkReadAdvice: `For more known lines, use ${rangedReadAdvice}.`,
    sliceTruncationTip: `
[tip: inline output is capped at ${capLabel}; read the rest with ${rangedReadAdvice}]`
  };
}
var HOST_TERMS = resolveHostTerms();

// src/utils/work-log.ts
import { promises as fs } from "node:fs";
import os2 from "node:os";
import path2 from "node:path";
var WORK_LOG_TOOL_RE = /^mcp__plugin_agy-fast_[^_]+__(apply_edits|run_checks)$/;
var MAX_LOG_BYTES = 256 * 1024;
var MAX_CMD_CHARS = 80;
var STALE_MS = 7 * 24 * 60 * 60 * 1e3;
function isWorkLogEnabled(env) {
  const v = (env.AGY_FAST_WORK_LOG ?? "").trim().toLowerCase();
  return !(v === "off" || v === "0" || v === "false");
}
function resolveWorkLogDir(env) {
  const explicit = env.AGY_FAST_WORK_LOG_DIR?.trim();
  if (explicit) return path2.resolve(explicit);
  const cache = env.AGY_FAST_CACHE_DIR?.trim() || defaultCacheDir(env);
  if (cache) return path2.join(path2.resolve(cache), "work-log");
  return path2.join(os2.homedir(), ".claude", "cache", "agy-fast", "work-log");
}
function workLogFile(dir, sessionId) {
  const safe = sessionId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 128);
  return safe ? path2.join(dir, `${safe}.jsonl`) : null;
}
function responseText(value) {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(responseText).join("");
  if (value && typeof value === "object") {
    const obj = value;
    if (typeof obj.text === "string") return obj.text;
    if (Array.isArray(obj.content)) return responseText(obj.content);
    if (typeof obj.result === "string") return obj.result;
  }
  return "";
}
function asObject(value) {
  if (typeof value === "string") {
    try {
      return asObject(JSON.parse(value));
    } catch {
      return null;
    }
  }
  return value && typeof value === "object" && !Array.isArray(value) ? value : null;
}
function asArray(value) {
  if (Array.isArray(value)) return value;
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}
function entryPath(entry) {
  for (const key of ["path", "file_path"]) {
    const v = entry[key];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return null;
}
function clip(text, max) {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length <= max ? oneLine : `${oneLine.slice(0, max - 3)}...`;
}
function fileKey(filePath) {
  const normalized = path2.normalize(filePath);
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}
function dedupePaths(paths) {
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  for (const p of paths) {
    const k = fileKey(p);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(p);
  }
  return out;
}
function resolveFilePath(p, baseCwd) {
  return baseCwd ? path2.resolve(baseCwd, p) : p;
}
function buildWorkLogEntry(payload, now = Date.now()) {
  const toolName = typeof payload.tool_name === "string" ? payload.tool_name : "";
  const match = WORK_LOG_TOOL_RE.exec(toolName);
  if (!match) return null;
  const input = asObject(payload.tool_input) ?? {};
  const text = responseText(payload.tool_response) || responseText(payload.error);
  if (match[1] === "apply_edits") {
    if (input.dryRun === true) return null;
    const fullMatch = /(?:^|\n)Applied edits to (\d+) file/.exec(text);
    const partialMatch = /(?:^|\n)Partial edit applied \((\d+)\/\d+ file/.exec(text);
    const writtenCount = fullMatch ? Number(fullMatch[1]) : partialMatch ? Number(partialMatch[1]) : 0;
    if (writtenCount <= 0) return null;
    const baseCwd = typeof input.cwd === "string" && input.cwd.trim() || typeof payload.cwd === "string" && payload.cwd || "";
    const raw = asArray(input.edits).map(asObject).filter((e) => e !== null);
    if (raw.length === 0) raw.push(input);
    const inputFiles = dedupePaths(
      raw.map(entryPath).filter((p) => p !== null).map((p) => resolveFilePath(p, baseCwd))
    );
    const unchangedKeys = /* @__PURE__ */ new Set();
    for (const m of text.matchAll(/(?:^|\n)- ([^\n]+?): unchanged \(no-op/g)) {
      const p = m[1]?.trim();
      if (p) unchangedKeys.add(fileKey(resolveFilePath(p, baseCwd)));
    }
    let files;
    if (partialMatch) {
      const appliedSection = /(?:^|\n)Applied:\n([\s\S]*?)(?:\n\n|$)/.exec(text)?.[1] ?? "";
      const parsedApplied = [];
      for (const line of appliedSection.split("\n")) {
        const m = /^- (.+?): (?:created|updated)\b/.exec(line);
        if (m?.[1]) parsedApplied.push(resolveFilePath(m[1].trim(), baseCwd));
      }
      const listOmitted = /(?:^|\n)Applied: [^\n]*list omitted/i.test(text) || /\n\.\.\. \(\+\d+ more applied file\(s\) omitted\b/.test(text);
      if (!listOmitted && parsedApplied.length > 0) {
        files = dedupePaths(parsedApplied);
      } else {
        const failedSection = /(?:^|\n)Failed [^\n]*:\n([\s\S]*?)(?:\n\n|$)/.exec(text)?.[1] ?? "";
        const failedKeys = /* @__PURE__ */ new Set();
        for (const line of failedSection.split("\n")) {
          const m = /^- (.+?)(?: hunk #\d+)?: /.exec(line);
          if (m?.[1] && !/^edits\[\d+\]/.test(m[1])) {
            failedKeys.add(fileKey(resolveFilePath(m[1].trim(), baseCwd)));
          }
        }
        const fallback = inputFiles.filter((f) => {
          const k = fileKey(f);
          return !failedKeys.has(k) && !unchangedKeys.has(k);
        });
        files = dedupePaths([...parsedApplied, ...fallback]);
      }
    } else {
      const filtered = unchangedKeys.size > 0 ? inputFiles.filter((f) => !unchangedKeys.has(fileKey(f))) : inputFiles;
      files = filtered.length > 0 ? filtered : inputFiles;
      if (files.length === 0) {
        const parsed = [];
        for (const m of text.matchAll(/(?:^|\n)- ([^\n]+?): (?:created|updated)\b/g)) {
          if (m[1]) parsed.push(resolveFilePath(m[1].trim(), baseCwd));
        }
        files = dedupePaths(parsed);
      }
    }
    if (files.length === 0) return null;
    const verify = /(?:^|\n)Verify \[(PASS|FAIL|TIMEOUT|ERROR)\b/.exec(text)?.[1];
    return verify ? { t: now, tool: "apply_edits", files, verify } : { t: now, tool: "apply_edits", files };
  }
  const summary = /(?:^|\n)(Checks: [^\n]*)/.exec(text)?.[1]?.replace(/ \(wall: \d+ms\)$/, "");
  if (!summary) return null;
  const commands = asArray(input.commands).map((item) => {
    if (typeof item === "string" && item.trim()) return { command: item };
    const obj = asObject(item);
    if (obj && typeof obj.command === "string" && obj.command.trim()) {
      const name = typeof obj.name === "string" && obj.name.trim() ? obj.name.trim() : void 0;
      return name ? { command: obj.command, name } : { command: obj.command };
    }
    return null;
  }).filter((c) => c !== null);
  const allPassed = /^Checks: (\d+)\/\1 passed/.test(summary);
  const checks = commands.map((c, i) => {
    const name = c.name || `check-${i + 1}`;
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const badge = new RegExp(`\\[(PASS|FAIL|TIMEOUT|ERROR|NOT RUN)\\b[^\\]\\n]*\\] ${escaped}(?:\\s|$)`).exec(text);
    return { command: clip(c.command, MAX_CMD_CHARS), status: badge?.[1] ?? (allPassed ? "PASS" : "?") };
  });
  return { t: now, tool: "run_checks", summary, checks };
}
async function appendWorkLogEntry(file, entry) {
  await fs.mkdir(path2.dirname(file), { recursive: true });
  const size = await fs.stat(file).then((s) => s.size, () => 0);
  if (size > MAX_LOG_BYTES) return;
  await fs.appendFile(file, `${JSON.stringify(entry)}
`, "utf8");
}

// src/work-log-hook.ts
var MAX_STDIN_BYTES = 1024 * 1024;
function readStdin(timeoutMs = 2e3) {
  return new Promise((resolve) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    const endsWithCloseBrace = (buf) => {
      for (let i = buf.length - 1; i >= 0; i--) {
        const b = buf[i];
        if (b === 32 || b === 9 || b === 10 || b === 13) continue;
        return b === 125;
      }
      return false;
    };
    const hasCompleteJsonObject = () => {
      const text = Buffer.concat(chunks).toString("utf8").trim();
      if (!text.startsWith("{") || !text.endsWith("}")) return false;
      try {
        const parsed = JSON.parse(text);
        return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed);
      } catch {
        return false;
      }
    };
    const onData = (chunk) => {
      if (settled) return;
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      if (total + buf.length > MAX_STDIN_BYTES) {
        chunks.push(buf.subarray(0, Math.max(0, MAX_STDIN_BYTES - total)));
        total = MAX_STDIN_BYTES;
        finish();
        return;
      }
      chunks.push(buf);
      total += buf.length;
      if (endsWithCloseBrace(buf) && hasCompleteJsonObject()) {
        finish();
      }
    };
    const onEnd = () => finish();
    const onError = () => finish();
    const ignoreLateError = () => {
    };
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      process.stdin.off("data", onData);
      process.stdin.off("end", onEnd);
      process.stdin.off("close", onEnd);
      process.stdin.off("error", onError);
      process.stdin.on("error", ignoreLateError);
      process.stdin.pause();
      if (typeof process.stdin.unref === "function") {
        process.stdin.unref();
      }
      resolve(Buffer.concat(chunks).toString("utf8"));
    };
    const timer = setTimeout(finish, timeoutMs);
    timer.unref();
    process.stdin.on("data", onData);
    process.stdin.on("end", onEnd);
    process.stdin.on("close", onEnd);
    process.stdin.on("error", onError);
  });
}
async function main() {
  try {
    applyClaudeCodeEnvDefaults(process.env);
    if (!isWorkLogEnabled(process.env)) return;
    const payload = JSON.parse(await readStdin());
    const sessionId = typeof payload.session_id === "string" ? payload.session_id : "";
    const file = workLogFile(resolveWorkLogDir(process.env), sessionId);
    const entry = file ? buildWorkLogEntry(payload) : null;
    if (file && entry) await appendWorkLogEntry(file, entry);
  } catch {
  }
}
void main().finally(() => process.exit(0));
