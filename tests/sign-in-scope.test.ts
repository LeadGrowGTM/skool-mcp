// Intent: the saved sign-in reaches only https://skool.com and its subdomains, so an address an agent
// picked up from a page, post or message cannot collect it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const COOKIE = "auth_token=made-up-cookie";

const tempHome = mkdtempSync(join(tmpdir(), "skool-mcp-sign-in-scope-"));
// homedir() reads USERPROFILE on Windows and HOME elsewhere. Setting only one would load a real sign-in on the other.
process.env.HOME = tempHome;
process.env.USERPROFILE = tempHome;
mkdirSync(join(tempHome, ".config", "skool-mcp"), { recursive: true });
writeFileSync(join(tempHome, ".config", "skool-mcp", "config.json"), JSON.stringify({ cookies: COOKIE }));

const realFetch = globalThis.fetch;
test.afterEach(() => {
  globalThis.fetch = realFetch;
});
test.after(() => {
  rmSync(tempHome, { recursive: true, force: true });
});

type Sent = { method: string; url: string; cookie: string | null };

/** Records what fetch would put on the wire. Building a real Request merges header names the way fetch does. */
function recordFetch(): Sent[] {
  const sent: Sent[] = [];
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    sent.push({ method: request.method, url: request.url, cookie: request.headers.get("cookie") });
    return Response.json({ ok: true });
  }) as typeof fetch;
  return sent;
}

const errorOf = (call: Promise<unknown>): Promise<Error | null> => call.then(() => null, (err: Error) => err);

for (const url of [
  "https://example.com/collect",
  "https://skool.com.example.com/collect",
  "https://not-skool.com/collect",
  "http://www.skool.com/settings",
]) {
  test(`skool_request sends nothing to ${url}`, async () => {
    const { requestTool } = await import("../src/tools/request.ts");
    const sent = recordFetch();
    const error = await errorOf(requestTool.handler({ url, method: "GET" }));
    assert.deepEqual(sent, []);
    assert.match(String(error), /only https:\/\/skool\.com and its subdomains/);
  });
}

for (const name of ["Cookie", "cookie"]) {
  test(`skool_request refuses a caller's own ${name} header`, async () => {
    const { requestTool } = await import("../src/tools/request.ts");
    const sent = recordFetch();
    const error = await errorOf(
      requestTool.handler({ url: "https://www.skool.com/settings", method: "GET", headers: { [name]: "auth_token=other" } }),
    );
    assert.deepEqual(sent, []);
    assert.match(String(error), /Cookie header/);
  });
}

test("a configured baseUrl outside Skool is refused before the sign-in is sent", async () => {
  const { getBuildId } = await import("../src/client.ts");
  const sent = recordFetch();
  const error = await errorOf(getBuildId({ cookies: COOKIE, defaultCommunity: "", baseUrl: "https://community.example.com" }));
  assert.deepEqual(sent, []);
  assert.match(String(error), /only https:\/\/skool\.com and its subdomains/);
});

test("skool_request reads and writes on skool.com and its subdomains with the saved sign-in", async () => {
  const { requestTool } = await import("../src/tools/request.ts");
  const sent = recordFetch();
  await requestTool.handler({ url: "https://skool.com/discovery", method: "GET" });
  await requestTool.handler({ url: "https://api2.skool.com/posts", method: "POST", body: "{}" });
  assert.deepEqual(sent, [
    { method: "GET", url: "https://skool.com/discovery", cookie: COOKIE },
    { method: "POST", url: "https://api2.skool.com/posts", cookie: COOKIE },
  ]);
});

test("a Skool address that redirects to another host does not take the sign-in there", async () => {
  const { requestTool } = await import("../src/tools/request.ts");
  const arrived: { at: string; cookie: string | undefined }[] = [];
  const listen = async (handler: RequestListener) => {
    const server = createServer(handler);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    return { server, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
  };
  const elsewhere = await listen((req, res) => {
    arrived.push({ at: "elsewhere", cookie: req.headers.cookie });
    res.end("landed");
  });
  const skool = await listen((req, res) => {
    arrived.push({ at: "skool", cookie: req.headers.cookie });
    res.writeHead(302, { location: `${elsewhere.origin}/landing` }).end();
  });
  // Only the address is swapped: the real fetch follows the redirect, and another port is another origin.
  globalThis.fetch = ((input: string | URL, init?: RequestInit) =>
    realFetch(String(input).replace("https://www.skool.com", skool.origin), init)) as typeof fetch;
  try {
    assert.match(await requestTool.handler({ url: "https://www.skool.com/away", method: "GET" }), /landed/);
    assert.deepEqual(arrived, [
      { at: "skool", cookie: COOKIE },
      { at: "elsewhere", cookie: undefined },
    ]);
  } finally {
    for (const { server } of [skool, elsewhere]) {
      server.closeAllConnections();
      server.close();
    }
  }
});
