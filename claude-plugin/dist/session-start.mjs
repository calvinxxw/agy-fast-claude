// agy-fast SessionStart Hook (bundled zero-dependency ESM)


// src/session-start.ts
import path6 from "node:path";
import { fileURLToPath } from "node:url";

// src/utils/snapshot.ts
import { promises as fs2 } from "node:fs";
import os3 from "node:os";
import path3 from "node:path";
import { performance } from "node:perf_hooks";

// src/utils/exec-utils.ts
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
var DEFAULT_MAX_OUTPUT_BYTES = 1024 * 1024;
var WINDOWS_CODEPAGE_LABELS = {
  866: "ibm866",
  874: "windows-874",
  936: "gb18030",
  54936: "gb18030",
  950: "big5",
  932: "shift_jis",
  949: "euc-kr",
  1250: "windows-1250",
  1251: "windows-1251",
  1252: "windows-1252",
  1253: "windows-1253",
  1254: "windows-1254",
  1255: "windows-1255",
  1256: "windows-1256",
  1257: "windows-1257",
  1258: "windows-1258",
  65001: "utf-8"
};
var strictUtf8Decoder = new TextDecoder("utf-8", { fatal: true });
var cachedWindowsFallbackEncoding;
var fallbackDecoderCache = /* @__PURE__ */ new Map();
function parseWindowsCodePage(output) {
  const match = /\b(\d{3,5})\b/.exec(output);
  if (!match) return null;
  const cp = Number.parseInt(match[1], 10);
  const mapped = WINDOWS_CODEPAGE_LABELS[cp];
  return mapped && mapped !== "utf-8" ? mapped : null;
}
function stripTrailingIncompleteUtf8(buf) {
  if (buf.length === 0) return buf;
  let i = buf.length - 1;
  const minIdx = Math.max(0, buf.length - 4);
  while (i >= minIdx && (buf[i] & 192) === 128) {
    i--;
  }
  if (i < minIdx) return buf;
  const lead = buf[i];
  if ((lead & 128) === 0) return buf;
  let expectedLen = 0;
  if ((lead & 224) === 192) expectedLen = 2;
  else if ((lead & 240) === 224) expectedLen = 3;
  else if ((lead & 248) === 240) expectedLen = 4;
  else return buf;
  return buf.length - i < expectedLen ? buf.subarray(0, i) : buf;
}
function getWindowsSystem32Binary(name) {
  const systemRoot = process.env.SystemRoot || process.env.WINDIR || "";
  if (systemRoot) {
    return {
      bin: path.join(systemRoot, "System32", name),
      cwd: systemRoot
    };
  }
  return { bin: name, cwd: process.cwd() };
}
function getWindowsFallbackEncoding() {
  if (cachedWindowsFallbackEncoding !== void 0) {
    return cachedWindowsFallbackEncoding;
  }
  try {
    const { bin: chcpBin, cwd } = getWindowsSystem32Binary("chcp.com");
    const res = spawnSync(chcpBin, [], {
      cwd,
      encoding: "latin1",
      timeout: 1500,
      windowsHide: true
    });
    if (!res.error && res.status === 0) {
      const mapped = parseWindowsCodePage(res.stdout || "");
      if (mapped) {
        cachedWindowsFallbackEncoding = mapped;
        return cachedWindowsFallbackEncoding;
      }
    }
  } catch {
  }
  cachedWindowsFallbackEncoding = null;
  return null;
}
function decodeProcessOutput(buf, truncated = false, fallbackEncoding) {
  if (buf.length === 0) return "";
  const candidate = truncated ? stripTrailingIncompleteUtf8(buf) : buf;
  try {
    return strictUtf8Decoder.decode(candidate);
  } catch {
    const label = fallbackEncoding ?? (process.platform === "win32" ? getWindowsFallbackEncoding() : null);
    if (!label || label === "utf-8") {
      return buf.toString("utf8");
    }
    let decoder;
    try {
      const cached = fallbackDecoderCache.get(label);
      if (cached) {
        decoder = cached;
      } else {
        decoder = new TextDecoder(label);
        fallbackDecoderCache.set(label, decoder);
      }
    } catch {
      return buf.toString("utf8");
    }
    if (buf.indexOf(10) === -1) {
      return decoder.decode(buf);
    }
    const parts = [];
    let offset = 0;
    while (offset < buf.length) {
      const nl = buf.indexOf(10, offset);
      const end = nl === -1 ? buf.length : nl + 1;
      const line = buf.subarray(offset, end);
      const lineCandidate = truncated && end === buf.length ? stripTrailingIncompleteUtf8(line) : line;
      try {
        parts.push(strictUtf8Decoder.decode(lineCandidate));
      } catch {
        parts.push(decoder.decode(line));
      }
      offset = end;
    }
    return parts.join("");
  }
}
var activeChildTrees = /* @__PURE__ */ new Map();
function killChildTree(pid, detached) {
  if (!pid) return null;
  if (process.platform === "win32") {
    const fallbackKill = () => {
      try {
        process.kill(pid, "SIGTERM");
      } catch {
      }
    };
    try {
      const { bin: taskkillBin, cwd } = getWindowsSystem32Binary("taskkill.exe");
      const killer = spawn(taskkillBin, ["/PID", String(pid), "/T", "/F"], {
        cwd,
        stdio: "ignore",
        windowsHide: true
      });
      killer.on("error", fallbackKill);
      killer.unref();
    } catch {
      fallbackKill();
    }
    return null;
  }
  try {
    if (detached) {
      process.kill(-pid, "SIGTERM");
    } else {
      process.kill(pid, "SIGTERM");
    }
  } catch {
  }
  const sigkillTimer = setTimeout(() => {
    try {
      if (detached) {
        process.kill(-pid, "SIGKILL");
      } else {
        process.kill(pid, "SIGKILL");
      }
    } catch {
    }
  }, 400);
  sigkillTimer.unref();
  return sigkillTimer;
}
function execBinaryAsync(bin, args, options) {
  return spawnAndCollect(bin, args, false, options);
}
function hasDefinedEnvKey(env, key, platform) {
  if (env[key] !== void 0) return true;
  if (platform !== "win32") return false;
  const upper = key.toUpperCase();
  for (const existing of Object.keys(env)) {
    if (existing.toUpperCase() === upper && env[existing] !== void 0) {
      return true;
    }
  }
  return false;
}
function withNonInteractiveGitEnv(baseEnv, platform = process.platform) {
  const effectiveBase = baseEnv === void 0 || baseEnv === process.env ? buildSpawnEnv(process.env, platform) : baseEnv;
  const result = { ...effectiveBase };
  if (!hasDefinedEnvKey(effectiveBase, "GIT_TERMINAL_PROMPT", platform)) {
    result.GIT_TERMINAL_PROMPT = "0";
  }
  if (!hasDefinedEnvKey(effectiveBase, "GCM_INTERACTIVE", platform)) {
    result.GCM_INTERACTIVE = "never";
  }
  return result;
}
function getHomeDirSafe(env = process.env, platform = process.platform) {
  try {
    if (platform === "win32") {
      const driveHome = env.HOMEDRIVE && env.HOMEPATH ? `${env.HOMEDRIVE}${env.HOMEPATH}` : "";
      return env.USERPROFILE || driveHome || env.HOME || os.homedir();
    }
    return env.HOME || env.USERPROFILE || os.homedir();
  } catch {
    return "";
  }
}
function getEnvPathKeyAndValue(env, platform = process.platform) {
  if (platform !== "win32") {
    return { key: "PATH", value: env.PATH ?? "" };
  }
  const keys = Object.keys(env);
  let matchedKey;
  for (let i = keys.length - 1; i >= 0; i--) {
    const k = keys[i];
    if (k.toUpperCase() === "PATH") {
      if (env[k] !== void 0) {
        return { key: k, value: env[k] };
      }
      if (matchedKey === void 0) {
        matchedKey = k;
      }
    }
  }
  return { key: matchedKey ?? "PATH", value: "" };
}
var cachedEnrichedPathKey = null;
var cachedEnrichedPathValue = null;
function buildEnrichedPath(env = process.env, platform = process.platform) {
  const { value: rawPath } = getEnvPathKeyAndValue(env, platform);
  if (rawPath.trim() === "") return rawPath;
  const home = getHomeDirSafe(env, platform);
  const cacheKey = `${platform}|${rawPath}|${home}|${process.execPath}`;
  if (cachedEnrichedPathKey === cacheKey && cachedEnrichedPathValue !== null) {
    return cachedEnrichedPathValue;
  }
  const delim = platform === "win32" ? ";" : ":";
  const existing = rawPath.split(delim).filter(Boolean);
  const compareNorm = (p) => {
    const cleaned = p.trim().replace(/^"+|"+$/g, "").trim();
    if (!cleaned) return "";
    return platform === "win32" || platform === "darwin" ? path.resolve(cleaned).toLowerCase() : path.resolve(cleaned);
  };
  const seen = new Set(existing.map(compareNorm).filter(Boolean));
  const result = [...existing];
  const addDir = (dir) => {
    if (!dir) return;
    const norm = compareNorm(dir);
    if (!norm || seen.has(norm)) return;
    try {
      if (!fs.statSync(dir).isDirectory()) return;
    } catch {
      return;
    }
    seen.add(norm);
    result.push(dir);
  };
  addDir(path.dirname(process.execPath));
  if (platform !== "win32") {
    for (const stdDir of [
      home ? path.join(home, ".local", "bin") : "",
      home ? path.join(home, ".cargo", "bin") : "",
      home ? path.join(home, ".volta", "bin") : "",
      home ? path.join(home, ".bun", "bin") : "",
      "/opt/homebrew/bin",
      "/opt/homebrew/sbin",
      "/usr/local/bin"
    ]) {
      addDir(stdDir);
    }
  }
  cachedEnrichedPathKey = cacheKey;
  cachedEnrichedPathValue = result.join(delim);
  return cachedEnrichedPathValue;
}
function buildSpawnEnv(env, platform = process.platform) {
  const { key: pathKey, value: current } = getEnvPathKeyAndValue(env, platform);
  const pathKeys = platform === "win32" ? Object.keys(env).filter((k) => k.toUpperCase() === "PATH") : [];
  const hasDuplicatePathKeys = pathKeys.length > 1;
  const enriched = current.trim() === "" ? current : buildEnrichedPath(env, platform);
  if (!hasDuplicatePathKeys && enriched === current) {
    return env;
  }
  const next = { ...env };
  if (platform === "win32") {
    for (const k of pathKeys) {
      if (k !== pathKey) {
        delete next[k];
      }
    }
  }
  next[pathKey] = enriched;
  return next;
}
function spawnAndCollect(commandOrBin, args, shell, options) {
  if (options.signal?.aborted) {
    return Promise.resolve({
      exitCode: null,
      signal: null,
      timedOut: false,
      aborted: true,
      durationMs: 0,
      stdout: "",
      stderr: "",
      truncated: false
    });
  }
  const startMs = Date.now();
  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  const detached = process.platform !== "win32";
  return new Promise((resolve) => {
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let stdoutTruncated = false;
    let stderrTruncated = false;
    let timedOut = false;
    let aborted = false;
    let settled = false;
    const stdoutChunks = [];
    const stderrChunks = [];
    let child;
    try {
      child = spawn(commandOrBin, args, {
        cwd: options.cwd,
        shell,
        detached,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: options.env !== void 0 ? options.env : buildSpawnEnv(process.env)
      });
    } catch (err) {
      resolve({
        exitCode: null,
        signal: null,
        timedOut: false,
        durationMs: Date.now() - startMs,
        stdout: "",
        stderr: "",
        truncated: false,
        error: err instanceof Error ? err.message : String(err)
      });
      return;
    }
    if (child.pid) {
      activeChildTrees.set(child.pid, detached);
    }
    let settleFallbackTimer = null;
    let onAbort = null;
    const timer = setTimeout(() => {
      if (settled || aborted || timedOut) return;
      timedOut = true;
      killChildTree(child.pid, detached);
      settleFallbackTimer = setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
        finish(null, "SIGKILL");
      }, 1500);
      settleFallbackTimer.unref();
    }, Math.max(100, options.timeoutMs));
    timer.unref();
    const finish = (exitCode, signal, error) => {
      if (settled) return;
      settled = true;
      if (child.pid) {
        activeChildTrees.delete(child.pid);
      }
      clearTimeout(timer);
      if (settleFallbackTimer) clearTimeout(settleFallbackTimer);
      if (onAbort) {
        options.signal?.removeEventListener("abort", onAbort);
      }
      resolve({
        exitCode,
        signal,
        timedOut,
        ...aborted ? { aborted: true } : {},
        durationMs: Date.now() - startMs,
        stdout: decodeProcessOutput(Buffer.concat(stdoutChunks), stdoutTruncated),
        stderr: decodeProcessOutput(Buffer.concat(stderrChunks), stderrTruncated),
        truncated: stdoutTruncated || stderrTruncated,
        error
      });
    };
    child.stdout?.on("data", (chunk) => {
      if (stdoutBytes >= maxOutputBytes) {
        stdoutTruncated = true;
        return;
      }
      const remaining = maxOutputBytes - stdoutBytes;
      if (chunk.length > remaining) {
        stdoutChunks.push(chunk.subarray(0, remaining));
        stdoutBytes += remaining;
        stdoutTruncated = true;
      } else {
        stdoutChunks.push(chunk);
        stdoutBytes += chunk.length;
      }
    });
    child.stderr?.on("data", (chunk) => {
      if (stderrBytes >= maxOutputBytes) {
        stderrTruncated = true;
        return;
      }
      const remaining = maxOutputBytes - stderrBytes;
      if (chunk.length > remaining) {
        stderrChunks.push(chunk.subarray(0, remaining));
        stderrBytes += remaining;
        stderrTruncated = true;
      } else {
        stderrChunks.push(chunk);
        stderrBytes += chunk.length;
      }
    });
    child.on("error", (err) => {
      finish(null, null, err.message);
    });
    child.on("close", (code, signal) => {
      finish(code, signal);
    });
    if (options.signal) {
      onAbort = () => {
        if (settled || timedOut || aborted) return;
        aborted = true;
        clearTimeout(timer);
        killChildTree(child.pid, detached);
        settleFallbackTimer = setTimeout(() => {
          child.stdout?.destroy();
          child.stderr?.destroy();
          finish(null, "SIGKILL");
        }, 1500);
        settleFallbackTimer.unref();
      };
      options.signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}

// src/utils/fs-utils.ts
var DEFAULT_IGNORE_DIRS = /* @__PURE__ */ new Set([
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  "dist",
  "build",
  "out",
  "target",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".cache",
  ".turbo",
  "coverage",
  "__pycache__",
  ".venv",
  "venv",
  ".tox",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  ".gradle",
  ".idea",
  "vendor"
]);

// src/utils/claude-host.ts
import os2 from "node:os";
import path2 from "node:path";
var DEFAULT_INLINE_MAX_BYTES = 3800;
var MAX_INLINE_MAX_BYTES = 8800;
var MIN_INLINE_MAX_BYTES = 2e3;
var ALWAYS_LOAD_DEFAULT = Object.freeze(["apply_edits", "run_checks"]);
function resolveInlineMaxBytes(env = process.env) {
  const raw = env.AGY_FAST_INLINE_MAX_BYTES?.trim();
  if (raw) {
    const n = Number(raw);
    if (Number.isFinite(n)) {
      return Math.max(MIN_INLINE_MAX_BYTES, Math.min(MAX_INLINE_MAX_BYTES, Math.trunc(n)));
    }
  }
  return DEFAULT_INLINE_MAX_BYTES;
}
function homeDir(env) {
  const fromEnv = process.platform === "win32" ? env.USERPROFILE || env.HOME : env.HOME || env.USERPROFILE;
  if (fromEnv && fromEnv.trim()) return fromEnv.trim();
  try {
    return os2.homedir();
  } catch {
    return "";
  }
}
function isUsableAbsolute(p) {
  return typeof p === "string" && p.trim() !== "" && !p.includes("${") && path2.isAbsolute(p.trim());
}
function isOwnPluginDataDir(p) {
  const base = path2.basename(path2.resolve(p));
  return /agy-fast/i.test(base);
}
function defaultCacheDir(env = process.env) {
  const data = env.CLAUDE_PLUGIN_DATA?.trim();
  if (isUsableAbsolute(data) && isOwnPluginDataDir(data)) return data;
  const home = homeDir(env);
  return home ? path2.join(home, ".claude", "cache", "agy-fast") : void 0;
}
function resolveSnapshotIncludesGit(env = process.env) {
  const raw = env.AGY_FAST_SNAPSHOT_GIT?.trim().toLowerCase();
  return raw !== void 0 && ["on", "1", "true", "yes"].includes(raw);
}
function applyClaudeCodeEnvDefaults(env = process.env) {
  if (!isUsableAbsolute(env.AGY_FAST_CACHE_DIR)) {
    const dir = defaultCacheDir(env);
    if (dir) env.AGY_FAST_CACHE_DIR = dir;
    else delete env.AGY_FAST_CACHE_DIR;
  }
}
function resolveHostTerms(env = process.env) {
  const inlineMaxBytes = resolveInlineMaxBytes(env);
  const capLabel = `${(inlineMaxBytes / 1e3).toFixed(1)}KB`;
  const rangedReadAdvice = "parallel Read(offset, limit) of ~120-200 lines (ranged Read bypasses context-mode's 4KB cap)";
  return {
    inlineMaxBytes,
    capLabel,
    rangedRead: "Read(offset, limit)",
    shell: "Bash",
    cwdNote: "cwd defaults to the project root; set it for paths outside",
    bulkReadAdvice: `For more known lines, use ${rangedReadAdvice}.`,
    sliceTruncationTip: `
[tip: inline output is capped at ${capLabel}; read the rest with ${rangedReadAdvice}]`
  };
}
var HOST_TERMS = resolveHostTerms();

// src/utils/output-filter.ts
var DEFAULT_INLINE_MAX_BYTES2 = resolveInlineMaxBytes(process.env);
function sliceUtf8Bytes(text, maxBytes) {
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) return "";
  const limit = Math.trunc(maxBytes);
  if (limit <= 0) return "";
  if (Buffer.byteLength(text, "utf8") <= limit) return text;
  let bytes = 0;
  let endIndex = 0;
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i);
    const unitLen = cp > 65535 ? 2 : 1;
    const chBytes = cp <= 127 ? 1 : cp <= 2047 ? 2 : cp <= 65535 ? 3 : 4;
    if (bytes + chBytes > limit) break;
    bytes += chBytes;
    i += unitLen;
    endIndex = i;
  }
  return text.slice(0, endIndex);
}
function truncateWithByteNotice(text, maxBytes) {
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) return "";
  const limit = Math.trunc(maxBytes);
  if (limit <= 0) return "";
  const totalBytes = Buffer.byteLength(text, "utf8");
  if (totalBytes <= limit) return text;
  if (limit < 56) {
    if (limit <= 3) return sliceUtf8Bytes(text, limit);
    return `${sliceUtf8Bytes(text, limit - 3)}...`;
  }
  const maxNoticeBytes = Buffer.byteLength(
    `
... [truncated: showed ${totalBytes} of ${totalBytes} bytes]`,
    "utf8"
  );
  const cutoffBytes = Math.max(0, limit - maxNoticeBytes);
  if (cutoffBytes < 8) {
    return `${sliceUtf8Bytes(text, limit - 3)}...`;
  }
  let slice = sliceUtf8Bytes(text, cutoffBytes);
  const lastNewline = slice.lastIndexOf("\n");
  if (lastNewline > 0 && Buffer.byteLength(slice.slice(0, lastNewline), "utf8") > cutoffBytes * 0.6) {
    slice = slice.slice(0, lastNewline);
  }
  const shownBytes = Buffer.byteLength(slice, "utf8");
  const result = `${slice}
... [truncated: showed ${shownBytes} of ${totalBytes} bytes]`;
  return Buffer.byteLength(result, "utf8") <= limit ? result : sliceUtf8Bytes(result, limit);
}
function sliceSafeChars(text, maxChars) {
  if (!Number.isFinite(maxChars) || maxChars <= 0) return "";
  const limit = Math.trunc(maxChars);
  if (limit <= 0) return "";
  if (text.length <= limit) return text;
  let end = limit;
  const lastCode = text.charCodeAt(end - 1);
  if (lastCode >= 55296 && lastCode <= 56319) {
    end -= 1;
  }
  return text.slice(0, end);
}

