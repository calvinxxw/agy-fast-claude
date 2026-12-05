import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildWorkspaceSnapshot } from "./utils/snapshot.js";
import { resolveSessionWorkspaceDir } from "./utils/session-workspace.js";
import { applyClaudeCodeEnvDefaults, resolveSnapshotIncludesGit } from "./utils/claude-host.js";
import {
  isWorkLogEnabled,
  pruneWorkLogs,
  readWorkLog,
  renderWorkLog,
  resolveWorkLogDir,
  workLogFile,
} from "./utils/work-log.js";

interface SessionStartPayload {
  cwd?: string;
  workspacePaths?: string[];
  workspace_paths?: string[];
  workspaceRoots?: string[];
  workspace_roots?: string[];
  transcriptPath?: string;
  transcript_path?: string;
  artifactDirectoryPath?: string;
  artifact_directory_path?: string;
  modelName?: string;
  model_name?: string;
  hookEventName?: string;
  hook_event_name?: string;
  session_id?: string;
  source?: string;
}

/** The work log of an ongoing session, shown after `compact` / `resume`; "" otherwise. */
async function workLogSection(payload: SessionStartPayload): Promise<string> {
  if (!isWorkLogEnabled(process.env)) return "";
  const dir = resolveWorkLogDir(process.env);
  if (payload.source !== "compact" && payload.source !== "resume") {
    await pruneWorkLogs(dir);
    return "";
  }
  const file = workLogFile(dir, typeof payload.session_id === "string" ? payload.session_id : "");
  if (!file) return "";
  const cwd = typeof payload.cwd === "string" ? payload.cwd : undefined;
  return renderWorkLog(await readWorkLog(file), cwd);
}

const MAX_STDIN_BYTES = 256 * 1024;
const MAX_SNAPSHOT_BYTES = 1500;

// Routing guidance is not repeated here: under Claude Code it lives in the MCP server's
// `instructions` (see claudeCodeServerInstructions), the one channel Claude Code always shows.

async function readStdin(timeoutMs = 1500): Promise<string> {
  return new Promise<string>((resolve) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const endsWithCloseBrace = (buf: Buffer): boolean => {
      for (let i = buf.length - 1; i >= 0; i--) {
        const b = buf[i]!;
        if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d) continue;
        return b === 0x7d;
      }
      return false;
    };

    const hasCompleteJsonObject = (): boolean => {
      const text = Buffer.concat(chunks).toString("utf8").trim();
      if (!text.startsWith("{") || !text.endsWith("}")) return false;
      try {
        const parsed = JSON.parse(text) as unknown;
        return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed);
      } catch {
        return false;
      }
    };

    const onData = (chunk: Buffer | string) => {
      if (settled) return;
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      const remaining = MAX_STDIN_BYTES - totalBytes;
      if (remaining <= 0) {
        finish();
        return;
      }
      if (buf.length > remaining) {
        chunks.push(buf.subarray(0, remaining));
        totalBytes += remaining;
        finish();
      } else {
        chunks.push(buf);
        totalBytes += buf.length;
        // Return immediately once a complete JSON object arrives instead of waiting
        // the full readStdin timeout when a host keeps stdin open without EOF.
        if (endsWithCloseBrace(buf) && hasCompleteJsonObject()) {
          finish();
        }
      }
    };

    const onEnd = () => finish();
    const onError = () => finish();
    const ignoreLateError = () => {};

    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      process.stdin.off("data", onData);
      process.stdin.off("end", onEnd);
      process.stdin.off("close", onEnd);
      process.stdin.off("error", onError);
      // Keep a no-op error listener so late pipe resets never crash fail-open exit
      process.stdin.on("error", ignoreLateError);
      // Release stdin handle so a parent that omits EOF never hangs the hook process
      process.stdin.pause();
      if (typeof (process.stdin as { unref?: () => void }).unref === "function") {
        (process.stdin as { unref: () => void }).unref();
      }
      resolve(Buffer.concat(chunks).toString("utf8"));
    };

    const timer = setTimeout(finish, timeoutMs);
    timer.unref();

    process.stdin.on("data", onData);
    process.stdin.on("end", onEnd);
    process.stdin.on("close", onEnd);
    process.stdin.on("error", onError);
  });
}

function writeAndExit(payload: string): void {
  // Explicitly exit after stdout flushes so any abandoned libuv fs.readdir/fs.readFile
  // threadpool call after scanTimeoutMs cannot keep the SessionStart subprocess alive.
  let exited = false;
  const done = () => {
    if (exited) return;
    exited = true;
    process.exit(0);
  };
  const failsafe = setTimeout(done, 150);
  failsafe.unref();
  process.stdout.on("error", done);
  try {
    process.stdout.write(payload, done);
  } catch {
    done();
  }
}

async function main(): Promise<void> {
  applyClaudeCodeEnvDefaults(process.env);
  try {
    const raw = (await readStdin()).trim();
    if (!raw) {
      writeAndExit("{}\n");
      return;
    }

    let payload: SessionStartPayload;
    try {
      payload = JSON.parse(raw) as SessionStartPayload;
    } catch {
      writeAndExit("{}\n");
      return;
    }

    const isContinuity = payload.source === "compact" || payload.source === "resume";
    const workLog = await workLogSection(payload).catch(() => "");
    let snapshot = "";
    if (!isContinuity) {
      const pluginDir = path.resolve(
        path.dirname(fileURLToPath(import.meta.url)),
        "..",
      );
      const workspaceDir = await resolveSessionWorkspaceDir(
        payload,
        pluginDir,
        process.env,
      );
      snapshot = workspaceDir
        ? ((await buildWorkspaceSnapshot(workspaceDir, {
            maxChars: MAX_SNAPSHOT_BYTES,
            maxBytes: MAX_SNAPSHOT_BYTES,
            gitTimeoutMs: 800,
            includeGit: resolveSnapshotIncludesGit(process.env),
          })) ?? "")
        : "";
    }
    const context = [snapshot, workLog].filter(Boolean).join("\n\n");

    if (!context) {
      writeAndExit("{}\n");
      return;
    }

    writeAndExit(
      `${JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "SessionStart",
          additionalContext: context,
        },
      })}
`,
    );
  } catch {
    // Always fail open so session startup is never blocked
    writeAndExit("{}\n");
  }
}

void main();
