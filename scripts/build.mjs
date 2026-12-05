// Builds the Claude Code plugin in claude-plugin/: bundles the two runtime entrypoints into
// claude-plugin/dist and stamps package.json's version into the plugin and marketplace manifests.
// Usage: node scripts/build.mjs
import { build } from "esbuild";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pluginDir = path.join(rootDir, "claude-plugin");
const distDir = path.join(pluginDir, "dist");

const entrypoints = [
  {
    in: path.join(rootDir, "src", "mcp-server.ts"),
    out: path.join(distDir, "mcp-server.mjs"),
    banner: "#!/usr/bin/env node\n// agy-fast MCP Stdio Server for Claude Code (bundled zero-dependency ESM)\n",
  },
  {
    in: path.join(rootDir, "src", "session-start.ts"),
    out: path.join(distDir, "session-start.mjs"),
    banner: "// agy-fast SessionStart Hook (bundled zero-dependency ESM)\n",
  },
  {
    in: path.join(rootDir, "src", "work-log-hook.ts"),
    out: path.join(distDir, "work-log-hook.mjs"),
    banner: "// agy-fast PostToolUse work-log Hook (bundled zero-dependency ESM)\n",
  },
];

const pkg = JSON.parse(await fs.readFile(path.join(rootDir, "package.json"), "utf8"));

await fs.mkdir(distDir, { recursive: true });
for (const entry of entrypoints) {
  await build({
    entryPoints: [entry.in],
    outfile: entry.out,
    bundle: true,
    platform: "node",
    target: "node20",
    format: "esm",
    minify: false,
    sourcemap: false,
    legalComments: "none",
    banner: { js: entry.banner },
    // serverInfo.version in initialize; keeps it in step with the manifests stamped below.
    define: { __AGY_FAST_VERSION__: JSON.stringify(pkg.version) },
  });
  const stat = await fs.stat(entry.out);
  console.log(`Built ${path.relative(rootDir, entry.out)} (${(stat.size / 1024).toFixed(1)} KB)`);
}

// Keep the manifest versions in step with package.json.
for (const rel of [
  path.join("claude-plugin", ".claude-plugin", "plugin.json"),
  path.join(".claude-plugin", "marketplace.json"),
]) {
  const file = path.join(rootDir, rel);
  const json = JSON.parse(await fs.readFile(file, "utf8"));
  if (Array.isArray(json.plugins)) {
    for (const p of json.plugins) if (p.name === "agy-fast") p.version = pkg.version;
  } else {
    json.version = pkg.version;
  }
  await fs.writeFile(file, `${JSON.stringify(json, null, 2)}\n`, "utf8");
}
