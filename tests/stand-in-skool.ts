// A stand-in for Skool and its upload storage. The classroom page and lesson writes follow the shapes Skool's
// classroom has been read and written with so far; nothing here comes from a live account.

export type Seen = { method: string; url: string; cookie: string | null; body: string; at: number };

export const LESSON = "a".repeat(32);
export const COURSE = "1a2b3c4d";
export const COMMUNITY = "demo-club";
export const RESOURCES = [{ title: "Worksheet", file_id: "f".repeat(32) }];

/** A made-up auth_token whose JWT expires the given number of days from now. */
export function madeUpCookie(days: number): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `auth_token=${part({ alg: "HS256" })}.${part({ exp: Math.floor(Date.now() / 1000 + days * 86_400) })}.made-up`;
}

export function standInSkool() {
  const seen: Seen[] = [];
  const lesson = {
    id: LESSON,
    state: 1,
    updatedAt: "2026-01-01T00:00:00Z",
    metadata: {
      title: "How to start",
      desc: '[v2][{"type":"paragraph"}]',
      videoId: "v".repeat(32),
      resources: JSON.stringify(RESOURCES),
    } as Record<string, string | undefined>,
  };
  const faults = { ignoreState: false, refuseSignIn: false, redirectTo: "" };

  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const body = request.method === "GET" ? "" : await request.text();
    seen.push({ method: request.method, url: request.url, cookie: request.headers.get("cookie"), body, at: Date.now() });

    if (url.hostname === "storage.example") return new Response(null, { status: 200 });
    if (faults.refuseSignIn) return new Response("unauthorized", { status: 401 });

    if (url.host === "www.skool.com") {
      if (url.pathname === "/") return new Response('<script id="__NEXT_DATA__">{"buildId":"b1"}</script>');
      if (faults.redirectTo && url.pathname.endsWith("/about.json")) {
        const location = faults.redirectTo;
        faults.redirectTo = "";
        return new Response(null, { status: 302, headers: { location } });
      }
      if (url.pathname.includes("/classroom/")) {
        return Response.json({
          pageProps: { course: { course: { id: "c".repeat(32) }, children: [{ course: lesson, children: [] }] } },
        });
      }
      // A page that repeats what it was sent.
      return Response.json({ pageProps: { echoed: request.headers.get("cookie") } });
    }

    if (url.host === "api2.skool.com") {
      if (request.method === "PUT" && url.pathname === `/courses/${LESSON}`) {
        const sent = JSON.parse(body);
        Object.assign(lesson.metadata, { title: sent.title, desc: sent.desc, videoId: sent.video_id });
        if (sent.update_resources) lesson.metadata.resources = JSON.stringify(sent.resources);
        lesson.updatedAt = "2026-01-02T00:00:00Z";
        return Response.json({});
      }
      if (request.method === "PUT" && url.pathname === `/courses/${LESSON}/state`) {
        if (!faults.ignoreState) lesson.state = Number(url.searchParams.get("state"));
        return Response.json({});
      }
      if (request.method === "POST" && url.pathname === "/videos") {
        return Response.json({ videoId: "vid1", uploadUrl: "https://storage.example/video?once=1" });
      }
      if (request.method === "POST" && url.pathname === "/files") {
        return Response.json({ file: { id: "file1" }, write_url: "https://storage.example/file?once=1", acl: "private" });
      }
      return Response.json({ channels: [], messages: [], billing_products: [] });
    }
    throw new Error(`no stand-in for ${url.origin}`);
  }

  return { seen, lesson, faults, handle };
}
