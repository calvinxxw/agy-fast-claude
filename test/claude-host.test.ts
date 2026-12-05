import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  applyClaudeCodeEnvDefaults,
  CLAUDE_CODE_INLINE_MAX_BYTES,
  claudeCodeServerInstructions,
  isClaudeCodeHost,
  resolveHostTerms,
  resolveAlwaysLoadTools,
  resolveInlineMaxBytes,
  resolveSnapshotIncludesGit,
  spillInspectHint,
} from "../src/utils/claude-host.js";
import { isInstalledPluginPath } from "../src/utils/session-workspace.js";

const NO_ARGV: string[] = [];
// context-mode replaces any mcp__* PostToolUse result whose UTF-8 text exceeds this many bytes.
const CONTEXT_MODE_PASSTHROUGH_BYTES = 4096;

describe("claude-host: detection and limits", () => {
  it("detects Claude Code from AGY_FAST_HOST_AGENT, --host and CLAUDE_PLUGIN_ROOT", () => {
    assert.equal(isClaudeCodeHost({}, NO_ARGV), false);
    assert.equal(isClaudeCodeHost({ AGY_FAST_HOST_AGENT: "claude-code" }, NO_ARGV), true);
    assert.equal(isClaudeCodeHost({ CLAUDE_PLUGIN_ROOT: "/x" }, NO_ARGV), true);
    assert.equal(isClaudeCodeHost({}, ["node", "s.mjs", "--host", "claude-code"]), true);
    assert.equal(isClaudeCodeHost({}, ["node", "s.mjs", "--host=claude-code"]), true);
    // An explicit non-Claude agent wins over an inherited CLAUDE_PLUGIN_ROOT.
    assert.equal(
      isClaudeCodeHost({ AGY_FAST_HOST_AGENT: "antigravity", CLAUDE_PLUGIN_ROOT: "/x" }, NO_ARGV),
      false,
    );
  });

  it("keeps the Claude Code inline ceiling under context-mode's passthrough threshold", () => {
    assert.ok(CLAUDE_CODE_INLINE_MAX_BYTES < CONTEXT_MODE_PASSTHROUGH_BYTES);
    assert.equal(resolveInlineMaxBytes({ AGY_FAST_HOST_AGENT: "claude-code" }, NO_ARGV), 3800);
    assert.equal(resolveInlineMaxBytes({}, NO_ARGV), 8800);
    assert.equal(resolveInlineMaxBytes({ AGY_FAST_INLINE_MAX_BYTES: "5000" }, NO_ARGV), 5000);
    assert.equal(resolveInlineMaxBytes({ AGY_FAST_INLINE_MAX_BYTES: "10" }, NO_ARGV), 2000);
    assert.equal(resolveInlineMaxBytes({ AGY_FAST_INLINE_MAX_BYTES: "99999" }, NO_ARGV), 8800);
    assert.equal(
      resolveInlineMaxBytes({ AGY_FAST_INLINE_MAX_BYTES: "abc", CLAUDE_PLUGIN_ROOT: "/x" }, NO_ARGV),
      3800,
    );
  });

  it("names Read(offset, limit) in spill footers under Claude Code only", () => {
    assert.match(spillInspectHint({ AGY_FAST_HOST_AGENT: "claude-code" }), /Read\(offset, limit\)/);
    assert.match(spillInspectHint({ AGY_FAST_HOST_AGENT: "antigravity" }), /read_file\(StartLine, EndLine\)/);
  });

  it("recognises the Claude Code plugin cache as an installed plugin path", () => {
    const claude = { AGY_FAST_HOST_AGENT: "claude-code" };
    const cached = "/home/u/.claude/plugins/cache/agy-fast/agy-fast/0.3.4/dist";
    assert.equal(
      isInstalledPluginPath("C:\\Users\\u\\.claude\\plugins\\cache\\agy-fast\\agy-fast\\0.3.4", claude),
      true,
    );
    assert.equal(isInstalledPluginPath(cached, claude), true);
    assert.equal(isInstalledPluginPath("/home/u/projects/my-app", claude), false);
    // Antigravity behaviour is unchanged: a Claude Code cache path is not a plugin dir there.
    assert.equal(isInstalledPluginPath(cached, {}), false);
  });
});

describe("claude-host: env defaults", () => {
  it("is a no-op outside Claude Code", () => {
    const env: NodeJS.ProcessEnv = { HOME: "/home/u" };
    assert.equal(applyClaudeCodeEnvDefaults(env, NO_ARGV), false);
    assert.deepEqual(env, { HOME: "/home/u" });
  });

  it("maps CLAUDE_PLUGIN_ROOT/DATA and turns the self-updater off", () => {
    const root = path.resolve(os.tmpdir(), "plugin-root");
    const data = path.resolve(os.tmpdir(), "plugin-data");
    const env: NodeJS.ProcessEnv = { CLAUDE_PLUGIN_ROOT: root, CLAUDE_PLUGIN_DATA: data };
    assert.equal(applyClaudeCodeEnvDefaults(env, NO_ARGV), true);
    assert.equal(env.PLUGIN_ROOT, root);
    assert.equal(env.AGY_FAST_CACHE_DIR, data);
    assert.equal(env.AGY_FAST_AUTO_UPDATE, "off");
    assert.equal(env.AGY_FAST_HOST_AGENT, "claude-code");
  });

  it("never overrides explicit settings and ignores unexpanded placeholders", () => {
    const home = path.resolve(os.tmpdir(), "home-u");
    const custom = path.resolve(os.tmpdir(), "custom-cache");
    const env: NodeJS.ProcessEnv = {
      AGY_FAST_HOST_AGENT: "claude-code",
      CLAUDE_PLUGIN_DATA: "${CLAUDE_PLUGIN_DATA}",
      HOME: home,
      USERPROFILE: home,
      AGY_FAST_AUTO_UPDATE: "notify",
    };
    applyClaudeCodeEnvDefaults(env, NO_ARGV);
    assert.equal(env.AGY_FAST_CACHE_DIR, path.join(home, ".claude", "cache", "agy-fast"));
    assert.equal(env.AGY_FAST_AUTO_UPDATE, "notify");

    const env2: NodeJS.ProcessEnv = { AGY_FAST_HOST_AGENT: "claude-code", AGY_FAST_CACHE_DIR: custom };
    applyClaudeCodeEnvDefaults(env2, NO_ARGV);
    assert.equal(env2.AGY_FAST_CACHE_DIR, custom);
  });
});

