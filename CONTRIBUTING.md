# Contributing to `agy-fast` for Claude Code

## Pull Requests

Branch from `main` and open the PR against `main`.

Before submitting:

1. `npm ci`
2. `npm run typecheck`
3. `npm run build`, then commit the rebuilt `claude-plugin/dist/*.mjs` and the version-stamped manifests if `src/` or `package.json` changed. CI fails when they are out of date.
4. `npm test`
5. `npm run validate` if anything under `claude-plugin/` changed.

Add or update tests in `test/` for new behaviour and bug fixes.

## Releasing

1. Bump `version` in `package.json` and add a `CHANGELOG.md` entry.
2. Update `SERVER_VERSION` in `src/mcp-server-core.ts` to match.
3. `npm run build` (stamps the version into `claude-plugin/.claude-plugin/plugin.json` and `.claude-plugin/marketplace.json`), `npm test`, commit and push to `main`.

Claude Code caches plugins by version, so every release needs a new version; users get it with `/plugin update agy-fast@agy-fast` and a restart.
