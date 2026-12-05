import os from "node:os";
import path from "node:path";

/**
 * Claude Code host settings. agy-fast runs only as a Claude Code plugin
 * (`.claude-plugin/plugin.json` + `.mcp.json` + `hooks/hooks.json`):
 *
 * - Claude Code exposes `CLAUDE_PLUGIN_ROOT` / `CLAUDE_PLUGIN_DATA`; plugin updates are owned by
 *   `/plugin` (marketplace), so the plugin never updates itself.
 * - Built-in tools are `Read(offset, limit)` / `Bash` / `Grep` / `Edit`.
 * - context-mode (a common companion plugin) runs a PostToolUse hook on every `mcp__.*` tool
 *   and replaces any result larger than 4096 UTF-8 bytes with an indexed excerpt plus a
 *   `ctx_search(...)` pointer. agy-fast already budgets and spills its own output, so a
 *   result above that threshold would be truncated twice and lose agy-fast's own
 *   `Full output saved:` footer. The inline ceiling therefore defaults to
 *   {@link DEFAULT_INLINE_MAX_BYTES}, which context-mode passes through untouched.
 */

/** Stays below context-mode's 4096-byte PostToolUse passthrough threshold with headroom. */
export const DEFAULT_INLINE_MAX_BYTES = 3_800;

/** Highest inline ceiling accepted from `AGY_FAST_INLINE_MAX_BYTES`. */
export const MAX_INLINE_MAX_BYTES = 8_800;

/** Lowest inline ceiling accepted from `AGY_FAST_INLINE_MAX_BYTES` (tool minimums need ~1 KB). */
export const MIN_INLINE_MAX_BYTES = 2_000;

/**
 * Tools Claude Code keeps loaded instead of deferring behind ToolSearch. context-mode marks
 * ctx_execute this way; when agy-fast's tools were all deferred, the model reached for the
 * always-loaded ctx_execute even to edit files (sed) and run checks, which bypassed both the
 * Edit journal and run_checks' pass/fail summary. Only the two tools that compete with it stay
 * loaded; batch_search, quick_outline and read_slices stay deferred (Grep and Read cover single ops).
 */
export const ALWAYS_LOAD_DEFAULT: readonly string[] = Object.freeze(["apply_edits", "run_checks"]);
export const ALWAYS_LOAD_META_KEY = "anthropic/alwaysLoad";

/** `AGY_FAST_ALWAYS_LOAD`: a comma list of tool names, or off/none. */
export function resolveAlwaysLoadTools(env: NodeJS.ProcessEnv = process.env): ReadonlySet<string> {
  const raw = env.AGY_FAST_ALWAYS_LOAD?.trim();
  if (raw === undefined || raw === "") return new Set(ALWAYS_LOAD_DEFAULT);
  if (["off", "none", "0", "false"].includes(raw.toLowerCase())) return new Set();
  return new Set(raw.split(",").map((s) => s.trim()).filter((s) => s !== ""));
}

/**
 * Inline response ceiling in UTF-8 bytes: `AGY_FAST_INLINE_MAX_BYTES` (clamped to 2000..8800),
 * else {@link DEFAULT_INLINE_MAX_BYTES}.
 */
