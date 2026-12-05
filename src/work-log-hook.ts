// PostToolUse / PostToolUseFailure hook for apply_edits and run_checks: appends one line to the
// session's work log (see src/utils/work-log.ts). Prints nothing and always exits 0, so it can
// never block or alter a tool result.
import { applyClaudeCodeEnvDefaults } from "./utils/claude-host.js";
import {
  appendWorkLogEntry,
  buildWorkLogEntry,
  isWorkLogEnabled,
  resolveWorkLogDir,
  workLogFile,
  type WorkLogHookPayload,
} from "./utils/work-log.js";

const MAX_STDIN_BYTES = 1024 * 1024;

function readStdin(timeoutMs = 2000): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      process.stdin.removeAllListeners("data");
      process.stdin.on("error", () => {});
      process.stdin.pause();
      resolve(Buffer.concat(chunks).toString("utf8"));
    };
    const timer = setTimeout(finish, timeoutMs);
    timer.unref();
    process.stdin.on("data", (chunk: Buffer) => {
      if (total + chunk.length > MAX_STDIN_BYTES) {
        // Oversized payload: keep what fits; the entry only needs the result's first lines.
        chunks.push(chunk.subarray(0, Math.max(0, MAX_STDIN_BYTES - total)));
        finish();
        return;
      }
      chunks.push(chunk);
      total += chunk.length;
    });
    process.stdin.on("end", finish);
    process.stdin.on("error", finish);
  });
}

async function main(): Promise<void> {
  try {
    applyClaudeCodeEnvDefaults(process.env);
    if (!isWorkLogEnabled(process.env)) return;
    const payload = JSON.parse(await readStdin()) as WorkLogHookPayload;
    const sessionId = typeof payload.session_id === "string" ? payload.session_id : "";
    const file = workLogFile(resolveWorkLogDir(process.env), sessionId);
    const entry = file ? buildWorkLogEntry(payload) : null;
    if (file && entry) await appendWorkLogEntry(file, entry);
  } catch {
    // Fail open: a broken payload or unwritable directory must never surface to the session.
  }
}

void main().finally(() => process.exit(0));