// src/utils/snapshot.ts
var DEFAULT_SCAN_TIMEOUT_MS = 250;
var HARDENED_GIT_BASE_ARGS = [
  "--no-optional-locks",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.quotePath=false",
  "-c",
  "diff.external=",
  "-c",
  "gpg.program=false",
  "-c",
  "gpg.openpgp.program=false",
  "-c",
  "gpg.ssh.program=false",
  "-c",
  "gpg.x509.program=false",
  "--no-pager"
];
async function findGitEntry(workspaceDir) {
  let cur = path3.resolve(workspaceDir);
  while (true) {
    const candidate = path3.join(cur, ".git");
    try {
      await fs2.lstat(candidate);
      return candidate;
    } catch {
    }
    const parent = path3.dirname(cur);
    if (parent === cur) return null;
    cur = parent;
  }
}
async function readBranchFromGitEntry(gitEntry) {
  if (!gitEntry) return null;
  try {
    const st = await fs2.stat(gitEntry);
    let gitDir = gitEntry;
    if (st.isFile()) {
      const ptr = await fs2.readFile(gitEntry, "utf8");
      const m = /^gitdir:\s*(.+)$/im.exec(ptr.trim());
      if (!m?.[1]) return null;
      gitDir = path3.resolve(path3.dirname(gitEntry), m[1].trim());
    }
    const headRaw = (await fs2.readFile(path3.join(gitDir, "HEAD"), "utf8")).trim();
    const refMatch = /^ref:\s*refs\/heads\/(.+)$/.exec(headRaw);
    return refMatch?.[1]?.trim() || "HEAD";
  } catch {
    return null;
  }
}
function parsePorcelainBranchHeader(headerLine) {
  const body = headerLine.slice(3).trim();
  const unbornMatch = /^(?:No commits yet|Initial commit) on (.+)$/.exec(body);
  if (unbornMatch?.[1]) {
    const branchOnly2 = unbornMatch[1].split("...")[0]?.trim() || "HEAD";
    return { branch: branchOnly2, isUnborn: true };
  }
  if (/^HEAD\s*\(no branch\)$/i.test(body)) {
    return { branch: "HEAD", isUnborn: false };
  }
  const branchOnly = body.split("...")[0]?.trim() || "HEAD";
  return { branch: branchOnly, isUnborn: false };
}
async function resolveNestedRepoInfo(workspaceDir, gitEntry) {
  if (path3.dirname(gitEntry) === path3.resolve(workspaceDir)) {
    return { nestingDepth: 0, effectiveGitEntry: gitEntry };
  }
  const realWorkspace = await fs2.realpath(workspaceDir).catch(() => path3.resolve(workspaceDir));
  const realEntry = await findGitEntry(realWorkspace);
  if (!realEntry) {
    return { nestingDepth: 0, effectiveGitEntry: gitEntry };
  }
  const rel = path3.relative(path3.dirname(realEntry), realWorkspace);
  if (!rel || rel.startsWith("..") || path3.isAbsolute(rel)) {
    return { nestingDepth: 0, effectiveGitEntry: realEntry };
  }
  return {
    nestingDepth: rel.split(path3.sep).filter(Boolean).length,
    effectiveGitEntry: realEntry
  };
}
function toWorkspaceRelativeStatusLine(line, nestingDepth) {
  if (nestingDepth <= 0 || line.length < 4) return line;
  let containsWorkspace = false;
  const strip = (p) => {
    const quoted = p.startsWith('"');
    const segs = (quoted ? p.slice(1) : p).split("/");
    const last = segs[segs.length - 1] ?? "";
    const isDirEntry = last === "" || last === '"';
    const nameCount = isDirEntry ? segs.length - 1 : segs.length;
    if (nameCount <= nestingDepth) {
      containsWorkspace = isDirEntry;
      return p;
    }
    return `${quoted ? '"' : ""}${segs.slice(nestingDepth).join("/")}`;
  };
  const code = line.slice(0, 2);
  const rawBody = line.slice(3);
  const isRenameOrCopy = code[0] === "R" || code[0] === "C";
  const rest = isRenameOrCopy ? rawBody.split(" -> ").map(strip).join(" -> ") : strip(rawBody);
  if (containsWorkspace && (code === "??" || code === "!!")) return null;
  return `${line.slice(0, 3)}${rest}`;
}
var GIT_STATUS_TRACKED_FALLBACK_MAX_MS = 350;
async function getGitSummary(workspaceDir, timeoutMs, gitExec = execBinaryAsync) {
  const hasExplicitGitEnv = Boolean(process.env.GIT_DIR || process.env.GIT_WORK_TREE);
  const gitEntry = hasExplicitGitEnv ? null : await findGitEntry(workspaceDir);
  if (!hasExplicitGitEnv && !gitEntry) {
    return null;
  }
  const { nestingDepth, effectiveGitEntry } = gitEntry ? await resolveNestedRepoInfo(workspaceDir, gitEntry) : { nestingDepth: 0, effectiveGitEntry: null };
  const isNested = nestingDepth > 0;
  const gitEnv = withNonInteractiveGitEnv();
  const [statusRes, logRes, headTreeRes] = await Promise.all([
    gitExec(
      "git",
      [
        ...HARDENED_GIT_BASE_ARGS,
        "status",
        "--porcelain=v1",
        "--branch",
        ...isNested ? ["--", "."] : []
      ],
      {
        cwd: workspaceDir,
        timeoutMs,
        maxOutputBytes: 32768,
        env: gitEnv
      }
    ),
    gitExec("git", [...HARDENED_GIT_BASE_ARGS, "log", "-n", "3", "--format=%h %s"], {
      cwd: workspaceDir,
      timeoutMs,
      maxOutputBytes: 8192,
      env: gitEnv
    }),
    // Nested only: does HEAD contain the workspace directory at all? (single tree lookup)
    isNested ? gitExec(
      "git",
      [...HARDENED_GIT_BASE_ARGS, "rev-parse", "--verify", "--quiet", "HEAD:./"],
      { cwd: workspaceDir, timeoutMs, maxOutputBytes: 256, env: gitEnv }
    ) : null
  ]);
  let activeStatusRes = statusRes;
  let statusOk = !statusRes.error && !statusRes.timedOut && statusRes.exitCode === 0;
  let usedTrackedOnlyFallback = false;
  const logOk = !logRes.error && !logRes.timedOut && logRes.exitCode === 0;
  const headConfirmedMissing = Boolean(
    headTreeRes && !headTreeRes.error && !headTreeRes.timedOut && headTreeRes.exitCode !== 0
  );
  const fallbackBranch = !statusOk && effectiveGitEntry ? await readBranchFromGitEntry(effectiveGitEntry) : null;
  if (isNested && !statusOk && headConfirmedMissing) {
    return null;
  }
  if (!statusOk && statusRes.timedOut && (hasExplicitGitEnv || logOk || fallbackBranch !== null)) {
    const fallbackTimeoutMs = Number.isFinite(timeoutMs) ? Math.max(1, Math.min(GIT_STATUS_TRACKED_FALLBACK_MAX_MS, Math.trunc(timeoutMs))) : GIT_STATUS_TRACKED_FALLBACK_MAX_MS;
    const trackedOnlyRes = await gitExec(
      "git",
      [
        ...HARDENED_GIT_BASE_ARGS,
        "status",
        "--porcelain=v1",
        "--branch",
        "-uno",
        ...isNested ? ["--", "."] : []
      ],
      {
        cwd: workspaceDir,
        timeoutMs: fallbackTimeoutMs,
        maxOutputBytes: 32768,
        env: gitEnv
      }
    );
    if (!trackedOnlyRes.error && !trackedOnlyRes.timedOut && trackedOnlyRes.exitCode === 0) {
      activeStatusRes = trackedOnlyRes;
      statusOk = true;
      usedTrackedOnlyFallback = true;
    }
  }
  if (!statusOk && !logOk && !(statusRes.timedOut && fallbackBranch)) {
    return null;
  }
  let branch = "HEAD";
  let isUnborn = false;
  let statusLines = [];
  if (statusOk) {
    let rawLines = activeStatusRes.stdout.split(/\r?\n/);
    if (activeStatusRes.truncated && rawLines.length > 1) {
      rawLines.pop();
    }
    const headerIdx = rawLines.findIndex((l) => l.startsWith("## "));
    if (headerIdx !== -1) {
      const parsed = parsePorcelainBranchHeader(rawLines[headerIdx]);
      branch = parsed.branch;
      isUnborn = parsed.isUnborn;
      rawLines.splice(headerIdx, 1);
    } else {
      branch = await readBranchFromGitEntry(effectiveGitEntry) ?? "HEAD";
    }
    if (isNested) {
      const relLines = rawLines.map((l) => toWorkspaceRelativeStatusLine(l, nestingDepth));
      const workspaceReportedUntracked = relLines.some((l) => l === null);
      const hasTrackedChange = relLines.some(
        (l) => l !== null && l.trim() !== "" && !/^(?:\?\?|!!) /.test(l)
      );
      if ((headConfirmedMissing || workspaceReportedUntracked) && !hasTrackedChange) return null;
      rawLines = relLines.filter((l) => l !== null);
    }
    statusLines = rawLines.filter((l) => {
      const trimmed = l.trim();
      if (!trimmed) return false;
      if (trimmed.startsWith("?? ")) {
        const rawPath = trimmed.slice(3).replace(/^"/, "");
        const topSeg = rawPath.split("/")[0]?.replace(/\/$/, "");
        if (topSeg && DEFAULT_IGNORE_DIRS.has(topSeg)) return false;
      }
      return true;
    });
  } else {
    branch = fallbackBranch ?? "HEAD";
  }
  const logLines = logOk ? logRes.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : [];
  const branchNotes = [];
  if (isUnborn) branchNotes.push("unborn, no commits yet");
  if (isNested) {
    branchNotes.push(`repo root: ${Array.from({ length: nestingDepth }, () => "..").join("/")}`);
  }
  const parts = [
    `Git: branch \`${branch}\`${branchNotes.length > 0 ? ` (${branchNotes.join("; ")})` : ""}`
  ];
  if (!statusOk) {
    parts.push(
      statusRes.timedOut ? "Working tree: unknown (git status timed out)" : "Working tree: unknown (git status failed)"
    );
  } else if (statusLines.length === 0) {
    parts.push(
      usedTrackedOnlyFallback ? "Working tree: clean (untracked omitted on timeout)" : "Working tree: clean"
    );
  } else {
    const countLabel = activeStatusRes.truncated ? `${statusLines.length}+` : `${statusLines.length}`;
    const prefix = usedTrackedOnlyFallback ? `Modified (${countLabel}, untracked omitted on timeout): ` : `Modified (${countLabel}): `;
    const maxModifiedChars = 260;
    const maxItems = 8;
    const shown = [];
    let currentLen = prefix.length;
    for (let i = 0; i < Math.min(statusLines.length, maxItems); i++) {
      const raw = statusLines[i].trim();
      const item = raw.length > 100 ? `${sliceSafeChars(raw, 97)}...` : raw;
      const sepLen = shown.length > 0 ? 2 : 0;
      const remainingAfter = statusLines.length - (i + 1);
      const moreReserve = remainingAfter > 0 || activeStatusRes.truncated ? ` (+${remainingAfter} more)`.length : 0;
      if (shown.length > 0 && currentLen + sepLen + item.length + moreReserve > maxModifiedChars) {
        break;
      }
      shown.push(item);
      currentLen += sepLen + item.length;
    }
    const more = shown.length < statusLines.length ? ` (+${statusLines.length - shown.length}${activeStatusRes.truncated ? "+" : ""} more)` : activeStatusRes.truncated ? " (+more)" : "";
    parts.push(`${prefix}${shown.join(", ")}${more}`);
  }
  if (logLines.length > 0) {
    parts.push(
      `Recent commits:
${logLines.map((l) => `  - ${sliceSafeChars(l, 72)}`).join("\n")}`
    );
  }
  return parts.join("\n");
}
var SNAPSHOT_COLLAPSE_DIRS = /* @__PURE__ */ new Set([
  "tmp",
  "temp",
  "output",
  "outputs",
  "artifacts",
  "ssl",
  "SSL",
  "playwright-report",
  "test-results",
  "coverage",
  "logs"
]);
var SNAPSHOT_PRIORITY_SUBDIRS = /* @__PURE__ */ new Set([
  "src",
  "app",
  "lib",
  "packages",
  "server",
  "web",
  "client",
  "api",
  "tests",
  "test",
  "scripts"
]);
var SNAPSHOT_ALWAYS_SKIP_DIRS = /* @__PURE__ */ new Set([
  "appdata",
  "application data",
  "application support",
  "local settings",
  "program files",
  "program files (x86)",
  "programdata",
  "$recycle.bin",
  "system volume information",
  "onedrive",
  "icloud drive",
  "mobile documents",
  "creative cloud files",
  "msocache",
  "perflogs",
  "system32",
  "syswow64",
  "winsxs"
]);
var SNAPSHOT_HOME_ROOT_SKIP_DIRS = /* @__PURE__ */ new Set([
  "desktop",
  "documents",
  "downloads",
  "pictures",
  "photos",
  "movies",
  "videos",
  "music",
  "library",
  "applications",
  "public",
  "favorites",
  "contacts",
  "links",
  "saved games",
  "searches",
  "3d objects",
  "my documents",
  "my music",
  "my pictures",
  "my videos",
  "nethood",
  "printhood",
  "recent",
  "sendto",
  "start menu",
  "templates",
  "cookies",
  "documents and settings",
  "all users",
  "default user",
  "recovery",
  "windows",
  "users",
  "intel",
  "dropbox",
  "google drive",
  "parallels",
  "virtualbox vms",
  "trash",
  "proc",
  "sys",
  "dev",
  "mnt",
  "media",
  "run",
  "volumes",
  "private",
  "system"
]);
var DEFAULT_IGNORE_DIRS_LOWER = new Set(
  [...DEFAULT_IGNORE_DIRS].map((d) => d.toLowerCase())
);
var SNAPSHOT_COLLAPSE_DIRS_LOWER = new Set(
  [...SNAPSHOT_COLLAPSE_DIRS].map((d) => d.toLowerCase())
);
var SNAPSHOT_SKIP_FILES = /* @__PURE__ */ new Set([
  ".ds_store",
  "thumbs.db",
  "desktop.ini",
  "ntuser.dat",
  "ntuser.ini"
]);
function isSystemUserParentPath(p) {
  const lowerPosix = p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  return lowerPosix === "/users" || lowerPosix === "/home" || /^[a-z]:\/users$/i.test(lowerPosix) || /^[a-z]:\/documents and settings$/i.test(lowerPosix);
}
function normalizePathForCompare(p) {
  const resolved = path3.resolve(p);
  const root = path3.parse(resolved).root;
  const trimmed = resolved.length > root.length ? resolved.replace(/[\\/]+$/, "") : resolved;
  return process.platform === "win32" || process.platform === "darwin" ? trimmed.toLowerCase() : trimmed;
}
async function boundedRealpath(p, deadlineMs) {
  if (deadlineMs === void 0) {
    return fs2.realpath(p).catch(() => p);
  }
  const res = await raceWithDeadline(fs2.realpath(p), deadlineMs);
  return res.ok ? res.value : p;
}
async function isHomeOrSystemRoot(workspaceDir, deadlineMs, env = process.env) {
  const resolved = path3.resolve(workspaceDir);
  if (path3.parse(resolved).root === resolved) return true;
  if (isSystemUserParentPath(resolved)) return true;
  const isFullAbsPath = (p) => process.platform === "win32" ? /^(?:[A-Za-z]:[\\/]|\\\\[^\\])/.test(p) : path3.isAbsolute(p);
  const driveHome = process.platform === "win32" && typeof env.HOMEDRIVE === "string" && typeof env.HOMEPATH === "string" && env.HOMEDRIVE.trim() && env.HOMEPATH.trim() ? `${env.HOMEDRIVE.trim()}${env.HOMEPATH.trim()}` : "";
  const homeCandidates = /* @__PURE__ */ new Set();
  for (const cand of [env.HOME, env.USERPROFILE, driveHome]) {
    if (typeof cand === "string" && cand.trim() && isFullAbsPath(cand.trim())) {
      homeCandidates.add(path3.resolve(cand.trim()));
    }
  }
  if (homeCandidates.size === 0 || env === process.env) {
    try {
      const osHome = os3.homedir();
      if (osHome && isFullAbsPath(osHome)) {
        homeCandidates.add(path3.resolve(osHome));
      }
    } catch {
    }
  }
  const resolvedKey = normalizePathForCompare(resolved);
  for (const cand of homeCandidates) {
    if (normalizePathForCompare(cand) === resolvedKey) return true;
  }
  const candList = [...homeCandidates];
  const [realWorkspace, ...realCands] = await Promise.all([
    boundedRealpath(resolved, deadlineMs),
    ...candList.map((cand) => boundedRealpath(cand, deadlineMs))
  ]);
  if (path3.parse(realWorkspace).root === realWorkspace) return true;
  if (isSystemUserParentPath(realWorkspace)) return true;
  const wsKeys = /* @__PURE__ */ new Set([resolvedKey, normalizePathForCompare(realWorkspace)]);
  for (const realCand of realCands) {
    if (wsKeys.has(normalizePathForCompare(realCand))) return true;
  }
  return false;
}
function isAlwaysSkippedDirName(name) {
  const lower = name.toLowerCase();
  return SNAPSHOT_ALWAYS_SKIP_DIRS.has(lower) || lower.startsWith("onedrive - ") || lower.startsWith("$recycle");
}
function isSkippedMetadataFile(name) {
  const lower = name.toLowerCase();
  return SNAPSHOT_SKIP_FILES.has(lower) || lower.startsWith("ntuser.dat");
}
function shouldSkipSnapshotEntry(name, isDir, isSymlink, isHomeRoot) {
  const lower = name.toLowerCase();
  if (isSkippedMetadataFile(name)) {
    return true;
  }
  if (isDir || isSymlink) {
    if (isAlwaysSkippedDirName(name)) return true;
    if (isHomeRoot && SNAPSHOT_HOME_ROOT_SKIP_DIRS.has(lower)) return true;
  }
  if (isDir) {
    if (name.startsWith(".")) return true;
    if (DEFAULT_IGNORE_DIRS_LOWER.has(lower)) return true;
  }
  return false;
}
var TIMEOUT_SENTINEL = Symbol("snapshot-timeout");
async function raceWithDeadline(promise, deadlineMs) {
  const remaining = deadlineMs - performance.now();
  if (remaining <= 0) {
    void promise.catch(() => {
    });
    return { ok: false, timedOut: true };
  }
  let timer;
  const timeoutPromise = new Promise((resolve) => {
    timer = setTimeout(() => resolve(TIMEOUT_SENTINEL), remaining);
  });
  try {
    const res = await Promise.race([promise, timeoutPromise]);
    if (res === TIMEOUT_SENTINEL) {
      void promise.catch(() => {
      });
      return { ok: false, timedOut: true };
    }
    return { ok: true, value: res };
  } catch (err) {
    const errorCode = err && typeof err === "object" && "code" in err && typeof err.code === "string" ? err.code : void 0;
    return { ok: false, timedOut: false, errorCode };
  } finally {
    if (timer !== void 0) clearTimeout(timer);
  }
}
function isIgnoredSnapshotSubdir(name) {
  const lower = name.toLowerCase();
  if (name.startsWith(".") || DEFAULT_IGNORE_DIRS_LOWER.has(lower)) return true;
  if (isAlwaysSkippedDirName(name)) return true;
  if (lower === "playwright-report" || lower === "test-results" || lower.startsWith("dist-") || lower.startsWith("build-")) {
    return true;
  }
  return false;
}
var MANIFEST_SKIP_SUBDIRS_LOWER = new Set(
  [
    "docs",
    "doc",
    "assets",
    "scripts",
    "test",
    "tests",
    "fixtures",
    "examples",
    ...SNAPSHOT_COLLAPSE_DIRS
  ].map((d) => d.toLowerCase())
);
function shortEntryName(name, maxLen = 28) {
  return name.length > maxLen ? `${sliceSafeChars(name, maxLen - 3)}...` : name;
}
async function getTwoLevelTree(topRes, isHomeRoot, readSubdir) {
  if (!topRes.ok) {
    return topRes.timedOut ? "Layout (2 levels):\n  ... (scan timed out)" : null;
  }
  const topEntries = topRes.value;
  const filteredTop = topEntries.filter(
    (e) => !shouldSkipSnapshotEntry(
      e.name,
      e.isDirectory(),
      e.isSymbolicLink(),
      isHomeRoot
    )
  ).sort((a, b) => {
    if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
    const aCollapse = a.isDirectory() && SNAPSHOT_COLLAPSE_DIRS_LOWER.has(a.name.toLowerCase());
    const bCollapse = b.isDirectory() && SNAPSHOT_COLLAPSE_DIRS_LOWER.has(b.name.toLowerCase());
    if (aCollapse !== bCollapse) return aCollapse ? 1 : -1;
    return a.name.localeCompare(b.name);
  });
  if (filteredTop.length === 0) return null;
  const lines = [];
  const maxTop = 20;
  const shownTop = filteredTop.slice(0, maxTop);
  if (isHomeRoot) {
    for (const entry of shownTop) {
      lines.push(
        entry.isDirectory() ? `  ${entry.name}/` : `  ${shortEntryName(entry.name)}`
      );
    }
    if (filteredTop.length > maxTop) {
      lines.push(`  ... (+${filteredTop.length - maxTop} more top-level entries)`);
    }
    return `Layout (1 level):
${lines.join("\n")}`;
  }
  const subResults = new Array(shownTop.length);
  let nextIdx = 0;
  const workerCount = Math.min(4, shownTop.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (true) {
        const idx = nextIdx++;
        if (idx >= shownTop.length) break;
        const entry = shownTop[idx];
        if (!entry.isDirectory()) {
          subResults[idx] = {
            name: shortEntryName(entry.name),
            isDir: false,
            collapsedCount: null,
            children: [],
            more: 0,
            timedOut: false
          };
          continue;
        }
        const subRes = await readSubdir(entry.name);
        if (!subRes.ok) {
          subResults[idx] = {
            name: `${entry.name}/`,
            isDir: true,
            collapsedCount: null,
            children: [],
            more: 0,
            timedOut: subRes.timedOut
          };
          continue;
        }
        const valid = subRes.value.filter(
          (s) => !isSkippedMetadataFile(s.name) && !(s.isDirectory() && isIgnoredSnapshotSubdir(s.name)) && !(s.isSymbolicLink() && isAlwaysSkippedDirName(s.name))
        ).sort((a, b) => {
          if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
          if (a.isDirectory() && b.isDirectory()) {
            const aPrio = SNAPSHOT_PRIORITY_SUBDIRS.has(a.name);
            const bPrio = SNAPSHOT_PRIORITY_SUBDIRS.has(b.name);
            if (aPrio !== bPrio) return aPrio ? -1 : 1;
          }
          return a.name.localeCompare(b.name);
        });
        if (SNAPSHOT_COLLAPSE_DIRS_LOWER.has(entry.name.toLowerCase())) {
          subResults[idx] = {
            name: `${entry.name}/`,
            isDir: true,
            collapsedCount: valid.length,
            children: [],
            more: 0,
            timedOut: false
          };
          continue;
        }
        const maxSub = 6;
        const children = valid.slice(0, maxSub).map((s) => {
          const base = shortEntryName(s.name);
          return s.isDirectory() ? `${base}/` : base;
        });
        subResults[idx] = {
          name: `${entry.name}/`,
          isDir: true,
          collapsedCount: null,
          children,
          more: Math.max(0, valid.length - maxSub),
          timedOut: false
        };
      }
    })
  );
  let timedOutDirs = 0;
  for (const item of subResults) {
    if (item.timedOut) timedOutDirs++;
    if (!item.isDir) {
      lines.push(`  ${item.name}`);
    } else if (item.collapsedCount !== null) {
      lines.push(`  ${item.name} (${item.collapsedCount} entries)`);
    } else if (item.children.length === 0) {
      lines.push(`  ${item.name}`);
    } else {
      const more = item.more > 0 ? `, +${item.more}` : "";
      lines.push(`  ${item.name} (${item.children.join(", ")}${more})`);
    }
  }
  if (filteredTop.length > maxTop) {
    lines.push(`  ... (+${filteredTop.length - maxTop} more top-level entries)`);
  }
  if (timedOutDirs > 0) {
    lines.push(
      `  ... (${timedOutDirs} dir${timedOutDirs === 1 ? "" : "s"} skipped; scan timed out)`
    );
  }
  return `Layout (2 levels):
${lines.join("\n")}`;
}
var MAX_ENV_ANCHOR_CHARS = 96;
var VERIFY_SCRIPT_PRIORITY = [
  "typecheck",
  "test",
  "lint",
  "build",
  "validate"
];
function detectPkgTestRunner(pkg) {
  const scripts = pkg.scripts && typeof pkg.scripts === "object" && !Array.isArray(pkg.scripts) ? pkg.scripts : null;
  const testCmd = typeof scripts?.test === "string" ? scripts.test : "";
  if (testCmd) {
    if (/\bvitest\b/i.test(testCmd)) return "vitest";
    if (/\bjest\b/i.test(testCmd)) return "jest";
    if (/\bmocha\b/i.test(testCmd)) return "mocha";
    if (/\bnode\b[^&|;\n]*--test\b|\bscripts[\\/]test\b/i.test(testCmd)) {
      return "node:test";
    }
    if (/\bpytest\b/i.test(testCmd)) return "pytest";
  }
  const hasDep = (name) => {
    for (const bag of [pkg.devDependencies, pkg.dependencies]) {
      if (bag && typeof bag === "object" && !Array.isArray(bag) && Object.prototype.hasOwnProperty.call(bag, name)) {
        return true;
      }
    }
    return false;
  };
  if (hasDep("vitest")) return "vitest";
  if (hasDep("jest")) return "jest";
  if (hasDep("mocha")) return "mocha";
  return void 0;
}
function detectPackageManagers(knownFiles) {
  const managers = [];
  if (!knownFiles) return managers;
  if (knownFiles.has("pnpm-lock.yaml")) {
    managers.push("pnpm");
  } else if (knownFiles.has("bun.lockb") || knownFiles.has("bun.lock")) {
    managers.push("bun");
  } else if (knownFiles.has("yarn.lock")) {
    managers.push("yarn");
  } else if (knownFiles.has("package-lock.json")) {
    managers.push("npm");
  }
  if (knownFiles.has("uv.lock")) {
    managers.push("uv");
  } else if (knownFiles.has("poetry.lock")) {
    managers.push("poetry");
  }
  return managers;
}
function detectTestRunnersFromFiles(knownFiles, meta) {
  const runners = [];
  const add = (r) => {
    if (r && !runners.includes(r)) runners.push(r);
  };
  add(meta.pkgTestRunner);
  if (knownFiles) {
    if (knownFiles.has("vitest.config.ts") || knownFiles.has("vitest.config.mts") || knownFiles.has("vitest.config.js") || knownFiles.has("vitest.config.mjs")) {
      add("vitest");
    }
    if (knownFiles.has("jest.config.ts") || knownFiles.has("jest.config.js") || knownFiles.has("jest.config.mjs") || knownFiles.has("jest.config.cjs")) {
      add("jest");
    }
    if (knownFiles.has("pytest.ini")) {
      add("pytest");
    }
  }
  if (meta.pyprojectHasPytest) {
    add("pytest");
  }
  return runners;
}
function formatEnvAnchor(rootKnownFiles, rootMeta, subCues = []) {
  const parts = [];
  const managers = detectPackageManagers(rootKnownFiles);
  if (managers.length > 0) {
    parts.push(managers.join(", "));
  }
  if (rootMeta.pkgType) {
    parts.push(rootMeta.pkgType);
  }
  const testRunners = detectTestRunnersFromFiles(rootKnownFiles, rootMeta);
  if (testRunners.length > 0) {
    parts.push(`test: ${testRunners.join(", ")}`);
  }
  let missingVerifyScripts = [];
  if (rootMeta.pkgAllScripts && rootMeta.pkgAllScripts.length > 0) {
    const allSet = new Set(rootMeta.pkgAllScripts);
    const shownSet = rootMeta.pkgShownScripts ?? /* @__PURE__ */ new Set();
    missingVerifyScripts = VERIFY_SCRIPT_PRIORITY.filter(
      (name) => allSet.has(name) && !shownSet.has(name)
    ).slice(0, 3);
  }
  const subParts = [];
  if (managers.length === 0 || testRunners.length === 0) {
    for (const cue of subCues) {
      const tokens = [];
      for (const m of cue.managers) {
        if (!tokens.includes(m)) tokens.push(m);
      }
      for (const t of cue.testRunners) {
        if (!tokens.includes(t)) tokens.push(t);
      }
      if (tokens.length === 0 && cue.pkgType) {
        tokens.push(cue.pkgType);
      }
      if (tokens.length > 0) {
        subParts.push(`${cue.name}(${tokens.slice(0, 2).join(", ")})`);
      }
      if (subParts.length >= 3) break;
    }
  }
  if (parts.length === 0 && missingVerifyScripts.length === 0 && subParts.length === 0) {
    return null;
  }
  let line = "Env: ";
  let count = 0;
  const tryAppend = (segment) => {
    const candidate = count === 0 ? `${line}${segment}` : `${line} | ${segment}`;
    if (candidate.length <= MAX_ENV_ANCHOR_CHARS) {
      line = candidate;
      count++;
      return true;
    }
    return false;
  };
  for (const part of parts) {
    tryAppend(part);
  }
  for (const subPart of subParts) {
    tryAppend(subPart);
  }
  if (missingVerifyScripts.length > 0) {
    for (let take = missingVerifyScripts.length; take >= 1; take--) {
      if (tryAppend(`scripts: ${missingVerifyScripts.slice(0, take).join(", ")}`)) {
        break;
      }
    }
  }
  return count > 0 ? sliceSafeChars(line, MAX_ENV_ANCHOR_CHARS) : null;
}
async function detectManifestsInDir(dirPath, prefix, knownFiles) {
  const hints = [];
  const meta = {};
  const hasFile = (name) => !knownFiles || knownFiles.has(name);
  await Promise.all([
    // package.json
    (async () => {
      if (!hasFile("package.json")) return;
      try {
        const raw = await fs2.readFile(path3.join(dirPath, "package.json"), "utf8");
        const pkg = JSON.parse(raw);
        const pkgName = typeof pkg.name === "string" ? pkg.name.trim() : "";
        const allScriptNames = pkg.scripts && typeof pkg.scripts === "object" && !Array.isArray(pkg.scripts) ? Object.keys(pkg.scripts) : [];
        const scriptNames = allScriptNames.slice(0, 12);
        const label = pkgName ? `${prefix}package.json (${pkgName})` : `${prefix}package.json`;
        hints.push(
          scriptNames.length > 0 ? `${label} scripts: ${scriptNames.join(", ")}` : label
        );
        if (pkg.type === "module") meta.pkgType = "ESM";
        else if (pkg.type === "commonjs") meta.pkgType = "CJS";
        meta.pkgTestRunner = detectPkgTestRunner(pkg);
        meta.pkgAllScripts = allScriptNames;
        meta.pkgShownScripts = new Set(scriptNames);
      } catch {
      }
    })(),
    // Makefile (root only to avoid noisy nested Makefiles)
    (async () => {
      if (prefix) return;
      for (const name of ["Makefile", "makefile"]) {
        if (!hasFile(name)) continue;
        try {
          const raw = await fs2.readFile(path3.join(dirPath, name), "utf8");
          const targets = [];
          for (const line of raw.split(/\r?\n/)) {
            const m = /^([A-Za-z0-9_.-]+)\s*:(?!=)/.exec(line);
            if (m && m[1] && !m[1].startsWith(".")) {
              if (!targets.includes(m[1])) targets.push(m[1]);
              if (targets.length >= 10) break;
            }
          }
          hints.push(
            targets.length > 0 ? `${name} targets: ${targets.join(", ")}` : name
          );
          break;
        } catch {
        }
      }
    })(),
    // pom.xml (Maven)
    (async () => {
      if (!hasFile("pom.xml")) return;
      try {
        const raw = await fs2.readFile(path3.join(dirPath, "pom.xml"), "utf8");
        const stripped = raw.replace(/<parent>[\s\S]*?<\/parent>/i, "");
        const m = /<artifactId>\s*([^<\s]+)\s*<\/artifactId>/i.exec(stripped);
        hints.push(
          m?.[1] ? `${prefix}pom.xml (${m[1]}, maven)` : `${prefix}pom.xml (maven)`
        );
      } catch {
      }
    })(),
    // build.gradle / build.gradle.kts
    (async () => {
      for (const name of ["build.gradle.kts", "build.gradle"]) {
        if (!hasFile(name)) continue;
        try {
          await fs2.access(path3.join(dirPath, name));
          hints.push(`${prefix}${name} (gradle)`);
          break;
        } catch {
        }
      }
    })(),
    // pyproject.toml
    (async () => {
      if (!hasFile("pyproject.toml")) return;
      try {
        const raw = await fs2.readFile(path3.join(dirPath, "pyproject.toml"), "utf8");
        const tools = ["pytest", "ruff", "mypy", "poetry", "uv"].filter(
          (tool) => new RegExp(`^\\s*\\[{1,2}tool\\.${tool}(?:\\s*\\]|\\.)`, "m").test(raw)
        );
        if (tools.includes("pytest") || /^\s*pytest\s*=/m.test(raw) || /["']pytest(?:[\s"'<>=!~;\[]|$)/m.test(raw)) {
          meta.pyprojectHasPytest = true;
        }
        hints.push(
          tools.length > 0 ? `${prefix}pyproject.toml (${tools.join(", ")})` : `${prefix}pyproject.toml`
        );
      } catch {
      }
    })(),
    // Cargo.toml
    (async () => {
      if (!hasFile("Cargo.toml")) return;
      try {
        const raw = await fs2.readFile(path3.join(dirPath, "Cargo.toml"), "utf8");
        const isWorkspace = /^\s*\[workspace\]/m.test(raw);
        hints.push(
          isWorkspace ? `${prefix}Cargo.toml (workspace)` : `${prefix}Cargo.toml`
        );
      } catch {
      }
    })(),
    // go.mod
    (async () => {
      if (!hasFile("go.mod")) return;
      try {
        const raw = await fs2.readFile(path3.join(dirPath, "go.mod"), "utf8");
        const m = /^module\s+(\S+)/m.exec(raw);
        hints.push(m?.[1] ? `${prefix}go.mod (${m[1]})` : `${prefix}go.mod`);
      } catch {
      }
    })()
  ]);
  return { hints, meta };
}
async function getProjectAndEnvSummary(workspaceDir, topRes, rootManifestPromise, isHomeRoot, deadlineMs, readSubdir) {
  const rootKnownFiles = topRes.ok ? new Set(topRes.value.filter((e) => !e.isDirectory()).map((e) => e.name)) : void 0;
  const rootRes = await rootManifestPromise;
  const rootHints = rootRes.ok ? [...rootRes.value.hints].sort() : [];
  const rootMeta = rootRes.ok ? rootRes.value.meta : {};
  const subHints = [];
  const subCues = [];
  if (!isHomeRoot && performance.now() < deadlineMs && topRes.ok) {
    const subdirs = topRes.value.filter(
      (e) => e.isDirectory() && !shouldSkipSnapshotEntry(e.name, true, false, isHomeRoot) && !MANIFEST_SKIP_SUBDIRS_LOWER.has(e.name.toLowerCase())
    ).sort((a, b) => a.name.localeCompare(b.name)).slice(0, 8);
    let nextIdx = 0;
    const workerCount = Math.min(4, subdirs.length);
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (true) {
          const idx = nextIdx++;
          if (idx >= subdirs.length || performance.now() >= deadlineMs) break;
          const d = subdirs[idx];
          const subDirRead = await readSubdir(d.name);
          if (!subDirRead.ok) {
            if (subDirRead.timedOut && performance.now() >= deadlineMs) break;
            continue;
          }
          if (performance.now() >= deadlineMs) break;
          const subDirPath = path3.join(workspaceDir, d.name);
          const subKnownFiles = new Set(
            subDirRead.value.filter((e) => !e.isDirectory()).map((e) => e.name)
          );
          const res = await raceWithDeadline(
            detectManifestsInDir(subDirPath, `${d.name}/`, subKnownFiles),
            deadlineMs
          );
          const subMeta = res.ok ? res.value.meta : {};
          if (res.ok) {
            subHints.push(...res.value.hints);
          }
          const subManagers = detectPackageManagers(subKnownFiles);
          const subRunners = detectTestRunnersFromFiles(subKnownFiles, subMeta);
          if (subManagers.length > 0 || subRunners.length > 0 || subMeta.pkgType) {
            subCues.push({
              name: d.name,
              managers: subManagers,
              testRunners: subRunners,
              pkgType: subMeta.pkgType
            });
          }
        }
      })
    );
  }
  subHints.sort();
  subCues.sort((a, b) => a.name.localeCompare(b.name));
  const allHints = [...rootHints, ...subHints];
  const projectSummary = allHints.length > 0 ? `Project:
${allHints.slice(0, 6).map((h) => `  - ${h}`).join("\n")}` : null;
  const envSummary = isHomeRoot ? null : formatEnvAnchor(rootKnownFiles, rootMeta, subCues);
  return { projectSummary, envSummary };
}
function fitSectionToChars(section, budget, marker) {
  if (!Number.isFinite(budget) || budget <= 0) return "";
  const limit = Math.trunc(budget);
  if (limit <= 0) return "";
  if (section.length <= limit) return section;
  if (limit <= marker.length + 1) {
    return sliceSafeChars(section, limit);
  }
  const cutoff = limit - marker.length - 1;
  let trimmed = sliceSafeChars(section, cutoff);
  const lastNl = trimmed.lastIndexOf("\n");
  if (lastNl > 0) {
    trimmed = trimmed.slice(0, lastNl);
  }
  return `${trimmed}
${marker}`;
}
function fitSectionToBytes(section, budgetBytes, marker) {
  if (!Number.isFinite(budgetBytes) || budgetBytes <= 0) return "";
  const limit = Math.trunc(budgetBytes);
  if (limit <= 0) return "";
  if (Buffer.byteLength(section, "utf8") <= limit) return section;
  const markerBytes = Buffer.byteLength(marker, "utf8");
  if (limit <= markerBytes + 1) {
    return sliceUtf8Bytes(section, limit);
  }
  const cutoffBytes = limit - markerBytes - 1;
  let trimmed = sliceUtf8Bytes(section, cutoffBytes);
  const lastNl = trimmed.lastIndexOf("\n");
  if (lastNl > 0) {
    trimmed = trimmed.slice(0, lastNl);
  }
  const result = `${trimmed}
${marker}`;
  return Buffer.byteLength(result, "utf8") <= limit ? result : sliceUtf8Bytes(result, limit);
}
async function buildWorkspaceSnapshot(workspaceDir, options = {}) {
  const maxChars = typeof options.maxChars === "number" && Number.isFinite(options.maxChars) ? Math.max(0, Math.trunc(options.maxChars)) : 1500;
  const maxBytes = typeof options.maxBytes === "number" && Number.isFinite(options.maxBytes) ? Math.max(0, Math.trunc(options.maxBytes)) : maxChars;
  const gitTimeoutMs = options.gitTimeoutMs ?? 800;
  const scanTimeoutMs = typeof options.scanTimeoutMs === "number" && Number.isFinite(options.scanTimeoutMs) ? Math.max(1, Math.trunc(options.scanTimeoutMs)) : DEFAULT_SCAN_TIMEOUT_MS;
  const scanDeadline = performance.now() + scanTimeoutMs;
  const statRes = await raceWithDeadline(fs2.stat(workspaceDir), scanDeadline);
  if (!statRes.ok || !statRes.value.isDirectory()) return null;
  const gitPromise = options.includeGit === false ? Promise.resolve(null) : getGitSummary(workspaceDir, gitTimeoutMs, options.gitExec);
  const topResPromise = raceWithDeadline(
    fs2.readdir(workspaceDir, { withFileTypes: true }),
    scanDeadline
  );
  const rootManifestPromise = topResPromise.then(
    (res) => {
      if (!res.ok) {
        return res.timedOut ? { ok: false, timedOut: true } : { ok: false, timedOut: false, errorCode: res.errorCode };
      }
      if (performance.now() >= scanDeadline) {
        return { ok: false, timedOut: true };
      }
      const rootKnownFiles = new Set(
        res.value.filter((e) => !e.isDirectory()).map((e) => e.name)
      );
      return raceWithDeadline(
        detectManifestsInDir(workspaceDir, "", rootKnownFiles),
        scanDeadline
      );
    }
  );
  const [isHomeRoot, topRes] = await Promise.all([
    isHomeOrSystemRoot(workspaceDir, scanDeadline),
    topResPromise
  ]);
  const subdirCache = /* @__PURE__ */ new Map();
  const unreadableSubdirs = /* @__PURE__ */ new Set();
  const readTopSubdir = (dirName) => {
    const existing = subdirCache.get(dirName);
    if (existing) return existing;
    if (unreadableSubdirs.has(dirName)) {
      return Promise.resolve({ ok: false, timedOut: false, unreadable: true });
    }
    if (performance.now() >= scanDeadline) {
      const timedOut = Promise.resolve({
        ok: false,
        timedOut: true,
        unreadable: false
      });
      subdirCache.set(dirName, timedOut);
      return timedOut;
    }
    const promise = raceWithDeadline(
      fs2.readdir(path3.join(workspaceDir, dirName), { withFileTypes: true }),
      scanDeadline
    ).then((res) => {
      if (res.ok) return res;
      if (res.timedOut) return { ok: false, timedOut: true, unreadable: false };
      unreadableSubdirs.add(dirName);
      return { ok: false, timedOut: false, unreadable: true, errorCode: res.errorCode };
    });
    subdirCache.set(dirName, promise);
    return promise;
  };
  const [gitSummary, treeSummary, projectAndEnv] = await Promise.all([
    gitPromise,
    getTwoLevelTree(topRes, isHomeRoot, readTopSubdir),
    getProjectAndEnvSummary(
      workspaceDir,
      topRes,
      rootManifestPromise,
      isHomeRoot,
      scanDeadline,
      readTopSubdir
    )
  ]);
  const { projectSummary, envSummary } = projectAndEnv;
  const header = `[agy-fast startup snapshot] Workspace: ${workspaceDir}`;
  const sections = [header, gitSummary, projectSummary, envSummary, treeSummary].filter(
    (s) => Boolean(s)
  );
  if (sections.length <= 1) return null;
  const full = sections.join("\n");
  if (full.length <= maxChars && Buffer.byteLength(full, "utf8") <= maxBytes) {
    return full;
  }
  const suffix = "... [snapshot capped]";
  const headerBytes = Buffer.byteLength(header, "utf8");
  const suffixBytes = Buffer.byteLength(suffix, "utf8");
  if (maxChars <= header.length + suffix.length + 4 || maxBytes <= headerBytes + suffixBytes + 4) {
    const charCapped = fitSectionToChars(full, maxChars, suffix);
    return Buffer.byteLength(charCapped, "utf8") <= maxBytes ? charCapped : truncateWithByteNotice(charCapped, maxBytes);
  }
  const remainingAfterHeader = maxBytes - headerBytes;
  const nonEmptyCount = (gitSummary ? 1 : 0) + (projectSummary ? 1 : 0) + (envSummary ? 1 : 0) + (treeSummary ? 1 : 0);
  const availableForBodies = remainingAfterHeader - nonEmptyCount;
  let projectPart = "";
  let envPart = "";
  let gitPart = "";
  let treePart = "";
  let budgetLeft = availableForBodies;
  if (envSummary && budgetLeft > 0) {
    const envBytes = Buffer.byteLength(envSummary, "utf8");
    if (envBytes <= budgetLeft) {
      envPart = envSummary;
      budgetLeft -= envBytes;
    }
  }
  if (projectSummary && budgetLeft > 0) {
    const otherPresent = Boolean(gitSummary || treeSummary);
    const projectBytes = Buffer.byteLength(projectSummary, "utf8");
    const projectCap = otherPresent ? Math.min(projectBytes, Math.max(80, Math.floor(availableForBodies * 0.25))) : budgetLeft;
    projectPart = fitSectionToBytes(
      projectSummary,
      Math.min(budgetLeft, projectCap),
      "  ... [project capped]"
    );
    budgetLeft -= Buffer.byteLength(projectPart, "utf8");
  }
  if (gitSummary && budgetLeft > 0) {
    const gitBytes = Buffer.byteLength(gitSummary, "utf8");
    const gitCap = treeSummary ? Math.min(gitBytes, Math.max(100, Math.floor(budgetLeft * 0.48))) : budgetLeft;
    gitPart = fitSectionToBytes(
      gitSummary,
      Math.min(budgetLeft, gitCap),
      "  ... [git capped]"
    );
    budgetLeft -= Buffer.byteLength(gitPart, "utf8");
  }
  if (treeSummary && budgetLeft > 0) {
    treePart = fitSectionToBytes(treeSummary, budgetLeft, suffix);
    budgetLeft -= Buffer.byteLength(treePart, "utf8");
  }
  let assembled = [header, gitPart, projectPart, envPart, treePart].filter(Boolean).join("\n");
  if (assembled.length > maxChars) {
    assembled = fitSectionToChars(assembled, maxChars, suffix);
  }
  if (Buffer.byteLength(assembled, "utf8") > maxBytes) {
    assembled = fitSectionToBytes(assembled, maxBytes, suffix);
  }
  return assembled;
}

