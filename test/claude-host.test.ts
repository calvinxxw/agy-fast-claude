import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  applyClaudeCodeEnvDefaults,
  DEFAULT_INLINE_MAX_BYTES,
  resolveHostTerms,
  resolveAlwaysLoadTools,
  resolveInlineMaxBytes,
  resolveSnapshotIncludesGit,
  serverInstructions,
  spillInspectHint,
} from "../src/utils/claude-host.js";
import { isInstalledPluginPath } from "../src/utils/session-workspace.js";

// context-mode replaces any mcp__* PostToolUse result whose UTF-8 text exceeds this many bytes.
const CONTEXT_MODE_PASSTHROUGH_BYTES = 4096;

describe("claude-host: limits", () => {
  it("keeps the inline ceiling under context-mode's passthrough threshold", () => {
    assert.ok(DEFAULT_INLINE_MAX_BYTES < CONTEXT_MODE_PASSTHROUGH_BYTES);
    assert.equal(resolveInlineMaxBytes({}), 3800);
    assert.equal(resolveInlineMaxBytes({ AGY_FAST_INLINE_MAX_BYTES: "5000" }), 5000);
    assert.equal(resolveInlineMaxBytes({ AGY_FAST_INLINE_MAX_BYTES: "10" }), 2000);
    assert.equal(resolveInlineMaxBytes({ AGY_FAST_INLINE_MAX_BYTES: "99999" }), 8800);
    assert.equal(resolveInlineMaxBytes({ AGY_FAST_INLINE_MAX_BYTES: "abc" }), 3800);
  });

  it("names Read(offset, limit) in spill footers", () => {
    assert.match(spillInspectHint({}), /Read\(offset, limit\)/);
  });

  it("recognises the Claude Code plugin cache as an installed plugin path", () => {
    const cached = "/home/u/.claude/plugins/cache/agy-fast/agy-fast/0.3.4/dist";
    assert.equal(
      isInstalledPluginPath(String.raw`C:\Users\u\.claude\plugins\cache\agy-fast\agy-fast\0.3.4`),
      true,
    );
    assert.equal(isInstalledPluginPath(cached), true);
    assert.equal(isInstalledPluginPath("/home/u/projects/my-app"), false);
  });
});

describe("claude-host: env defaults", () => {
  it("points the cache at own CLAUDE_PLUGIN_DATA and rejects foreign plugin data dirs", () => {
    const home = path.resolve(os.tmpdir(), "home-own");
    const ownData = path.resolve(home, ".claude", "plugins", "data", "agy-fast-agy-fast");
    const env: NodeJS.ProcessEnv = { CLAUDE_PLUGIN_DATA: ownData, HOME: home, USERPROFILE: home };
    applyClaudeCodeEnvDefaults(env);
    assert.equal(env.AGY_FAST_CACHE_DIR, ownData);

    // Another plugin's CLAUDE_PLUGIN_DATA (e.g. inherited inside ctx_execute) must not be reused.
    const foreignData = path.resolve(home, ".claude", "plugins", "data", "context-mode-context-mode");
    const envForeign: NodeJS.ProcessEnv = { CLAUDE_PLUGIN_DATA: foreignData, HOME: home, USERPROFILE: home };
    applyClaudeCodeEnvDefaults(envForeign);
    assert.equal(envForeign.AGY_FAST_CACHE_DIR, path.join(home, ".claude", "cache", "agy-fast"));
  });

  it("never overrides explicit settings and ignores unexpanded placeholders", () => {
    const home = path.resolve(os.tmpdir(), "home-u");
    const custom = path.resolve(os.tmpdir(), "custom-cache");
    const env: NodeJS.ProcessEnv = {
      CLAUDE_PLUGIN_DATA: "${CLAUDE_PLUGIN_DATA}",
      HOME: home,
      USERPROFILE: home,
    };
    applyClaudeCodeEnvDefaults(env);
    assert.equal(env.AGY_FAST_CACHE_DIR, path.join(home, ".claude", "cache", "agy-fast"));

    const env2: NodeJS.ProcessEnv = { AGY_FAST_CACHE_DIR: custom };
    applyClaudeCodeEnvDefaults(env2);
    assert.equal(env2.AGY_FAST_CACHE_DIR, custom);
  });
});

