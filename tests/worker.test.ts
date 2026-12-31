// Intent: the plan to put the Skool tools on a gateway. A stateless Worker serves them at /mcp behind its own key,
// keeps the Skool sign-in inside Skool, offers named tools only, keeps a lesson's video, and says when the sign-in
// has run out.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

import worker, { type Env } from "../src/worker.ts";
import { COMMUNITY, COURSE, LESSON, RESOURCES, madeUpCookie, standInSkool } from "./stand-in-skool.ts";

const KEY = "made-up-gateway-key";
const env = (cookie = madeUpCookie(10.5)): Env => ({ SKOOL_COOKIE: cookie, SKOOL_MCP_KEY: KEY });
const lessonRef = { community: COMMUNITY, courseSlug: COURSE, lessonId: LESSON };

const realFetch = globalThis.fetch;
test.afterEach(() => {
  globalThis.fetch = realFetch;
});

function stubSkool() {
  const skool = standInSkool();
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const response = await skool.handle(new Request(input, init));
    const location = response.headers.get("location");
    // A runtime left to follow redirects itself is taken to keep the headers, cookie included.
    if (location && init?.redirect !== "manual") return skool.handle(new Request(location, init));
    return response;
  }) as typeof fetch;
  return skool;
}

async function connect(settings: Env) {
  const client = new Client({ name: "worker-test", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("https://worker.example/mcp"), {
      requestInit: { headers: { authorization: `Bearer ${KEY}` } },
      fetch: async (url, init) => worker.fetch(new Request(url, init), settings),
    }),
  );
  return async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as { text: string }[])[0].text;
    return { failed: result.isError === true, text };
  };
}

test("a request without the Worker's key gets 401 and nothing reaches Skool", async () => {
  const skool = stubSkool();
  const call = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "skool_sign_in_status" } });
  const post = (authorization: string | undefined, settings: Env) =>
    worker.fetch(
      new Request("https://worker.example/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(authorization ? { authorization } : {}) },
        body: call,
      }),
      settings,
    );

  for (const response of [
    await post(undefined, env()),
    await post("Bearer wrong", env()),
    await post(`Bearer ${KEY}x`, env()),
    await post("Bearer ", { SKOOL_MCP_KEY: "" }),
    await post(`Bearer ${KEY}`, { SKOOL_COOKIE: madeUpCookie(1) }),
  ]) {
    assert.equal(response.status, 401);
  }
  assert.deepEqual(skool.seen, []);
});

test("the Worker lists named tools only", async () => {
  stubSkool();
  const client = new Client({ name: "worker-test", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("https://worker.example/mcp"), {
      requestInit: { headers: { authorization: `Bearer ${KEY}` } },
      fetch: async (url, init) => worker.fetch(new Request(url, init), env()),
    }),
  );
  assert.deepEqual((await client.listTools()).tools.map((tool) => tool.name).sort(), [
    "skool_chat_channels",
    "skool_chat_messages",
    "skool_community_info",
    "skool_community_labels",
    "skool_courses_list",
    "skool_file_upload_start",
    "skool_lesson_read",
    "skool_lesson_set_state",
    "skool_lesson_update",
    "skool_lessons_list",
    "skool_members_approve",
    "skool_members_list",
    "skool_members_pending",
    "skool_members_reject",
    "skool_notifications",
    "skool_payouts",
    "skool_posts_comment",
    "skool_posts_create",
    "skool_posts_get",
    "skool_posts_list",
    "skool_revenue",
    "skool_sign_in_status",
    "skool_video_upload_start",
  ]);
});

