import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const execFileAsync = promisify(execFile);
const REPO_ROOT = resolve(import.meta.dirname, "..");

test("README.md public tool reference matches live MCP server tool registration with no stale dotted names", async () => {
  // Public doc contract: README.md must list every live tool advertised by the stdio MCP server.
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(REPO_ROOT, "dist", "index.js")],
    stderr: "pipe",
  });
  const client = new Client({ name: "docs-parity-client", version: "1.0.0" });
  await client.connect(transport);
  let liveTools: string[];
  try {
    const listed = await client.listTools();
    liveTools = listed.tools.map((t) => t.name).sort();
  } finally {
    await client.close();
  }

  const readme = readFileSync(join(REPO_ROOT, "README.md"), "utf-8");
  assert.ok(liveTools.length >= 19, `expected at least 19 live tools, found ${liveTools.length}`);

  // Only the "## Tools" reference counts: guard-rail prose elsewhere also names some tools
  // and must not mask a tool dropped from the reference list.
  const toolsSection = readme.split(/^## Tools\s*$/m)[1]?.split(/^## /m)[0] ?? "";
  const documented = [...toolsSection.matchAll(/^- `([a-z0-9_]+)`/gm)].map((m) => m[1]).sort();
  assert.deepEqual(documented, liveTools, "README.md ## Tools list must match live MCP tool registration");

  // Reject legacy dotted tool names (e.g. skool.posts.list, skool.request, skool.discover).
  const dotted = readme.match(/\bskool\.[a-z]+(?:\.[a-z]+)*/g) ?? [];
  const nonDomainDotted = dotted.filter((token) => token !== "skool.com");
  assert.deepEqual(nonDomainDotted, [], `stale dotted tool names in README.md: ${nonDomainDotted.join(", ")}`);
});

test("README.md documents every read-only CLI subcommand advertised by scripts/skool-read.mjs", async () => {
  const readme = readFileSync(join(REPO_ROOT, "README.md"), "utf-8");
  const cliPath = join(REPO_ROOT, "scripts", "skool-read.mjs");

  let usageStderr = "";
  try {
    await execFileAsync(process.execPath, [cliPath, "--invalid-subcommand"]);
  } catch (err) {
    usageStderr = (err as { stderr?: string }).stderr ?? "";
  }

  const match = usageStderr.match(/usage: skool-read\.mjs <([^>]+)>/);
  assert.ok(match, `expected CLI usage banner on stderr, got: ${usageStderr}`);
  const subcommands = match[1].split("|");
  assert.deepEqual(subcommands, ["notifications", "channels", "messages", "payouts", "revenue"]);

  const readmeUsage = readme.match(/node scripts\/skool-read\.mjs <([^>]+)>/);
  assert.ok(readmeUsage, "README.md must document the skool-read.mjs usage line");
  assert.deepEqual(readmeUsage[1].split("|").sort(), [...subcommands].sort());
});

test("maintained markdown docs contain no em dashes (U+2014)", () => {
  const files = [join(REPO_ROOT, "README.md")];
  const docsDir = join(REPO_ROOT, "docs");
  for (const entry of readdirSync(docsDir, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith(".md")) {
      files.push(join(docsDir, entry.name));
    }
  }
  for (const file of files) {
    const content = readFileSync(file, "utf-8");
    assert.equal(content.includes("\u2014"), false, `em dash (U+2014) found in ${file}`);
  }
});