describe("claude-host: snapshot git section", () => {
  it("defaults off and honours AGY_FAST_SNAPSHOT_GIT", () => {
    assert.equal(resolveSnapshotIncludesGit({}), false);
    assert.equal(resolveSnapshotIncludesGit({ AGY_FAST_SNAPSHOT_GIT: "on" }), true);
    assert.equal(resolveSnapshotIncludesGit({ AGY_FAST_SNAPSHOT_GIT: "OFF" }), false);
    assert.equal(resolveSnapshotIncludesGit({ AGY_FAST_SNAPSHOT_GIT: "bogus" }), false);
  });
});

// Wording from other hosts; it must never reach a Claude Code model.
const FOREIGN_WORDING = /read_file|edit_file|write_file|run_command|call_mcp_tool|Antigravity|Desktop 2\.0|8800|8\.8KB|46KB/;

describe("claude-host: host terms", () => {
  it("names Claude Code's own tools and inline ceiling", () => {
    const terms = resolveHostTerms({});
    assert.equal(terms.rangedRead, "Read(offset, limit)");
    assert.equal(terms.shell, "Bash");
    assert.equal(terms.inlineMaxBytes, DEFAULT_INLINE_MAX_BYTES);
    for (const text of Object.values(terms)) {
      if (typeof text === "string") assert.doesNotMatch(text, FOREIGN_WORDING);
    }
  });
});

describe("claude-host: server instructions", () => {
  it("split the work with context-mode and give every call shape", () => {
    const text = serverInstructions(resolveHostTerms({}));
    assert.match(text, /context-mode/);
    assert.match(text, /ctx_execute/);
    assert.match(text, /ctx_batch/);
    assert.match(text, /hunks:\[\{target, replacement\}\]/);
    assert.match(text, /ranged Read bypasses context-mode's 4KB cap/);
    assert.match(text, /never bare Read or ctx_execute\(file:\)/);
    assert.match(text, /Never stitch wc\/grep\/sed -n in Bash/);
    for (const tool of ["apply_edits", "batch_search", "quick_outline", "read_slices", "run_checks"]) {
      assert.match(text, new RegExp(tool));
    }
    assert.doesNotMatch(text, FOREIGN_WORDING);
    // Claude Code keeps MCP server instructions in the system prompt; stay compact.
    assert.ok(text.length <= 2048, `instructions are ${text.length} chars`);
  });
});

describe("claude-host: always-loaded tools", () => {
  it("keeps apply_edits and run_checks loaded, overridable by env", () => {
    assert.deepEqual([...resolveAlwaysLoadTools({})].sort(), ["apply_edits", "run_checks"]);
    assert.equal(resolveAlwaysLoadTools({ AGY_FAST_ALWAYS_LOAD: "off" }).size, 0);
    assert.deepEqual(
      [...resolveAlwaysLoadTools({ AGY_FAST_ALWAYS_LOAD: " batch_search , run_checks " })],
      ["batch_search", "run_checks"],
    );
  });
});

function runServer(
  messages: object[],
  env: NodeJS.ProcessEnv,
): Promise<Array<{ id?: number; result?: any }>> {
  const script = path.resolve(process.cwd(), "claude-plugin", "dist", "mcp-server.mjs");
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      env,
      cwd: env.TEST_CWD,
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d.toString("utf8")));
    child.on("error", reject);
    child.on("close", () => {
      resolve(
        out
          .split("\n")
          .filter((l) => l.trim())
          .map((l) => JSON.parse(l)),
      );
    });
    for (const m of messages) child.stdin.write(`${JSON.stringify(m)}\n`);
    setTimeout(() => child.stdin.end(), 1500);
  });
}

