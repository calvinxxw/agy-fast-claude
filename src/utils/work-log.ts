// Per-session work log of apply_edits and run_checks calls.
//
// context-mode journals native Edit/Write/Bash calls for its session resume, but it only
// records an MCP tool call when the result is over 4 KB, and agy-fast results never are.
// Without this log, files edited through apply_edits and checks run through run_checks
// would vanish from the model's view after a compaction. The PostToolUse hook
// (src/work-log-hook.ts) appends one JSON line per call; the SessionStart hook renders
// the log back after `compact` / `resume`.
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { defaultCacheDir } from "./claude-host.js";

export const WORK_LOG_TOOL_RE = /^mcp__plugin_agy-fast_[^_]+__(apply_edits|run_checks)$/;

const MAX_LOG_BYTES = 256 * 1024;
const MAX_RENDER_BYTES = 900;
const MAX_LISTED_FILES = 15;
const MAX_LISTED_CHECKS = 6;
const MAX_CMD_CHARS = 80;
const STALE_MS = 7 * 24 * 60 * 60 * 1000;

export interface EditEntry {
  t: number;
  tool: "apply_edits";
  files: string[];
  verify?: string;
}

export interface CheckEntry {
  t: number;
  tool: "run_checks";
  summary: string;
  checks: { command: string; status: string }[];
}

export type WorkLogEntry = EditEntry | CheckEntry;

export interface WorkLogHookPayload {
  session_id?: unknown;
  cwd?: unknown;
  hook_event_name?: unknown;
  tool_name?: unknown;
  tool_input?: unknown;
  tool_response?: unknown;
  error?: unknown;
}

export function isWorkLogEnabled(env: NodeJS.ProcessEnv): boolean {
  const v = (env.AGY_FAST_WORK_LOG ?? "").trim().toLowerCase();
  return !(v === "off" || v === "0" || v === "false");
}

export function resolveWorkLogDir(env: NodeJS.ProcessEnv): string {
  const explicit = env.AGY_FAST_WORK_LOG_DIR?.trim();
  if (explicit) return path.resolve(explicit);
  // Same base as spill files: AGY_FAST_CACHE_DIR (or our own CLAUDE_PLUGIN_DATA via defaultCacheDir).
  const cache = env.AGY_FAST_CACHE_DIR?.trim() || defaultCacheDir(env);
  if (cache) return path.join(path.resolve(cache), "work-log");
  return path.join(os.homedir(), ".claude", "cache", "agy-fast", "work-log");
}

/** Session ids become file names: keep a safe subset, never an empty or dotted name. */
export function workLogFile(dir: string, sessionId: string): string | null {
  const safe = sessionId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 128);
  return safe ? path.join(dir, `${safe}.jsonl`) : null;
}

/** Text of a tool result in any shape Claude Code hands to hooks. */
export function responseText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(responseText).join("");
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    if (typeof obj.text === "string") return obj.text;
    if (Array.isArray(obj.content)) return responseText(obj.content);
    if (typeof obj.result === "string") return obj.result;
  }
  return "";
}

function asObject(value: unknown): Record<string, unknown> | null {
  if (typeof value === "string") {
    try {
      return asObject(JSON.parse(value));
    } catch {
      return null;
    }
  }
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value) as unknown;
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function entryPath(entry: Record<string, unknown>): string | null {
  for (const key of ["path", "file_path"]) {
    const v = entry[key];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return null;
}

function clip(text: string, max: number): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length <= max ? oneLine : `${oneLine.slice(0, max - 3)}...`;
}

function fileKey(filePath: string): string {
  const normalized = path.normalize(filePath);
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function dedupePaths(paths: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of paths) {
    const k = fileKey(p);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(p);
  }
  return out;
}

function resolveFilePath(p: string, baseCwd: string): string {
  return baseCwd ? path.resolve(baseCwd, p) : p;
}

