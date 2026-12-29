# SmartUPI

**Open-source, self-hosted multi-merchant UPI payment gateway — orders, dynamic QR checkout, official PG verification, and signed webhooks without ever holding merchant funds.**

[![CI](https://github.com/manishtiwari2/upi-gateway/actions/workflows/ci.yml/badge.svg)](https://github.com/manishtiwari2/upi-gateway/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node >= 22.12](https://img.shields.io/badge/node-%3E%3D22.12-339933.svg)](package.json)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)

<!--
  TODO (before launch): Replace this placeholder with a real 20-30s demo GIF or screenshot!
  Save it at `docs/assets/demo.gif` (or `docs/assets/screenshot.png`) and uncomment:

  ![SmartUPI Demo — create an order, pay via UPI QR, verify signed webhook](docs/assets/demo.gif)

  What to record (1280x720, crisp dark or light mode):
  1. Create a sandbox order via curl (show `payment_url` in JSON response).
  2. Open `/pay/TST...` showing the UPI QR code and "Mark as paid" sandbox button.
  3. Click "Mark as paid" and show the order turn PAID in `/dashboard/orders`.
  4. Open `/dashboard/webhooks/events` showing the signed `order.paid` delivery with HTTP 200.
-->

> **Demo preview:** Add a 20–30 s GIF at `docs/assets/demo.gif` showing order creation → `/pay` QR checkout → dashboard update → signed webhook log, then uncomment the image block above.

Customers pay straight into the merchant's own UPI ID or merchant gateway account (PhonePe PG, Paytm PG, Razorpay, Cashfree). Built with NestJS 11, Next.js 15, PostgreSQL 16 (Prisma), and Redis 7 / BullMQ.

---

## Try it in under 5 minutes

**Prerequisites:** [Docker Desktop](https://www.docker.com/products/docker-desktop/) (running) and **Node.js 22.12+**.

### One-command local setup

**macOS / Linux (bash / zsh)**

```bash
git clone https://github.com/manishtiwari2/upi-gateway.git && cd upi-gateway \
  && cp .env.example apps/api/.env \
  && node -e "const fs=require('fs'),k=require('crypto').randomBytes(32).toString('base64');fs.writeFileSync('apps/api/.env',fs.readFileSync('apps/api/.env','utf8').replace(/^CREDENTIALS_ENCRYPTION_KEY=[^\r\n]*/m,'CREDENTIALS_ENCRYPTION_KEY='+k))" \
  && docker compose up -d --wait \
  && npx pnpm@10.34.9 install \
  && npx pnpm@10.34.9 db:migrate \
  && npx pnpm@10.34.9 dev
```

**Windows (PowerShell)**

```powershell
git clone https://github.com/manishtiwari2/upi-gateway.git; cd upi-gateway
Copy-Item .env.example apps/api/.env
node -e "const fs=require('fs'),k=require('crypto').randomBytes(32).toString('base64');fs.writeFileSync('apps/api/.env',fs.readFileSync('apps/api/.env','utf8').replace(/^CREDENTIALS_ENCRYPTION_KEY=[^\r\n]*/m,'CREDENTIALS_ENCRYPTION_KEY='+k))"
docker compose up -d --wait
npx pnpm@10.34.9 install
npx pnpm@10.34.9 db:migrate
npx pnpm@10.34.9 dev
```

In a **second terminal**, start the background worker (delivers webhooks, expires orders, and polls payment gateways):

```bash
npx pnpm@10.34.9 --filter @upi/api dev:worker
```

| Service              | URL                                   |
| -------------------- | ------------------------------------- |
| Merchant dashboard   | http://localhost:3000/signup          |
| API health check     | http://localhost:4000/v1/health       |
| Interactive API docs | http://localhost:3000/docs            |
| OpenAPI 3.1 JSON     | http://localhost:4000/v1/openapi.json |
| Mailpit (dev emails) | http://localhost:8025                 |

> Tip: `apps/web` defaults both `API_INTERNAL_URL` and `NEXT_PUBLIC_API_URL` to `http://localhost:4000`, so you do **not** need a separate `apps/web/.env.local` for local dev. `pnpm dev` automatically builds `@upi/shared` first.

---

## Quickstart: create and pay your first sandbox order

1. Open http://localhost:3000/signup and create a merchant account.
2. Grab the verification link from Mailpit at http://localhost:8025 and verify your email.
3. Go to **Dashboard → API keys**, create a **sandbox** key (`test_...` / `sk_test_...`), and export both:

```bash
export SMARTUPI_KEY="test_..."
export SMARTUPI_SECRET="sk_test_..."
```

4. **Create an order** (amounts are always rupee **strings**, never floats):

```bash
curl -X POST http://localhost:4000/v1/orders \
  -H "X-Api-Key: $SMARTUPI_KEY" \
  -H "X-Api-Secret: $SMARTUPI_SECRET" \
  -H "Idempotency-Key: order-1001" \
  -H "Content-Type: application/json" \
  -d '{"amount": "499.00", "client_order_id": "1001", "customer_email": "asha@example.com"}'
```

Response (`201 Created`):

```json
{
  "order_no": "TSTK7Q2M4P9XW3RT5Y8",
  "client_order_id": "1001",
  "environment": "sandbox",
  "status": "pending",
  "amount": "499.00",
  "currency": "INR",
  "payment_url": "http://localhost:3000/pay/TSTK7Q2M4P9XW3RT5Y8",
  "expires_at": "2026-12-29T05:30:00.000Z"
}
```

5. **Pay it** — open the returned `payment_url` in your browser and click **Mark as paid**, or trigger it from your terminal (replace `<ORDER_NO>`):

```bash
curl -X POST http://localhost:4000/v1/checkout/<ORDER_NO>/simulate \
  -H "Content-Type: application/json" \
  -d '{"outcome": "paid"}'
```

### Using the Node SDK (inside this monorepo)

`@upi-gateway/node` (`packages/sdk`) is zero-dependency, ESM + CJS, with TypeScript types (currently private to this workspace, not yet published to npm):

```ts
import { SmartUpi } from '@upi-gateway/node';

const smartupi = new SmartUpi({
  apiKey: process.env.SMARTUPI_KEY!,
  apiSecret: process.env.SMARTUPI_SECRET!,
  baseUrl: 'http://localhost:4000',
});

const order = await smartupi.orders.create({ amount: '499.00', client_order_id: '1001' });
// Verify incoming webhooks with smartupi.webhooks.constructEvent(rawBody, req.headers, secret)
```

Full integration guide (curl, Node, PHP, webhook signature verification): [docs/integration-guide.md](docs/integration-guide.md) (also rendered at http://localhost:3000/docs/guide).

---

## Troubleshooting

| Symptom                                                         | Cause                                                                            | Fix                                                                                                                                                                  |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Invalid environment configuration: CREDENTIALS_ENCRYPTION_KEY` | Missing or non-32-byte base64 key in `apps/api/.env`                             | Generate a fresh key with `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` and set `CREDENTIALS_ENCRYPTION_KEY=...` in `apps/api/.env`. |
| `docker compose` / Testcontainers fails to connect              | Docker Desktop is not running                                                    | Start Docker Desktop, verify `docker info` succeeds, and re-run.                                                                                                     |
| `EADDRINUSE` on `5433`, `6379`, `1025`, or `8025`               | Another local Postgres, Redis, or Mailpit instance is using the port             | Stop the conflicting service or update the host port in `docker-compose.yml` and `apps/api/.env`.                                                                    |
| `Can't reach database server at localhost:5433`                 | Postgres container is still starting or stopped                                  | Run `docker compose up -d --wait` (SmartUPI maps Postgres to **5433** to avoid colliding with a local Postgres on 5432).                                             |
| `Cannot find module '@upi/shared'`                              | Workspace package hasn't been built yet (e.g. running `dev:worker` before `dev`) | Run `npx pnpm@10.34.9 --filter @upi/shared build` (or run `pnpm dev`, which builds it automatically).                                                                |
| Orders never expire or webhooks stay `pending`                  | Worker process isn't running or Redis is down                                    | Run `npx pnpm@10.34.9 --filter @upi/api dev:worker` in a second terminal and check `http://localhost:4000/v1/health/ready` shows `"worker": "up"`.                   |
| Verification / reset emails never arrive                        | Local emails aren't sent externally                                              | Open Mailpit at http://localhost:8025 — it captures all dev emails.                                                                                                  |
| Local webhook test URL rejected                                 | SSRF guard blocks `http://` and loopback by default                              | Outside production only, set `WEBHOOK_ALLOW_INSECURE=true` in `apps/api/.env` and restart both API and worker.                                                       |
| `EPERM` when running `db:generate` on Windows                   | API dev server locks the Prisma query engine DLL                                 | Stop the running API and worker processes, run `npx pnpm@10.34.9 db:generate`, then restart.                                                                         |

---

## Why SmartUPI?

- **Non-custodial by design** — payments go straight to each merchant's UPI ID or gateway account.
- **Race-safe money logic** — amounts stored as `BigInt` paise (zero floats), state transitions guarded by `SELECT ... FOR UPDATE` row locks, conditional updates, idempotency keys, and unique `(merchantId, utr)`.
- **Verified payment evidence** — callbacks and webhooks never mark an order paid directly; they only trigger a server-to-server status API check validating exact amount, currency (`INR`), order ref, and timestamp.
- **Transactional outbox webhooks** — events are written in the same Postgres transaction as the order/refund change, delivered at-least-once by a BullMQ worker with HMAC-SHA256 signatures, 24 h secret rotation overlap, SSRF protection, retries, and a delivery log.
- **Production-ready multi-merchant SaaS** — opaque httpOnly sessions (no JWTs in `localStorage`), optional TOTP 2FA + recovery codes, team roles (`owner`, `developer`, `support`), admin approval workflow with mandatory 2FA, audit logs, plan limits, JSON logging with `request_id`, and optional Sentry.

## Architecture & stack

```mermaid
flowchart LR
  M["Merchant Server"] -- "API key + Idempotency-Key" --> API["apps/api (NestJS 11)"]
  C["Customer Browser"] -- "/pay/:orderNo" --> WEB["apps/web (Next.js 15)"]
  D["Merchant / Admin"] -- "httpOnly cookie (BFF)" --> WEB
  WEB -- "API_INTERNAL_URL" --> API
  API --> PG[("PostgreSQL 16 (Prisma)")]
  API --> RD[("Redis 7")]
  W["apps/api worker (BullMQ + jobs)"] --> PG
  W --> RD
  W -- "HMAC-SHA256 webhooks" --> M
  W -- "Status polling / refunds" --> PGW["PhonePe / Paytm / Razorpay / Cashfree"]
```

- `apps/api` – NestJS 11, Prisma 6 (PostgreSQL 16), Redis 7 / BullMQ. `src/worker.ts` runs webhook delivery and all scheduled jobs under Postgres advisory locks.
- `apps/web` – Next.js 15 App Router (merchant dashboard, `/admin`, `/pay` checkout, `/docs` API reference). Uses a server-side BFF so session tokens never reach the browser.
- `packages/shared` – Shared TypeScript types, zod v4 schemas, money helpers (`rupeesToPaise` / `paiseToRupees`), and webhook signature verifier.
- `packages/sdk` – Zero-dependency Node.js SDK (`@upi-gateway/node`, private workspace package).
- `e2e` – Playwright end-to-end tests covering `/pay`, dashboard auth/2FA, team invites, admin approval, and mobile layout + a11y.

## Payment gateways

Gateway accounts (`phonepe_pg`, `paytm_pg`, `razorpay`, `cashfree`) store credentials AES-256-GCM encrypted and write-only. Full reference: [docs/phase-3-providers.md](docs/phase-3-providers.md) and [docs/sandbox-testing.md](docs/sandbox-testing.md).

> **Important:** The gateway integrations are verified against automated mock servers and integration tests. Before taking live customer funds on a gateway, run the checklist in [docs/sandbox-testing.md](docs/sandbox-testing.md) against that provider's real sandbox account.

| Provider   | Customer pays through | Result reaches us by                 | Refunds |
| ---------- | --------------------- | ------------------------------------ | ------- |
| PhonePe PG | Redirect              | Webhook + polling                    | Yes     |
| Paytm PG   | Form POST             | Browser callback + polling           | Yes     |
| Razorpay   | Hosted checkout form  | Browser callback + webhook + polling | Yes     |
| Cashfree   | Cashfree JS SDK       | Webhook + polling                    | Yes     |

## Dashboard & first admin

Merchants sign up, verify email, log in (optional 2FA), invite teammates, and manage orders, UTR review, refunds, payment accounts, API keys, webhooks, settings, and plans. Platform admins review/approve merchants and inspect audit logs at `/admin`.

Create your first platform admin (after signing up in the UI):

```bash
npx pnpm@10.34.9 --filter @upi/api make-admin you@example.com
```

Then enable 2FA under **Dashboard → Account** — `/admin` requires 2FA on both the user and the active session. Details: [docs/dashboard.md](docs/dashboard.md).

## Key API endpoints

Auth: Dashboard routes use `Authorization: Bearer <session token>` (handled server-side by `apps/web`). Merchant server routes use `X-Api-Key` + `X-Api-Secret` (`test_` = sandbox, `live_` = live after admin approval). Full OpenAPI reference: http://localhost:3000/docs.

| Method   | Path                                | Auth           | Purpose                                             |
| -------- | ----------------------------------- | -------------- | --------------------------------------------------- |
| POST     | `/v1/orders`                        | API key        | Create order (supports `Idempotency-Key`)           |
| GET      | `/v1/orders`                        | API key        | List orders (`status`, `limit`, `cursor`)           |
| GET      | `/v1/orders/:ref`                   | API key        | Fetch by `order_no` or `client_order_id`            |
| POST     | `/v1/orders/:ref/cancel`            | API key        | Cancel a pending order                              |
| POST     | `/v1/orders/:ref/refunds`           | API key        | Refund a paid gateway order (`client_refund_id`)    |
| GET      | `/v1/orders/:ref/refunds`           | API key        | List refunds for an order                           |
| GET      | `/v1/checkout/:orderNo`             | Public         | Order view for `/pay`                               |
| POST     | `/v1/checkout/:orderNo/start`       | Public         | Start gateway checkout                              |
| POST     | `/v1/checkout/:orderNo/simulate`    | Public         | Sandbox only: simulate `paid` or `expired`          |
| POST     | `/v1/callbacks/:provider/:token`    | Public         | Provider callbacks / webhooks                       |
| POST/GET | `/v1/merchant/api-keys`             | Bearer         | Create (secret shown once) / list API keys          |
| POST/GET | `/v1/merchant/payment-accounts`     | Bearer         | Add / list manual UPI or gateway accounts           |
| POST/GET | `/v1/merchant/webhook-endpoints`    | Bearer         | Create (secret shown once) / list webhook endpoints |
| GET      | `/v1/merchant/webhook-events[/:id]` | Bearer         | Delivery log and attempts                           |
| POST     | `/v1/admin/merchants/:id/approve`   | Bearer (admin) | Approve merchant for live keys (reason required)    |
| GET      | `/v1/health` · `/v1/health/ready`   | Public         | Liveness & readiness (includes DB, Redis, worker)   |
| GET      | `/v1/openapi.json`                  | Public         | OpenAPI 3.1 schema                                  |

## Tests & quality checks

```bash
npx pnpm@10.34.9 format:check   # Prettier check
npx pnpm@10.34.9 lint           # ESLint (--max-warnings=0 across all packages)
npx pnpm@10.34.9 typecheck      # TypeScript checks
npx pnpm@10.34.9 test           # Unit + integration tests (uses Testcontainers — Docker required)
npx pnpm@10.34.9 build          # Build shared, sdk, api, and web
```

Browser tests (Playwright, uses its own `upi_gateway_e2e` database on ports 4100/3100 and reads emails from Mailpit on 8025):

```bash
docker compose up -d --wait
npx pnpm@10.34.9 build
npx pnpm@10.34.9 test:e2e
```

## Deployment

- **Managed hosting** (Render, Railway, Fly.io, etc.): [docs/deploy.md](docs/deploy.md)
- **Single server with Docker Compose + Caddy (HTTPS):** see [docker-compose.prod.yml](docker-compose.prod.yml)

## Documentation

- [Integration guide](docs/integration-guide.md) — orders, checkout, webhooks, going-live checklist
- [Dashboard, auth & plans](docs/dashboard.md) — sessions, 2FA, teams, roles, proxy config
- [Payment gateways](docs/phase-3-providers.md) — PhonePe, Paytm, Razorpay, Cashfree rules & refunds
- [Webhooks](docs/webhooks.md) — outbox, signatures, retries, SSRF guard
- [Gateway sandbox testing](docs/sandbox-testing.md) — pre-launch checklist per provider
- [Deployment guide](docs/deploy.md) — production env vars, health checks, scaling
- [Changelog](CHANGELOG.md) — release history

## Contributing & security

Contributions are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md) for local workflow, branch conventions, and payment-safety requirements.

Found a security issue? Please do **not** open a public issue — follow [SECURITY.md](SECURITY.md).

## Credits

The order flow, verification rules, and webhook design are based on [mynkdev-21/upi-gateway](https://github.com/mynkdev-21/upi-gateway) (MIT License).

## License

[MIT](LICENSE). UPI is a trademark of NPCI; SmartUPI is not affiliated with or endorsed by NPCI.
