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
      if (total + buf.length > MAX_STDIN_BYTES) {
        // Oversized payload: keep what fits; the entry only needs the result's first lines.
        chunks.push(buf.subarray(0, Math.max(0, MAX_STDIN_BYTES - total)));
        total = MAX_STDIN_BYTES;
        finish();
        return;
      }
      chunks.push(buf);
      total += buf.length;
      if (endsWithCloseBrace(buf) && hasCompleteJsonObject()) {
        finish();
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
      process.stdin.on("error", ignoreLateError);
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
