# Phase 3: official payment gateways

Merchants can take payments through PhonePe PG, Paytm PG, Razorpay and Cashfree instead of manual UPI. The customer
pays on the provider's page; we never hold the money. This page is the reference for how it works and what to watch.
Each provider file (`apps/api/src/providers/<name>/<name>.provider.ts`) lists the official doc URLs it was built from.

## How a payment flows

1. The merchant adds a gateway payment account (`POST /v1/merchant/payment-accounts`, `provider` = `phonepe_pg`,
   `paytm_pg`, `razorpay` or `cashfree`). Credentials are write-only: AES-256-GCM encrypted
   (`CREDENTIALS_ENCRYPTION_KEY`), never returned. The response shows `callback_url`.
2. The merchant creates an order as before. `/pay/:orderNo` shows a "Pay with <provider>" button.
3. The button calls `POST /v1/checkout/:orderNo/start`. The API creates the provider session once (under the order
   row lock), stores it in `Order.providerCheckout` and returns what the browser needs (`redirect`, `form` or
   `cashfree_sdk`, never credentials).
4. The customer pays at the provider and comes back to `/pay/:orderNo?returned=1`, which polls our status.
5. We learn the result from a callback, from the pay page's status polling, or from the background poller. **None of
   them is trusted for the result**: each only makes us ask the provider's status API, and
   `PaymentEvidenceService` decides.

## The one rule: how an order becomes PAID

Only `PaymentEvidenceService.apply` marks a provider order paid, in a transaction with the order row locked and a
conditional update. The evidence must have: a provider transaction id, currency INR, the exact amount in paise, a
payment time that is present, not in the future (5 minutes of clock skew allowed) and not before the order was created,
and it must come from the order's own payment account. The status API answer must also be about our order (our order
id, or the Razorpay order id we saved) and a final success state (Razorpay `captured`, Cashfree `SUCCESS` and
captured, Paytm `TXN_SUCCESS`, PhonePe `COMPLETED`).

| Order is                            | Payment evidence arrives                         | Result                                                        |
| ----------------------------------- | ------------------------------------------------ | ------------------------------------------------------------- |
| PENDING                             | valid                                            | PAID                                                          |
| EXPIRED, within 24 h of `expiresAt` | valid                                            | PAID, audit `order.late_payment`                              |
| EXPIRED, after 24 h                 | valid                                            | stays EXPIRED, audit `order.paid_after_expiry_window` + alert |
| CANCELLED                           | valid                                            | stays CANCELLED, audit `order.paid_after_cancel` + alert      |
| PAID                                | a different provider transaction                 | stays as is, audit `order.duplicate_payment` + alert          |
| any                                 | "paid" but amount, currency or time do not match | unchanged, audit `order.payment_rejected` + alert             |

So merchants may see an order go EXPIRED and later PAID (inside the 24 hour window). Webhook consumers must accept that.

**Alerts** are error-level log lines starting `ACTION NEEDED`, written once per case together with an audit row (they
contain only the order number and provider transaction id). Merchant notifications come with Phase 4. Alert on that
text in production.

## Background jobs

All jobs are safe to run on several API instances (conditional updates on `lastCheckedAt` / `sentAt`) and do nothing
when `NODE_ENV=test`.

- **Status poller** (every 15 s, 100 orders per run): gateway orders whose checkout was started. PENDING every 30 s.
  EXPIRED or CANCELLED every 5 minutes in the first hour after `expiresAt`, then every 30 minutes until 24 h.
  Cancelled orders are polled because cancelling does not close the provider's session.
- **Expiry** (every 60 s): before expiring gateway orders it asks the provider once more (20 s budget, never blocks
  expiry), then expires as before.
- **Refund reconcile** (every 30 s): see below.

## Refunds (`POST /v1/orders/:ref/refunds`, API key)

Body: `amount` (rupee string), `client_refund_id` (required, your own reference), optional `reason`. `GET
/v1/orders/:ref/refunds` and `GET /v1/refunds/:id` read them. Status is `pending`, `processed` or `failed`.

- Only live, PAID gateway orders. Manual UPI and sandbox orders get 422 (nothing for us to refund).
- One refund per `(order, client_refund_id)`: repeating a request returns the same refund (200, `Idempotent-Replayed`);
  the same id with another amount is 422.
- Pending + processed refunds never exceed the order amount (checked under the order row lock). At most 10 per order.
- The provider is called after the transaction, the first call claimed once. A timeout or error leaves the refund
  `pending` and counted. The reconcile job then **looks the refund up** and sends it again (same refund id, at most 3
  times) only when the provider positively says "no such refund" (`ProviderRefundResult.notFound`).
- A `failed` answer or an HTTP refusal is believed only after a lookup finds nothing: "duplicate" / "already in
  progress" answers look like refusals but mean the refund exists. Freeing the amount wrongly could pay twice.
