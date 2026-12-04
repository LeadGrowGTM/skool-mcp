import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dirname, "..");

const tempHome = mkdtempSync(join(tmpdir(), "skool-mcp-vision-proto-"));
process.env.HOME = tempHome;
const configDir = join(tempHome, ".config", "skool-mcp");
const configFile = join(configDir, "config.json");

test.after(() => {
  rmSync(tempHome, { recursive: true, force: true });
});

test("package and compiler manifests enforce pure-HTTP ESM architecture with no browser automation dependencies", () => {
  const pkg = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf-8")) as {
    type?: string;
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  assert.equal(pkg.type, "module", "package.json must declare ES modules");

  const lock = JSON.parse(readFileSync(join(REPO_ROOT, "package-lock.json"), "utf-8")) as {
    packages?: Record<string, unknown>;
  };
  const lockNames = Object.keys(lock.packages ?? {});
  const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };
  for (const forbidden of ["puppeteer", "puppeteer-core", "playwright", "playwright-core", "cheerio"]) {
    assert.equal(allDeps[forbidden], undefined, `dependency ${forbidden} must not be present`);
    assert.equal(
      lockNames.some((k) => k === `node_modules/${forbidden}` || k.endsWith(`/node_modules/${forbidden}`)),
      false,
      `lockfile must not resolve ${forbidden}`,
    );
  }

  const tsconfig = JSON.parse(readFileSync(join(REPO_ROOT, "tsconfig.json"), "utf-8")) as {
    compilerOptions?: { module?: string; strict?: boolean; noUnusedLocals?: boolean; noUnusedParameters?: boolean };
  };
  assert.equal(tsconfig.compilerOptions?.module, "Node16");
  assert.equal(tsconfig.compilerOptions?.strict, true);
  assert.equal(tsconfig.compilerOptions?.noUnusedLocals, true);
  assert.equal(tsconfig.compilerOptions?.noUnusedParameters, true);
});

test("config loading gives actionable error when missing, applies defaults, and caches after first success", async () => {
  const { loadConfig } = await import("../src/config.ts");

  await assert.rejects(
    () => loadConfig(),
    (err: Error) => {
      assert.match(err.message, /Config file not found/);
      assert.match(err.message, /config\.json/);
      assert.match(err.message, /"cookies"/);
      return true;
    },
  );

  // Invalid JSON also fails and is not cached.
  mkdirSync(configDir, { recursive: true });
  writeFileSync(configFile, "{invalid-json");
  await assert.rejects(() => loadConfig(), /Failed to read config/);

  // Valid minimal JSON succeeds and fills defaults.
  writeFileSync(configFile, JSON.stringify({ cookies: "auth_token=first-cookie" }));
  const first = await loadConfig();
  assert.deepEqual(first, {
    cookies: "auth_token=first-cookie",
    defaultCommunity: "",
    baseUrl: "https://www.skool.com",
  });

  // Subsequent file changes are ignored because config is cached in-process.
  writeFileSync(configFile, JSON.stringify({ cookies: "auth_token=second-cookie", defaultCommunity: "other" }));
  const second = await loadConfig();
  assert.equal(second.cookies, "auth_token=first-cookie");
  assert.equal(second.defaultCommunity, "");
});

test("client protocol fidelity: buildId 30m cache & expiry, fixed api2 host headers, cookie-free putBinary", async () => {
  const client = await import("../src/client.ts");
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;

  try {
    let now = 1_700_000_000_000;
    Date.now = () => now;

    const calls: { url: string; method: string; headers: Record<string, string>; body?: unknown }[] = [];
    let homepageHits = 0;
    let homepageShouldFail = false;

    globalThis.fetch = (async (input: unknown, init: Record<string, unknown> = {}) => {
      const url = String(input);
      const method = String(init.method ?? "GET");
      const headers = (init.headers ?? {}) as Record<string, string>;
      calls.push({ url, method, headers, body: init.body });

      if (url === "https://www.skool.com" || url === "https://custom.example.test") {
        homepageHits++;
        if (homepageShouldFail) return new Response("upstream down", { status: 503 });
        return new Response(`<script>{"buildId":"b-${homepageHits}"}</script>`, { status: 200 });
      }
      if (url.startsWith("https://api2.skool.com/text-ok")) {
        return new Response("plain ok body", { status: 200 });
      }
      if (url.startsWith("https://api2.skool.com/fail")) {
        return new Response("x".repeat(700), { status: 403, statusText: "Forbidden" });
      }
      if (url.startsWith("https://api2.skool.com/")) {
        return Response.json({ ok: true });
      }
      if (url.startsWith("https://uploads.example.test/")) {
        return new Response("", { status: 200 });
      }
      return Response.json({ pageProps: { ok: true } });
    }) as typeof fetch;

    const cfg = { cookies: "auth_token=first-cookie", defaultCommunity: "", baseUrl: "https://custom.example.test" };
    assert.equal(await client.getBuildId(cfg), "b-1");
    // Fresh within 30 minutes: reuses cache without hitting homepage again.
    now += 29 * 60 * 1000;
    assert.equal(await client.getBuildId(cfg), "b-1");
    assert.equal(homepageHits, 1);

    // At 30 minutes: stale id is not reused; failed refresh throws instead of falling back.
    now += 60 * 1000;
    homepageShouldFail = true;
    await assert.rejects(() => client.getBuildId(cfg), /Failed to fetch Skool homepage for buildId: 503/);

    // Subsequent successful refresh updates buildId.
    homepageShouldFail = false;
    assert.equal(await client.getBuildId(cfg), "b-3");

    // api2Request targets fixed https://api2.skool.com with required headers; GET omits Content-Type, POST sets it.
    calls.length = 0;
    await client.api2Request("/groups/g1/labels");
    assert.equal(calls[0].url, "https://api2.skool.com/groups/g1/labels");
    assert.equal(calls[0].headers.Cookie, "auth_token=first-cookie");
    assert.equal(calls[0].headers.Origin, "https://www.skool.com");
    assert.equal(calls[0].headers.Referer, "https://www.skool.com/");
    assert.match(calls[0].headers["User-Agent"], /Chrome\//);
    assert.equal(calls[0].headers["Content-Type"], undefined);

    await client.api2Request("/posts", { method: "POST", body: { hello: "world" } });
    assert.equal(calls[1].headers["Content-Type"], "application/json");

    // Ok non-JSON text returns raw text.
    const rawText = await client.api2Request("/text-ok");
    assert.equal(rawText, "plain ok body");

    // Non-ok status throws with status and truncated <=500-char body snippet.
    await assert.rejects(
      () => client.api2Request("/fail"),
      (err: Error) => {
        assert.match(err.message, /403 Forbidden/);
        assert.ok(err.message.length < 560, "error body snippet should be capped at 500 chars");
        return true;
      },
    );

    // putBinary never leaks session Cookie header to pre-signed URLs.
    calls.length = 0;
    await client.putBinary("https://uploads.example.test/obj", new Uint8Array([1, 2, 3]), "image/png", 3, {
      "x-amz-acl": "public-read",
    });
    assert.equal(calls[0].method, "PUT");
    assert.equal(calls[0].headers.Cookie, undefined);
    assert.equal(calls[0].headers["x-amz-acl"], "public-read");
    assert.equal(calls[0].headers["Content-Length"], "3");
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
  }
});
