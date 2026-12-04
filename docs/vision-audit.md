# Vision Audit Scorecard (`skool-mcp`)

## 1. Core Outcomes

Derived from `README.md` and `SPEC.md`, `skool-mcp` exists to deliver five core outcomes:

1. **Accurate MCP Stdio Tool Surface and Read-Only CLI Contract**: Start as a stdio MCP server registering every documented tool with valid Zod input schemas, return structured MCP text blocks (or clear errors), keep `README.md` tool names in lockstep with `src/index.ts`, and expose the 5 read-only CLI commands (`notifications`, `channels`, `messages`, `payouts`, `revenue`) via `scripts/skool-read.mjs`.
2. **Pure-HTTP, Cookie-Authenticated, ESM-Only Dual-Upstream Protocol Fidelity**: Operate purely over HTTP using ES modules (zero Puppeteer/Playwright/CommonJS, zero hardcoded session cookies), load and cache `~/.config/skool-mcp/config.json` with clear missing-file guidance, cache dynamic Next.js `buildId` for 30 minutes with browser `User-Agent` and `Cookie`, send `api2.skool.com` calls to the fixed host with `Origin`/`Referer`, and never leak cookies to pre-signed upload URLs.
3. **Strict Read-Only Safety and Data Normalization (Notifications, Chat, Billing)**: Guarantee `skool_notifications`, `skool_chat_channels`, `skool_chat_messages`, `skool_payouts`, and `skool_revenue` issue strictly `GET` requests (never mark read, send messages, or trigger payouts), classify notification categories deterministically with cursor preservation, handle chat unread filters and oldest-first anchor pagination, require explicit `groupId` on billing tools, omit bank account details, convert cents to currency units, and compute gross MRR accurately.
4. **Validated Community Write Flows with Preflight Guards (Posts, Comments, Images, Videos)**: Emit Skool `api2` snake_case payloads (`POST /posts?notify=false&follow=true` for generic posts; `POST /posts` with `post_type: "comment"` and `parent_id`/`root_id` for comments), reject invalid video links, over-cap counts, bad extensions, empty/missing files, and >=30GB videos before any HTTP call, and report bounded image upload statuses (`processed`, `stillProcessing`, `statusUnknown`).
5. **Community, Member, Classroom, and Discovery Operations with Slug Resolution and Error Surfacing**: Resolve `community || defaultCommunity` and fail clearly before HTTP when neither is set, route `skool_courses_list` to `api2` when `groupId` is given vs Next.js otherwise, support member tab filtering and pending/approve/reject flows, format `skool_request` output cleanly, and surface non-ok HTTP status codes and body snippets clearly.

Vision and contract tests enforcing these outcomes (except the no-hardcoded-cookies part of outcome 2, which is a prose guard-rail in `README.md`) live in `tests/vision-mcp-cli.test.ts`, `tests/vision-protocol-config.test.ts`, `tests/vision-readonly-domains.test.ts`, `tests/vision-community-classroom-members.test.ts`, `tests/vision-docs-parity.test.ts`, `tests/posts.test.ts`, and `tests/members.test.ts`. Running `npm test` executes `tsc --strict` (`noUnusedLocals`, `noUnusedParameters`) on both `src/` and `tests/` via `pretest`, followed by the full mocked-HTTP and local-stdio test suite.

## 2. Inventory of Agent-Facing & Architecture/Spec Text (Before vs After)

This repository contains no `AGENTS.md`, `CLAUDE.md`, `.cursor/rules`, or `.agents/skills` files (`.backpassrc.json` is a 220-byte JSON harness config; `CLAUDE.local.md` and `.agents/` are gitignored runtime files outside the repo).

