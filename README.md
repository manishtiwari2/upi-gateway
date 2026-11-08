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

## Credits
The order flow, verification rules and webhook design are based on
[mynkdev-21/upi-gateway](https://github.com/mynkdev-21/upi-gateway) (MIT License).
