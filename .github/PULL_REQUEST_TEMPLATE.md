## Summary

<!-- Briefly describe what this PR changes and why. -->

Closes #

## Type of change

- [ ] Bug fix
- [ ] New feature
- [ ] Docs / community / CI
- [ ] Refactor / chore

## Verification

- [ ] `npx pnpm@10.34.9 format:check`
- [ ] `npx pnpm@10.34.9 lint`
- [ ] `npx pnpm@10.34.9 typecheck`
- [ ] `npx pnpm@10.34.9 test` (unit + integration tests against Testcontainers)
- [ ] `npx pnpm@10.34.9 build`
- [ ] `npx pnpm@10.34.9 test:e2e` (if UI, `/pay`, or dashboard flows changed)

<!-- Paste actual command results or summarize what was tested. -->

## Money, auth & safety checklist

<!-- Complete if this PR touches orders, payments, refunds, webhooks, auth, teams, plans, or migrations. Mark N/A otherwise. -->

- [ ] Amounts use `BigInt` paise in the DB and rupee strings (`"499.00"`) in the API (no floats)
- [ ] State changes run inside `prisma.$transaction` with row locking (`SELECT ... FOR UPDATE`) and conditional updates
- [ ] Webhook events are recorded inside the same DB transaction (`WebhookEventsService.record` / `recordOrders`)
- [ ] Provider payments are applied only via `PaymentEvidenceService.apply` after verifying status API evidence
- [ ] Secrets/credentials are never logged or returned in API responses; controllers map responses explicitly
- [ ] New Prisma migration SQL uses **LF** line endings; no already-applied migrations were modified
- [ ] Integration tests cover concurrent/edge cases against a real Postgres database
