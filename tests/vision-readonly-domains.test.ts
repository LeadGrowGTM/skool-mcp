import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tempHome = mkdtempSync(join(tmpdir(), "skool-mcp-vision-readonly-"));
process.env.HOME = tempHome;
mkdirSync(join(tempHome, ".config", "skool-mcp"), { recursive: true });
writeFileSync(
  join(tempHome, ".config", "skool-mcp", "config.json"),
  JSON.stringify({
    cookies: "auth_token=readonly-test",
    defaultCommunity: "default-club",
    baseUrl: "https://community.example.test",
  }),
);

test.after(() => {
  rmSync(tempHome, { recursive: true, force: true });
});

type Call = { url: string; method: string };

function installMock(handler: (call: Call) => Response) {
  const calls: Call[] = [];
  const prev = globalThis.fetch;
  globalThis.fetch = (async (input: unknown, init: Record<string, unknown> = {}) => {
    const call: Call = { url: String(input), method: String(init.method ?? "GET") };
    calls.push(call);
    return handler(call);
  }) as typeof fetch;
  return {
    calls,
    restore: () => {
      globalThis.fetch = prev;
    },
  };
}

test("skool_notifications is strictly GET-only, classifies all categories in order, resolves links, and preserves cursor semantics", async () => {
  const { notificationsTool } = await import("../src/tools/notifications.ts");
  const mock = installMock(() =>
    Response.json({
      has_more: true,
      cursor: "next-cur-9",
      messages: [
        { id: "n1", action: "mention-reply", unread: true, created_at: "2026-10-01T00:00:00Z", metadata: { data: JSON.stringify({ link_as: "/club/p1", display_name: "Alice" }) } },
        { id: "n2", action: "comment-reply", unread: false, metadata: { data: JSON.stringify({ link_href: "/club/p2" }) } },
        { id: "n3", action: "comment-post", unread: true, metadata: { data: JSON.stringify({}) } },
        { id: "n4", action: "member-join", unread: true, metadata: { data: "not-valid-json" } },
        { id: "n5", action: "upvote-comment", unread: false, metadata: { data: JSON.stringify({}) } },
        { id: "n6", action: "new-post", unread: true, metadata: { data: JSON.stringify({}) } },
        { id: "n7", action: "mystery-event", unread: false, metadata: { data: JSON.stringify({}) } },
      ],
    }),
  );

  try {
    const all = JSON.parse(await notificationsTool.handler({ cursor: "cur-1" }));
    assert.equal(mock.calls.length, 1);
    assert.equal(mock.calls[0].method, "GET");
    assert.equal(mock.calls[0].url, "https://api2.skool.com/self/notifications?type=all&cursor=cur-1");

    assert.deepEqual(
      all.notifications.map((n: { id: string; category: string }) => [n.id, n.category]),
      [
        ["n1", "mention"],
        ["n2", "reply"],
        ["n3", "comment"],
        ["n4", "new_member"],
        ["n5", "like"],
        ["n6", "new_post"],
        ["n7", "other"],
      ],
    );
    assert.equal(all.notifications[0].link, "https://community.example.test/club/p1");
    assert.equal(all.notifications[0].actor_name, "Alice");
    assert.equal(all.notifications[3].link, null);
    assert.equal(all.has_more, true);
    assert.equal(all.next_cursor, "next-cur-9");

    // Post-fetch filters can yield empty results while preserving upstream has_more/next_cursor.
    const filtered = JSON.parse(await notificationsTool.handler({ categories: ["other"], unread_only: true }));
    assert.deepEqual(filtered.notifications, []);
    assert.equal(filtered.has_more, true);
    assert.equal(filtered.next_cursor, "next-cur-9");
  } finally {
    mock.restore();
  }
});