// src/utils/session-workspace.ts
import fs3 from "node:fs";
import os4 from "node:os";
import path4 from "node:path";
function isFullAbsolutePath(dirPath) {
  return process.platform === "win32" ? /^(?:[A-Za-z]:[\\/]|\\\\[^\\])/.test(dirPath) : path4.isAbsolute(dirPath);
}
function canonicalizeDirSync(dirPath) {
  const resolved = path4.resolve(dirPath);
  try {
    return typeof fs3.realpathSync.native === "function" ? fs3.realpathSync.native(resolved) : fs3.realpathSync(resolved);
  } catch {
    return resolved;
  }
}
function isSameOrSubdir(candidate, root) {
  const caseInsensitive = process.platform === "win32" || process.platform === "darwin";
  const normCandidate = caseInsensitive ? candidate.toLowerCase() : candidate;
  const normRoot = caseInsensitive ? root.toLowerCase() : root;
  const rel = path4.relative(normRoot, normCandidate);
  return rel === "" || rel !== ".." && !rel.startsWith(`..${path4.sep}`) && !path4.isAbsolute(rel);
}
function isInstalledPluginPath(dirPath) {
  return /(?:^|\/)\.claude\/plugins\/[^/]+(?:\/|$)/i.test(dirPath.replace(/\\/g, "/"));
}
function detectPluginInstallDir(candidateDir, scriptPluginRoot, env = process.env, options = {}) {
  const allowLinkedDevCheckout = options.allowLinkedDevCheckout === true;
  const resolvedCandidate = path4.resolve(candidateDir);
  const canonCandidate = canonicalizeDirSync(resolvedCandidate);
  for (const envRoot of [env.CLAUDE_PLUGIN_ROOT]) {
    if (typeof envRoot === "string" && envRoot.trim()) {
      const trimmedEnvRoot = envRoot.trim();
      const resolvedEnvRoot = path4.resolve(trimmedEnvRoot);
      const canonEnvRoot = canonicalizeDirSync(resolvedEnvRoot);
      if (isSameOrSubdir(canonCandidate, canonEnvRoot)) {
        if (!allowLinkedDevCheckout) {
          return trimmedEnvRoot;
        }
        const isDevCheckout = fs3.existsSync(
          path4.join(canonEnvRoot, "src", "mcp-server.ts")
        );
        if (!isDevCheckout || isSameOrSubdir(resolvedCandidate, resolvedEnvRoot) || isInstalledPluginPath(resolvedCandidate)) {
          return trimmedEnvRoot;
        }
      }
    }
  }
  const resolvedScriptRoot = path4.resolve(scriptPluginRoot);
  const canonScriptRoot = canonicalizeDirSync(resolvedScriptRoot);
  if (isSameOrSubdir(canonCandidate, canonScriptRoot)) {
    const isRuntimeOnlyInstall = fs3.existsSync(path4.join(canonScriptRoot, ".claude-plugin", "plugin.json")) && !fs3.existsSync(path4.join(canonScriptRoot, "src", "mcp-server.ts"));
    if (isInstalledPluginPath(resolvedCandidate) || isInstalledPluginPath(canonScriptRoot) || isRuntimeOnlyInstall) {
      return scriptPluginRoot;
    }
  }
  return null;
}
function isPluginInstallDir(candidateDir, scriptPluginRoot, env = process.env, options = {}) {
  return detectPluginInstallDir(candidateDir, scriptPluginRoot, env, options) !== null;
}
function resolveHomeFromEnv(env) {
  const driveHome = process.platform === "win32" && typeof env.HOMEDRIVE === "string" && typeof env.HOMEPATH === "string" && env.HOMEDRIVE.trim() && env.HOMEPATH.trim() ? `${env.HOMEDRIVE.trim()}${env.HOMEPATH.trim()}` : "";
  for (const cand of [env.HOME, env.USERPROFILE, driveHome]) {
    if (typeof cand === "string" && cand.trim() && isFullAbsolutePath(cand.trim())) {
      return path4.resolve(cand.trim());
    }
  }
  try {
    const osHome = os4.homedir();
    if (osHome && isFullAbsolutePath(osHome)) {
      return path4.resolve(osHome);
    }
  } catch {
  }
  return "";
}
function expandLeadingTilde(rawPath, env) {
  if (rawPath === "~") {
    return resolveHomeFromEnv(env) || rawPath;
  }
  if (rawPath.startsWith("~/") || rawPath.startsWith("~\\")) {
    const home = resolveHomeFromEnv(env);
    return home ? path4.join(home, rawPath.slice(2)) : rawPath;
  }
  return rawPath;
}
function isExistingDirectorySync(dirPath) {
  try {
    return fs3.statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}
function collectExplicitWorkspaceCandidates(payload) {
  const lists = [
    payload.workspacePaths,
    payload.workspace_paths,
    payload.workspaceRoots,
    payload.workspace_roots
  ];
  const out = [];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (typeof item === "string" && item.trim()) {
        out.push(item.trim());
      }
    }
  }
  return out;
}
async function resolveSessionWorkspaceDir(payload, scriptPluginRoot, env = process.env) {
  const rawExplicit = collectExplicitWorkspaceCandidates(payload);
  const validExplicitRoots = [];
  for (const item of rawExplicit) {
    const expanded = expandLeadingTilde(item, env);
    if (!isFullAbsolutePath(expanded)) continue;
    const resolved = path4.resolve(expanded);
    if (isExistingDirectorySync(resolved)) {
      validExplicitRoots.push(resolved);
    }
  }
  let primaryWorkspace = "";
  let primaryIsHomeOrRoot = false;
  let nonHomeExplicitRoots = [];
  if (validExplicitRoots.length > 0) {
    const homeFlags = await Promise.all(
      validExplicitRoots.map((root) => isHomeOrSystemRoot(root, void 0, env))
    );
    nonHomeExplicitRoots = validExplicitRoots.filter((_, idx) => !homeFlags[idx]);
    if (nonHomeExplicitRoots.length > 0) {
      primaryWorkspace = nonHomeExplicitRoots[0];
      primaryIsHomeOrRoot = false;
    } else {
      primaryWorkspace = validExplicitRoots[0];
      primaryIsHomeOrRoot = true;
    }
  }
  const rawCwd = typeof payload.cwd === "string" ? payload.cwd.trim() : "";
  const expandedCwd = rawCwd ? expandLeadingTilde(rawCwd, env) : "";
  const resolvedCwd = expandedCwd && isFullAbsolutePath(expandedCwd) ? path4.resolve(expandedCwd) : "";
  const validCwd = resolvedCwd && isExistingDirectorySync(resolvedCwd) && !isPluginInstallDir(resolvedCwd, scriptPluginRoot, env, {
    allowLinkedDevCheckout: true
  }) ? resolvedCwd : "";
  if (primaryWorkspace && validCwd) {
    if (await isHomeOrSystemRoot(validCwd, void 0, env)) {
      return primaryWorkspace;
    }
    if (primaryIsHomeOrRoot) {
      return validCwd;
    }
    const canonCwd = canonicalizeDirSync(validCwd);
    for (const root of nonHomeExplicitRoots) {
      if (isSameOrSubdir(canonCwd, canonicalizeDirSync(root))) {
        return validCwd;
      }
    }
    return primaryWorkspace;
  }
  return primaryWorkspace || validCwd;
}

