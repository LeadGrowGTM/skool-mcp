import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const execFileAsync = promisify(execFile);
const REPO_ROOT = resolve(import.meta.dirname, "..");

const EXPECTED_TOOLS = [
  "skool_request",
  "skool_community_info",
  "skool_community_labels",
  "skool_members_list",
  "skool_members_pending",
  "skool_members_approve",
  "skool_members_reject",
  "skool_posts_list",
  "skool_posts_get",
  "skool_posts_create",
  "skool_posts_comment",
  "skool_posts_upload_video",
  "skool_courses_list",
  "skool_lessons_list",
  "skool_notifications",
  "skool_chat_channels",
  "skool_chat_messages",
  "skool_payouts",
  "skool_revenue",
];

let server: Server;
let standInUrl = "";
let tempHome = "";
let routePath = "";
const receivedRequests: { method: string; url: string; headers: IncomingMessage["headers"] }[] = [];

before(async () => {
  server = createServer((req: IncomingMessage, res: ServerResponse) => {
    receivedRequests.push({
      method: req.method ?? "GET",
      url: req.url ?? "/",
      headers: req.headers,
    });

    if (req.url === "/") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end('<html><script id="__NEXT_DATA__">{"buildId":"vision-build-1"}</script></html>');
      return;
    }

    if (req.url?.startsWith("/_next/data/vision-build-1/demo-club/about.json")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          pageProps: {
            currentGroup: { id: "grp-1", name: "demo-club", displayName: "Demo Club", totalMembers: 42 },
          },
        }),
      );
      return;
    }

    if (req.url?.startsWith("/_next/data/vision-build-1/demo-club.json")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          pageProps: {
            postTrees: [{ post: { id: "p-1", name: "welcome", metadata: { displayName: "Welcome" } } }],
          },
        }),
      );
      return;
    }

    if (req.url === "/health-check") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, headerSeen: req.headers["x-custom"] ?? null }));
      return;
    }

    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
  });

  await new Promise<void>((resolveListen) => {
    server.listen(0, "127.0.0.1", () => resolveListen());
  });
  const addr = server.address();
  assert(addr && typeof addr === "object");
  standInUrl = `http://127.0.0.1:${addr.port}`;

  tempHome = mkdtempSync(join(tmpdir(), "skool-mcp-vision-stdio-"));
  mkdirSync(join(tempHome, ".config", "skool-mcp"), { recursive: true });
  writeFileSync(
    join(tempHome, ".config", "skool-mcp", "config.json"),
    JSON.stringify({
      cookies: "auth_token=vision-session-jwt",
      defaultCommunity: "demo-club",
      baseUrl: "https://www.skool.com",
    }),
  );

  // The server sends its sign-in only to Skool, so the spawned process keeps Skool's address and this
  // preload carries it to the stand-in. Any other address throws, so a test can never call Skool itself.
  routePath = join(tempHome, "route-to-stand-in.mjs");
  writeFileSync(
    routePath,
    `const send = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      const { origin, href } = new URL(url);
      if (origin !== "https://www.skool.com") throw new Error("no stand-in for " + origin);
      return send(href.replace(origin, ${JSON.stringify(standInUrl)}), init);
    };`,
  );
});

after(async () => {
  await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  rmSync(tempHome, { recursive: true, force: true });
});