describe("claude-host: snapshot git section", () => {
  it("defaults off under Claude Code, on elsewhere, and honours AGY_FAST_SNAPSHOT_GIT", () => {
    assert.equal(resolveSnapshotIncludesGit(true, {}), false);
    assert.equal(resolveSnapshotIncludesGit(false, {}), true);
    assert.equal(resolveSnapshotIncludesGit(true, { AGY_FAST_SNAPSHOT_GIT: "on" }), true);
    assert.equal(resolveSnapshotIncludesGit(false, { AGY_FAST_SNAPSHOT_GIT: "OFF" }), false);
    assert.equal(resolveSnapshotIncludesGit(true, { AGY_FAST_SNAPSHOT_GIT: "bogus" }), false);
  });
});

// Wording that only makes sense inside Antigravity; it must never reach a Claude Code model.
const ANTIGRAVITY_ONLY = /read_file|run_command|call_mcp_tool|Desktop 2\.0|8800|8\.8KB|46KB/;

describe("claude-host: host terms", () => {
  it("names each host's own tools and inline ceiling", () => {
    const claude = resolveHostTerms({ AGY_FAST_HOST_AGENT: "claude-code" }, NO_ARGV);
    assert.equal(claude.claudeCode, true);
    assert.equal(claude.rangedRead, "Read(offset, limit)");
    assert.equal(claude.shell, "Bash");
    assert.equal(claude.inlineMaxBytes, CLAUDE_CODE_INLINE_MAX_BYTES);
    for (const text of Object.values(claude)) {
      if (typeof text === "string") assert.doesNotMatch(text, ANTIGRAVITY_ONLY);
    }

    const agy = resolveHostTerms({}, NO_ARGV);
    assert.equal(agy.claudeCode, false);
    assert.equal(agy.rangedRead, "read_file(StartLine, EndLine)");
    assert.equal(agy.shell, "run_command");
    assert.equal(agy.inlineMaxBytes, 8800);
  });
});

describe("claude-host: server instructions", () => {
  it("split the work with context-mode and give every call shape", () => {
    const text = claudeCodeServerInstructions(
      resolveHostTerms({ AGY_FAST_HOST_AGENT: "claude-code" }, NO_ARGV),
    );
    assert.match(text, /context-mode/);
    assert.match(text, /ctx_execute/);
    assert.match(text, /ctx_batch/);
    assert.match(text, /hunks:\[\{target, replacement\}\]/);
    for (const tool of ["apply_edits", "batch_search", "quick_outline", "read_slices", "run_checks"]) {
      assert.match(text, new RegExp(tool));
    }
    assert.doesNotMatch(text, ANTIGRAVITY_ONLY);
    // Claude Code keeps MCP server instructions in the system prompt; stay compact.
    assert.ok(text.length <= 2048, `instructions are ${text.length} chars`);
  });
});

describe("claude-host: always-loaded tools", () => {
  it("keeps apply_edits and run_checks loaded under Claude Code only, overridable by env", () => {
    const claude = { AGY_FAST_HOST_AGENT: "claude-code" };
    assert.deepEqual([...resolveAlwaysLoadTools(claude, NO_ARGV)].sort(), ["apply_edits", "run_checks"]);
    assert.equal(resolveAlwaysLoadTools({ AGY_FAST_HOST_AGENT: "antigravity" }, NO_ARGV).size, 0);
    assert.equal(resolveAlwaysLoadTools({ ...claude, AGY_FAST_ALWAYS_LOAD: "off" }, NO_ARGV).size, 0);
    assert.deepEqual(
      [...resolveAlwaysLoadTools({ ...claude, AGY_FAST_ALWAYS_LOAD: " batch_search , run_checks " }, NO_ARGV)],
      ["batch_search", "run_checks"],
    );
  });
});

function runServer(
  messages: object[],
  env: NodeJS.ProcessEnv,
): Promise<Array<{ id?: number; result?: any }>> {
  const script = path.resolve(process.cwd(), "dist", "mcp-server.mjs");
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
      assert.doesNotMatch(descriptions, ANTIGRAVITY_ONLY);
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
        Buffer.byteLength(text, "utf8") <= CLAUDE_CODE_INLINE_MAX_BYTES,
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
      assert.doesNotMatch(slicesText, ANTIGRAVITY_ONLY);
      assert.ok(Buffer.byteLength(slicesText, "utf8") < CONTEXT_MODE_PASSTHROUGH_BYTES);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