describe("claude-host: MCP server under Claude Code", () => {
  it("advertises Claude wording and keeps big results below context-mode's threshold", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "agy-fast-claude-mcp-"));
    try {
      const line = "const value = 'needle needle needle needle needle needle needle needle';\n";
      await fs.writeFile(path.join(dir, "big.ts"), line.repeat(400), "utf8");
      const cache = path.join(dir, ".cache");
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        AGY_FAST_HOST_AGENT: "claude-code",
        AGY_FAST_CACHE_DIR: cache,
        AGY_FAST_AUTO_UPDATE: "off",
        TEST_CWD: dir,
      };
      delete env.AGY_FAST_INLINE_MAX_BYTES;
      const replies = await runServer(
        [
          {
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } },
          },
          { jsonrpc: "2.0", method: "notifications/initialized" },
          { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
          {
            jsonrpc: "2.0",
            id: 3,
            method: "tools/call",
            params: {
              name: "batch_search",
              arguments: {
                cwd: dir,
                queries: [{ type: "text", pattern: "needle", maxResults: 200 }],
              },
            },
          },
          {
            jsonrpc: "2.0",
            id: 4,
            method: "tools/call",
            params: {
              name: "read_slices",
              arguments: { cwd: dir, lineRanges: ["big.ts:1-120"] },
            },
          },
        ],
        env,
      );
      const init = replies.find((r) => r.id === 1)?.result;
      assert.ok(init, "initialize reply");
      assert.equal(typeof init.instructions, "string");
      assert.match(init.instructions, /context-mode/);

      const list = replies.find((r) => r.id === 2)?.result;
      assert.ok(list, "tools/list reply");
      const descriptions = (list.tools as Array<{ description: string }>).map((t) => t.description).join("\n");
      assert.doesNotMatch(descriptions, FOREIGN_WORDING);
      assert.doesNotMatch(descriptions, /\b(?:8500|8000)\b|4000 chars/);
      assert.match(descriptions, /3800/);
      // Claude Code defers MCP tools unless _meta asks otherwise; the two that compete with
      // context-mode's always-loaded ctx_execute stay loaded.
      const loaded = (list.tools as Array<{ name: string; _meta?: Record<string, unknown> }>)
        .filter((t) => t._meta?.["anthropic/alwaysLoad"] === true)
        .map((t) => t.name)
        .sort();
      assert.deepEqual(loaded, ["apply_edits", "run_checks"]);

      const call = replies.find((r) => r.id === 3)?.result;
      assert.ok(call, "tools/call reply");
      const text = (call.content as Array<{ type: string; text: string }>)
        .filter((c) => c.type === "text")
        .map((c) => c.text)
        .join("\n");
      assert.ok(
        Buffer.byteLength(text, "utf8") <= DEFAULT_INLINE_MAX_BYTES,
        `result is ${Buffer.byteLength(text, "utf8")} bytes`,
      );
      assert.ok(Buffer.byteLength(text, "utf8") < CONTEXT_MODE_PASSTHROUGH_BYTES);

      // Runtime tips (not only descriptions) must speak Claude Code's tools.
      const slices = replies.find((r) => r.id === 4)?.result;
      assert.ok(slices, "read_slices reply");
      const slicesText = (slices.content as Array<{ type: string; text: string }>)
        .filter((c) => c.type === "text")
        .map((c) => c.text)
        .join("\n");
      assert.match(slicesText, /\[tip: /);
      assert.match(slicesText, /Read\(offset, limit\)/);
      assert.doesNotMatch(slicesText, FOREIGN_WORDING);
      assert.ok(Buffer.byteLength(slicesText, "utf8") < CONTEXT_MODE_PASSTHROUGH_BYTES);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

