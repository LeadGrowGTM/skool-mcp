// Intent: skool_request prints a response's headers without Set-Cookie, so a sign-in that Skool renews
// never lands in an agent's conversation or its saved transcript. The cookies are named, so a renewal still shows.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tempHome = mkdtempSync(join(tmpdir(), "skool-mcp-response-headers-"));
// homedir() reads USERPROFILE on Windows and HOME elsewhere. Setting only one would load a real sign-in on the other.
process.env.HOME = tempHome;
process.env.USERPROFILE = tempHome;
mkdirSync(join(tempHome, ".config", "skool-mcp"), { recursive: true });
writeFileSync(join(tempHome, ".config", "skool-mcp", "config.json"), JSON.stringify({ cookies: "auth_token=made-up-saved" }));

const realFetch = globalThis.fetch;
test.after(() => {
  globalThis.fetch = realFetch;
  rmSync(tempHome, { recursive: true, force: true });
});

test("skool_request hides Set-Cookie values, names those cookies and keeps the other headers", async () => {
  const { requestTool } = await import("../src/tools/request.ts");
  // A real server, because fetch keeps repeated Set-Cookie headers apart and only a wire answer shows that.
  const skool = createServer((_req, res) => {
    res.writeHead(200, {
      "content-type": "application/json",
      "x-request-id": "made-up-request",
      "Set-Cookie": [
        "client_id=made-up-visitor; Path=/; Secure; SameSite=Lax",
        "auth_token=made-up-renewed; Path=/; Secure; HttpOnly",
        "made-up-nameless; Path=/",
      ],
    });
    res.end('{"ok":true}');
  });
  await new Promise<void>((done) => skool.listen(0, "127.0.0.1", done));
  const origin = `http://127.0.0.1:${(skool.address() as AddressInfo).port}`;
  globalThis.fetch = ((input: string | URL, init?: RequestInit) =>
    realFetch(String(input).replace("https://www.skool.com", origin), init)) as typeof fetch;
  try {
    const output = await requestTool.handler({ url: "https://www.skool.com/settings", method: "GET" });
    assert.doesNotMatch(output, /made-up-renewed|made-up-visitor|made-up-nameless|set-cookie/i);
    assert.match(output, /^Cookies set or cleared \(values hidden\): client_id, auth_token, \(unnamed\)$/m);
    assert.match(output, /^HTTP 200\n/);
    assert.match(output, /"x-request-id": "made-up-request"/);
    assert.match(output, /"ok": true/);
  } finally {
    skool.closeAllConnections();
    skool.close();
  }
});