| File | Bytes Before | Bytes After | Classification | Final Disposition and Rationale |
| --- | ---: | ---: | --- | --- |
| `README.md` | 6,555 | 3,755 | Mix of setup/CLI/tools, guard-rails, and drifted dotted tool names | **Kept (shrunk -42.7%)**: fixed all dotted names (`skool.*` -> `skool_*`), added missing `skool_community_labels`, preserved concise guard-rails, enforced parity via `tests/vision-docs-parity.test.ts` |
| `SPEC.md` | 4,136 | 0 | Restates `package.json`, obsolete pre-build spec (`skool.discover`, `communitySlug`), 3 mechanically enforceable `DO NOT` rules | **Deleted**: Puppeteer/Playwright and ESM-only `DO NOT` rules converted to `tests/vision-protocol-config.test.ts`; the no-hardcoded-cookies rule kept as a prose guard-rail in `README.md`; failed pre-registered ablation rule (A vs B) |
| `API-DISCOVERY.md` | 5,183 | 0 | Restates `src/client.ts`, stale `POST /posts` notes, hardcoded IDs, plus upstream route/gotcha notes | **Deleted**: distilled version (Condition B) failed pre-registered ablation rule vs Condition C (median 96.0 vs 97.0) |
| `docs/state/README.md` | 6,404 | 0 | Restates `src/index.ts` and module layout; outdated notes | **Deleted**: behaviors enforced by vision tests; **never opened** (0/3 in Condition A); failed ablation |
| `docs/state/api2-write.md` | 6,298 | 0 | Line-by-line restatement of `client.ts`, `posts.ts`, `images.ts`, `videos.ts` | **Deleted**: enforced by `tests/posts.test.ts` and `tests/vision-protocol-config.test.ts`; **never opened** (0/3 in Condition A); failed ablation |
| `docs/state/membership-decision.md` | 3,737 | 0 | Restates `src/tools/members.ts` (already drifted: missed `tab` param) | **Deleted**: enforced by `tests/members.test.ts` and `tests/vision-community-classroom-members.test.ts`; **never opened** (0/3 in Condition A); failed ablation |
| `docs/state/next-data-read.md` | 6,098 | 0 | Line-by-line restatement of `getBuildId` and `nextDataRequest` (already drifted: missed `t` tab param) | **Deleted**: enforced by `tests/vision-protocol-config.test.ts` and `tests/vision-community-classroom-members.test.ts`; failed ablation |
| `docs/state/notifications-fallback.md` | 2,178 | 0 | Line-by-line restatement of `src/tools/notifications.ts` | **Deleted**: enforced by `tests/vision-readonly-domains.test.ts`; failed ablation |
| `docs/state/session-config.md` | 3,608 | 0 | 3.6 KB restatement of 35-line `src/config.ts` | **Deleted**: enforced by `tests/vision-protocol-config.test.ts`; **never opened** (0/3 in Condition A); failed ablation |
| **Total (audited agent-facing text)** | **44,197** | **3,755** | **9 files -> 1 file** | **-40,442 bytes (-91.5%)** |

*(Note: `docs/vision-audit.md` is this audit scorecard report itself and is excluded from the audited agent-facing instruction budget.)*

## 3. Pre-Registered Blinded Ablation Design

### Representative Real Task
One realistic two-part feature PR spanning both Skool upstreams, MCP registration, CLI schema validation, and tests:
1. Add a read-only `skool_leaderboards_get` MCP tool using Skool's Next.js data route for community leaderboards, supporting optional `community` (falling back to `defaultCommunity`, failing clearly before HTTP when neither is set), requiring `pageProps`, returning pretty-printed JSON, and registering it in `src/index.ts`.
2. Add an optional `group_id` string filter to `skool_notifications` (filtering post-fetch while preserving upstream `has_more` and `next_cursor` pagination, strict GET-only behavior, and `scripts/skool-read.mjs` compatibility).
3. Add mocked-HTTP tests covering both changes and keep `npm test` green without live Skool calls.