/** The log entry for one hook call, or null when the call changed nothing worth keeping. */
export function buildWorkLogEntry(payload: WorkLogHookPayload, now = Date.now()): WorkLogEntry | null {
  const toolName = typeof payload.tool_name === "string" ? payload.tool_name : "";
  const match = WORK_LOG_TOOL_RE.exec(toolName);
  if (!match) return null;
  const input = asObject(payload.tool_input) ?? {};
  const text = responseText(payload.tool_response) || responseText(payload.error);

  if (match[1] === "apply_edits") {
    if (input.dryRun === true) return null;
    const fullMatch = /(?:^|\n)Applied edits to (\d+) file/.exec(text);
    const partialMatch = /(?:^|\n)Partial edit applied \((\d+)\/\d+ file/.exec(text);
    const writtenCount = fullMatch
      ? Number(fullMatch[1])
      : partialMatch
        ? Number(partialMatch[1])
        : 0;
    if (writtenCount <= 0) return null;

    const baseCwd =
      (typeof input.cwd === "string" && input.cwd.trim()) ||
      (typeof payload.cwd === "string" && payload.cwd) ||
      "";
    const raw = asArray(input.edits).map(asObject).filter((e): e is Record<string, unknown> => e !== null);
    if (raw.length === 0) raw.push(input);
    const inputFiles = dedupePaths(
      raw
        .map(entryPath)
        .filter((p): p is string => p !== null)
        .map((p) => resolveFilePath(p, baseCwd)),
    );

    const unchangedKeys = new Set<string>();
    for (const m of text.matchAll(/(?:^|\n)- ([^\n]+?): unchanged \(no-op/g)) {
      const p = m[1]?.trim();
      if (p) unchangedKeys.add(fileKey(resolveFilePath(p, baseCwd)));
    }

    let files: string[];
    if (partialMatch) {
      const appliedSection = /(?:^|\n)Applied:\n([\s\S]*?)(?:\n\n|$)/.exec(text)?.[1] ?? "";
      const parsedApplied: string[] = [];
      for (const line of appliedSection.split("\n")) {
        const m = /^- (.+?): (?:created|updated)\b/.exec(line);
        if (m?.[1]) parsedApplied.push(resolveFilePath(m[1].trim(), baseCwd));
      }
      const listOmitted =
        /(?:^|\n)Applied: [^\n]*list omitted/i.test(text) ||
        /\n\.\.\. \(\+\d+ more applied file\(s\) omitted\b/.test(text);
      if (!listOmitted && parsedApplied.length > 0) {
        files = dedupePaths(parsedApplied);
      } else {
        const failedSection = /(?:^|\n)Failed [^\n]*:\n([\s\S]*?)(?:\n\n|$)/.exec(text)?.[1] ?? "";
        const failedKeys = new Set<string>();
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
      const filtered = unchangedKeys.size > 0
        ? inputFiles.filter((f) => !unchangedKeys.has(fileKey(f)))
        : inputFiles;
      files = filtered.length > 0 ? filtered : inputFiles;
      if (files.length === 0) {
        const parsed: string[] = [];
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
  const commands = asArray(input.commands)
    .map((item): { command: string; name?: string } | null => {
      if (typeof item === "string" && item.trim()) return { command: item };
      const obj = asObject(item);
      if (obj && typeof obj.command === "string" && obj.command.trim()) {
        const name = typeof obj.name === "string" && obj.name.trim() ? obj.name.trim() : undefined;
        return name ? { command: obj.command, name } : { command: obj.command };
      }
      return null;
    })
    .filter((c): c is { command: string; name?: string } => c !== null);
  // Truncated output can drop a check's line; an all-pass header still settles its status.
  const allPassed = /^Checks: (\d+)\/\1 passed/.test(summary);
  const checks = commands.map((c, i) => {
    const name = c.name || `check-${i + 1}`;
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const badge = new RegExp(`\\[(PASS|FAIL|TIMEOUT|ERROR|NOT RUN)\\b[^\\]\\n]*\\] ${escaped}(?:\\s|$)`).exec(text);
    return { command: clip(c.command, MAX_CMD_CHARS), status: badge?.[1] ?? (allPassed ? "PASS" : "?") };
  });
  return { t: now, tool: "run_checks", summary, checks };
}

export async function appendWorkLogEntry(file: string, entry: WorkLogEntry): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const size = await fs.stat(file).then((s) => s.size, () => 0);
  if (size > MAX_LOG_BYTES) return;
  await fs.appendFile(file, `${JSON.stringify(entry)}\n`, "utf8");
}

export async function readWorkLog(file: string): Promise<WorkLogEntry[]> {
  const raw = await fs.readFile(file, "utf8").catch(() => "");
  const out: WorkLogEntry[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line) as WorkLogEntry;
      if (parsed && (parsed.tool === "apply_edits" || parsed.tool === "run_checks")) out.push(parsed);
    } catch {
      // A torn last line from a killed hook is skipped.
    }
  }
  return out;
}

function relativeTo(file: string, cwd: string | undefined): string {
  if (!cwd) return file;
  const rel = path.relative(cwd, file);
  return rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel.split(path.sep).join("/") : file;
}

/** A compact summary of the log for SessionStart, or "" when there is nothing to show. */
export function renderWorkLog(entries: WorkLogEntry[], cwd?: string): string {
  const fileLast = new Map<string, string>();
  const checkLast = new Map<string, string>();
  let lastVerify: string | undefined;
  let lastSummary: string | undefined;
  for (const e of entries) {
    if (e.tool === "apply_edits") {
      for (const f of e.files) {
        const k = fileKey(f);
        fileLast.delete(k);
        fileLast.set(k, f);
      }
      // Newer unverified edits supersede any earlier apply_edits verify outcome (PASS or FAIL).
      lastVerify = e.verify;
    } else {
      lastSummary = e.summary;
      for (const c of e.checks) {
        checkLast.delete(c.command);
        checkLast.set(c.command, c.status);
      }
      const allPassed =
        /^Checks: (\d+)\/\1 passed/.test(e.summary) &&
        e.checks.every((c) => c.status === "PASS");
      if (allPassed && lastVerify && lastVerify !== "PASS") {
        lastVerify = undefined;
      }
    }
  }
  if (fileLast.size === 0 && checkLast.size === 0 && !lastSummary) return "";

  const lines = ["[agy-fast work log for this session, from before the context was reset]"];
  if (fileLast.size > 0) {
    const files = [...fileLast.values()].reverse().map((f) => relativeTo(f, cwd));
    const shown = files.slice(0, MAX_LISTED_FILES).join(", ");
    const more = files.length > MAX_LISTED_FILES ? ` (+${files.length - MAX_LISTED_FILES} more)` : "";
    lines.push(
      `Edited with apply_edits (${files.length}, newest first): ${shown}${more}` +
        (lastVerify ? `; last verify: ${lastVerify}` : ""),
    );
  }
  if (checkLast.size > 0) {
    // Failures first, newest first within each group.
    const all = [...checkLast.entries()].reverse();
    const ordered = [...all.filter(([, s]) => s !== "PASS"), ...all.filter(([, s]) => s === "PASS")];
    const shown = ordered.slice(0, MAX_LISTED_CHECKS).map(([cmd, s]) => `${s} \`${cmd}\``);
    const more = ordered.length > MAX_LISTED_CHECKS ? ` (+${ordered.length - MAX_LISTED_CHECKS} more)` : "";
    lines.push(`run_checks, latest result per command: ${shown.join("; ")}${more}`);
  } else if (lastSummary) {
    lines.push(`Last run_checks: ${lastSummary}`);
  }
  let text = lines.join("\n");
  if (Buffer.byteLength(text, "utf8") > MAX_RENDER_BYTES) {
    let cut = text.slice(0, MAX_RENDER_BYTES);
    while (Buffer.byteLength(cut, "utf8") > MAX_RENDER_BYTES - 3) cut = cut.slice(0, -1);
    text = `${cut}...`;
  }
  return text;
}

/** Drop logs untouched for a week; best effort, never throws. */
export async function pruneWorkLogs(dir: string, now = Date.now()): Promise<void> {
  try {
    for (const name of await fs.readdir(dir)) {
      if (!name.endsWith(".jsonl")) continue;
      const file = path.join(dir, name);
      const stat = await fs.stat(file).catch(() => null);
      if (stat && now - stat.mtimeMs > STALE_MS) await fs.rm(file, { force: true }).catch(() => {});
    }
  } catch {
    // Missing directory: nothing to prune.
  }
}
