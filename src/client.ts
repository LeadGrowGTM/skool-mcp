import { loadConfig, type SkoolConfig } from "./config.js";

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

let buildIdCache: { id: string; fetchedAt: number } | null = null;
const BUILD_ID_TTL = 30 * 60 * 1000; // 30 minutes

export const SIGN_IN_RUN_OUT = "The Skool sign-in has run out. It has to be renewed before Skool can be used again.";

let hosted: { paceMs: number } | null = null;
let lastSent = 0;

/** For the hosted Worker: spaces Skool requests, checks every redirect itself and names a refused sign-in. */
export function useHostedPolicy(policy: { paceMs: number }): void {
  hosted = policy;
}

// Spaced from when the last request actually left, so a late timer cannot shorten the next gap.
// Each caller sleeps on its own timer: a Worker may not await a promise that belongs to another request.
async function takeSlot(paceMs: number): Promise<void> {
  for (let wait = lastSent + paceMs - Date.now(); wait > 0; wait = lastSent + paceMs - Date.now()) {
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
  lastSent = Date.now();
}

/**
 * The only place the saved sign-in joins a request, so no caller can send it outside Skool.
 * Locally, a redirect that leaves the host is followed without it: Node's fetch drops the Cookie header there
 * since 18.18.2 and 20.8.1 (CVE-2023-45143), which is why package.json sets that floor.
 * The Workers runtime is not relied on for that, so hosted redirects come back through this check.
 */
async function skoolFetch(
  url: string,
  config: SkoolConfig,
  init: RequestInit & { headers?: Record<string, string> } = {},
  redirects = 0,
): Promise<Response> {
  const { protocol, host, hostname } = new URL(url);
  if (protocol !== "https:" || !(hostname === "skool.com" || hostname.endsWith(".skool.com"))) {
    throw new Error(
      `Refused to send the Skool sign-in to ${protocol}//${host}: only https://skool.com and its subdomains may receive it`,
    );
  }
  if (hosted) await takeSlot(hosted.paceMs);
  const res = await fetch(url, {
    ...init,
    headers: { "User-Agent": USER_AGENT, ...init.headers, Cookie: config.cookies },
    ...(hosted ? { redirect: "manual" as const } : {}),
  });
  if (!hosted) return res;
  if (res.status === 401) throw new Error(SIGN_IN_RUN_OUT);
  const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
  if (location === null) return res;
  if ((init.method ?? "GET") !== "GET" || redirects >= 5) {
    throw new Error(`Skool answered with a redirect (${res.status}) that was not followed`);
  }
  return skoolFetch(new URL(location, url).toString(), config, init, redirects + 1);
}

/**
 * Fetch the Next.js buildId from any Skool page by parsing __NEXT_DATA__.
 */
export async function getBuildId(config: SkoolConfig): Promise<string> {
  if (buildIdCache && Date.now() - buildIdCache.fetchedAt < BUILD_ID_TTL) {
    return buildIdCache.id;
  }

  const res = await skoolFetch(config.baseUrl, config);

  if (!res.ok) {
    throw new Error(`Failed to fetch Skool homepage for buildId: ${res.status}`);
  }

  const html = await res.text();
  // Look for buildId in __NEXT_DATA__ JSON
  const match = html.match(/"buildId"\s*:\s*"([^"]+)"/);
  if (!match) {
    throw new Error("Could not extract buildId from Skool HTML");
  }

  buildIdCache = { id: match[1], fetchedAt: Date.now() };
  return match[1];
}

/**
 * Make an authenticated request to a Next.js data route.
 */
export async function nextDataRequest(
  path: string,
  queryParams?: Record<string, string>,
): Promise<unknown> {
  const config = await loadConfig();
  const buildId = await getBuildId(config);

  const url = new URL(`/_next/data/${buildId}${path}.json`, config.baseUrl);
  if (queryParams) {
    for (const [k, v] of Object.entries(queryParams)) {
      url.searchParams.set(k, v);
    }
  }

  const res = await skoolFetch(url.toString(), config, { headers: { Accept: "application/json" } });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Next.js data request failed: ${res.status} ${res.statusText} — ${body.slice(0, 500)}`);
  }

  return res.json();
}

/**
 * Make an authenticated request to api2.skool.com.
 */
export async function api2Request(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    queryParams?: Record<string, string>;
    signal?: AbortSignal;
  } = {},
): Promise<unknown> {
  const config = await loadConfig();
  const { method = "GET", body, queryParams, signal } = options;

  const url = new URL(path, "https://api2.skool.com");
  if (queryParams) {
    for (const [k, v] of Object.entries(queryParams)) {
      url.searchParams.set(k, v);
    }
  }

  const headers: Record<string, string> = {
    Accept: "application/json",
    Origin: "https://www.skool.com",
    Referer: "https://www.skool.com/",
  };

  if (body) {
    headers["Content-Type"] = "application/json";
  }

  const res = await skoolFetch(url.toString(), config, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
    signal,
  });

  const text = await res.text();
  if (!res.ok) {
    throw new Error(`api2 request failed: ${res.status} ${res.statusText} — ${text.slice(0, 500)}`);
  }

  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * PUT raw bytes to a pre-signed upload URL returned by Skool (no cookies sent).
 */
export async function putBinary(
  url: string,
  body: Uint8Array | ReadableStream,
  contentType: string,
  contentLength: number,
  extraHeaders: Record<string, string> = {},
): Promise<void> {
  const res = await fetch(url, {
    method: "PUT",
    headers: { "Content-Type": contentType, "Content-Length": String(contentLength), ...extraHeaders },
    body: body as BodyInit,
    duplex: "half",
  } as RequestInit);
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Upload failed: ${res.status} ${res.statusText} - ${body.slice(0, 500)}`);
  }
}

/**
 * Generic authenticated fetch to any Skool URL — used by skool.request tool.
 */
export async function rawRequest(
  url: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  } = {},
): Promise<{ status: number; headers: Record<string, string>; body: string }> {
  const config = await loadConfig();
  const { method = "GET", headers: extraHeaders = {}, body } = options;

  if (Object.keys(extraHeaders).some((name) => name.toLowerCase() === "cookie")) {
    throw new Error("Refused a custom Cookie header: the saved Skool sign-in is the only cookie sent");
  }

  const res = await skoolFetch(url, config, {
    method,
    headers: { Accept: "application/json", ...extraHeaders },
    body: body || undefined,
  });

  const responseHeaders: Record<string, string> = {};
  res.headers.forEach((v, k) => {
    responseHeaders[k] = v;
  });

  const text = await res.text();
  return { status: res.status, headers: responseHeaders, body: text };
}
