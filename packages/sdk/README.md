# @upi-gateway/node

Node.js client for the SmartUPI payment API: create orders, issue refunds and verify webhooks.
No runtime dependencies. ESM and CommonJS, with TypeScript types. Node 18.17 or newer.

> Private for now: not published to npm. Use it from this monorepo (`workspace:*`).

## Setup

```ts
import { SmartUpi } from '@upi-gateway/node';

const smartupi = new SmartUpi({
  apiKey: process.env.SMARTUPI_KEY!, // test_... (sandbox) or live_... (live)
  apiSecret: process.env.SMARTUPI_SECRET!, // sk_test_... or sk_live_...
  baseUrl: 'https://api.example.com', // the API address from your dashboard
});

smartupi.environment; // 'sandbox' or 'live', from the key prefix
```

Use it on your server only. The secret must never reach a browser or an app. A key and secret from different
environments are rejected when the client is created.

| Option       | Default        | Meaning                                                    |
| ------------ | -------------- | ---------------------------------------------------------- |
| `timeoutMs`  | `30000`        | Per attempt.                                               |
| `maxRetries` | `2`            | Extra attempts for reads and idempotent creates. `0` = off |
| `fetch`      | global `fetch` | Your own fetch (proxy agent, tests).                       |

## Orders

```ts
const order = await smartupi.orders.create({ amount: '499.00', client_order_id: '1042' });
// redirect the customer to order.payment_url

await smartupi.orders.get('1042'); // by order_no or your client_order_id
await smartupi.orders.list({ status: 'paid', limit: 50 }); // { data, next_cursor }
for await (const o of smartupi.orders.listAll({ status: 'paid' })) console.log(o.order_no); // every page
await smartupi.orders.cancel(order.order_no);
```

Amounts are rupee strings (`"499"`, `"499.50"`), never numbers. Every `create` sends an `Idempotency-Key`
(a new one per call, reused on that call's retries), so a retry never creates a second order. Pass your own with
`orders.create(params, { idempotencyKey })` to make it safe across process restarts too.

## Refunds

```ts
const refund = await smartupi.refunds.create(order.order_no, {
  amount: '100.00',
  client_refund_id: 'refund-1042-1', // the same value returns the same refund
});
await smartupi.refunds.get(refund.refund_id);
await smartupi.refunds.list(order.order_no); // { data }
```

## Webhooks

```ts
import express from 'express';

app.post('/hooks/smartupi', express.raw({ type: 'application/json' }), (req, res) => {
  let event;
  try {
    event = smartupi.webhooks.constructEvent(req.body, req.headers, process.env.SMARTUPI_WEBHOOK_SECRET!);
  } catch {
    return res.sendStatus(400); // bad or old signature
  }
  res.sendStatus(200); // answer fast, then work
  // dedupe on event.id; decide from event.data.order?.status
});
```

Pass the **raw** body (string or bytes). During a secret rotation pass both secrets: `[newSecret, oldSecret]`.
`webhooks.verify(rawBody, headers, secrets)` returns a boolean if you parse the body yourself.

## Errors and retries

Every error is a `SmartUpiError` with `status`, `code`, `requestId` and, for validation errors, `errors`
(one entry per field). Subclasses: `ValidationError` (400), `AuthenticationError` (401), `PermissionError` (403),
`NotFoundError` (404), `ConflictError` (409), `UnprocessableError` (422), `RateLimitError` (429, with
`retryAfterMs`), `ServerError` (5xx), `ConnectionError` and `TimeoutError` (no answer).

```ts
import { ConflictError } from '@upi-gateway/node';

try {
  await smartupi.orders.create({ amount: '499.00', client_order_id: '1042' });
} catch (error) {
  if (error instanceof ConflictError) {
    // client_order_id already used: fetch the existing order instead
  }
  throw error;
}
```

Reads, order create and refund create are retried on network errors, timeouts, 429 and 5xx with exponential
backoff and jitter (respecting `Retry-After`). Other 4xx answers are final. `orders.cancel` is never retried.
Every call accepts `{ signal }` to cancel it.

## Development

```bash
npx pnpm@10.34.9 --filter @upi-gateway/node build
npx pnpm@10.34.9 --filter @upi-gateway/node test
npx pnpm@10.34.9 --filter @upi-gateway/node typecheck
```

The webhook verifier is bundled from `packages/shared/src/webhook-signature.ts`, the same code the server signs
with. `apps/api/test/sdk.spec.ts` runs the SDK against the real API.
