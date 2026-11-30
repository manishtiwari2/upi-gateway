# Changelog

Phase entries below `v1.0.0` use their merge dates.

## v1.0.0 – 2026-11-30

- MIT `LICENSE`; NPCI trademark disclaimer in the terms and the site footer.
- Managed-hosting deploy guide (`docs/deploy.md`) and gateway sandbox checklist (`docs/sandbox-testing.md`).
- CI skips docs-only changes and caches Playwright browsers.
- Fixes (#21): the idempotency key is kept once the order exists; webhook secret rotation locks the endpoint row;
  new manual UPI accounts are audited; Paytm `txnDate` with a fractional second is accepted; body-parser errors carry
  a `request_id`; the 2FA setup dialog refreshes once on close.
- Sign-in is limited to 10 failed tries per account in 15 minutes; a password reset clears the lock (#22).
- A suspended merchant can no longer approve a UTR or start a refund (403) (#22).
- Password changes and 2FA disable share a limit of 10 failed password checks per account in 15 minutes (#24).
- Sign-in runs the attempt-counter query for unknown emails. UTR approval and refund requests wait for in-progress
  merchant suspensions before checking merchant status (#25).

## 2026-11-17 – Phase 6: docs, SDK, production setup (#19)

- SmartUPI brand and design system; `/terms` and `/privacy` templates.
- OpenAPI 3.1 document at `/v1/openapi.json`, API reference at `/docs`, integration guide at `/docs/guide`.
- Node SDK in `packages/sdk` (orders, refunds, webhook verify).
- Startup env checks, jobs moved to the worker under Postgres advisory locks, per-key rate limit, JSON logs with
  `request_id`, Sentry, readiness check with worker heartbeat, Dockerfiles, `docker-compose.prod.yml` with Caddy.

## 2026-11-12 – Phase 5: dashboard (#10)

- Opaque sessions in an httpOnly cookie, email verification, password reset, TOTP 2FA with recovery codes.
- Teams and invites, plans and limits, admin panel with merchant review and audit log.

## 2026-11-11 – Phase 4: webhooks (#9)

- Outbox table written in the same transaction as the state change, BullMQ worker, signed deliveries, SSRF guard,
  retries, delivery log and resend.

## 2026-11-10 – Phase 3: payment gateways (#8)

- PhonePe PG, Paytm PG, Razorpay and Cashfree: checkout, verified callbacks, status polling, refunds.

## 2026-11-09 – Phases 1 and 2: core API and checkout (#1, #2)

- Merchant API keys, payment accounts and orders API with idempotency.
- `/pay` checkout with UPI QR and intent, manual UTR review.