- A refund pending over 24 h, or one that used up its 3 attempts, raises `ACTION NEEDED` (audit `refund.stuck` /
  `refund.send_exhausted`) and is never failed automatically: a person checks it with the provider.

## Providers

|                          | PhonePe PG                                                                             | Paytm PG                                            | Razorpay                                                     | Cashfree                                                    |
| ------------------------ | -------------------------------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------ | ----------------------------------------------------------- |
| Checkout                 | redirect                                                                               | form POST                                           | form POST (hosted checkout)                                  | Cashfree JS SDK (`cashfree_sdk`)                            |
| Result reaches us by     | webhook (basic-auth hash)                                                              | browser form callback only (no webhook)             | browser callback + webhook                                   | webhook                                                     |
| Callback checked with    | SHA-256 of `username:password`                                                         | CHECKSUMHASH with merchant key                      | HMAC-SHA256: key secret (browser) / webhook secret (webhook) | base64 HMAC-SHA256 of `timestamp + body` with client secret |
| Status call              | order status                                                                           | `/v3/order/status`                                  | `/orders/{id}/payments`                                      | `/orders/{id}/payments`                                     |
| Test vs live             | sandbox hosts                                                                          | staging hosts                                       | decided by the key pair                                      | sandbox host                                                |
| New session after expiry | no                                                                                     | no                                                  | no                                                           | no                                                          |
| Credentials              | `client_id`, `client_secret`, `client_version`, `webhook_username`, `webhook_password` | `merchant_id`, `merchant_key` (16 chars), `website` | `key_id`, `key_secret`, `webhook_secret`                     | `client_id`, `client_secret`                                |

Setup notes for merchants:

- **PhonePe**: set the webhook URL (the account's `callback_url`) with the same username and password in the PhonePe
  dashboard. Only the SHA mode is supported.
- **Paytm**: no webhook; the callback URL is sent with every order. Polling covers customers who never come back.
- **Razorpay**: add the webhook (`callback_url`) with the `webhook_secret`, events `payment.captured` and `order.paid`;
  **enable auto-capture** in the dashboard (an authorized-only payment stays pending and Razorpay refunds it later).
  Keys named `rzp_live_...` are refused on a test-mode account and `rzp_test_...` on a live one.
- **Cashfree**: the webhook URL is sent with every order (`notify_url`); in the dashboard use webhook version
  `2026-01-01`. The merchant's website domain must be whitelisted with Cashfree for the SDK checkout. Only
  `sdk.cashfree.com` is loaded by the pay page.

## Environment

`CREDENTIALS_ENCRYPTION_KEY` (required), `PUBLIC_API_URL` (providers call back here; must be public https in
production), `PUBLIC_WEB_URL` (customers return here), `ORDER_EXPIRY_MINUTES`. The `<PROVIDER>_API_BASE_URL` variables
point provider calls at a mock server and are ignored unless `NODE_ENV` is exactly `test`.

## Audit actions added in this phase

`order.late_payment`, `order.duplicate_payment`, `order.paid_after_cancel`, `order.paid_after_expiry_window`,
`order.payment_rejected`, `refund.requested`, `refund.processed`, `refund.failed`, `refund.stuck`,
`refund.send_exhausted`.

## Not verified against real provider accounts

These follow the docs but have only run against mocks. Check each in the provider's sandbox before going live:

- Razorpay: hosted checkout without `prefill` (its page marks email/contact as mandatory); the `rzp_test_` /
  `rzp_live_` key naming (not in the docs we could read).
- Cashfree: whether `customer_phone` is required (we send it only when the merchant gave `customer_mobile`), a minimum
  for `order_expiry_time` (we send our 15 minute expiry), whether `is_captured` is always sent.
- Paytm: the callback `TXNDATE` timezone (treated as IST); only the documented refund result codes are mapped.
- PhonePe: the refund API's answer to a duplicate `merchantRefundId`. This is why a refusal is confirmed by a lookup.

## Known gaps

- API keys have no refund permission scope: a stolen live key can refund any paid gateway order. Decide on a scope or
  a daily cap before launch.
- A refund marked FAILED is not checked again. PhonePe and Paytm refund answers are not compared with our amount and id.
- No merchant dashboard (session) refund endpoints; no refund or late-payment webhooks (Phase 4).
- `/pay` has no Content-Security-Policy (the Cashfree script loads from `sdk.cashfree.com`).
- The poller has no per-account rate cap or lag metric (only a "batch is full" warning). Webhooks skip the per-order
  status rate gate. Razorpay callbacks find the order by a JSON lookup that is not indexed. Razorpay's failed-payment
  browser callback is unsigned and gets a 401. Callback token rotation is not built.

## Adding a provider

Follow `.claude/skills/add-payment-provider/SKILL.md`: implement `PaymentProvider`, register it in
`providers.module.ts`, build a mock and a `gateway-<name>.spec.ts`, set `notFound` only on a positive "no such refund"
answer, and map `failed` only for answers the docs describe as a refusal.
