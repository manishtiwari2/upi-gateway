# UPI Gateway – project rules for Claude

Multi-merchant UPI payment gateway SaaS. Merchants create orders via API; customers pay on `/pay/[orderNo]`
(UPI QR / intent, or a payment gateway); payment is confirmed by the provider or by merchant UTR review.
We never hold merchant funds. Build plan: Phases 0–3 done (Phase 3 = official PGs: PhonePe, Paytm, Razorpay,
Cashfree; see `docs/phase-3-providers.md`), Phase 4 = webhooks (outbox + BullMQ; see `docs/webhooks.md`), Phase 5 = dashboard,
sessions, 2FA, teams, admin panel and plans (see `docs/dashboard.md`), Phase 6 = brand (SmartUPI), OpenAPI + `/docs`,
SDK, production setup and launch (see `docs/deploy.md`, `docs/sandbox-testing.md`, `CHANGELOG.md`).

## Layout

- `apps/api` – NestJS 11, Prisma 6 (Postgres 16). Modules: `auth` (sessions, email tokens, 2FA, `SessionAuthGuard`,
  `AdminGuard`), `email` (nodemailer; Mailpit in dev), `team` (members, invites), `plans` (`plans.ts` limits +
  `PlanService`), `merchant`, `admin` (merchants, plan, audit log), `orders` (API-key orders,
  public checkout, UTR review, expiry job), `providers` (one folder per gateway, callbacks, evidence service,
  status poller), `refunds` (wired into `OrdersModule`), `webhooks` (endpoint + delivery-log API, outbox writer
  `WebhookEventsService`; `webhooks/delivery/` = relay, BullMQ queue, signed sender with SSRF guard, daily cleanup). Tests in `apps/api/test` (Jest + Supertest + Testcontainers).
- `apps/api/src/worker.ts` – separate worker process (`dev:worker` / `start:worker`, needs `REDIS_URL`) that delivers
  webhooks and runs every scheduled job (`src/jobs/`, each under a Postgres advisory lock). The API never sends
  webhooks or runs jobs. Env is checked at startup by `src/config/env.ts` (separate api and worker schemas).
- `packages/sdk` – Node SDK (orders, refunds, webhook verify), private, built with tsup.
- Production: `apps/api/Dockerfile` (targets `api`, `worker`, `runtime` for migrate), `apps/web/Dockerfile`,
  `docker-compose.prod.yml` + `deploy/Caddyfile` (one host) or `docs/deploy.md` (managed hosting).
- `apps/web` – Next.js 15 App Router. `/pay/[orderNo]` checkout page (calls the API from the browser, `lib/api.ts`).
  Dashboard (`/dashboard/*`), admin (`/admin/*`) and auth pages: server components and server actions that call the API
  through `lib/server/*` (the backend-for-frontend). Components in `components/` (CSS modules, no UI library).
- `packages/shared` – zod v4 request schemas, money helpers, shared types. **Rebuild after editing** (`dist/`).
- `e2e` – Playwright tests for `/pay` and the dashboard (needs Postgres and Mailpit from `docker compose up -d`, and the
  built API and web).

## Commands (always pnpm 10.34.9 via npx, from the repo root)

- Install: `npx pnpm@10.34.9 install`
- DB: `docker compose up -d` (Postgres on **5433**, Redis 6379, Mailpit SMTP 1025 / UI 8025). Run `docker info` first; if Docker is down, ask the user to start Docker Desktop.
- Typecheck / lint / unit+integration tests / build: `npx pnpm@10.34.9 typecheck|lint|test|build`
- Format: `npx pnpm@10.34.9 format` (a hook formats files you edit automatically)
- Shared package only: `npx pnpm@10.34.9 --filter @upi/shared build`
- New migration: use the `new-migration` skill. Prisma client: `npx pnpm@10.34.9 db:generate`
  (stop the API dev server first on Windows, it locks the Prisma engine DLL).
- E2E (Playwright, own DB `upi_gateway_e2e`, ports 4100/3100): `docker compose up -d`, `npx pnpm@10.34.9 build`, then `npx pnpm@10.34.9 test:e2e`.
- Dev servers: `.claude/launch.json` (`api` on 4000, `web` on 3000).

## Money and safety rules (non-negotiable)

- Amounts are **BigInt paise** in the DB and rupee strings (`"499.00"`) in the API. Never use floats for money.
  Use `rupeesToPaise` / `paiseToRupees` from `@upi/shared`.
- Any state change on an order or merchant money limit runs in `prisma.$transaction` with a row lock
  (`SELECT … FOR UPDATE`) and conditional updates (`updateMany where status = …`). Assume parallel requests.
- Marking an order paid requires evidence: exact amount (paise), our order number, INR, fresh timestamp,
  and a verified provider signature. Never trust a status field alone.
