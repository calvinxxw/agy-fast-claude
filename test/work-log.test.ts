import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { runApplyEdits } from "../src/tools/apply-edits.js";
import { runChecks } from "../src/tools/run-checks.js";
import {
  buildWorkLogEntry,
  readWorkLog,
  renderWorkLog,
  resolveWorkLogDir,
  workLogFile,
  type WorkLogEntry,
} from "../src/utils/work-log.js";

const nodeBin = JSON.stringify(process.execPath);
const DIST = path.resolve(process.cwd(), "claude-plugin", "dist");
const EDITS = "mcp__plugin_agy-fast_fast__apply_edits";
const CHECKS = "mcp__plugin_agy-fast_fast__run_checks";

function runScript(
  script: string,
  stdin: string,
  env: Record<string, string>,
): Promise<{ code: number | null; stdout: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(DIST, script)], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      env: { ...process.env, ...env },
    });
    let stdout = "";
    child.stdout.on("data", (d) => (stdout += d.toString("utf8")));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout }));
    child.stdin.end(stdin);
  });
}

describe("work log", () => {
  let workDir: string;
  let logDir: string;

  before(async () => {
    workDir = await fs.mkdtemp(path.join(os.tmpdir(), "agy-fast-worklog-src-"));
    logDir = await fs.mkdtemp(path.join(os.tmpdir(), "agy-fast-worklog-log-"));
    await fs.writeFile(path.join(workDir, "a.ts"), "export const a = 1;\n", "utf8");
    await fs.writeFile(path.join(workDir, "b.ts"), "export const b = 1;\n", "utf8");
  });

  after(async () => {
    await fs.rm(workDir, { recursive: true, force: true });
    await fs.rm(logDir, { recursive: true, force: true });
  });

  it("records files from a real apply_edits success, resolved against cwd", async () => {
    const input = {
      cwd: workDir,
      edits: [
        { path: "a.ts", hunks: [{ target: "a = 1", replacement: "a = 2" }] },
        { file_path: "b.ts", old_string: "b = 1", new_string: "b = 2" },
      ],
      verify: `${nodeBin} -e "process.exit(1)"`,
    };
    // The Edit-tool entry shape is accepted at runtime but not modelled by ApplyEditsInput.
    const res = await runApplyEdits(input as unknown as Parameters<typeof runApplyEdits>[0]);
    assert.equal(res.isError, false);
    const entry = buildWorkLogEntry({ tool_name: EDITS, tool_input: input, tool_response: [{ type: "text", text: res.text }] });
    assert.ok(entry && entry.tool === "apply_edits");
    assert.deepEqual(entry.files, [path.join(workDir, "a.ts"), path.join(workDir, "b.ts")]);
    assert.equal(entry.verify, "FAIL");
  });

  it("skips dry runs, aborted edits and other tools", async () => {
    const aborted = await runApplyEdits({
      cwd: workDir,
      edits: [{ path: "a.ts", hunks: [{ target: "NOT THERE", replacement: "x" }] }],
    });
    assert.equal(aborted.isError, true);
    const input = { cwd: workDir, edits: [{ path: "a.ts", hunks: [] }] };
    assert.equal(buildWorkLogEntry({ tool_name: EDITS, tool_input: input, error: aborted.text }), null);
    assert.equal(
      buildWorkLogEntry({ tool_name: EDITS, tool_input: { ...input, dryRun: true }, tool_response: "Applied edits to 1 file(s):" }),
      null,
    );
    assert.equal(buildWorkLogEntry({ tool_name: "Edit", tool_input: input, tool_response: "Applied edits to 1 file(s):" }), null);
  });

  it("records per-command status from a real run_checks result", async () => {
    const input = {
      cwd: workDir,
      commands: [
        { command: `${nodeBin} -e "0"` },
        { name: "boom", command: `${nodeBin} -e "process.exit(2)"` },
      ],
    };
    const res = await runChecks(input);
    assert.equal(res.isError, true);
    const entry = buildWorkLogEntry({ tool_name: CHECKS, tool_input: input, tool_response: { content: [{ type: "text", text: res.text }] } });
    assert.ok(entry && entry.tool === "run_checks");
    assert.match(entry.summary, /^Checks: 1\/2 passed, 1 failed$/);
    assert.deepEqual(entry.checks.map((c) => c.status), ["PASS", "FAIL"]);
  });

  it("falls back to PASS when an all-pass header outlived a dropped line", () => {
    const entry = buildWorkLogEntry({
      tool_name: CHECKS,
      tool_input: { commands: [{ command: "npm test" }] },
      tool_response: "Checks: 1/1 passed (wall: 5ms)\n[... truncated]",
    });
    assert.ok(entry && entry.tool === "run_checks");
    assert.equal(entry.checks[0]!.status, "PASS");
  });

  it("renders newest files first, failures first, and stays under its byte cap", () => {
    const entries: WorkLogEntry[] = [
      { t: 1, tool: "apply_edits", files: ["/w/src/a.ts", "/w/src/b.ts"] },
      { t: 2, tool: "run_checks", summary: "Checks: 1/2 passed, 1 failed", checks: [
        { command: "npm test", status: "FAIL" }, { command: "tsc", status: "PASS" }] },
      { t: 3, tool: "apply_edits", files: ["/w/src/a.ts"], verify: "PASS" },
      { t: 4, tool: "run_checks", summary: "Checks: 1/1 passed", checks: [{ command: "tsc", status: "PASS" }] },
    ];
    const text = renderWorkLog(entries, path.resolve("/w"));
    assert.match(text, /Edited with apply_edits \(2, newest first\): src\/a\.ts, src\/b\.ts; last verify: PASS/);
    assert.match(text, /FAIL `npm test`; PASS `tsc`/);
    assert.equal(renderWorkLog([]), "");

    const many: WorkLogEntry[] = Array.from({ length: 200 }, (_, i) => ({
      t: i, tool: "apply_edits" as const, files: [`/w/${"x".repeat(60)}-${i}.ts`],
    }));
    assert.ok(Buffer.byteLength(renderWorkLog(many), "utf8") <= 900);
  });

  it("clears stale apply_edits verify after newer unverified edits or an all-pass run_checks", () => {
    // Later unverified apply_edits supersedes an earlier FAIL verify.
    const afterUnverifiedFail = renderWorkLog([
      { t: 1, tool: "apply_edits", files: ["/w/a.ts"], verify: "FAIL" },
      { t: 2, tool: "apply_edits", files: ["/w/b.ts"] },
    ], path.resolve("/w"));
    assert.match(afterUnverifiedFail, /Edited with apply_edits \(2, newest first\): b\.ts, a\.ts$/);
    assert.doesNotMatch(afterUnverifiedFail, /last verify/);

    // Later unverified apply_edits also supersedes an earlier PASS verify.
    const afterUnverifiedPass = renderWorkLog([
      { t: 1, tool: "apply_edits", files: ["/w/a.ts"], verify: "PASS" },
      { t: 2, tool: "apply_edits", files: ["/w/b.ts"] },
    ], path.resolve("/w"));
    assert.doesNotMatch(afterUnverifiedPass, /last verify/);

    // A newer all-pass run_checks clears a prior FAIL verify.
    const afterAllPassChecks = renderWorkLog([
      { t: 1, tool: "apply_edits", files: ["/w/a.ts"], verify: "FAIL" },
      { t: 2, tool: "run_checks", summary: "Checks: 1/1 passed", checks: [{ command: "npm test", status: "PASS" }] },
    ], path.resolve("/w"));
    assert.doesNotMatch(afterAllPassChecks, /last verify: FAIL/);
    assert.match(afterAllPassChecks, /PASS `npm test`/);

    // A failing run_checks does not clear a prior FAIL verify.
    const afterFailingChecks = renderWorkLog([
      { t: 1, tool: "apply_edits", files: ["/w/a.ts"], verify: "FAIL" },
      { t: 2, tool: "run_checks", summary: "Checks: 0/1 passed, 1 failed", checks: [{ command: "npm test", status: "FAIL" }] },
    ], path.resolve("/w"));
    assert.match(afterFailingChecks, /last verify: FAIL/);
  });

  it("ignores foreign plugin CLAUDE_PLUGIN_DATA when resolving work-log dir", () => {
    const home = path.resolve(os.tmpdir(), "agy-wl-home");
    const foreign = path.resolve(home, ".claude", "plugins", "data", "context-mode-context-mode");
    const own = path.resolve(home, ".claude", "plugins", "data", "agy-fast-agy-fast");
    assert.equal(
      resolveWorkLogDir({ CLAUDE_PLUGIN_DATA: foreign, HOME: home, USERPROFILE: home }),
      path.join(home, ".claude", "cache", "agy-fast", "work-log"),
    );
    assert.equal(
      resolveWorkLogDir({ CLAUDE_PLUGIN_DATA: own, HOME: home, USERPROFILE: home }),
      path.join(own, "work-log"),
    );
  });

  it("hook appends to the session log; SessionStart shows it only after compact or resume", async () => {
    const env = { AGY_FAST_WORK_LOG_DIR: logDir, AGY_FAST_SNAPSHOT_GIT: "off" };
    const sessionId = "sess-123";
    const post = await runScript("work-log-hook.mjs", JSON.stringify({
      session_id: sessionId,
      cwd: workDir,
      hook_event_name: "PostToolUse",
      tool_name: EDITS,
      tool_input: { edits: [{ path: "a.ts", hunks: [{ target: "x", replacement: "y" }] }] },
      tool_response: [{ type: "text", text: "Applied edits to 1 file(s):\n- a.ts: updated" }],
    }), env);
    assert.equal(post.code, 0);
    assert.equal(post.stdout, "");
    const logged = await readWorkLog(workLogFile(logDir, sessionId)!);
    assert.equal(logged.length, 1);

    const start = (source: string, sid = sessionId) =>
      runScript("session-start.mjs", JSON.stringify({ session_id: sid, cwd: workDir, source }), env);
    const compact = await start("compact");
    assert.equal(compact.code, 0);
    const ctx = JSON.parse(compact.stdout).hookSpecificOutput.additionalContext as string;
    assert.match(ctx, /agy-fast work log/);
    assert.match(ctx, /Edited with apply_edits \(1, newest first\): a\.ts/);
    assert.doesNotMatch(ctx, /\[agy-fast startup snapshot\]/);

    const resumeEmpty = await start("resume", "sess-no-log");
    assert.equal(resumeEmpty.code, 0);
    assert.deepEqual(JSON.parse(resumeEmpty.stdout), {});

    const fresh = await start("startup");
    assert.match(fresh.stdout, /\[agy-fast startup snapshot\]/);
    assert.doesNotMatch(fresh.stdout, /agy-fast work log/);
  });

  it("hook never fails on garbage input or when switched off", async () => {
    const garbage = await runScript("work-log-hook.mjs", "not json", { AGY_FAST_WORK_LOG_DIR: logDir });
    assert.equal(garbage.code, 0);
    assert.equal(garbage.stdout, "");
    const off = await runScript("work-log-hook.mjs", JSON.stringify({
      session_id: "sess-off", tool_name: EDITS, tool_input: { edits: [{ path: "a.ts" }] },
      tool_response: "Applied edits to 1 file(s):",
    }), { AGY_FAST_WORK_LOG_DIR: logDir, AGY_FAST_WORK_LOG: "off" });
    assert.equal(off.code, 0);
    assert.deepEqual(await readWorkLog(workLogFile(logDir, "sess-off")!), []);
  });

  it("records bestEffort partial applies, skips no-ops, and supports bare-string run_checks", async () => {
    const partialDir = await fs.mkdtemp(path.join(os.tmpdir(), "agy-fast-worklog-partial-"));
    try {
      await fs.writeFile(path.join(partialDir, "ok.ts"), "export const ok = 1;\n", "utf8");
      await fs.writeFile(path.join(partialDir, "same.ts"), "export const same = 1;\n", "utf8");
      await fs.writeFile(path.join(partialDir, "bad.ts"), "export const bad = 1;\n", "utf8");

      // 1. bestEffort partial apply (ok.ts written, same.ts no-op, bad.ts failed -> isError: true)
      const partialInput = {
        cwd: partialDir,
        bestEffort: true,
        edits: [
          { path: "ok.ts", hunks: [{ target: "ok = 1", replacement: "ok = 2" }] },
          { path: "same.ts", hunks: [{ target: "same = 1", replacement: "same = 1" }] },
          { path: "bad.ts", hunks: [{ target: "MISSING", replacement: "x" }] },
        ],
      };
      const partialRes = await runApplyEdits(partialInput);
      assert.equal(partialRes.isError, true);
      const partialEntry = buildWorkLogEntry({
        tool_name: EDITS,
        tool_input: partialInput,
        error: `MCP error:\n${partialRes.text}`,
      });
      assert.ok(partialEntry && partialEntry.tool === "apply_edits");
      assert.deepEqual(partialEntry.files, [path.join(partialDir, "ok.ts")]);

      // 2. bestEffort partial apply when Applied list is omitted for diagnostics
      const omittedEntry = buildWorkLogEntry({
        tool_name: EDITS,
        tool_input: partialInput,
        error: [
          "Partial edit applied (1/3 file(s) written, 1 unchanged; 1 file(s) failed — do NOT re-send applied files):",
          "",
          "Failed (retry all intended edits for these failed files; skip applied files):",
          "- bad.ts hunk #1: target not found",
          "",
          "Applied: 1 file written, 1 unchanged (list omitted to preserve failure diagnostics).",
        ].join("\n"),
      });
      assert.ok(omittedEntry && omittedEntry.tool === "apply_edits");
      assert.ok(omittedEntry.files.includes(path.join(partialDir, "ok.ts")));
      assert.ok(!omittedEntry.files.includes(path.join(partialDir, "bad.ts")));

      // 3. 0-written pure no-op edit is skipped
      const noOpInput = {
        cwd: partialDir,
        edits: [{ path: "same.ts", hunks: [{ target: "same = 1", replacement: "same = 1" }] }],
      };
      const noOpRes = await runApplyEdits(noOpInput);
      assert.equal(noOpRes.isError, false);
      assert.equal(
        buildWorkLogEntry({ tool_name: EDITS, tool_input: noOpInput, tool_response: noOpRes.text }),
        null,
      );

      // 4. Mixed written + no-op edit records only the written file
      const mixedInput = {
        cwd: partialDir,
        edits: [
          { path: "ok.ts", hunks: [{ target: "ok = 2", replacement: "ok = 3" }] },
          { path: "same.ts", hunks: [{ target: "same = 1", replacement: "same = 1" }] },
        ],
      };
      const mixedRes = await runApplyEdits(mixedInput);
      assert.equal(mixedRes.isError, false);
      const mixedEntry = buildWorkLogEntry({ tool_name: EDITS, tool_input: mixedInput, tool_response: mixedRes.text });
      assert.ok(mixedEntry && mixedEntry.tool === "apply_edits");
      assert.deepEqual(mixedEntry.files, [path.join(partialDir, "ok.ts")]);

      // 5. Bare-string run_checks commands + prefixed PostToolUseFailure.error
      const strCheckInput = {
        cwd: partialDir,
        commands: [`${nodeBin} -e "0"`, `${nodeBin} -e "process.exit(1)"`],
      };
      const strCheckRes = await runChecks(strCheckInput as unknown as Parameters<typeof runChecks>[0]);
      assert.equal(strCheckRes.isError, true);
      const strCheckEntry = buildWorkLogEntry({
        tool_name: CHECKS,
        tool_input: strCheckInput,
        error: `Tool failed:\n${strCheckRes.text}`,
      });
      assert.ok(strCheckEntry && strCheckEntry.tool === "run_checks");
      assert.equal(strCheckEntry.checks.length, 2);
      assert.deepEqual(strCheckEntry.checks.map((c) => c.status), ["PASS", "FAIL"]);

      // 6. Windows path case deduplication
      if (process.platform === "win32") {
        const lower = path.join(partialDir, "ok.ts").toLowerCase();
        const upper = path.join(partialDir, "ok.ts").toUpperCase();
        const rendered = renderWorkLog(
          [
            { t: 1, tool: "apply_edits", files: [lower] },
            { t: 2, tool: "apply_edits", files: [upper] },
          ],
          partialDir,
        );
        assert.match(rendered, /Edited with apply_edits \(1, newest first\):/);
      }
    } finally {
      await fs.rm(partialDir, { recursive: true, force: true });
    }
  });

  it("work-log hook exits immediately once a complete JSON object arrives without stdin EOF", async () => {
    const start = performance.now();
    const result = await new Promise<{ code: number | null; ms: number }>((resolve, reject) => {
      const child = spawn(process.execPath, [path.join(DIST, "work-log-hook.mjs")], {
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        env: { ...process.env, AGY_FAST_WORK_LOG_DIR: logDir },
      });
      child.on("error", reject);
      child.on("close", (code) => resolve({ code, ms: performance.now() - start }));
      child.stdin.write(JSON.stringify({
        session_id: "sess-no-eof",
        cwd: workDir,
        hook_event_name: "PostToolUse",
        tool_name: EDITS,
        tool_input: { edits: [{ path: "a.ts" }] },
        tool_response: "Applied edits to 1 file(s):\n- a.ts: updated",
      }));
      // Intentionally leave stdin open (no child.stdin.end())
    });
    assert.equal(result.code, 0);
    assert.ok(result.ms < 1500, `Expected fast exit without stdin EOF, took ${result.ms.toFixed(0)}ms`);
    const logged = await readWorkLog(workLogFile(logDir, "sess-no-eof")!);
    assert.equal(logged.length, 1);
  });
});
