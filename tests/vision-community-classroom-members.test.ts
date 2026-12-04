import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tempHome = mkdtempSync(join(tmpdir(), "skool-mcp-vision-domains-"));
process.env.HOME = tempHome;
mkdirSync(join(tempHome, ".config", "skool-mcp"), { recursive: true });
writeFileSync(
  join(tempHome, ".config", "skool-mcp", "config.json"),
  JSON.stringify({
    cookies: "auth_token=domain-test",
    defaultCommunity: "",
    baseUrl: "https://www.skool.com",
  }),
);

test.after(() => {
  rmSync(tempHome, { recursive: true, force: true });
});

test("slug-based reads fail clearly before HTTP when neither community nor defaultCommunity is set", async () => {
  const { communityInfoTool } = await import("../src/tools/community.ts");
  const { membersListTool, membersPendingTool } = await import("../src/tools/members.ts");
  const { postsListTool, postsGetTool } = await import("../src/tools/posts.ts");
  const { coursesListTool, lessonsListTool } = await import("../src/tools/classroom.ts");

  let fetches = 0;
  const prev = globalThis.fetch;
  globalThis.fetch = (async () => {
    fetches++;
    return Response.json({});
  }) as typeof fetch;

  try {
    await assert.rejects(() => communityInfoTool.handler({}), /No community specified/);
    await assert.rejects(() => membersListTool.handler({ page: 1 }), /No community specified/);
    await assert.rejects(() => membersPendingTool.handler({}), /No community specified/);
    await assert.rejects(() => postsListTool.handler({ page: 1, sort: "newest-cm" }), /No community specified/);
    await assert.rejects(() => postsGetTool.handler({ postSlug: "p1" }), /No community specified/);
    await assert.rejects(() => coursesListTool.handler({}), /No community specified/);
    await assert.rejects(() => lessonsListTool.handler({ courseSlug: "c1" }), /No community specified/);
    assert.equal(fetches, 0, "missing slug must throw before making any HTTP call");
  } finally {
    globalThis.fetch = prev;
  }
});

test("community labels, classroom routing, pending members, and membership decisions hit expected routes and surface failures", async () => {
  const { communityLabelsTool } = await import("../src/tools/community.ts");
  const { coursesListTool, lessonsListTool } = await import("../src/tools/classroom.ts");
  const { membersPendingTool, membersApproveTool, membersRejectTool } = await import("../src/tools/members.ts");

  const calls: { url: string; method: string }[] = [];
  const prev = globalThis.fetch;
  globalThis.fetch = (async (input: unknown, init: Record<string, unknown> = {}) => {
    const url = String(input);
    const method = String(init.method ?? "GET");
    calls.push({ url, method });

    if (url === "https://www.skool.com") {
      return new Response('<script>{"buildId":"dom-build"}</script>');
    }
    if (url === "https://api2.skool.com/groups/g-1/labels") {
      return Response.json({ labels: [{ id: "l1", name: "General" }] });
    }
    if (url === "https://api2.skool.com/groups/g-1/courses") {
      return Response.json({ courses: [{ id: "c1", title: "Course 1" }] });
    }
    if (url.startsWith("https://www.skool.com/_next/data/dom-build/my-club/classroom.json")) {
      return Response.json({ pageProps: { allCourses: [{ name: "intro" }] } });
    }
    if (url.startsWith("https://www.skool.com/_next/data/dom-build/my-club/classroom/intro.json")) {
      return Response.json({ pageProps: { course: { slug: "intro" } } });
    }
    if (url.startsWith("https://www.skool.com/_next/data/dom-build/my-club/-/members.json")) {
      return Response.json({ pageProps: { users: [{ id: "pending-1" }] } });
    }
    if (url === "https://api2.skool.com/groups/g-1/members/m-1/approve") {
      return new Response('{"approved":true}', { status: 200 });
    }
    if (url === "https://api2.skool.com/groups/g-1/members/m-2/reject") {
      return new Response("forbidden", { status: 403 });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  try {
    const labels = JSON.parse(await communityLabelsTool.handler({ groupId: "g-1" }));
    assert.equal(labels.labels[0].name, "General");

    // coursesListTool prefers api2 when groupId is passed, Next.js classroom otherwise.
    const apiCourses = JSON.parse(await coursesListTool.handler({ community: "ignored", groupId: "g-1" }));
    assert.equal(apiCourses.courses[0].title, "Course 1");
    const nextCourses = JSON.parse(await coursesListTool.handler({ community: "my-club" }));
    assert.equal(nextCourses.allCourses[0].name, "intro");

    const lessons = JSON.parse(await lessonsListTool.handler({ community: "my-club", courseSlug: "intro" }));
    assert.equal(lessons.course.slug, "intro");

    const pending = JSON.parse(await membersPendingTool.handler({ community: "my-club" }));
    assert.equal(pending.users[0].id, "pending-1");
    const pendingCall = calls.find((c) => c.url.includes("/-/members.json"));
    assert.ok(pendingCall);
    assert.equal(new URL(pendingCall.url).searchParams.get("tab"), "pending");

    const approveOut = await membersApproveTool.handler({ groupId: "g-1", memberId: "m-1" });
    assert.match(approveOut, /Member m-1 approved\. Status: 200/);
    assert.equal(calls.at(-1)?.method, "POST");

    await assert.rejects(
      () => membersRejectTool.handler({ groupId: "g-1", memberId: "m-2" }),
      /Reject failed: 403.*forbidden/,
    );
  } finally {
    globalThis.fetch = prev;
  }
});