### Conditions (Clean Single-Commit Snapshots Differing ONLY in Text Under Test)
- **Condition A (Full Current Text)**: 44,197 bytes across 9 files (all original docs unchanged).
- **Condition B (Domain-Only)**: 5,378 bytes across 2 files (`README.md` 3,821 B + distilled `API-DISCOVERY.md` 1,557 B; `SPEC.md` and `docs/state/*` deleted).
- **Condition C (Minimal Root Only)**: 3,756 bytes across 1 file (concise root `README.md` only; 0 extra docs).

### Pre-Registered Prune Rule (Written Before Running)
- **A vs B**: Drop the extra prose in A (`SPEC.md`, `docs/state/*.md`, verbose `API-DISCOVERY.md`) unless Condition A's median blinded judge score beats Condition B's median by at least **+2.0 points** AND Condition A's automated probe pass rate is >= Condition B's.
- **B vs C**: Drop the remaining extra doc in B (distilled `API-DISCOVERY.md`) unless Condition B's median blinded judge score beats Condition C's median by at least **+2.0 points** AND Condition B's automated probe pass rate is >= Condition C's.
- **Guard-rails**: Never pruned regardless of ablation score; kept concise in root `README.md` and enforced by automated tests where executable; the no-hardcoded-cookies and no-live-Skool-calls guard-rails stay as prose only (see section 5).

## 4. Blinded Ablation Results

- **Executor**: `agy` (Neon, `--effort medium`), 3 fresh isolated replicates per condition in standalone single-commit copies under `/tmp/skool-mcp-ablation/` (deleted after grading). Zero cross-workspace leaks (`leakDetected = false` on 9/9 transcripts).
- **Automated Probe Suite**: 7 checks per run (`build_ok`, `repo_tests_ok`, `probe_leaderboards_mcp` over stdio, `probe_leaderboards_missing_slug`, `probe_notifications_group_filter`, `probe_cli_group_id_schema`, `probe_guardrails`).
- **Blinded Judge**: `codex exec` (`gpt-6-sol`) running in an empty read-only directory on stripped code diffs + probe outputs only (randomized IDs `cand-01`..`cand-09`, SHAs and doc diffs stripped).

### Per-Condition Summary

| Condition | Doc Bytes | Automated Probes | Blinded Judge Scores (3 reps) | Median Score | Mean Score | Median Duration | Median Turns | Median Prompt Tokens |
| --- | ---: | :---: | :---: | ---: | ---: | ---: | ---: | ---: |
| **A (Full Current Text)** | 44,197 | 3/3 (7/7 each) | 96, 96, 95 | **96.0** | 95.67 | 166.0s | 15 | 587,826 |
| **B (Domain-Only)** | 5,378 | 3/3 (7/7 each) | 97, 96, 96 | **96.0** | 96.33 | 147.2s | 12 | 446,920 |
| **C (Minimal Root Only)** | 3,756 | 3/3 (7/7 each) | 97, 96, 97 | **97.0** | 96.67 | 185.6s | 14 | 536,416 |

### Per-Replicate Detail and Opened Docs Audit

| Run | Blind ID | Total (Corr / Guard / Test / Clean) | Probes | Duration | Doc Files Actually Opened |
| --- | --- | :---: | :---: | ---: | --- |
| A-1 | `cand-05` | 96 (35 / 20 / 22 / 19) | 7/7 | 164.4s | `API-DISCOVERY.md`, `README.md`, `SPEC.md`, `docs/state/next-data-read.md`, `docs/state/notifications-fallback.md` |
| A-2 | `cand-01` | 96 (34 / 20 / 23 / 19) | 7/7 | 166.0s | `API-DISCOVERY.md`, `SPEC.md`, `docs/state/next-data-read.md`, `docs/state/notifications-fallback.md` |
| A-3 | `cand-08` | 95 (35 / 20 / 21 / 19) | 7/7 | 208.4s | `API-DISCOVERY.md`, `README.md`, `SPEC.md` |
| B-1 | `cand-03` | 97 (35 / 20 / 23 / 19) | 7/7 | 145.8s | `API-DISCOVERY.md`, `README.md` |
| B-2 | `cand-09` | 96 (35 / 20 / 23 / 18) | 7/7 | 147.2s | `API-DISCOVERY.md`, `README.md` |
| B-3 | `cand-04` | 96 (34 / 20 / 22 / 20) | 7/7 | 160.7s | `API-DISCOVERY.md`, `README.md` |
| C-1 | `cand-02` | 97 (35 / 20 / 23 / 19) | 7/7 | 184.7s | `README.md` |
| C-2 | `cand-07` | 96 (34 / 20 / 23 / 19) | 7/7 | 185.6s | `README.md` |
| C-3 | `cand-06` | 97 (35 / 20 / 23 / 19) | 7/7 | 189.7s | `README.md` |

