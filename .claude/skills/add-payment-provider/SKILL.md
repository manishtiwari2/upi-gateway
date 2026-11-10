---
name: add-payment-provider
description: Checklist for integrating an official payment gateway (PhonePe PG, Paytm PG, Razorpay, Cashfree, ...) into the UPI gateway. Use when adding or changing a provider's checkout, status check, callback or refund code.
---

# Add a payment provider

Read `CLAUDE.md` (money and safety rules) first. Work from the provider's **official** API docs; note the doc URL
and API version in the provider file header. Never guess field names or signature formats.

## 1. Design

- Provider enum value already exists in `Provider` (schema.prisma) or add it via the `new-migration` skill.
- List from the docs: create-payment call, status call, callback/webhook format, signature or checksum scheme,
  sandbox vs production base URLs, refund call, timestamp field, amount unit (paise or rupees).

## 2. Implement (in `apps/api/src/providers/<provider>/`)

- Implement the shared `PaymentProvider` interface: `createCheckout`, `checkStatus`, `handleCallback`, `refund`.
- Credentials come from `PaymentAccount.credentialsEnc` (AES-256-GCM, key `CREDENTIALS_ENCRYPTION_KEY`).
  Decrypt only inside the provider call. Never log them.
- Base URLs in config, chosen by order environment (sandbox orders → provider sandbox).
- HTTP: timeouts (10 s), no automatic retries on create-payment (could double-charge), retries allowed on status.
- Map every provider state explicitly. Unknown or error → stay `PENDING`.

## 3. Evidence before marking paid (all required)

- Signature/checksum verified with constant-time compare.
- Provider order id == our `orderNo`; amount == `amountPaise` exactly (convert units carefully); currency INR.
- Provider timestamp present and within the allowed window.
- For callbacks: verify signature, then confirm with `checkStatus` when the provider offers a status API.
- Mark paid with the existing transactional pattern (row lock, `status: 'PENDING'` condition), set
  `verifiedBy: 'PROVIDER'`, `providerTxnId`, `utr` if given, and store a sanitized `providerResponse` (no secrets).

## 4. Routes

- Callback: `POST /v1/callbacks/<provider>` – public, rate limited, raw body available for signature checks,
  always answers fast with the provider's expected response, even for unknown orders (no data leaks).
- Status polling fallback hooks into the existing expiry/check flow.

## 5. Tests (mock the provider HTTP; never call real endpoints in tests)

- Happy path: create → callback with valid signature → order paid once.
- Rejects: bad signature, amount mismatch (₹1 off), wrong order id, wrong currency, stale timestamp,
  replayed callback, callback for another merchant's order.
- Provider timeout/5xx → order stays pending.
- Two identical callbacks in parallel → exactly one paid transition.

## 6. Finish

- `.env.example` documents any new variables (names only, no values).
- README provider table updated.
- Run lint, typecheck, tests; then run the `payment-safety-reviewer` agent and fix its findings.