- A UTR pays for one order only (`@@unique([merchantId, utr])`). Keep that constraint.
- Provider payments: only `PaymentEvidenceService.apply` marks a gateway order PAID. Callbacks and webhooks are
  verified (constant-time compare, raw body) but never trusted for the result: they only make us ask the provider's
  status API. An EXPIRED order can still become PAID within 24 h of `expiresAt` (audit `order.late_payment`); a
  CANCELLED or PAID order never changes, and payments that cannot be accepted (after cancel, after the window,
  twice, or not matching the order) write one audit row and one `ACTION NEEDED` error log. Keep that.
- Refunds (`refunds/`): one per `(order, client_refund_id)`, amount cap checked under the order row lock, provider
  called outside the lock and claimed once. Never mark a refund FAILED from an error, a vague answer or a missing
  record; resend only after a provider's positive `notFound` (same refund id, max 3). A provider's `failed` is
  believed only after a lookup finds nothing. Never fail a stuck refund automatically.
- Provider result mapping: `failed` only for answers the docs describe as a refusal; anything unclear is `pending`
  or an error. Read `docs/phase-3-providers.md` before changing provider, polling or refund code.
- Never return Prisma rows from controllers. Map through a response function (see `orders/order.mapper.ts`).
- Public endpoints (`/v1/checkout/*`) must not expose customer data or merchant internals.
- Secrets: API secrets are stored as SHA-256 only; provider credentials must be AES-256-GCM encrypted
  (`CREDENTIALS_ENCRYPTION_KEY`). Never log secrets, full provider payloads with credentials, or `.env` contents.
- Admin and money-review actions write an `AuditLog` row.
- Webhooks: every order or refund state change calls `WebhookEventsService.record` / `recordOrders` inside the SAME
  `prisma.$transaction`, after the change (no event without a change, no change without an event). Never send a
  webhook from the request path or after the transaction. Delivery is at-least-once from the outbox table; Redis is
  only a nudge. Signing secrets are AES-256-GCM encrypted, shown once, never logged. Every send goes through the SSRF
  guard (`ip-policy`, `webhook-url`, `webhook-sender`); `WEBHOOK_ALLOW_INSECURE` is dev only and ignored in production.
- Sessions and auth: login issues an opaque 32-byte token; only its SHA-256 is stored (`Session`). Never reintroduce
  JWTs or return a session token from anywhere except login, signup, 2FA challenge and invite accept. One-time tokens
  (email verify, reset, invite, 2FA challenge) are SHA-256 only, single use, spent by a conditional update. Password
  reset always answers the same. Wrong 2FA codes are counted under the user row lock (5 per 15 min); a TOTP step and a
  recovery code work once. Admin routes need `isAdmin` + 2FA on + a session opened with a code (`AdminGuard`).
- Web backend-for-frontend: the session token lives only in an httpOnly cookie read by `lib/server/*`; the browser
  never gets it (no localStorage, no token in props). Every dashboard mutation is a server action that starts with
  `assertSameOrigin()` (use `perform` in `lib/server/action.ts`). Show-once secrets (API keys, webhook secrets,
  recovery codes) stay in client memory only while their dialog is open. The CSP nonce comes from `middleware.ts`.
- Teams: anything that can change ownership takes the merchant row lock first; the last OWNER can never be removed,
  demoted or leave. Removing a member moves or ends their sessions for that merchant in the same transaction.
- Plan limits: `plans/plans.ts` is the only place with the numbers. Every check (`PlanService.assertCan…`) runs inside
  the transaction that creates the thing, AFTER `SELECT … FOR UPDATE` on the Merchant row. A new place that adds to a
  limit must take the same lock. Missing or unknown plan = free, never unlimited.
- Live API keys and merchant approval need a verified owner email. Approve and suspend need a written reason (audited).
- Applied migrations are immutable. Migration SQL must use LF line endings.

## Conventions

- Validate every request body/query with a zod schema from `@upi/shared` via `ZodValidationPipe`.
- Errors: 400 validation, 401/403 auth, 404 not found (also for other merchants' data), 409 state conflicts,
  422 business-rule failures.
- New endpoint = shared schema → service (logic + locks) → controller (thin) → mapper → integration test.
- Every bug fix or feature gets an integration test against a real Postgres (see `test/helpers.ts`).

## Definition of done (before saying a change is complete)

1. `npx pnpm@10.34.9 lint` and `typecheck` pass.
2. Relevant tests pass (`test`; Docker must be running). Report real results only.
3. Money/provider/auth changes: run the `payment-safety-reviewer` agent and address its findings.
4. UI changes to `/pay`: check in the browser pane (desktop + mobile) or run the e2e tests.

## Git

The user's global rules apply (stage files by name, no attribution lines, ask before any GitHub write).
Branch per phase/task: `feat/…`, `fix/…`, `chore/…`. PRs into `main`.
