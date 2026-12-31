# Skool MCP Server

An MCP (Model Context Protocol) server for interacting with Skool.com communities over authenticated HTTP requests.

## Setup

### 1. Install and Build

```bash
npm install
npm run build
```

### 2. Configure Skool Auth

Create `~/.config/skool-mcp/config.json`:

```json
{
  "cookies": "auth_token=YOUR_JWT_HERE",
  "defaultCommunity": "your-community-slug",
  "baseUrl": "https://www.skool.com"
}
```

Copy `auth_token` from Chrome DevTools -> Application -> Cookies on `skool.com` (it is `httpOnly`).

### 3. Configure MCP Clients

Add to `.mcp.json` (project or `~/.claude/.mcp.json`):

```json
{
  "mcpServers": {
    "skool": {
      "command": "node",
      "args": ["/path/to/skool-mcp/dist/index.js"],
      "env": {}
    }
  }
}
```

Or register with `mcporter`:

```bash
mcporter add skool --command "node /path/to/skool-mcp/dist/index.js" --transport stdio
```

## Hosted Worker

`src/worker.ts` serves the same tools as a stateless Cloudflare Worker: streamable HTTP MCP at `/mcp`.

```bash
npm run build:worker   # bundle only, deploys nothing
npm run dev:worker     # local workerd; put the secrets in .dev.vars
```

| Setting | Kind | Value |
| --- | --- | --- |
| `SKOOL_COOKIE` | secret | The sign-in, in the same form as `cookies` above |
| `SKOOL_MCP_KEY` | secret | Clients send it as `Authorization: Bearer <key>`; without it every request gets 401 |
| `SKOOL_DEFAULT_COMMUNITY` | optional variable | Community slug used when a call names none |

The hosted tool list differs from the local one:

- No `skool_request` and no `skool_posts_upload_video`, and `skool_posts_create` takes no local `images`: a hosted server cannot read the caller's files.
- `skool_video_upload_start` and `skool_file_upload_start` return a one-time address. The caller PUTs the bytes there itself.
- `skool_lesson_read`, `skool_lesson_update` and `skool_lesson_set_state` read and change one lesson. An update keeps the uploaded video and attachments, and refuses a lesson with a linked video.
- `skool_sign_in_status` says whether the sign-in still works and how many days it has left.

Requests to Skool are spaced half a second apart within one Worker instance.

## Guard-Rails

- **Read-only domains**: `skool_notifications`, `skool_chat_channels`, `skool_chat_messages`, `skool_payouts`, and `skool_revenue` must stay strictly `GET`-only. Never mark items read, send messages, react, trigger payouts, or alter billing settings.
- **Billing privacy and scope**: `skool_payouts` and `skool_revenue` require an explicit `groupId` (never fall back to `defaultCommunity`) and must omit bank account details.
- **Credential safety**: Never hardcode or commit session cookies; read only from `~/.config/skool-mcp/config.json`, or from the `SKOOL_COOKIE` secret in the Worker. The session cookie goes only to `https://skool.com` and its subdomains: any other address, including one set as `baseUrl`, is refused before a request leaves. Never send the `Cookie` header to pre-signed upload URLs.
- **No live Skool calls in tests**: Write tools (including `skool_posts_upload_video`) mutate live Skool when authenticated. All tests must use mocked HTTP or local fixtures.

## Tools

### Discovery
- `skool_request` - Make an arbitrary authenticated HTTP request to a Skool URL. Refuses other addresses and a custom `Cookie` header.

### Community
- `skool_community_info` - Get community details (name, description, member count, settings).
- `skool_community_labels` - List category labels for a group via `api2.skool.com`.

### Members
- `skool_members_list` - List community members with pagination and optional `tab` (`active`, `cancelling`, `churned`, `banned`).
- `skool_members_pending` - List pending membership requests.
- `skool_members_approve` - Approve a pending member by ID (unverified upstream path).
- `skool_members_reject` - Reject a pending member by ID (unverified upstream path).

### Posts and Media
- `skool_posts_list` - List posts in a community (category filter, sort, pagination).
- `skool_posts_get` - Get a specific post with comments.
- `skool_posts_create` - Create a post; supports local `images`, `attachmentIds`, `videoIds`, and `videoLink`/`videoLinks`.
- `skool_posts_comment` - Comment on a post via `POST /posts` with `post_type: "comment"` (supports `videoIds`/`videoLink`/`videoLinks`).
- `skool_posts_upload_video` - Upload a local video file (under 30GB) and return its `videoId`.

### Classroom
- `skool_courses_list` - List courses (uses `api2` when `groupId` is passed, Next.js classroom otherwise).
- `skool_lessons_list` - List lessons in a course.

### Notifications, Chat, and Billing (Read-Only)
- `skool_notifications` - Read notifications with cursor pagination, `categories`, and `unread_only`.
- `skool_chat_channels` - List DM channels with `offset`, `limit`, `unread_only`, and `include_last_message`.
- `skool_chat_messages` - Read DM messages oldest-first with `before_message_id` pagination.
- `skool_payouts` - Read balances, payout status, and transfer history (explicit `groupId`).
- `skool_revenue` - Read membership prices, active counts, and gross MRR (explicit `groupId`); counts and totals are null, not 0, when Skool omits them.

## Read-Only CLI

```bash
node scripts/skool-read.mjs <notifications|channels|messages|payouts|revenue> '<json args>'
```

## Tests

```bash
npm test
```
