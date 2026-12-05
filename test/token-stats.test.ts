import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { runChecks } from "../src/tools/run-checks.js";
import {
  appendStatsEntry,
  buildStatsEntry,
  isStatsEnabled,
  parseStatsLines,
  readStatsEntries,
  renderStatsReport,
  resolveStatsDir,
  resolveStatsReportDir,
} from "../src/utils/token-stats.js";

const tmpDirs: string[] = [];
async function makeTmp(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "agy-stats-"));
  tmpDirs.push(dir);
  return dir;
}
after(async () => {
  for (const d of tmpDirs) await fs.rm(d, { recursive: true, force: true });
});

describe("token-stats", () => {
  it("raw never drops below sent", () => {
    assert.deepEqual(buildStatsEntry("batch_search", "abcd", undefined, false, 1), {
      t: 1,
      tool: "batch_search",
      raw: 4,
      sent: 4,
    });
    assert.equal(buildStatsEntry("x", "abcd", 2, false, 1).raw, 4);
    assert.equal(buildStatsEntry("x", "abcd", 100, true, 1).raw, 100);
    assert.equal(buildStatsEntry("x", "abcd", 100, true, 1).err, true);
  });

  it("honours AGY_FAST_STATS and AGY_FAST_STATS_DIR", () => {
    assert.equal(isStatsEnabled({ AGY_FAST_STATS: "off" }), false);
    assert.equal(isStatsEnabled({}), true);
    const dir = path.resolve("some-dir");
    assert.equal(resolveStatsDir({ AGY_FAST_STATS_DIR: dir }), dir);
  });

  it("--stats finds the plugin data dir when CLAUDE_PLUGIN_DATA is unset", async () => {
    const config = await makeTmp();
    const data = path.join(config, "plugins", "data");
    const ours = path.join(data, "agy-fast-agy-fast");
    const older = path.join(data, "agy-fast-other");
    const foreign = path.join(data, "context-mode-context-mode");
    for (const d of [ours, older, foreign]) await fs.mkdir(d, { recursive: true });
    await appendStatsEntry(older, { t: 1, tool: "x", raw: 1, sent: 1 });
    await fs.utimes(path.join(older, "stats.jsonl"), 1, 1);
    await appendStatsEntry(ours, { t: 2, tool: "x", raw: 1, sent: 1 });
    await fs.writeFile(path.join(foreign, "stats.jsonl"), "");
    const env = { CLAUDE_CONFIG_DIR: config };
    assert.equal(resolveStatsReportDir(env), ours);
    // explicit settings and our own CLAUDE_PLUGIN_DATA still win
    const explicit = path.resolve("explicit-stats");
    assert.equal(resolveStatsReportDir({ ...env, AGY_FAST_STATS_DIR: explicit }), explicit);
    assert.equal(resolveStatsReportDir({ ...env, CLAUDE_PLUGIN_DATA: older }), older);
    // nothing recorded anywhere: same answer as resolveStatsDir
    const empty = await makeTmp();
    assert.equal(
      resolveStatsReportDir({ CLAUDE_CONFIG_DIR: empty, HOME: empty, USERPROFILE: empty }),
      resolveStatsDir({ CLAUDE_CONFIG_DIR: empty, HOME: empty, USERPROFILE: empty }),
    );
  });

  it("appends, reads back and skips torn lines", async () => {
    const dir = await makeTmp();
    await appendStatsEntry(dir, { t: 1, tool: "run_checks", raw: 1000, sent: 100 });
    await appendStatsEntry(dir, { t: 2, tool: "batch_search", raw: 50, sent: 50 });
    await fs.appendFile(path.join(dir, "stats.jsonl"), "{\"t\":3,\"tool\"\n");
    const entries = await readStatsEntries(dir);
    assert.equal(entries.length, 2);
    assert.equal(parseStatsLines("not json\n").length, 0);
  });

  it("renders totals and per-tool rows", () => {
    const now = Date.now();
    const report = renderStatsReport(
      [
        { t: now, tool: "run_checks", raw: 4000, sent: 400 },
        { t: now, tool: "batch_search", raw: 1000, sent: 1000 },
      ],
      now,
    );
    assert.match(report, /5000 B|4\.9 KB/);
    assert.match(report, /kept out \(72\.0%\)/);
    assert.match(report, /about 900 tokens/);
    assert.match(report, /run_checks/);
    assert.equal(renderStatsReport([]).includes("no tool calls"), true);
  });

  it("run_checks reports the full command output as rawBytes", async () => {
    const dir = await makeTmp();
    const res = await runChecks({
      cwd: dir,
      commands: [
        { name: "big", command: "node -e \"for(let i=0;i<2000;i++)console.log('line '+i)\"" },
        { name: "ok", command: "node -e \"console.log('ok')\"" },
      ],
    });
    assert.equal(res.isError, false);
    assert.ok(typeof res.rawBytes === "number");
    assert.ok(res.rawBytes! > Buffer.byteLength(res.text, "utf8"));
  });
});
