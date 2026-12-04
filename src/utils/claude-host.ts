import os from "node:os";
import path from "node:path";

/**
 * Claude Code host adapter.
 *
 * agy-fast was written for Google Antigravity. When it runs as a Claude Code plugin
 * (`.claude-plugin/plugin.json` + `.mcp.json` + `hooks/hooks.json`) a few things differ:
 *
 * - Claude Code exposes `CLAUDE_PLUGIN_ROOT` / `CLAUDE_PLUGIN_DATA` instead of `PLUGIN_ROOT` /
 *   `GEMINI_HOME`, and plugin updates are owned by `/plugin` (marketplace), so the
 *   self-updater must stay off — it would otherwise rewrite the read-only plugin cache.
 * - Built-in tools are `Read(offset, limit)` / `Bash` / `Grep` / `Edit`, not
 *   `read_file(StartLine, EndLine)` / `run_command`.
 * - context-mode (a common companion plugin) runs a PostToolUse hook on every `mcp__.*` tool
 *   and replaces any result larger than 4096 UTF-8 bytes with an indexed excerpt plus a
 *   `ctx_search(...)` pointer. agy-fast already budgets and spills its own output, so a
 *   result above that threshold would be truncated twice and lose agy-fast's own
 *   `Full output saved:` footer. Under Claude Code the inline ceiling therefore defaults to
 *   {@link CLAUDE_CODE_INLINE_MAX_BYTES}, which context-mode passes through untouched.
 */

export const CLAUDE_CODE_HOST_AGENT = "claude-code";

/** Stays below context-mode's 4096-byte PostToolUse passthrough threshold with headroom. */
export const CLAUDE_CODE_INLINE_MAX_BYTES = 3_800;

/** Original Antigravity ceiling (call_mcp_tool spills responses above ~10 KB). */
export const ANTIGRAVITY_INLINE_MAX_BYTES = 8_800;

/** Lowest inline ceiling accepted from `AGY_FAST_INLINE_MAX_BYTES` (tool minimums need ~1 KB). */
export const MIN_INLINE_MAX_BYTES = 2_000;

export function isClaudeCodeHost(
  env: NodeJS.ProcessEnv = process.env,
  argv: readonly string[] = process.argv,
): boolean {
  const agent = env.AGY_FAST_HOST_AGENT?.trim().toLowerCase();
  if (agent) return agent === CLAUDE_CODE_HOST_AGENT;
  if (argv.includes(`--host=${CLAUDE_CODE_HOST_AGENT}`)) return true;
  const hostIdx = argv.indexOf("--host");
  if (hostIdx >= 0 && argv[hostIdx + 1] === CLAUDE_CODE_HOST_AGENT) return true;
  return typeof env.CLAUDE_PLUGIN_ROOT === "string" && env.CLAUDE_PLUGIN_ROOT.trim() !== "";
}

/**
 * Inline response ceiling in UTF-8 bytes. `AGY_FAST_INLINE_MAX_BYTES` wins (clamped to
 * 2000..8800); otherwise 3800 under Claude Code and 8800 elsewhere.
 */
export function resolveInlineMaxBytes(
  env: NodeJS.ProcessEnv = process.env,
  argv: readonly string[] = process.argv,
): number {
  const raw = env.AGY_FAST_INLINE_MAX_BYTES?.trim();
  if (raw) {
    const n = Number(raw);
    if (Number.isFinite(n)) {
      return Math.max(MIN_INLINE_MAX_BYTES, Math.min(ANTIGRAVITY_INLINE_MAX_BYTES, Math.trunc(n)));
    }
  }
  return isClaudeCodeHost(env, argv) ? CLAUDE_CODE_INLINE_MAX_BYTES : ANTIGRAVITY_INLINE_MAX_BYTES;
}

function homeDir(env: NodeJS.ProcessEnv): string {
  const fromEnv =
    process.platform === "win32" ? env.USERPROFILE || env.HOME : env.HOME || env.USERPROFILE;
  if (fromEnv && fromEnv.trim()) return fromEnv.trim();
  try {
    return os.homedir();
  } catch {
    return "";
  }
}

function isUsableAbsolute(p: string | undefined): p is string {
  // An unexpanded `${CLAUDE_PLUGIN_DATA}` placeholder must never become a relative cache dir.
  return typeof p === "string" && p.trim() !== "" && !p.includes("${") && path.isAbsolute(p.trim());
}

