// Stateless Cloudflare Worker serving the Skool tools over streamable HTTP at /mcp.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";

import { api2Request, SIGN_IN_RUN_OUT, useHostedPolicy } from "./client.js";
import { useConfig } from "./config.js";
import { communityInfoTool, communityLabelsTool } from "./tools/community.js";
import { membersListTool, membersPendingTool, membersApproveTool, membersRejectTool } from "./tools/members.js";
import { postsListTool, postsGetTool, postsCreateTool, postsCommentTool } from "./tools/posts.js";
import { coursesListTool, lessonsListTool } from "./tools/classroom.js";
import { lessonReadTool, lessonUpdateTool, lessonStateTool } from "./tools/lessons.js";
import { videoUploadStartTool, fileUploadStartTool } from "./tools/uploads.js";
import { notificationsTool } from "./tools/notifications.js";
import { chatChannelsTool, chatMessagesTool } from "./tools/chat.js";
import { payoutsTool, revenueTool } from "./tools/billing.js";

export interface Env {
  SKOOL_COOKIE?: string;
  SKOOL_MCP_KEY?: string;
  SKOOL_DEFAULT_COMMUNITY?: string;
}

interface Tool {
  name: string;
  description: string;
  inputSchema: z.ZodRawShape;
  handler: (args: any) => Promise<string>;
}

// Skool starts refusing a reader that pulls pages quickly. This spacing holds within one Worker instance only.
const PACE_MS = 500;

const { images: _localImages, ...hostedPostInput } = postsCreateTool.inputSchema;
const hostedVideoIds = z.array(z.string()).optional().describe("Uploaded video ids from skool_video_upload_start");

// Named tools only: an any-address tool could write, delete or message through any Skool route.
const TOOLS: Tool[] = [
  communityInfoTool,
  communityLabelsTool,
  membersListTool,
  membersPendingTool,
  membersApproveTool,
  membersRejectTool,
  postsListTool,
  postsGetTool,
  {
    ...postsCreateTool,
    description:
      "Create a new post in a community. Attach files or images with attachmentIds (from skool_file_upload_start), " +
      "an uploaded video with videoIds (from skool_video_upload_start) or an external video with videoLink/videoLinks.",
    inputSchema: { ...hostedPostInput, videoIds: hostedVideoIds },
  },
  { ...postsCommentTool, inputSchema: { ...postsCommentTool.inputSchema, videoIds: hostedVideoIds } },
  coursesListTool,
  lessonsListTool,
  lessonReadTool,
  lessonUpdateTool,
  lessonStateTool,
  videoUploadStartTool,
  fileUploadStartTool,
  notificationsTool,
  chatChannelsTool,
  chatMessagesTool,
  payoutsTool,
  revenueTool,
];

// Ids and slugs land inside Skool paths, where a slash, dot or question mark would reach another route.
const PATH_ARGS = [
  "groupId", "memberId", "postId", "lessonId", "channel_id", "before_message_id",
  "community", "courseSlug", "postSlug", "category", "label", "attachmentIds", "videoIds",
];
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

function assertSafeIds(args: Record<string, unknown>): void {
  for (const name of PATH_ARGS) {
    const value = args[name];
    if (value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [value]) {
      if (typeof item !== "string" || !SAFE_ID.test(item)) {
        throw new Error(`Invalid ${name}: use only letters, digits, "-" and "_"`);
      }
    }
  }
}

/** Expiry of the auth_token JWT in ms, or null when the token does not state one. */
function signInExpiry(cookies: string): number | null {
  const payload = cookies.match(/(?:^|;\s*)auth_token=([^;]+)/)?.[1]?.split(".")[1];
  if (!payload) return null;
  try {
    const { exp } = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/"))) as { exp?: unknown };
    return typeof exp === "number" ? exp * 1000 : null;
  } catch {
    return null;
  }
}

async function signInStatus(expiry: number | null): Promise<string> {
  let accepted = expiry === null || expiry > Date.now();
  if (accepted) {
    try {
      // A read that needs a signed-in account and marks nothing read.
      await api2Request("/self/notifications", { queryParams: { type: "all" } });
    } catch (error) {
      if (!(error instanceof Error) || error.message !== SIGN_IN_RUN_OUT) throw error;
      accepted = false;
    }
  }
  return JSON.stringify(
    {
      signed_in: accepted,
      expires_at: expiry === null ? null : new Date(expiry).toISOString(),
      days_left: expiry === null ? null : Math.max(0, Math.floor((expiry - Date.now()) / 86_400_000)),
      ...(accepted ? {} : { message: SIGN_IN_RUN_OUT }),
    },
    null,
    2,
  );
}

/** Skool's pages can repeat what they were sent, and no caller may receive the sign-in. */
function withoutSignIn(text: string, cookies: string): string {
  return cookies
    .split(";")
    .map((pair) => pair.slice(pair.indexOf("=") + 1).trim())
    .filter((value) => value.length >= 16)
    .reduce((out, value) => out.split(value).join("[sign-in removed]"), text);
}

function createServer(cookies: string): McpServer {
  const server = new McpServer({ name: "skool-mcp", version: "0.1.0" });
  const expiry = signInExpiry(cookies);

  const register = (tool: Tool, needsSignIn = true) => {
    // Strict, so an argument this server does not take (a local file path) fails instead of being dropped.
    server.registerTool(
      tool.name,
      { description: tool.description, inputSchema: z.object(tool.inputSchema).strict() },
      async (args: Record<string, unknown>) => {
        const reply = (text: string) => ({ type: "text" as const, text: withoutSignIn(text, cookies) });
        try {
          if (!cookies) throw new Error("No Skool sign-in is set: the SKOOL_COOKIE secret is empty");
          if (needsSignIn && expiry !== null && expiry <= Date.now()) throw new Error(SIGN_IN_RUN_OUT);
          assertSafeIds(args);
          return { content: [reply(await tool.handler(args))] };
        } catch (error) {
          return { isError: true, content: [reply(error instanceof Error ? error.message : String(error))] };
        }
      },
    );
  };

  for (const tool of TOOLS) register(tool);
  register(
    {
      name: "skool_sign_in_status",
      description: "Say whether the saved Skool sign-in still works and how many days it has left.",
      inputSchema: {},
      handler: () => signInStatus(expiry),
    },
    false,
  );
  return server;
}

// Digests have one length, so the comparison takes the same time whatever the caller sent.
async function sameSecret(given: string, expected: string): Promise<boolean> {
  const digest = async (value: string) =>
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  const [a, b] = await Promise.all([digest(given), digest(expected)]);
  return a.reduce((diff, byte, i) => diff | (byte ^ b[i]), 0) === 0;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (new URL(request.url).pathname !== "/mcp") return new Response("Not found", { status: 404 });

    const given = request.headers.get("authorization")?.match(/^Bearer (.+)$/i)?.[1] ?? "";
    if (!env.SKOOL_MCP_KEY || !(await sameSecret(given, env.SKOOL_MCP_KEY))) {
      return new Response("Unauthorized", { status: 401, headers: { "WWW-Authenticate": "Bearer" } });
    }
    // Without sessions there is no stream to open (GET) or session to end (DELETE).
    if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });

    const cookies = env.SKOOL_COOKIE ?? "";
    useConfig({ cookies, defaultCommunity: env.SKOOL_DEFAULT_COMMUNITY ?? "", baseUrl: "https://www.skool.com" });
    useHostedPolicy({ paceMs: PACE_MS });

    const server = createServer(cookies);
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server.connect(transport);
    return transport.handleRequest(request);
  },
};