test("skool_chat_channels and skool_chat_messages are strictly GET-only and handle unread filters and anchor pagination", async () => {
  const { chatChannelsTool, chatMessagesTool } = await import("../src/tools/chat.ts");
  const mock = installMock((call) => {
    const url = new URL(call.url);
    if (url.pathname === "/self/chat-channels") {
      return Response.json({
        channels: [
          { id: "c1", last_message_id: "m1", metadata: { num_unread: 0 }, user: { id: "u1", name: "bob", first_name: "Bob" } },
          { id: "c2", last_message_id: "m2", metadata: { num_unread: 2 }, user: { id: "u2", name: "sam", first_name: "Sam", last_name: "Lee" } },
        ],
      });
    }
    if (url.pathname === "/channels/c2/messages" && url.searchParams.get("msg") === "m2" && url.searchParams.get("before") === "1") {
      return Response.json({
        messages: [{ id: "m2", created_at: "2026-10-01T12:00:00Z", metadata: { src: "u2", dst: "me", content: "Hey!" } }],
      });
    }
    if (url.pathname === "/channels/c2/messages" && url.searchParams.get("after") === "1") {
      return Response.json({ channel: { id: "c2", last_message_id: "m10" } });
    }
    if (url.pathname === "/channels/c2/messages" && url.searchParams.get("msg") === "m10") {
      return Response.json({
        channel: { id: "c2", metadata: { num_unread: 1 }, user: { id: "u2", first_name: "Sam" } },
        has_more_before: true,
        messages: [
          { id: "m9", metadata: { content: "older" } },
          { id: "m10", metadata: { content: "newest" } },
        ],
      });
    }
    if (url.pathname === "/channels/c2/messages" && url.searchParams.get("msg") === "m9") {
      return Response.json({
        channel: { id: "c2", metadata: { num_unread: 1 } },
        has_more_before: false,
        messages: [
          { id: "m8", metadata: { content: "oldest" } },
          { id: "m9", metadata: { content: "older" } },
        ],
      });
    }
    return Response.json({});
  });

  try {
    // Unread-only with full page size advances next_offset based on upstream page size (2 === limit).
    const chans = JSON.parse(await chatChannelsTool.handler({ offset: 0, limit: 2, unread_only: true, include_last_message: true }));
    assert.equal(chans.channels.length, 1);
    assert.equal(chans.channels[0].id, "c2");
    assert.equal(chans.channels[0].last_message.content, "Hey!");
    assert.equal(chans.next_offset, 2);

    // include_last_message=false skips per-channel message requests.
    const callsBefore = mock.calls.length;
    const fast = JSON.parse(await chatChannelsTool.handler({ offset: 0, limit: 10, unread_only: false, include_last_message: false }));
    assert.equal(mock.calls.length - callsBefore, 1);
    assert.equal(fast.channels[0].last_message, null);
    assert.equal(fast.next_offset, null);

    // Latest messages return oldest-first with oldest_message_id.
    const latest = JSON.parse(await chatMessagesTool.handler({ channel_id: "c2", limit: 2 }));
    assert.deepEqual(latest.messages.map((m: { id: string }) => m.id), ["m9", "m10"]);
    assert.equal(latest.oldest_message_id, "m9");
    assert.equal(latest.has_more_before, true);

    // Older page excludes anchor message m9.
    const older = JSON.parse(await chatMessagesTool.handler({ channel_id: "c2", limit: 2, before_message_id: "m9" }));
    assert.deepEqual(older.messages.map((m: { id: string }) => m.id), ["m8"]);
    assert.equal(older.oldest_message_id, "m8");
    assert.equal(older.has_more_before, false);

    // Every single call across both tools must be GET.
    assert.ok(mock.calls.every((c) => c.method === "GET"));
  } finally {
    mock.restore();
  }
});

test("skool_payouts and skool_revenue are strictly GET-only, convert cents, omit bank details, and compute gross MRR accurately", async () => {
  const { payoutsTool, revenueTool } = await import("../src/tools/billing.ts");

  // Both require explicit groupId (defaultCommunity is never substituted).
  assert.equal(payoutsTool.inputSchema.groupId.safeParse(undefined).success, false);
  assert.equal(revenueTool.inputSchema.groupId.safeParse(undefined).success, false);

  const mock = installMock((call) => {
    const url = new URL(call.url);
    if (url.pathname === "/groups/grp-42/billing-payout-data") {
      return Response.json({
        payout_account_status: "active",
        bank_account: { routing_number: "123456789", account_number: "9999999999" },
        balances: {
          usd: { currency: "usd", balance: 12345, pending: 2000, available: 10345, next_transfer: 5000 },
        },
        transfers: {
          usd: {
            has_more: true,
            transfers: [
              { id: "tr_1", amount: 50000, currency: "usd", status: "paid", created: 1700000000, arrival_date: 1700086400 },
            ],
          },
        },
      });
    }
    if (url.pathname === "/groups/grp-42/get-billing-products-data") {
      return Response.json({
        billing_products: [
          { id: "pr_month", currency: "usd", amount: 9900, recurring_interval: "month", metadata: { membership_count: 10 } },
          { id: "pr_year", currency: "usd", amount: 120000, recurring_interval: "year", metadata: { membership_count: 3 } },
          { id: "pr_once", currency: "usd", amount: 50000, metadata: { membership_count: 5 } },
        ],
      });
    }
    return Response.json({});
  });

  try {
    const payoutRaw = await payoutsTool.handler({ groupId: "grp-42", offset: 0, limit: 50 });
    assert.doesNotMatch(payoutRaw, /routing_number|account_number|9999999999|bank_account/);
    const payout = JSON.parse(payoutRaw);
    assert.equal(payout.payout_account_status, "active");
    assert.deepEqual(payout.balances, [{ currency: "usd", balance: 123.45, pending: 20, available: 103.45, next_transfer: 50 }]);
    assert.equal(payout.payouts[0].amount, 500);
    assert.equal(payout.has_more, true);

    const rev = JSON.parse(await revenueTool.handler({ groupId: "grp-42" }));
    // Monthly: 99 * 10 = 990; Annual: (1200 / 12) * 3 = 300; One-time: 0 => MRR = 1290
    assert.equal(rev.mrr_gross, 1290);
    assert.equal(rev.paying_memberships, 18);
    assert.equal(rev.prices[2].interval, "one_time");
    assert.equal(rev.prices[2].mrr, 0);

    assert.ok(mock.calls.every((c) => c.method === "GET"));
  } finally {
    mock.restore();
  }
});
