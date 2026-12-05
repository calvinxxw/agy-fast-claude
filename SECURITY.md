# Security Policy

## Supported Versions

Security fixes go to the latest release on `main`.

| Version | Supported |
| :--- | :---: |
| `main` / latest `0.4.x` | :white_check_mark: |
| `< 0.4.0` | :x: |

## Security Model

- **Zero runtime dependencies.** The plugin ships unminified single-file ESM bundles in `claude-plugin/dist/`; `package.json` has no `dependencies`.
- **Local only.** The MCP server talks to Claude Code over local stdio and never sends source code, transcripts or prompts anywhere. It has no updater and makes no network calls; updates come from `/plugin update`.
- **Workspace write boundary.** `apply_edits` refuses writes and `verify.cwd` targets outside the workspace `cwd` (including `../`, outside absolute paths, symlink escapes and `.git` internals) unless `AGY_FAST_ALLOW_OUTSIDE_CWD=1` is set.
- **Read-only git.** `batch_search` limits `git` queries to an allowlist of read-only subcommands and blocks flag injection (`-c`, `--git-dir`, `--ext-diff`, ...).
- **Least privilege on request.** `AGY_FAST_TOOLS=batch_search,quick_outline,read_slices` registers only the read-only tools.
- **Private spill files.** Full outputs saved after a cut go to `$CLAUDE_PLUGIN_DATA` (or `~/.claude/cache/agy-fast`) with owner-only permissions on POSIX; symlinked cache directories are refused. `AGY_FAST_SPILL=off` disables them.

## Auditing a Build

```bash
git clone https://github.com/calvinxxw/agy-fast-claude.git && cd agy-fast-claude
npm ci && npm run build
git diff --exit-code -- claude-plugin/dist   # the committed bundles match a fresh build
npm test
```

## Reporting a Vulnerability

Do not open a public issue for a suspected vulnerability. Report it privately through GitHub Security Advisories:

- https://github.com/calvinxxw/agy-fast-claude/security/advisories/new

Include reproduction steps, the affected files or commit, and the impact.