test("MCP server over stdio exposes every registered tool and serves real end-to-end tool calls", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", pathToFileURL(routePath).href, join(REPO_ROOT, "dist", "index.js")],
    env: { ...process.env, HOME: tempHome },
    stderr: "pipe",
  });
  const client = new Client({ name: "vision-test-client", version: "1.0.0" });

  await client.connect(transport);
  try {
    const listed = await client.listTools();
    const names = listed.tools.map((t) => t.name);
    assert.deepEqual(names, EXPECTED_TOOLS);
    for (const tool of listed.tools) {
      assert.ok(tool.description && tool.description.trim().length > 10, `tool ${tool.name} needs description`);
      assert.equal(tool.inputSchema.type, "object");
    }

    receivedRequests.length = 0;
    const infoResult = await client.callTool({ name: "skool_community_info", arguments: {} });
    assert.notEqual(infoResult.isError, true);
    const infoText = (infoResult.content as { type: string; text: string }[])[0]?.text ?? "";
    const infoParsed = JSON.parse(infoText);
    assert.equal(infoParsed.currentGroup.displayName, "Demo Club");
    assert.equal(infoParsed.currentGroup.totalMembers, 42);

    // Verify browser User-Agent and Cookie headers were injected on both homepage and data route.
    assert.equal(receivedRequests.length, 2);
    for (const req of receivedRequests) {
      assert.equal(req.headers.cookie, "auth_token=vision-session-jwt");
      assert.match(String(req.headers["user-agent"] ?? ""), /Mozilla\/5\.0.*Chrome\//);
    }

    // Second Next.js read reuses the cached buildId (only 1 additional request, not 2).
    const postsResult = await client.callTool({ name: "skool_posts_list", arguments: { page: 2, sort: "top" } });
    assert.notEqual(postsResult.isError, true);
    const postsParsed = JSON.parse((postsResult.content as { type: string; text: string }[])[0].text);
    assert.equal(postsParsed.postTrees[0].post.name, "welcome");
    assert.equal(receivedRequests.length, 3);
    const postsUrl = new URL(receivedRequests[2].url, standInUrl);
    assert.equal(postsUrl.searchParams.get("p"), "2");
    assert.equal(postsUrl.searchParams.get("s"), "top");

    // Arbitrary discovery call formats HTTP status, headers, and pretty-printed JSON.
    const reqResult = await client.callTool({
      name: "skool_request",
      arguments: { url: "https://www.skool.com/health-check", method: "GET", headers: { "x-custom": "probe" } },
    });
    const reqText = (reqResult.content as { type: string; text: string }[])[0].text;
    assert.match(reqText, /^HTTP 200/);
    assert.match(reqText, /"headerSeen": "probe"/);

    // Non-ok upstream error surfaces cleanly via MCP error result.
    const errResult = await client.callTool({
      name: "skool_community_info",
      arguments: { community: "missing-club" },
    });
    assert.equal(errResult.isError, true);
    const errText = (errResult.content as { type: string; text: string }[])[0]?.text ?? "";
    assert.match(errText, /404/);
  } finally {
    await client.close();
  }
});

test("read-only CLI validates subcommands and tool schemas cleanly", async () => {
  const cliPath = join(REPO_ROOT, "scripts", "skool-read.mjs");

  // Unknown subcommand exits with code 2 and usage text on stderr.
  await assert.rejects(
    () => execFileAsync(process.execPath, [cliPath, "unknown-cmd"], { env: { ...process.env, HOME: tempHome } }),
    (err: { code?: number; stderr?: string }) => {
      assert.equal(err.code, 2);
      assert.match(err.stderr ?? "", /usage: skool-read\.mjs <notifications\|channels\|messages\|payouts\|revenue>/);
      return true;
    },
  );

  // Required groupId on billing commands is rejected by Zod before any network call.
  for (const cmd of ["payouts", "revenue"]) {
    await assert.rejects(
      () => execFileAsync(process.execPath, [cliPath, cmd, "{}"], { env: { ...process.env, HOME: tempHome } }),
      (err: { code?: number; stderr?: string }) => {
        assert.notEqual(err.code, 0);
        assert.match(err.stderr ?? "", /groupId/);
        return true;
      },
    );
  }

  // Required channel_id on messages is rejected by Zod before any network call.
  await assert.rejects(
    () => execFileAsync(process.execPath, [cliPath, "messages"], { env: { ...process.env, HOME: tempHome } }),
    (err: { code?: number; stderr?: string }) => {
      assert.notEqual(err.code, 0);
      assert.match(err.stderr ?? "", /channel_id/);
      return true;
    },
  );

  // Happy-path end-to-end CLI execution prints parsed JSON to stdout using mocked fetch preload.
  const preloadPath = join(tempHome, "mock-fetch.mjs");
  writeFileSync(
    preloadPath,
    `globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes("/self/notifications")) {
        return Response.json({
          has_more: false,
          messages: [{ id: "cli-n1", action: "mention-post", unread: true, metadata: { data: JSON.stringify({ text: "ping" }) } }],
        });
      }
      if (u.includes("/get-billing-products-data")) {
        return Response.json({
          billing_products: [{ id: "p1", currency: "usd", amount: 5000, recurring_interval: "month", metadata: { membership_count: 4 } }],
        });
      }
      return new Response("unexpected", { status: 500 });
    };`,
  );

  const notifRun = await execFileAsync(process.execPath, ["--import", pathToFileURL(preloadPath).href, cliPath, "notifications", '{"unread_only":true}'], {
    env: { ...process.env, HOME: tempHome },
  });
  const notifOut = JSON.parse(notifRun.stdout);
  assert.equal(notifOut.notifications.length, 1);
  assert.equal(notifOut.notifications[0].id, "cli-n1");
  assert.equal(notifOut.notifications[0].category, "mention");

  const revRun = await execFileAsync(process.execPath, ["--import", pathToFileURL(preloadPath).href, cliPath, "revenue", '{"groupId":"grp-cli"}'], {
    env: { ...process.env, HOME: tempHome },
  });
  const revOut = JSON.parse(revRun.stdout);
  assert.equal(revOut.mrr_gross, 200);
  assert.equal(revOut.paying_memberships, 4);
});