// src/utils/work-log.ts
import { promises as fs4 } from "node:fs";
import os5 from "node:os";
import path5 from "node:path";
var MAX_LOG_BYTES = 256 * 1024;
var MAX_RENDER_BYTES = 900;
var MAX_LISTED_FILES = 15;
var MAX_LISTED_CHECKS = 6;
var STALE_MS = 7 * 24 * 60 * 60 * 1e3;
function isWorkLogEnabled(env) {
  const v = (env.AGY_FAST_WORK_LOG ?? "").trim().toLowerCase();
  return !(v === "off" || v === "0" || v === "false");
}
function resolveWorkLogDir(env) {
  const explicit = env.AGY_FAST_WORK_LOG_DIR?.trim();
  if (explicit) return path5.resolve(explicit);
  const cache = env.AGY_FAST_CACHE_DIR?.trim() || defaultCacheDir(env);
  if (cache) return path5.join(path5.resolve(cache), "work-log");
  return path5.join(os5.homedir(), ".claude", "cache", "agy-fast", "work-log");
}
function workLogFile(dir, sessionId) {
  const safe = sessionId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 128);
  return safe ? path5.join(dir, `${safe}.jsonl`) : null;
}
function fileKey(filePath) {
  const normalized = path5.normalize(filePath);
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}
async function readWorkLog(file) {
  const raw = await fs4.readFile(file, "utf8").catch(() => "");
  const out = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed && (parsed.tool === "apply_edits" || parsed.tool === "run_checks")) out.push(parsed);
    } catch {
    }
  }
  return out;
}
function relativeTo(file, cwd) {
  if (!cwd) return file;
  const rel = path5.relative(cwd, file);
  return rel && !rel.startsWith("..") && !path5.isAbsolute(rel) ? rel.split(path5.sep).join("/") : file;
}
function renderWorkLog(entries, cwd) {
  const fileLast = /* @__PURE__ */ new Map();
  const checkLast = /* @__PURE__ */ new Map();
  let lastVerify;
  let lastSummary;
  for (const e of entries) {
    if (e.tool === "apply_edits") {
      for (const f of e.files) {
        const k = fileKey(f);
        fileLast.delete(k);
        fileLast.set(k, f);
      }
      lastVerify = e.verify;
    } else {
      lastSummary = e.summary;
      for (const c of e.checks) {
        checkLast.delete(c.command);
        checkLast.set(c.command, c.status);
      }
      const allPassed = /^Checks: (\d+)\/\1 passed/.test(e.summary) && e.checks.every((c) => c.status === "PASS");
      if (allPassed && lastVerify && lastVerify !== "PASS") {
        lastVerify = void 0;
      }
    }
  }
  if (fileLast.size === 0 && checkLast.size === 0 && !lastSummary) return "";
  const lines = ["[agy-fast work log for this session, from before the context was reset]"];
  if (fileLast.size > 0) {
    const files = [...fileLast.values()].reverse().map((f) => relativeTo(f, cwd));
    const shown = files.slice(0, MAX_LISTED_FILES).join(", ");
    const more = files.length > MAX_LISTED_FILES ? ` (+${files.length - MAX_LISTED_FILES} more)` : "";
    lines.push(
      `Edited with apply_edits (${files.length}, newest first): ${shown}${more}` + (lastVerify ? `; last verify: ${lastVerify}` : "")
    );
  }
  if (checkLast.size > 0) {
    const all = [...checkLast.entries()].reverse();
    const ordered = [...all.filter(([, s]) => s !== "PASS"), ...all.filter(([, s]) => s === "PASS")];
    const shown = ordered.slice(0, MAX_LISTED_CHECKS).map(([cmd, s]) => `${s} \`${cmd}\``);
    const more = ordered.length > MAX_LISTED_CHECKS ? ` (+${ordered.length - MAX_LISTED_CHECKS} more)` : "";
    lines.push(`run_checks, latest result per command: ${shown.join("; ")}${more}`);
  } else if (lastSummary) {
    lines.push(`Last run_checks: ${lastSummary}`);
  }
  let text = lines.join("\n");
  if (Buffer.byteLength(text, "utf8") > MAX_RENDER_BYTES) {
    let cut = text.slice(0, MAX_RENDER_BYTES);
    while (Buffer.byteLength(cut, "utf8") > MAX_RENDER_BYTES - 3) cut = cut.slice(0, -1);
    text = `${cut}...`;
  }
  return text;
}
async function pruneWorkLogs(dir, now = Date.now()) {
  try {
    for (const name of await fs4.readdir(dir)) {
      if (!name.endsWith(".jsonl")) continue;
      const file = path5.join(dir, name);
      const stat = await fs4.stat(file).catch(() => null);
      if (stat && now - stat.mtimeMs > STALE_MS) await fs4.rm(file, { force: true }).catch(() => {
      });
    }
  } catch {
  }
}

