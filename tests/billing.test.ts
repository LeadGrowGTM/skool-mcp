import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const home = mkdtempSync(join(tmpdir(), "skool-mcp-billing-"));
process.env.HOME = home;
mkdirSync(join(home, ".config", "skool-mcp"), { recursive: true });
writeFileSync(join(home, ".config", "skool-mcp", "config.json"), JSON.stringify({ cookies: "auth_token=test-only" }));
test.after(() => rmSync(home, { recursive: true, force: true }));

async function revenue(billing_products: unknown[]) {
  const { revenueTool } = await import("../src/tools/billing.ts");
  const prev = globalThis.fetch;
  globalThis.fetch = (async () => Response.json({ billing_products })) as typeof fetch;
  try {
    return JSON.parse(await revenueTool.handler({ groupId: "grp" }));
  } finally {
    globalThis.fetch = prev;
  }
}

const month = { id: "pr_month", currency: "usd", amount: 9900, recurring_interval: "month" };
const year = { id: "pr_year", currency: "usd", amount: 120000, recurring_interval: "year" };
// Shape Skool returns since 2 Dec 2026: metadata has no membership_count.
const noCount = { stripe_statement_descriptor: "SKOOL" };

test("reports unavailable, never zero, when no price carries membership_count", async () => {
  const rev = await revenue([{ ...month, metadata: noCount }, { ...year, metadata: noCount }]);
  assert.equal(rev.paying_memberships, null);
  assert.equal(rev.mrr_gross, null);
  assert.match(rev.counts_unavailable, /counts unavailable from Skool billing data/);
  assert.deepEqual(rev.prices.map((p: any) => [p.memberships, p.mrr]), [[null, null], [null, null]]);
});

test("reports an observed zero when Skool returns no prices", async () => {
  const rev = await revenue([]);
  assert.equal(rev.paying_memberships, 0);
  assert.equal(rev.mrr_gross, 0);
  assert.equal(rev.counts_unavailable, undefined);
  assert.equal(rev.counts_incomplete, undefined);
});

test("reports totals without a warning when counts are present, including a real zero", async () => {
  const rev = await revenue([{ ...month, metadata: { membership_count: 10 } }, { ...year, metadata: { membership_count: 3 } }]);
  assert.equal(rev.paying_memberships, 13);
  assert.equal(rev.mrr_gross, 1290);
  assert.equal(rev.counts_unavailable, undefined);
  assert.equal(rev.counts_incomplete, undefined);
  const zero = await revenue([{ ...month, metadata: { membership_count: 0 } }]);
  assert.equal(zero.paying_memberships, 0);
  assert.equal(zero.mrr_gross, 0);
});

test("keeps known numbers and flags prices missing counts", async () => {
  const rev = await revenue([{ ...month, metadata: { membership_count: 10 } }, { ...year, metadata: noCount }]);
  assert.equal(rev.paying_memberships, 10);
  assert.equal(rev.mrr_gross, 990);
  assert.deepEqual(rev.prices_missing_counts, ["pr_year"]);
  assert.equal(rev.prices[1].memberships, null);
});

test("does not turn a partial zero into a total", async () => {
  const rev = await revenue([{ ...month, metadata: { membership_count: 0 } }, { ...year, metadata: noCount }]);
  assert.equal(rev.paying_memberships, null);
  assert.equal(rev.mrr_gross, null);
});
