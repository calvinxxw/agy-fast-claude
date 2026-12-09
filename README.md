<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/logo-light.svg" />
  <source media="(prefers-color-scheme: light)" srcset="assets/logo-dark.svg" />
  <img src="assets/logo.svg" alt="agy-fast logo" width="80" />
</picture>

# agy-fast for Claude Code

**Batched search, atomic multi-file edits, symbol outlines and concurrent checks for Claude Code, sized to work alongside context-mode**

[![Node.js >= 20](https://img.shields.io/badge/node-%3E%3D20-22C55E?style=flat-square&logo=node.js&logoColor=white&labelColor=0F172A)](#development)
[![Runtime Dependencies: 0](https://img.shields.io/badge/runtime%20deps-0-38BDF8?style=flat-square&labelColor=0F172A)](#development)
[![MIT License](https://img.shields.io/badge/license-MIT-22C55E?style=flat-square&labelColor=0F172A)](LICENSE)

[Changelog](CHANGELOG.md)

</div>

`agy-fast` is a zero-dependency Claude Code plugin. Many agent turns are spent on small, independent operations: three searches, edits to four files, a typecheck plus a lint. agy-fast packs each group into one MCP call, so a task takes fewer turns and less context. It also adds a compact workspace snapshot at session start.

It is built to run next to [context-mode](https://github.com/mksglu/context-mode): every agy-fast result stays under 3.8 KB, below the 4 KB size above which context-mode replaces a tool result with an excerpt, so results reach the model whole.

## Install

```text
/plugin marketplace add calvinxxw/agy-fast-claude
/plugin install agy-fast@agy-fast
```

Restart Claude Code after installing or updating. Updates come from `/plugin update`.

To try a local checkout: `claude --plugin-dir /path/to/agy-fast-claude/claude-plugin`.

## What Claude Code gets

| Piece | What it does |
| :--- | :--- |
| MCP tools | `mcp__plugin_agy-fast_fast__{batch_search,apply_edits,quick_outline,read_slices,run_checks}` |
| Server instructions | When to use each tool, its call shape, and how work splits with context-mode. Claude Code keeps them in the system prompt even while tools are deferred |
| Always-loaded tools | `apply_edits` and `run_checks` carry `_meta["anthropic/alwaysLoad"]`, so they are callable without a ToolSearch round-trip; the other three stay deferred |
| SessionStart hook | Project manifests and a 2-level layout via `hookSpecificOutput.additionalContext`. The git section is off because Claude Code injects its own gitStatus (`AGY_FAST_SNAPSHOT_GIT=on` restores it) |
| Work log | A PostToolUse hook logs each `apply_edits` (files written, verify result) and `run_checks` (status per command) call for the session. After a compaction or resume, the SessionStart hook adds a short summary, since context-mode only journals MCP results over 4 KB and agy-fast's never are |
| Skill | `agy-fast`: routing rules and the full argument shapes |

## Working with context-mode

| Job | Tool |
| :--- | :--- |
| Two or more edit hunks or files, or edit + verify | `apply_edits` |
| Two or more searches in one turn | `batch_search` |
| Outline of an unknown file over ~300 lines | `quick_outline`, then `read_slices` or ranged `Read(offset, limit)` |
| Two or more pass/fail commands (typecheck, lint, test, build) | `run_checks` |
| Digging through one large output (logs, big JSON, web pages, one command's full output) | context-mode's `ctx_execute` / `ctx_search` |
| A single edit or search | Built-in `Edit` / `Grep` |

Edit files with `Edit` or `apply_edits`, not with `sed` inside a shell or `ctx_execute`: those skip the exact-target check and atomic rollback, and only `apply_edits` edits are kept in agy-fast's work log across compaction.

## The 5 MCP tools

### `batch_search`: concurrent code, path and read-only git search
- Up to 20 queries per call: `text`, `regex`, `glob`, `fuzzy` paths, `symbol` (definition-first lookup), `related` (imports, tests and co-changed files of a file) and read-only `git` (`status`, `diff`, `log`, `show`, `blame`, `ls-files`, `grep`, `rev-list`, `cat-file`, ...), each with its own `path`. `enclosing: true` expands a match to its function or class.
- Filters: `fileType`, `glob`, `outputMode` (`content` | `files_with_matches` | `count`), `multiline`, `sortBy: "mtime"` for globs.
- Uses `rg` when installed, with a Node.js fallback. Lockfiles, `*.min.*` and `*.map` are skipped unless a `glob` or a single-file `path` asks for them.

### `apply_edits`: atomic multi-hunk, multi-file edits plus verify
- Up to 50 files per call. Every hunk is validated in memory before anything is written; on error no file changes. `bestEffort: true` commits valid files one by one and returns snippets for the failed ones.
- Keeps writes inside the workspace (blocks `../`, outside absolute paths, symlink escapes and `.git` internals; opt out with `AGY_FAST_ALLOW_OUTSIDE_CWD=1`). Preserves CRLF, UTF-8 BOM, file modes and in-workspace symlinks.
- `startLine`/`endLine` windows (recovering unique drifts of up to 50 lines), `replaceAll`, `create`/`overwrite`, `dryRun`, `diff: true`.
- `verify` runs a command after writing and keeps the root-cause lines within budget.
- Also accepts the built-in Edit shape `{ file_path, old_string, new_string }` as one hunk.

### `quick_outline`: symbol outlines
- Up to 40 files per call. Exact `[startLine, endLine]` symbol and section maps for TypeScript/JavaScript, HTML/Vue/Svelte, CSS/SCSS/Less, Python, GDScript, Go, Rust, Java/Kotlin/C#/Swift/C/C++, Shell, Markdown and JSON/YAML. It is a fast lexical index, not an AST or LSP. `mode: "skeleton"` returns signatures only, with bodies elided.

### `read_slices`: outlines plus targeted line ranges
- Outlines and small `[start, end]` slices (or `lineRanges: ["path:40-90"]`) in one call. `symbols: ["path::name", "path::Class.method"]` reads symbol bodies directly.

### `run_checks`: concurrent build, lint and test runner
- Up to 12 non-interactive commands per call, `concurrency` 1–8, per-command timeouts up to 150 s within a 150 s call budget. A longer suite belongs in a background `Bash` call.
- `compact` (default) reduces passing commands to one line and folds large failures head-and-tail so the first error and the final summary both survive; `full` keeps all output.
- On Windows commands run under `cmd.exe`, not Git Bash, so write them without bash syntax.
- The result has `isError: true` when any command failed, timed out or did not run. `failFast: true` aborts in-flight commands on the first failure and marks queued ones as not run. `CI=1` is set unless you set `CI` yourself (an empty `CI=` clears it). Failing output gets the surrounding source lines of structured errors appended when budget allows.

When a result has to be cut to fit, the full output is saved and the result ends with `Full output saved: <path>`; open it with `Read(offset, limit)` or `batch_search` on that path.

## Settings

Set these in the environment Claude Code starts with.

| Variable | Default | Effect |
| :--- | :--- | :--- |
| `AGY_FAST_INLINE_MAX_BYTES` | `3800` | Inline result ceiling (2000–8800). Raise it only without context-mode |
| `AGY_FAST_CACHE_DIR` | `$CLAUDE_PLUGIN_DATA`, else `~/.claude/cache/agy-fast` | Spill files |
| `AGY_FAST_SPILL` | on | `off` stops saving full output when a result is cut |
| `AGY_FAST_TOOLS` | all | Comma list to register only some tools |
| `AGY_FAST_ALWAYS_LOAD` | `apply_edits,run_checks` | Tools Claude Code keeps loaded; comma list or `off` |
| `AGY_FAST_SNAPSHOT_GIT` | `off` | `on` adds git branch/status/commits to the SessionStart snapshot |
| `AGY_FAST_ALLOW_OUTSIDE_CWD` | unset | `1` lets `apply_edits` write outside the workspace |
| `AGY_FAST_WORK_LOG` | on | `off` stops the work log and its SessionStart summary |
| `AGY_FAST_WORK_LOG_DIR` | `<cache dir>/work-log` | Work log location; logs untouched for 7 days are pruned |

## Development

```bash
npm ci
npm run typecheck
npm run build        # bundles src/ into claude-plugin/dist and stamps the manifest versions
npm test
npm run validate     # claude plugin validate claude-plugin
npm run bench:stress
```

| Path | Contents |
| :--- | :--- |
| `src/` | TypeScript source (MCP server, SessionStart hook, tools) |
| `claude-plugin/` | The plugin: `.claude-plugin/plugin.json`, `.mcp.json`, `hooks/hooks.json`, `skills/`, built `dist/` |
| `.claude-plugin/marketplace.json` | Marketplace listing pointing at `claude-plugin/` |
| `test/` | `node:test` suite |

Commit the rebuilt `claude-plugin/dist/` with any `src/` change; CI fails if it is out of date.

## Credits

Based on [agy-fast](https://github.com/INK-Q/agy-fast) by inkwhite, which targets Google Antigravity. This repository keeps its tools and drops the Antigravity host support. MIT licensed.
