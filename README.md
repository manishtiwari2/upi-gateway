# SmartUPI

A multi-merchant UPI payment gateway: orders, dynamic UPI QR, verification through official payment gateways or manual
UTR review, and signed webhooks. Customers pay straight into the merchant's own account; SmartUPI never holds funds.

Docs: [integration guide](docs/integration-guide.md) · [dashboard](docs/dashboard.md) ·
[payment gateways](docs/phase-3-providers.md) · [webhooks](docs/webhooks.md) · [deploy](docs/deploy.md) ·
[gateway sandbox testing](docs/sandbox-testing.md) · [changelog](CHANGELOG.md)

## Stack

- `apps/api` – NestJS + PostgreSQL (Prisma) + Redis/BullMQ; `src/worker.ts` is the separate worker process
- `apps/web` – Next.js (merchant dashboard, admin, `/pay` checkout, `/docs`)
- `packages/shared` – shared types and zod schemas
- `packages/sdk` – Node SDK (private, not published)

## Local setup

1. Start Docker Desktop.
2. `docker compose up -d` (Postgres, Redis and Mailpit)
3. `cp .env.example apps/api/.env` and fill in `CREDENTIALS_ENCRYPTION_KEY`
4. `npx pnpm@10.34.9 install`
5. `npx pnpm@10.34.9 db:migrate`
6. `npx pnpm@10.34.9 dev` – API on http://localhost:4000/v1/health, web on http://localhost:3000. In a second
   terminal, `npx pnpm@10.34.9 --filter @upi/api dev:worker` (webhooks and jobs; without it orders never expire)
7. Open http://localhost:3000/signup to create a merchant. Emails (verification, password reset, invites) are caught by
   Mailpit: http://localhost:8025. Node must be 22.12 or newer.

## Dashboard (Phase 5)

Merchants run their account from the web app: sign up, verify the email, log in (optional 2FA), invite teammates, and use
orders, UTR review, refunds, payment accounts, API keys, webhooks, settings and the plan page. Platform admins review
merchants and read the audit log at `/admin`. Pages, roles and how login works: [docs/dashboard.md](docs/dashboard.md).

- The browser never holds an API token: the session lives in an httpOnly cookie that only the Next.js server reads.
- Make the first platform admin with `npx pnpm@10.34.9 --filter @upi/api make-admin you@example.com`, then turn on 2FA
  in the dashboard (Account page). The admin panel needs it.
- New environment variables (names only, see `.env.example`): `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`,
  `SMTP_SECURE`, `EMAIL_FROM` (required in production), `API_INTERNAL_URL` (where the Next.js server reaches the API),
  `TRUST_PROXY`. `JWT_SECRET` and `JWT_TTL_SECONDS` are gone.

## API (Phase 1)

Dashboard routes use `Authorization: Bearer <session token>` from login (see [docs/dashboard.md](docs/dashboard.md)). Merchant server routes use `X-Api-Key` + `X-Api-Secret` (`test_` keys = sandbox, `live_` keys = live, after admin approval).

| Method    | Path                                | Auth           | Purpose                                    |
| --------- | ----------------------------------- | -------------- | ------------------------------------------ |
| POST      | `/v1/auth/signup`                   | –              | Create owner + merchant (pending review)   |
| POST      | `/v1/auth/login`                    | –              | Get a session token (or a 2FA challenge)   |
| GET       | `/v1/auth/me`                       | Bearer         | Current user, memberships, active merchant |
| GET/PATCH | `/v1/merchant/settings`             | Bearer         | Rotation mode, redirect domains            |
| POST/GET  | `/v1/merchant/api-keys`             | Bearer         | Create (secret shown once) / list keys     |
| DELETE    | `/v1/merchant/api-keys/:id`         | Bearer         | Revoke a key                               |
| POST/GET  | `/v1/merchant/payment-accounts`     | Bearer         | Add / list manual UPI accounts             |
| PATCH     | `/v1/merchant/payment-accounts/:id` | Bearer         | Label, daily limit, default, active        |
| POST      | `/v1/admin/merchants/:id/approve`   | Bearer (admin) | Allow live keys (needs a `reason`)         |
| POST      | `/v1/orders`                        | API key        | Create order (supports `Idempotency-Key`)  |
| GET       | `/v1/orders`                        | API key        | List (`status`, `limit`, `cursor`)         |
| GET       | `/v1/orders/:ref`                   | API key        | By `order_no` or `client_order_id`         |
| POST      | `/v1/orders/:ref/cancel`            | API key        | Cancel a pending order                     |

