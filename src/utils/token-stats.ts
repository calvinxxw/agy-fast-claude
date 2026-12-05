// Byte accounting for agy-fast tool calls: how much output each call produced before agy-fast
// fitted it to the inline budget ("raw") versus what was actually returned to the model ("sent").
//
// The MCP server appends one JSON line per tool call to <cache>/stats.jsonl; `--stats` renders
// the totals. Recording is fail-open and never touches the tool result itself.
// Disable with AGY_FAST_STATS=off; relocate with AGY_FAST_STATS_DIR.
import fsSync, { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { defaultCacheDir } from "./claude-host.js";

export const STATS_FILE = "stats.jsonl";
export const STATS_OLD_FILE = "stats.old.jsonl";
const MAX_STATS_BYTES = 2 * 1024 * 1024;
const BYTES_PER_TOKEN = 4;

export interface StatsEntry {
  t: number;
  tool: string;
  raw: number;
  sent: number;
  err?: boolean;
}

export function isStatsEnabled(env: NodeJS.ProcessEnv): boolean {
  const v = (env.AGY_FAST_STATS ?? "").trim().toLowerCase();
  return !(v === "off" || v === "0" || v === "false");
}

export function resolveStatsDir(env: NodeJS.ProcessEnv): string {
  const explicit = env.AGY_FAST_STATS_DIR?.trim();
  if (explicit) return path.resolve(explicit);
  const cache = env.AGY_FAST_CACHE_DIR?.trim() || defaultCacheDir(env);
  if (cache) return path.resolve(cache);
  return path.join(os.homedir(), ".claude", "cache", "agy-fast");
}

function claudeConfigDir(env: NodeJS.ProcessEnv): string | undefined {
  const configured = env.CLAUDE_CONFIG_DIR?.trim();
  if (configured && path.isAbsolute(configured)) return configured;
  const home =
    (process.platform === "win32" ? env.USERPROFILE || env.HOME : env.HOME || env.USERPROFILE)?.trim() ||
    os.homedir();
  return home ? path.join(home, ".claude") : undefined;
}

/**
 * Directory `--stats` reads. Run from a terminal, Claude Code's CLAUDE_PLUGIN_DATA is unset, so
 * resolveStatsDir would point at the fallback cache while the server recorded into the plugin data
 * dir. Call this BEFORE applyClaudeCodeEnvDefaults. Order: AGY_FAST_STATS_DIR, a user-set
 * AGY_FAST_CACHE_DIR, our own CLAUDE_PLUGIN_DATA, then the most recently written
 * <config>/plugins/data/*agy-fast*\/stats.jsonl, else resolveStatsDir.
 */
export function resolveStatsReportDir(env: NodeJS.ProcessEnv): string {
  if (env.AGY_FAST_STATS_DIR?.trim() || env.AGY_FAST_CACHE_DIR?.trim()) return resolveStatsDir(env);
  const own = defaultCacheDir(env);
  if (own && env.CLAUDE_PLUGIN_DATA?.trim() && path.resolve(own) === path.resolve(env.CLAUDE_PLUGIN_DATA.trim())) {
    return path.resolve(own);
  }
  const config = claudeConfigDir(env);
  if (config) {
    const dataRoot = path.join(config, "plugins", "data");
    let best: { dir: string; mtime: number } | undefined;
    let names: string[] = [];
    try {
      names = fsSync.readdirSync(dataRoot);
    } catch {
      names = [];
    }
    for (const name of names) {
      if (!/agy-fast/i.test(name)) continue;
      const dir = path.join(dataRoot, name);
      try {
        const mtime = fsSync.statSync(path.join(dir, STATS_FILE)).mtimeMs;
        if (!best || mtime > best.mtime) best = { dir, mtime };
      } catch {
        // no stats file in this dir
      }
    }
    if (best) return best.dir;
  }
  return resolveStatsDir(env);
}

/** The entry for one call; raw never drops below sent (a tip or footer can make sent larger). */
export function buildStatsEntry(
  tool: string,
  text: string,
  rawBytes: number | undefined,
  isError: boolean,
  now = Date.now(),
): StatsEntry {
  const sent = Buffer.byteLength(text, "utf8");
  const raw =
    typeof rawBytes === "number" && Number.isFinite(rawBytes) && rawBytes > sent
      ? Math.trunc(rawBytes)
      : sent;
  const entry: StatsEntry = { t: now, tool, raw, sent };
  if (isError) entry.err = true;
  return entry;
}

/**
 * Synchronous on purpose: the server calls process.exit as soon as stdin closes, which would
 * drop a pending async write. One ~80-byte append per call is negligible.
 */
export function appendStatsEntry(dir: string, entry: StatsEntry): void {
  try {
    fsSync.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, STATS_FILE);
    try {
      if (fsSync.statSync(file).size > MAX_STATS_BYTES) {
        fsSync.renameSync(file, path.join(dir, STATS_OLD_FILE));
      }
    } catch {
      // No file yet.
    }
    fsSync.appendFileSync(file, `${JSON.stringify(entry)}\n`, "utf8");
  } catch {
    // Fail open: stats must never affect a tool call.
  }
}