/**
 * Whether the SessionStart snapshot should carry the git section. Claude Code already injects
 * its own gitStatus (branch, status, recent commits) into every session, so under Claude Code
 * the section defaults to off. `AGY_FAST_SNAPSHOT_GIT=on|off` overrides either way.
 */
export function resolveSnapshotIncludesGit(
  claudeHost: boolean,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const raw = env.AGY_FAST_SNAPSHOT_GIT?.trim().toLowerCase();
  if (raw && ["on", "1", "true", "yes"].includes(raw)) return true;
  if (raw && ["off", "0", "false", "no"].includes(raw)) return false;
  return !claudeHost;
}

/**
 * Fills in Claude Code defaults without overriding anything the user set explicitly.
 * Call it at process entry, before any tool runs. No-op outside Claude Code.
 */
export function applyClaudeCodeEnvDefaults(
  env: NodeJS.ProcessEnv = process.env,
  argv: readonly string[] = process.argv,
): boolean {
  if (!isClaudeCodeHost(env, argv)) return false;
  env.AGY_FAST_HOST_AGENT ??= CLAUDE_CODE_HOST_AGENT;

  const pluginRoot = env.CLAUDE_PLUGIN_ROOT?.trim();
  if (isUsableAbsolute(pluginRoot) && !env.PLUGIN_ROOT?.trim()) {
    env.PLUGIN_ROOT = pluginRoot;
  }

  if (!isUsableAbsolute(env.AGY_FAST_CACHE_DIR)) {
    const data = env.CLAUDE_PLUGIN_DATA?.trim();
    if (isUsableAbsolute(data)) {
      env.AGY_FAST_CACHE_DIR = data;
    } else {
      const home = homeDir(env);
      if (home) env.AGY_FAST_CACHE_DIR = path.join(home, ".claude", "cache", "agy-fast");
      else delete env.AGY_FAST_CACHE_DIR;
    }
  }

  // Claude Code owns plugin updates (`/plugin update`); never self-update the plugin cache.
  if (!env.AGY_FAST_AUTO_UPDATE?.trim()) env.AGY_FAST_AUTO_UPDATE = "off";
  return true;
}

const DESCRIPTION_REWRITES: ReadonlyArray<readonly [RegExp, string]> = [
  [/ ?Absolute cwd if no roots\/list \(Desktop 2\.0 Hub\)\./g, " cwd defaults to the project root."],
  [/ ?Absolute cwd if no roots\/list \(Desktop 2\.0 Hub\);/g, " cwd defaults to the project root;"],
  [/parallel ranged read_file\(StartLine, EndLine\)/g, "parallel Read(offset, limit)"],
  [/parallel read_file\(StartLine, EndLine\) if available \(agy: 46KB\/call, no remote check\)/g, "parallel Read(offset, limit)"],
  [/read_file\(StartLine, EndLine\)/g, "Read(offset, limit)"],
  [/prefer run_command/g, "prefer Bash"],
  [/ \(agy drops results at 180s; commands that cannot start are marked not run\)/g, " (commands that cannot start are marked not run)"],
];

/**
 * Rewrites Antigravity-specific wording in MCP tool descriptions for Claude Code and states
 * the real inline ceiling instead of the hard-coded 8800 B.
 */
export function adaptToolDescriptionForClaude(description: string, inlineMaxBytes: number): string {
  let out = description;
  for (const [re, replacement] of DESCRIPTION_REWRITES) out = out.replace(re, replacement);
  return out
    .replace(/8800B UTF-8 max/g, `${inlineMaxBytes}B UTF-8 max`)
    .replace(/8800 UTF-8 bytes total/g, `${inlineMaxBytes} UTF-8 bytes total`)
    .replace(/\(8800B UTF-8 max\)/g, `(${inlineMaxBytes}B UTF-8 max)`);
}

/** Spill footer hint naming the host's own ranged-read tool. */
export function spillInspectHint(env: NodeJS.ProcessEnv = process.env): string {
  return isClaudeCodeHost(env)
    ? "inspect with Read(offset, limit) or batch_search"
    : "inspect with read_file(StartLine, EndLine) or batch_search";
}