Amounts are rupee strings (`"499.00"`) in the API and integer paise in the database. Interactive docs: http://localhost:4000/docs

## Payment gateways (Phase 3)

Gateway payment accounts (`provider` = `phonepe_pg`, `paytm_pg`, `razorpay`, `cashfree`) are added with
`POST /v1/merchant/payment-accounts`; credentials are encrypted and write-only, and the response shows the
`callback_url` to register at the provider. Full reference: [docs/phase-3-providers.md](docs/phase-3-providers.md).

| Provider   | Customer pays through | Result reaches us by                   | Refunds |
| ---------- | --------------------- | -------------------------------------- | ------- |
| PhonePe PG | redirect              | webhook                                | yes     |
| Paytm PG   | form POST             | browser callback (no webhook), polling | yes     |
| Razorpay   | hosted checkout form  | browser callback + webhook             | yes     |
| Cashfree   | Cashfree JS SDK       | webhook                                | yes     |

An order is marked paid only after the provider's status API confirms it (exact amount, INR, fresh time); callbacks
only tell us which order to check. A background poller covers customers who never return.

| Method | Path                             | Auth    | Purpose                                                |
| ------ | -------------------------------- | ------- | ------------------------------------------------------ |
| GET    | `/v1/checkout/:orderNo`          | –       | Public order view for `/pay`                           |
| POST   | `/v1/checkout/:orderNo/start`    | –       | Start the provider checkout                            |
| POST   | `/v1/callbacks/:provider/:token` | –       | Provider callbacks / webhooks                          |
| POST   | `/v1/orders/:ref/refunds`        | API key | Refund a paid gateway order (needs `client_refund_id`) |
| GET    | `/v1/orders/:ref/refunds`        | API key | An order's refunds                                     |
| GET    | `/v1/refunds/:id`                | API key | One refund                                             |

## Webhooks (Phase 4)

Every order or refund change writes an event (same database transaction); a separate worker process signs and
delivers it to the merchant's endpoints, with retries. Run it next to the API (needs Redis):
`npx pnpm@10.34.9 --filter @upi/api dev:worker`. Full guide, payloads and verification code: [docs/webhooks.md](docs/webhooks.md).

| Method | Path                                               | Auth   | Purpose                                      |
| ------ | -------------------------------------------------- | ------ | -------------------------------------------- |
| POST   | `/v1/merchant/webhook-endpoints`                   | Bearer | Create endpoint (secret shown once)          |
| GET    | `/v1/merchant/webhook-endpoints[/:id]`             | Bearer | List / get endpoints                         |
| PATCH  | `/v1/merchant/webhook-endpoints/:id`               | Bearer | URL, event types, description, active        |
| DELETE | `/v1/merchant/webhook-endpoints/:id`               | Bearer | Delete endpoint                              |
| POST   | `/v1/merchant/webhook-endpoints/:id/rotate-secret` | Bearer | New secret (old one signs for 24 h more)     |
| POST   | `/v1/merchant/webhook-endpoints/:id/test`          | Bearer | Send a `webhook.test` event                  |
| GET    | `/v1/merchant/webhook-events[/:id]`                | Bearer | Delivery log, one event with its attempts    |
| POST   | `/v1/merchant/webhook-events/:id/resend`           | Bearer | One more attempt of a failed/delivered event |

## Tests

`npx pnpm@10.34.9 test` starts a throwaway Postgres, Redis and Mailpit with Testcontainers (Docker must be running).

Browser tests: `docker compose up -d`, `npx pnpm@10.34.9 build`, then `npx pnpm@10.34.9 test:e2e` (Playwright, own database,
ports 4100 and 3100, reads emails from Mailpit on 8025).

## Deploy

Managed hosting (Render, Railway, Fly.io, ...): [docs/deploy.md](docs/deploy.md). One server with Docker Compose:
see the comments in `docker-compose.prod.yml`.

## Credits

The order flow, verification rules and webhook design are based on
[mynkdev-21/upi-gateway](https://github.com/mynkdev-21/upi-gateway) (MIT License).

## License

MIT, see [LICENSE](LICENSE). UPI is a trademark of NPCI; SmartUPI is not affiliated with NPCI.