export function resolveInlineMaxBytes(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.AGY_FAST_INLINE_MAX_BYTES?.trim();
  if (raw) {
    const n = Number(raw);
    if (Number.isFinite(n)) {
      return Math.max(MIN_INLINE_MAX_BYTES, Math.min(MAX_INLINE_MAX_BYTES, Math.trunc(n)));
    }
  }
  return DEFAULT_INLINE_MAX_BYTES;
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

function isOwnPluginDataDir(p: string): boolean {
  // Claude Code names plugin data dirs `<plugin>-<marketplace>` (e.g. `agy-fast-agy-fast`).
  // Reject another plugin's CLAUDE_PLUGIN_DATA (such as context-mode's when invoked via `--cli`
  // inside ctx_execute) so spills and work logs never leak into a foreign plugin directory.
  const base = path.basename(path.resolve(p));
  return /agy-fast/i.test(base);
}

/** Cache/spill root when `AGY_FAST_CACHE_DIR` is unset: own `CLAUDE_PLUGIN_DATA`, else `~/.claude/cache/agy-fast`. */
export function defaultCacheDir(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const data = env.CLAUDE_PLUGIN_DATA?.trim();
  if (isUsableAbsolute(data) && isOwnPluginDataDir(data)) return data;
  const home = homeDir(env);
  return home ? path.join(home, ".claude", "cache", "agy-fast") : undefined;
}

/**
 * Whether the SessionStart snapshot carries the git section. Claude Code already injects its own
 * gitStatus (branch, status, recent commits) into every session, so it defaults to off.
 * `AGY_FAST_SNAPSHOT_GIT=on|off` overrides.
 */
export function resolveSnapshotIncludesGit(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.AGY_FAST_SNAPSHOT_GIT?.trim().toLowerCase();
  return raw !== undefined && ["on", "1", "true", "yes"].includes(raw);
}

/**
 * Fills in Claude Code defaults without overriding anything the user set explicitly.
 * Call it at process entry, before any tool runs.
 */
export function applyClaudeCodeEnvDefaults(env: NodeJS.ProcessEnv = process.env): void {
  if (!isUsableAbsolute(env.AGY_FAST_CACHE_DIR)) {
    const dir = defaultCacheDir(env);
    if (dir) env.AGY_FAST_CACHE_DIR = dir;
    else delete env.AGY_FAST_CACHE_DIR;
  }
}

/**
 * Every model-facing string that names a host tool or the inline ceiling (tool descriptions,
 * runtime tips, fallback advice, budget notes) is built from these terms.
 */
export interface HostTerms {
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

export function resolveHostTerms(env: NodeJS.ProcessEnv = process.env): HostTerms {
  const inlineMaxBytes = resolveInlineMaxBytes(env);
  const capLabel = `${(inlineMaxBytes / 1000).toFixed(1)}KB`;
  // context-mode denies/replaces bare Read over 4 KB, but exempts ranged Read(offset, limit).
  const rangedReadAdvice = "parallel Read(offset, limit) of ~120-200 lines (ranged Read bypasses context-mode's 4KB cap)";
  return {
    inlineMaxBytes,
    capLabel,
    rangedRead: "Read(offset, limit)",
    shell: "Bash",
    cwdNote: "cwd defaults to the project root; set it for paths outside",
    bulkReadAdvice: `For more known lines, use ${rangedReadAdvice}.`,
    sliceTruncationTip: `\n[tip: inline output is capped at ${capLabel}; read the rest with ${rangedReadAdvice}]`,
  };
}

/** Terms for this process, resolved once at load (like the inline ceiling itself). */
export const HOST_TERMS: HostTerms = resolveHostTerms();

/**
 * MCP `instructions`. Claude Code keeps every server's instructions in the system prompt even
 * while the tools themselves are deferred, so this is the one channel that is always visible: it
 * carries the routing, the split with context-mode and each call shape (apply_edits and
 * run_checks are also always loaded, see resolveAlwaysLoadTools).
 */
export function serverInstructions(terms: HostTerms): string {
  return [
    `agy-fast packs many small operations into one call. Split with context-mode: agy-fast edits, searches, outlines and pass/fail-checks the working tree; context-mode (ctx_execute, ctx_batch, ctx_search) digs through large output (logs, big JSON, web pages, one long command's full output). agy-fast results stay under ${terms.capLabel}, so context-mode passes them through unchanged.`,
    "- >=2 hunks or files, or edit + verify: apply_edits {cwd?, edits:[{path, hunks:[{target, replacement}]}], verify?:\"<cmd>\"}. target is the exact current text; a single {path, old_string, new_string} entry also works. One hunk in one file: Edit.",
    "- >=2 searches in one turn: batch_search {cwd?, queries:[{pattern, type?:\"regex\"(default)|\"text\"|\"glob\"|\"fuzzy\"|\"git\", path?, outputMode?:\"files_with_matches\"|\"count\"}]}. One search: Grep.",
    `- Unknown file >~300 lines: quick_outline {paths:[...]}, then read_slices {lineRanges:[\"path:40-90\"]} or ${terms.rangedRead} (~120-200 lines; ranged Read bypasses context-mode's 4KB cap, bare Read does not). Never stitch wc/grep/sed -n in Bash.`,
    "- Edit files with Edit or apply_edits, never with sed or a script inside ctx_execute or Bash: those skip the exact-target check and atomic rollback, and only apply_edits edits are kept in agy-fast's work log across compaction.",
    "- >=2 pass/fail commands (typecheck, lint, test, build): run_checks {commands:[{command, name?}], timeoutSec?} (default 60s, max 150s per call; a longer suite goes to Bash in the background; on Windows commands run under cmd.exe, so no bash syntax); it returns a pass line plus failures. A build or test run in Bash is cut to an excerpt by context-mode once it passes 4KB: when pass/fail is enough, use run_checks; to dig through one command's full output, use ctx_execute.",
    `- A \"Full output saved: <path>\" footer: ${terms.rangedRead} or batch_search(path:<path>); never bare Read or ctx_execute(file:).`,
    "- cwd defaults to the project root; for paths outside it (e.g. a worktree in the scratchpad) set cwd to that project.",
  ].join("\n");
}

/** Spill footer hint naming the host's own ranged-read tool. */
export function spillInspectHint(env: NodeJS.ProcessEnv = process.env): string {
  return `inspect with ${resolveHostTerms(env).rangedRead} or batch_search`;
}
