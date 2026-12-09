---
name: agy-fast
description: Use when a turn needs 2+ searches, 2+ edit hunks or files, an outline of large unknown files, or 2+ verification commands (typecheck/lint/test) — routes them to the agy-fast MCP tools (batch_search, apply_edits, quick_outline, read_slices, run_checks) and explains how they coexist with context-mode.
---

# agy-fast for Claude Code

The MCP server `fast` exposes five tools as `mcp__plugin_agy-fast_fast__<tool>`. Each one packs N operations into one call: fewer round trips, one result. Its MCP server instructions (always in the system prompt) carry the short routing and call shapes; this skill is the long form.

## Routing

| Task | Tool |
| :--- | :--- |
| 1 search | built-in `Grep` / `Glob` |
| ≥2 text/regex/glob/fuzzy/`symbol`/`related`/read-only `git` queries in the same turn | `batch_search` — pack them all in one call; start broad with `outputMode: "files_with_matches"` or `"count"` |
| Known file and range | built-in `Read(offset, limit)` (~120–200 lines; ranged `Read` bypasses context-mode's 4 KB cap, whereas bare `Read` over 4 KB is denied or replaced) |
| Unknown file over ~300 lines | `quick_outline` (max 40 paths), then `read_slices` or `Read(offset, limit)` ranges it names — never stitch `wc -l`/`grep`/`sed -n` in `Bash` |
| A few tiny (≤120 line) slices alongside outlines | `read_slices` |
| 1 hunk in 1 file | built-in `Edit` |
| ≥2 hunks in one file, ≥2 files, or edit + verify | `apply_edits` (`bestEffort: true` for ≥3 files; omit `startLine`/`endLine` for unique targets; `verify: "<fast check>"`) |
| 1 short command | built-in `Bash` |
| ≥2 pass/fail commands (typecheck, lint, unit tests) | `run_checks` (`outputMode: "compact"` keeps a 1-line pass summary + failures) |

Always pass `cwd` when working outside the project root. Never call `apply_edits` (or a write-side `run_checks`) in plan mode. If `apply_edits` reports corrupted nested arguments, do not retry it: fall back to parallel `Edit` calls.

## With context-mode

Both plugins are designed to cut context use; they split the work like this:

- **agy-fast owns batching on the working tree** (edits, searches, outlines, pass/fail checks → one call). **context-mode owns big raw output** (logs, large JSON, web pages, one long command's full output you need to analyze rather than read).
- They overlap in one place: `ctx_batch` also runs several commands and queries. It answers questions over the indexed output; use it when you want facts out of command output. Use `batch_search` when you want the matches themselves and `run_checks` when you want pass/fail plus failures.
- agy-fast results are capped at **3,800 UTF-8 bytes** under Claude Code (`AGY_FAST_INLINE_MAX_BYTES`). context-mode's PostToolUse hook rewrites any result over 4,096 bytes — from `mcp__*` tools, `Bash`, `Grep`, and bare `Read` (without `offset`/`limit`; ranged `Read(offset, limit)` is exempt) — into an excerpt + `ctx_search(...)` pointer; staying under it means agy-fast output arrives exactly as agy-fast formatted it, with no double truncation.
- When agy-fast truncates, it ends with `[Full output saved: <path> …]`. Inspect that file with `Read(offset, limit)` or `batch_search` with `path: "<path>"` — or, to count/filter it, with `ctx_execute` reading the literal path inside the code (e.g. `fs.readFileSync("<path>")`). Do not pass it as `ctx_execute`'s `file:` argument: spill files live outside the project (under the plugin data dir), and context-mode refuses `file:` paths outside the project and added folders. Do not `Read` it whole: context-mode will deny it.
- **Builds and long test suites**: context-mode lets builds and tests run in `Bash` (including in subagents; subagent PreToolUse reroutes `curl`/`wget`/HTTP/`WebFetch`, not build commands) and cuts output over 4 KB to an excerpt. Use `run_checks` when you only need pass/fail + failures for several commands; use `ctx_execute` when you need to dig through one command's full output.
- Prefer `ctx_search` for content already indexed by context-mode; prefer `batch_search` for fresh queries against the working tree.

## Workers / subagents

Subagents inherit the MCP tools. When a worker can only run shell commands, it can call the same engine directly (the plugin root is two levels above this skill's directory, `${CLAUDE_SKILL_DIR}/../..`):

```bash
node "${CLAUDE_SKILL_DIR}/../../dist/mcp-server.mjs" --cli --help
node "${CLAUDE_SKILL_DIR}/../../dist/mcp-server.mjs" --cli check --compact "npm run typecheck" "npm run lint"
node "${CLAUDE_SKILL_DIR}/../../dist/mcp-server.mjs" --cli search --path src --text "foo" --git "status --short"
node "${CLAUDE_SKILL_DIR}/../../dist/mcp-server.mjs" --cli outline a.ts b.ts
node "${CLAUDE_SKILL_DIR}/../../dist/mcp-server.mjs" --cli edit --best-effort --from-file edits.json
```

## Schemas (short)

- `batch_search`: `{ cwd?, queries: [{ type?: "regex"(default)|"text"|"glob"|"fuzzy"|"git"|"symbol"|"related", pattern, path?, glob?, fileType?, multiline?, enclosing?, outputMode?: "content"|"files_with_matches"|"count", sortBy?, caseSensitive?, contextLines?: 0..20, maxResults?: 1..200 }], maxChars? }` (1–20 queries; `glob` needs a pattern such as `"*"`; git is read-only; `symbol` finds definitions first, `related` lists a file's imports, tests and co-changed files, `enclosing: true` expands a match to its function/class; lockfiles, `*.min.*` and `*.map` are skipped unless a `glob` or single-file `path` names them)
- `apply_edits`: `{ cwd?, edits: [{ path, hunks?: [{ target, replacement, startLine?, endLine?, replaceAll? }], create?: string, overwrite?: boolean }], dryRun?, bestEffort?, diff?, verify?: string, verifyTimeoutSec?, maxVerifyChars? }` (1–50 files; `create` XOR `hunks`; an entry in the built-in Edit shape `{ file_path|path, old_string, new_string, replace_all? }` counts as one hunk)
- `quick_outline`: `{ cwd?, paths: string[], mode?: "outline"|"skeleton", maxChars? }` (max 40; `skeleton` = signatures only, bodies elided)
- `read_slices`: `{ cwd?, outlines?: string[], symbols?: ["path::name", "path::Class.method"], slices?: [{ path, ranges: [[start, end], ...] }], lineRanges?: ["path:s-e,s2-e2"], maxChars? }`
- `run_checks`: `{ cwd?, commands: [{ name?, command, cwd?, timeoutSec? }], concurrency?: 1..8, failFast?: boolean, timeoutSec?, outputMode?: "compact"|"full", maxChars? }` (1–12; `failFast` aborts the rest on the first failure; `CI=1` is set unless you set `CI`; on Windows each command runs under cmd.exe, not Git Bash, so write `npm test`-style commands without bash syntax)

## Settings (environment)

| Variable | Default | Effect |
| :--- | :--- | :--- |
| `AGY_FAST_INLINE_MAX_BYTES` | `3800` | Inline result ceiling (2000–8800). Raise only without context-mode. |
| `AGY_FAST_CACHE_DIR` | `$CLAUDE_PLUGIN_DATA`, else `~/.claude/cache/agy-fast` | Spill files and config |
| `AGY_FAST_TOOLS` | all | Comma list to register only some tools |
| `AGY_FAST_ALWAYS_LOAD` | `apply_edits,run_checks` | Tools Claude Code keeps loaded instead of deferring; comma list or `off` |
| `AGY_FAST_SNAPSHOT_GIT` | `off` | `on` adds git branch/status/commits to the SessionStart snapshot (Claude Code already injects its own gitStatus) |