test("updating a lesson keeps its video and attachments, and refuses a stale or unchanged-state write", async () => {
  const skool = stubSkool();
  const call = await connect(env());
  const writes = () => skool.seen.filter((request) => request.method !== "GET");

  const read = JSON.parse((await call("skool_lesson_read", lessonRef)).text);
  const stale = await call("skool_lesson_update", { ...lessonRef, expectedUpdatedAt: "2025-01-01T00:00:00Z", title: "New" });
  assert.match(stale.text, /Nothing was written/);
  assert.deepEqual(writes(), []);

  const updated = await call("skool_lesson_update", { ...lessonRef, expectedUpdatedAt: read.updatedAt, title: "How to begin" });
  assert.equal(updated.failed, false, updated.text);
  assert.equal(skool.lesson.metadata.title, "How to begin");
  assert.equal(skool.lesson.metadata.videoId, "v".repeat(32));
  // Skool keeps attachments a write leaves out only as far as the stand-in knows, so check what was sent.
  const sent = JSON.parse(writes().at(-1)!.body);
  assert.equal(sent.update_resources, true);
  assert.deepEqual(sent.resources, RESOURCES);

  assert.equal((await call("skool_lesson_set_state", { ...lessonRef, state: "published" })).failed, false);
  assert.equal(writes().at(-1)?.url, `https://api2.skool.com/courses/${LESSON}/state?state=2`);
  skool.faults.ignoreState = true;
  const ignored = await call("skool_lesson_set_state", { ...lessonRef, state: "draft" });
  assert.match(ignored.text, /still reads published/);

  // Skool stops a reader that pulls pages quickly, so no two requests leave closer than the pace.
  const gaps = skool.seen.slice(1).map((request, i) => request.at - skool.seen[i].at);
  assert.ok(Math.min(...gaps) >= 450, `requests were ${Math.min(...gaps)}ms apart`);
});

test("a lesson update writes nothing when it would lose a linked video or a body it was not given", async () => {
  const skool = stubSkool();
  const call = await connect(env());
  const update = () => call("skool_lesson_update", { ...lessonRef, expectedUpdatedAt: skool.lesson.updatedAt, title: "New" });

  skool.lesson.metadata.videoLink = "https://youtu.be/made-up";
  assert.match((await update()).text, /Nothing was written: this lesson has a linked video/);

  delete skool.lesson.metadata.videoLink;
  delete skool.lesson.metadata.desc;
  assert.match((await update()).text, /did not return the lesson's title or body/);
  assert.deepEqual(skool.seen.filter((request) => request.method !== "GET"), []);
});

test("the sign-in is not carried along a redirect to another host, nor returned to the caller", async () => {
  const cookie = madeUpCookie(10);
  const skool = stubSkool();
  const call = await connect(env(cookie));

  skool.faults.redirectTo = "https://elsewhere.example/landing";
  const refused = await call("skool_community_info", { community: COMMUNITY });
  assert.match(refused.text, /Refused to send the Skool sign-in to https:\/\/elsewhere\.example/);
  assert.deepEqual(skool.seen.filter((request) => !new URL(request.url).hostname.endsWith("skool.com")), []);

  const echoed = await call("skool_members_list", { community: COMMUNITY });
  assert.match(echoed.text, /sign-in removed/);
  assert.equal(echoed.text.includes(cookie.slice("auth_token=".length)), false);
});

test("uploads hand back a one-time address, and a local file path or path-like id is refused", async () => {
  const skool = stubSkool();
  const call = await connect(env());

  const video = JSON.parse((await call("skool_video_upload_start", { groupId: "g1", fileName: "a.mp4", contentLength: 900_000_000 })).text);
  assert.equal(video.uploadUrl, "https://storage.example/video?once=1");
  assert.equal(video.headers["Content-Length"], "900000000");
  const file = JSON.parse((await call("skool_file_upload_start", { groupId: "g1", fileName: "a.png", contentLength: 5 })).text);
  assert.equal(file.fileId, "file1");
  assert.deepEqual(file.headers, { "Content-Type": "image/png", "Content-Length": "5", "x-amz-acl": "private" });

  const before = skool.seen.length;
  const local = await call("skool_posts_create", { groupId: "g1", title: "t", content: "c", images: ["/tmp/a.png"] });
  assert.equal(local.failed, true);
  const traversal = await call("skool_payouts", { groupId: "../self" });
  assert.match(traversal.text, /Invalid groupId/);
  assert.equal(skool.seen.length, before);
});

test("sign-in status gives the days left, and a run-out sign-in is said plainly", async () => {
  const skool = stubSkool();
  const live = JSON.parse((await (await connect(env(madeUpCookie(10.5))))("skool_sign_in_status")).text);
  assert.equal(live.signed_in, true);
  assert.equal(live.days_left, 10);

  skool.faults.refuseSignIn = true;
  const call = await connect(env());
  assert.equal(JSON.parse((await call("skool_sign_in_status")).text).signed_in, false);
  assert.match((await call("skool_revenue", { groupId: "g1" })).text, /sign-in has run out/);

  const before = skool.seen.length;
  const expired = await connect(env(madeUpCookie(-1)));
  assert.match((await expired("skool_revenue", { groupId: "g1" })).text, /sign-in has run out/);
  assert.equal(JSON.parse((await expired("skool_sign_in_status")).text).days_left, 0);
  assert.equal(skool.seen.length, before);
});