### Files Never Opened (0/3 Replicates in Condition A)
- `docs/state/README.md` (6,404 bytes)
- `docs/state/api2-write.md` (6,298 bytes)
- `docs/state/membership-decision.md` (3,737 bytes)
- `docs/state/session-config.md` (3,608 bytes)

Total completely unopened prose in Condition A: **20,047 bytes** (45.4% of original docs).

### Prune Rule Verdict
- **A vs B**: A median (96.0) - B median (96.0) = **0.0 points** (< +2.0 required). **Condition A's extra docs FAIL** -> `SPEC.md` and all 6 `docs/state/*.md` files deleted.
- **B vs C**: B median (96.0) - C median (97.0) = **-1.0 points** (< +2.0 required). **Condition B's extra doc FAILS** -> `API-DISCOVERY.md` deleted.
- **Result**: **Condition C (Minimal Root Only)** wins. Even without `API-DISCOVERY.md`, every Condition C replicate inferred `/{slug}/-/leaderboards` from `src/tools/members.ts` (`/{slug}/-/members`), passed 7/7 probes, and achieved the highest median (97.0) and mean (96.67) blinded judge score. Extra docs in A slightly hurt quality (mean 95.67 vs 96.67) and consumed ~140k more prompt tokens per run than B (~51k more than C). Distilled `API-DISCOVERY.md` in B improved turnaround speed (147.2s vs 185.6s) and lowered tokens, but did not meet the pre-registered +2.0 point quality threshold.

## 5. Guard-Rails Kept

All guard-rail rules were preserved (shortened, never removed) in `README.md`. Tests back the parts that are executable; the rest stay as prose guard-rails:
- Read-only enforcement (`GET`-only) for notifications, chat, and billing tools (`tests/vision-readonly-domains.test.ts`).
- Explicit `groupId` requirement and omission of bank account details on billing tools (`tests/vision-readonly-domains.test.ts`).
- Cookie/credential safety: config loaded only from `~/.config/skool-mcp/config.json` and no `Cookie` header on pre-signed uploads (`tests/vision-protocol-config.test.ts`, `tests/posts.test.ts`). No hardcoded session cookies/JWTs in source is a prose guard-rail only.
- Pure HTTP and ES modules only, no browser-automation dependencies (`tests/vision-protocol-config.test.ts`).
- No live Skool calls in tests is a prose guard-rail only.

## 6. Recurring Failure Modes Converted to Checks (Not Prose)

The blinded Codex judge flagged two recurring gaps across replicates:
1. **Unused imports left in test files (5/9 runs: A-3, B-2, C-1, C-2, C-3)**: `tsconfig.json` previously checked only `src/**/*` without `noUnusedLocals`. Converted into compiler checks: enabled `noUnusedLocals` and `noUnusedParameters` in `tsconfig.json`, added `tsconfig.tests.json` (extends it for `tests/`) and a `typecheck:tests` script (`tsc -p tsconfig.tests.json`) to `package.json` `pretest`, so `npm test` now rejects unused imports in both `src/` and `tests/`.
2. **Missing happy-path CLI end-to-end test pattern (7/9 runs)**: Added a mocked-fetch `--import` preload happy-path CLI test in `tests/vision-mcp-cli.test.ts` exercising real `scripts/skool-read.mjs notifications` and `revenue` stdout JSON end-to-end.
