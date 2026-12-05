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
 * Tools Claude Code keeps loaded instead of deferring behind ToolSearch. context-mode marks
 * ctx_execute this way; when agy-fast's tools were all deferred, the model reached for the
 * always-loaded ctx_execute even to edit files (sed) and run checks, which bypassed both the
 * Edit journal and run_checks' pass/fail summary. Only the two tools that compete with it stay
 * loaded; batch_search, quick_outline and read_slices stay deferred (Grep and Read cover single ops).
 */
export const CLAUDE_CODE_ALWAYS_LOAD_DEFAULT: readonly string[] = Object.freeze(["apply_edits", "run_checks"]);
export const ALWAYS_LOAD_META_KEY = "anthropic/alwaysLoad";

/** `AGY_FAST_ALWAYS_LOAD`: a comma list of tool names, or off/none. Claude Code only. */
export function resolveAlwaysLoadTools(
  env: NodeJS.ProcessEnv = process.env,
  argv: readonly string[] = process.argv,
): ReadonlySet<string> {
  if (!isClaudeCodeHost(env, argv)) return new Set();
  const raw = env.AGY_FAST_ALWAYS_LOAD?.trim();
  if (raw === undefined || raw === "") return new Set(CLAUDE_CODE_ALWAYS_LOAD_DEFAULT);
  if (["off", "none", "0", "false"].includes(raw.toLowerCase())) return new Set();
  return new Set(raw.split(",").map((s) => s.trim()).filter((s) => s !== ""));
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

/**
 * Every model-facing string that depends on the host (tool descriptions, runtime tips,
 * fallback advice, budget notes) is built from these terms. Nothing is written in one host's
 * vocabulary and rewritten afterwards: a string that skipped a rewrite used to reach Claude
 * Code models as Antigravity advice (`read_file`, `run_command`, "8.8KB", "46KB/call").
 */
export interface HostTerms {
  readonly claudeCode: boolean;
  /** Inline result ceiling in UTF-8 bytes. */
  readonly inlineMaxBytes: number;
  /** Short label for the ceiling, e.g. "3.8KB". */
  readonly capLabel: string;
  /** The host's own ranged-read tool call. */
  readonly rangedRead: string;
  /** The host's own shell tool. */
  readonly shell: string;
  /** How an omitted `cwd` resolves (no trailing punctuation). */
  readonly cwdNote: string;
  /** read_slices description: what to use instead for many known lines. */
  readonly bulkReadAdvice: string;
  /** Runtime tip when slices were cut to fit the inline ceiling. */
  readonly sliceTruncationTip: string;
}

export function resolveHostTerms(
  env: NodeJS.ProcessEnv = process.env,
  argv: readonly string[] = process.argv,
): HostTerms {
  const inlineMaxBytes = resolveInlineMaxBytes(env, argv);
  const capLabel = `${(inlineMaxBytes / 1000).toFixed(1)}KB`;
  if (isClaudeCodeHost(env, argv)) {
    // Hooks such as context-mode replace any built-in tool result over 4 KB (Read included),
    // so long Read ranges are no cheaper than slices here: keep each one short.
    const shortRead = "parallel Read(offset, limit) of ~60 lines each (context-mode replaces any result over 4KB)";
    return {
      claudeCode: true,
      inlineMaxBytes,
      capLabel,
      rangedRead: "Read(offset, limit)",
      shell: "Bash",
      cwdNote: "cwd defaults to the project root; set it for paths outside",
      bulkReadAdvice: `For more known lines, use ${shortRead}.`,
      sliceTruncationTip: `\n[tip: inline output is capped at ${capLabel}; read the rest with ${shortRead}]`,
    };
  }
  return {
    claudeCode: false,
    inlineMaxBytes,
    capLabel,
    rangedRead: "read_file(StartLine, EndLine)",
    shell: "run_command",
    cwdNote: "Absolute cwd if no roots/list (Desktop 2.0 Hub)",
    bulkReadAdvice:
      "For >150 known lines total, prefer parallel read_file(StartLine, EndLine) if available (agy: 46KB/call, no remote check).",
    sliceTruncationTip: `\n[tip: MCP responses are hard-capped <=${capLabel} inline; for >150 lines across files, use parallel read_file(StartLine, EndLine) (46KB/call, 0 remote check)]`,
  };
}

/** Terms for this process, resolved once at load (like the inline ceiling itself). */
export const HOST_TERMS: HostTerms = resolveHostTerms();

/**
 * MCP `instructions` for Claude Code. Claude Code keeps every server's instructions in the
 * system prompt even while the tools themselves are deferred, so this is the one channel that
 * is always visible: it carries the routing, the split with context-mode and each call shape
 * (apply_edits and run_checks are also always loaded, see resolveAlwaysLoadTools).
 * Without it the model only saw context-mode's routing (which never names agy-fast) and had to
 * guess argument shapes for agy-fast's deferred tools.
 */
export function claudeCodeServerInstructions(terms: HostTerms): string {
  return [
    `agy-fast packs many small operations into one call. Split with context-mode: agy-fast edits, searches, outlines and pass/fail-checks the working tree; context-mode (ctx_execute, ctx_batch, ctx_search) digs through large output (logs, big JSON, web pages, one long command's full output). agy-fast results stay under ${terms.capLabel}, so context-mode passes them through unchanged.`,
    "- >=2 hunks or files, or edit + verify: apply_edits {cwd?, edits:[{path, hunks:[{target, replacement}]}], verify?:\"<cmd>\"}. target is the exact current text; a single {path, old_string, new_string} entry also works. One hunk in one file: Edit.",
    "- >=2 searches in one turn: batch_search {cwd?, queries:[{pattern, type?:\"regex\"(default)|\"text\"|\"glob\"|\"fuzzy\"|\"git\", path?, outputMode?:\"files_with_matches\"|\"count\"}]}. One search: Grep.",
    `- Unknown file over ~300 lines: quick_outline {paths:[...]}, then read_slices {lineRanges:[\"path:40-90\"]} or short ${terms.rangedRead} ranges (~60 lines; context-mode replaces larger results).`,
    "- Edit files with Edit or apply_edits, never with sed or a script inside ctx_execute or Bash: those edits miss the session's edit record.",
    "- >=2 pass/fail commands (typecheck, lint, test, build): run_checks {commands:[{command, name?}], timeoutSec?} (default 60s, max 150s per call; a longer suite goes to Bash in the background); it returns a pass line plus failures. A build or test run in Bash is cut to an excerpt by context-mode once it passes 4KB: when pass/fail is enough, use run_checks; to dig through one command's full output, use ctx_execute.",
    `- A \"Full output saved: <path>\" footer: ${terms.rangedRead} on that path, or batch_search with path set to it.`,
    "- cwd defaults to the project root; for paths outside it (e.g. a worktree in the scratchpad) set cwd to that project.",
  ].join("\n");
}

/** Spill footer hint naming the host's own ranged-read tool. */
export function spillInspectHint(env: NodeJS.ProcessEnv = process.env): string {
  return `inspect with ${resolveHostTerms(env).rangedRead} or batch_search`;
}
