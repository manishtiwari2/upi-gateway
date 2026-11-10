# UPI Gateway SaaS

A multi-merchant UPI payment gateway: orders, dynamic UPI QR, verification through official payment gateways or manual UTR review, and signed webhooks.

## Stack

- `apps/api` – NestJS + PostgreSQL (Prisma) + Redis/BullMQ
- `apps/web` – Next.js (merchant dashboard, admin, `/pay` checkout)
- `packages/shared` – shared types and zod schemas

## Local setup

1. Start Docker Desktop.
2. `docker compose up -d`
3. `cp .env.example apps/api/.env` and fill in `CREDENTIALS_ENCRYPTION_KEY`
4. `npx pnpm@10.34.9 install`
5. `npx pnpm@10.34.9 db:migrate`
6. `npx pnpm@10.34.9 dev` – API on http://localhost:4000/v1/health, web on http://localhost:3000

## API (Phase 1)

Dashboard routes use `Authorization: Bearer <token>` from login. Merchant server routes use `X-Api-Key` + `X-Api-Secret` (`test_` keys = sandbox, `live_` keys = live, after admin approval).

| Method    | Path                                | Auth           | Purpose                                   |
| --------- | ----------------------------------- | -------------- | ----------------------------------------- |
| POST      | `/v1/auth/signup`                   | –              | Create owner + merchant (pending review)  |
| POST      | `/v1/auth/login`                    | –              | Get a token                               |
| GET       | `/v1/auth/me`                       | Bearer         | Current user and merchant                 |
| GET/PATCH | `/v1/merchant/settings`             | Bearer         | Rotation mode, redirect domains           |
| POST/GET  | `/v1/merchant/api-keys`             | Bearer         | Create (secret shown once) / list keys    |
| DELETE    | `/v1/merchant/api-keys/:id`         | Bearer         | Revoke a key                              |
| POST/GET  | `/v1/merchant/payment-accounts`     | Bearer         | Add / list manual UPI accounts            |
| PATCH     | `/v1/merchant/payment-accounts/:id` | Bearer         | Label, daily limit, default, active       |
| POST      | `/v1/admin/merchants/:id/approve`   | Bearer (admin) | Allow live keys                           |
| POST      | `/v1/orders`                        | API key        | Create order (supports `Idempotency-Key`) |
| GET       | `/v1/orders`                        | API key        | List (`status`, `limit`, `cursor`)        |
| GET       | `/v1/orders/:ref`                   | API key        | By `order_no` or `client_order_id`        |
| POST      | `/v1/orders/:ref/cancel`            | API key        | Cancel a pending order                    |

Amounts are rupee strings (`"499.00"`) in the API and integer paise in the database. Interactive docs: http://localhost:4000/docs

## Tests

`npx pnpm@10.34.9 test` starts a throwaway Postgres with Testcontainers (Docker must be running).

## Credits

The order flow, verification rules and webhook design are based on
[mynkdev-21/upi-gateway](https://github.com/mynkdev-21/upi-gateway) (MIT License).