export function parseStatsLines(text: string): StatsEntry[] {
  const out: StatsEntry[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const j = JSON.parse(line) as Partial<StatsEntry>;
      if (
        typeof j.t === "number" &&
        typeof j.tool === "string" &&
        typeof j.raw === "number" &&
        typeof j.sent === "number"
      ) {
        out.push({ t: j.t, tool: j.tool, raw: j.raw, sent: j.sent, err: j.err === true });
      }
    } catch {
      // Skip a torn line.
    }
  }
  return out;
}

export async function readStatsEntries(dir: string): Promise<StatsEntry[]> {
  const entries: StatsEntry[] = [];
  for (const name of [STATS_OLD_FILE, STATS_FILE]) {
    try {
      entries.push(...parseStatsLines(await fs.readFile(path.join(dir, name), "utf8")));
    } catch {
      // Missing file.
    }
  }
  return entries;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function pct(saved: number, raw: number): string {
  return raw > 0 ? `${((saved / raw) * 100).toFixed(1)}%` : "0.0%";
}

interface Totals {
  calls: number;
  raw: number;
  sent: number;
}

function addTo(map: Map<string, Totals>, key: string, e: StatsEntry): void {
  const cur = map.get(key) ?? { calls: 0, raw: 0, sent: 0 };
  cur.calls++;
  cur.raw += e.raw;
  cur.sent += e.sent;
  map.set(key, cur);
}

function startOfLocalDay(now: number): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** Plain-text report of the bytes agy-fast kept out of the conversation. */
export function renderStatsReport(entries: StatsEntry[], now = Date.now()): string {
  if (entries.length === 0) {
    return "agy-fast stats: no tool calls recorded yet.\n";
  }
  const all: Totals = { calls: 0, raw: 0, sent: 0 };
  const today: Totals = { calls: 0, raw: 0, sent: 0 };
  const byTool = new Map<string, Totals>();
  const dayStart = startOfLocalDay(now);
  let first = Infinity;
  for (const e of entries) {
    all.calls++;
    all.raw += e.raw;
    all.sent += e.sent;
    if (e.t >= dayStart) {
      today.calls++;
      today.raw += e.raw;
      today.sent += e.sent;
    }
    if (e.t < first) first = e.t;
    addTo(byTool, e.tool, e);
  }

  const row = (label: string, x: Totals): string => {
    const saved = x.raw - x.sent;
    return `  ${label.padEnd(16)}${String(x.calls).padStart(7)}${formatBytes(x.raw).padStart(11)}${formatBytes(x.sent).padStart(11)}${formatBytes(saved).padStart(11)}${pct(saved, x.raw).padStart(8)}`;
  };
  const header = `  ${"".padEnd(16)}${"Calls".padStart(7)}${"Raw".padStart(11)}${"Sent".padStart(11)}${"Kept out".padStart(11)}${"%".padStart(8)}`;
  const savedAll = all.raw - all.sent;
  const lines = [
    "agy-fast stats",
    `since ${new Date(first).toISOString().slice(0, 10)} · ${all.calls} calls`,
    `  ${formatBytes(all.raw)} produced, ${formatBytes(all.sent)} sent: ${formatBytes(savedAll)} kept out (${pct(savedAll, all.raw)})`,
    `  about ${Math.round(savedAll / BYTES_PER_TOKEN).toLocaleString("en-US")} tokens kept out (at ${BYTES_PER_TOKEN} bytes per token)`,
    "",
    header,
    row("all-time", all),
    row("today", today),
    "",
    "By tool",
    header,
    ...[...byTool.entries()]
      .sort((a, b) => b[1].raw - b[1].sent - (a[1].raw - a[1].sent))
      .map(([tool, x]) => row(tool, x)),
    "",
    "Raw = output before agy-fast fitted it to the inline budget (full command output,",
    "all search matches, whole slices); it does not count round trips saved by batching.",
  ];
  return `${lines.join("\n")}\n`;
}
