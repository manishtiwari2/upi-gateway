# Contributing to SmartUPI

Thanks for contributing! SmartUPI handles payment state machines, encryption, and webhooks, so we care deeply about correctness, safety, and clear tests.

## Prerequisites

- **Node.js 22.12+**
- **Docker Desktop** (for local Postgres, Redis, Mailpit, and Testcontainers integration tests)
- **pnpm 10.34.9** (use `npx pnpm@10.34.9` or `corepack enable`)

## Local setup

1. Fork and clone the repository.
2. Start the services, copy the env file with a generated encryption key, install, migrate, and run:

   ```bash
   cp .env.example apps/api/.env
   node -e "const fs=require('fs'),k=require('crypto').randomBytes(32).toString('base64');fs.writeFileSync('apps/api/.env',fs.readFileSync('apps/api/.env','utf8').replace(/^CREDENTIALS_ENCRYPTION_KEY=[^\r\n]*/m,'CREDENTIALS_ENCRYPTION_KEY='+k))"
   docker compose up -d --wait
   npx pnpm@10.34.9 install
   npx pnpm@10.34.9 db:migrate
   npx pnpm@10.34.9 dev
   ```

3. Run the worker in a second terminal when working on webhooks, order expiry, polling, or refunds:

   ```bash
   npx pnpm@10.34.9 --filter @upi/api dev:worker
   ```

## Development workflow

- **Branches:** create a branch from `main` using `feat/...`, `fix/...`, `docs/...`, or `chore/...`.
- **Shared package:** after editing `packages/shared`, rebuild it with `npx pnpm@10.34.9 --filter @upi/shared build` so downstream apps pick up the changes.
- **Database migrations:** never edit an already-applied migration under `apps/api/prisma/migrations/`. Generate a new migration with `npx pnpm@10.34.9 db:generate` / `db:migrate` and ensure migration SQL files use **LF** line endings (CI checks this).
- **Formatting:** Prettier enforces repo-wide formatting (`npx pnpm@10.34.9 format`).

## Non-negotiable money & safety rules

Because SmartUPI deals with payment state, every PR touching orders, payments, refunds, webhooks, auth, teams, or plans must uphold these invariants:

1. **No floats for money:** store amounts as `BigInt` paise in the database and pass rupee strings (`"499.00"`) in API payloads using `rupeesToPaise` / `paiseToRupees` from `@upi/shared`.
2. **Lock and guard state transitions:** wrap state changes in `prisma.$transaction` with `SELECT ... FOR UPDATE` row locks and conditional updates (`updateMany` with the expected `status`). Assume concurrent requests.
3. **Never trust callbacks alone:** callbacks/webhooks only trigger a server-to-server status API check. Only `PaymentEvidenceService.apply` marks a gateway order `PAID` after verifying exact amount, currency (`INR`), order reference, and fresh timestamp.
4. **Transactional webhook outbox:** call `WebhookEventsService.record` / `recordOrders` inside the **same** database transaction as the state change. Never send webhooks directly from request handlers.
5. **Secrets and privacy:** never log secrets, credentials, `.env` contents, or raw sensitive provider payloads. Never return raw Prisma rows from controllers — map responses explicitly.
6. **Input validation:** validate all request bodies and queries with zod schemas from `@upi/shared` via `ZodValidationPipe`.
7. **Auth & BFF boundaries:** sessions are opaque SHA-256-hashed tokens stored in httpOnly cookies (never JWTs or `localStorage`). Dashboard server actions must call `assertSameOrigin()`.
8. **Audit logs:** record an `AuditLog` entry for admin actions and money-review decisions.

Full project conventions and architecture notes are documented in [CLAUDE.md](CLAUDE.md) and [docs/](docs/).

## Checks to run before opening a PR

```bash
npx pnpm@10.34.9 format:check
npx pnpm@10.34.9 lint
npx pnpm@10.34.9 typecheck
npx pnpm@10.34.9 test
npx pnpm@10.34.9 build
```

For UI changes to `/pay` or the dashboard, also run the Playwright tests:

```bash
docker compose up -d --wait
npx pnpm@10.34.9 build
npx pnpm@10.34.9 test:e2e
```

## Pull request checklist

- Keep PRs focused and small.
- Every bug fix or feature includes an integration test against real Postgres (`apps/api/test/`).
- Update docs (`docs/` or `README.md`) if behavior, setup, or API contracts change.
- For security vulnerabilities, follow [SECURITY.md](SECURITY.md) instead of opening a public issue or PR.