// src/session-start.ts
async function workLogSection(payload) {
  if (!isWorkLogEnabled(process.env)) return "";
  const dir = resolveWorkLogDir(process.env);
  if (payload.source !== "compact" && payload.source !== "resume") {
    await pruneWorkLogs(dir);
    return "";
  }
  const file = workLogFile(dir, typeof payload.session_id === "string" ? payload.session_id : "");
  if (!file) return "";
  const cwd = typeof payload.cwd === "string" ? payload.cwd : void 0;
  return renderWorkLog(await readWorkLog(file), cwd);
}
var MAX_STDIN_BYTES = 256 * 1024;
var MAX_SNAPSHOT_BYTES = 1500;
async function readStdin(timeoutMs = 1500) {
  return new Promise((resolve) => {
    const chunks = [];
    let totalBytes = 0;
    let settled = false;
    const endsWithCloseBrace = (buf) => {
      for (let i = buf.length - 1; i >= 0; i--) {
        const b = buf[i];
        if (b === 32 || b === 9 || b === 10 || b === 13) continue;
        return b === 125;
      }
      return false;
    };
    const hasCompleteJsonObject = () => {
      const text = Buffer.concat(chunks).toString("utf8").trim();
      if (!text.startsWith("{") || !text.endsWith("}")) return false;
      try {
        const parsed = JSON.parse(text);
        return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed);
      } catch {
        return false;
      }
    };
    const onData = (chunk) => {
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
        if (endsWithCloseBrace(buf) && hasCompleteJsonObject()) {
          finish();
        }
      }
    };
    const onEnd = () => finish();
    const onError = () => finish();
    const ignoreLateError = () => {
    };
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
      if (typeof process.stdin.unref === "function") {
        process.stdin.unref();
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
function writeAndExit(payload) {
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
async function main() {
  applyClaudeCodeEnvDefaults(process.env);
  try {
    const raw = (await readStdin()).trim();
    if (!raw) {
      writeAndExit("{}\n");
      return;
    }
    let payload;
    try {
      payload = JSON.parse(raw);
    } catch {
      writeAndExit("{}\n");
      return;
    }
    const isContinuity = payload.source === "compact" || payload.source === "resume";
    const workLog = await workLogSection(payload).catch(() => "");
    let snapshot = "";
    if (!isContinuity) {
      const pluginDir = path6.resolve(
        path6.dirname(fileURLToPath(import.meta.url)),
        ".."
      );
      const workspaceDir = await resolveSessionWorkspaceDir(
        payload,
        pluginDir,
        process.env
      );
      snapshot = workspaceDir ? await buildWorkspaceSnapshot(workspaceDir, {
        maxChars: MAX_SNAPSHOT_BYTES,
        maxBytes: MAX_SNAPSHOT_BYTES,
        gitTimeoutMs: 800,
        includeGit: resolveSnapshotIncludesGit(process.env)
      }) ?? "" : "";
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
          additionalContext: context
        }
      })}
`
    );
  } catch {
    writeAndExit("{}\n");
  }
}
void main();
