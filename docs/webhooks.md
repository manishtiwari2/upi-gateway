# Webhooks (Phase 4)

The gateway tells a merchant's server when an order or refund changes, with a signed `POST` to the merchant's
endpoint. Delivery is **at least once**: an event can arrive more than once, and in any order.

## How it works

1. Every order or refund state change writes an **outbox row** in the same database transaction as the change
   (`WebhookEventsService.record`). No change without an event, no event without a change.
2. The **worker** process (`apps/api/src/worker.ts`) moves due rows onto a BullMQ queue (Redis), sends them, and
   records every attempt. The database decides what is still owed; Redis only carries nudges. If Redis loses its
   data, the rows are queued again.
3. A failed attempt is retried on a schedule. After the last retry the event is `failed`. The merchant can resend it.

Run the worker next to the API: `npx pnpm@10.34.9 --filter @upi/api dev:worker` (or `start:worker` after a build).
It needs `REDIS_URL` and `DATABASE_URL`. It has no HTTP port. The API process does not deliver anything.

## Endpoints (dashboard API, Bearer token, roles OWNER or DEVELOPER)

| Method | Path                                               | Purpose                                                        |
| ------ | -------------------------------------------------- | -------------------------------------------------------------- |
| POST   | `/v1/merchant/webhook-endpoints`                   | Create (max 5 per environment). The `secret` is shown **once** |
| GET    | `/v1/merchant/webhook-endpoints`                   | List (`?environment=`)                                         |
| GET    | `/v1/merchant/webhook-endpoints/:id`               | One endpoint                                                   |
| PATCH  | `/v1/merchant/webhook-endpoints/:id`               | Change `url`, `events`, `description`, `active`                |
| DELETE | `/v1/merchant/webhook-endpoints/:id`               | Delete (its events go with it)                                 |
| POST   | `/v1/merchant/webhook-endpoints/:id/rotate-secret` | New secret (shown once); the old one keeps signing for 24 h    |
| POST   | `/v1/merchant/webhook-endpoints/:id/test`          | Queue a `webhook.test` event to this endpoint only             |
| GET    | `/v1/merchant/webhook-events`                      | Delivery log (`endpoint`, `type`, `status`, `order`, paging)   |
| GET    | `/v1/merchant/webhook-events/:id`                  | One event with its payload and every attempt                   |
| POST   | `/v1/merchant/webhook-events/:id/resend`           | One more attempt of a `failed` or `delivered` event            |

An endpoint belongs to one environment (`live` or `sandbox`) and only receives that environment's events.
`events: []` (the default) means every event type.

## Event types

`order.paid`, `order.expired`, `order.cancelled`, `order.utr_submitted`, `order.utr_rejected`,
`refund.created`, `refund.processed`, `refund.failed`, plus `webhook.test` (only from the test button).
There is no `order.created`: an event is written only when something changes after creation.

`order.paid` also fires for a payment that arrives after expiry (inside the 24 h grace window). Compare `paid_at`
with `expires_at` if you need to tell them apart.

## Payload

```json
{
  "id": "evt_5f0c1f6e0b8a4a8f9c3d2e1b7a6c5d4e",
  "type": "order.paid",
  "api_version": "2026-11-01",
  "created_at": "2026-11-11T10:15:30.123Z",
  "environment": "sandbox",
  "data": {
    "order": {
      "order_no": "ORD_...",
      "client_order_id": "inv-1001",
      "status": "paid",
      "amount": "499.00",
      "currency": "INR",
      "paid_at": "2026-11-11T10:15:29.800Z",
      "expires_at": "2026-11-11T10:30:00.000Z"
    }
  }
}
```

`data.order` is the same shape as the order API returns (shortened above), taken at the moment of the change.
Refund events add `data.refund` (`refund_id`, `order_no`, `client_refund_id`, `amount`, `currency`, `status`,
`reason`, ...). Amounts are rupee strings. `webhook.test` has `data: { "message": "..." }`.

## Headers

| Header              | Value                                                            |
| ------------------- | ---------------------------------------------------------------- |
| `Content-Type`      | `application/json`                                               |
| `User-Agent`        | `UPI-Gateway-Webhooks/1.0`                                       |
| `Webhook-Id`        | The event id (`evt_...`). Same on every retry and resend         |
| `Webhook-Event`     | The event type                                                   |
| `Webhook-Timestamp` | Unix seconds when **this attempt** was signed                    |
| `Webhook-Signature` | `t=<unix seconds>,v1=<hex>` (two `v1=` while a rotation is open) |

The body bytes are identical on every attempt. Only the timestamp and signature are fresh.

## Verifying the signature

`v1 = hex(HMAC-SHA256(secret, "<t>." + rawBody))`. Use the secret exactly as shown (with its `whsec_` prefix).
**Use the raw request body**, before any JSON parsing or re-serialising. Reject the request if the timestamp is more
than 5 minutes from your clock. During a rotation any one `v1` matching is enough.

### Node

```js
// Inside this repo: import { verifyWebhookSignature } from '@upi/shared/dist/webhook-signature';
import express from 'express';
import { verifyWebhookSignature } from '@upi/shared/dist/webhook-signature';

const app = express();
app.post('/hooks/upi', express.raw({ type: 'application/json' }), (req, res) => {
  const raw = req.body.toString('utf8'); // exact bytes, not re-serialised JSON
  if (!verifyWebhookSignature(raw, req.headers, [process.env.WEBHOOK_SECRET], 300)) return res.sendStatus(400);

  const event = JSON.parse(raw);
  // 1. Dedupe on req.headers['webhook-id'] (store it; ignore repeats).
  // 2. Trust data.order.status, not the order of arrival.
  res.sendStatus(200); // any 2xx = delivered
});
```

During a secret rotation pass both secrets: `[newSecret, oldSecret]`.

### PHP

```php
$raw    = file_get_contents('php://input');
$header = $_SERVER['HTTP_WEBHOOK_SIGNATURE'] ?? '';
$secret = getenv('WEBHOOK_SECRET');

$t = null; $sigs = [];
foreach (explode(',', $header) as $part) {
    [$k, $v] = array_pad(explode('=', $part, 2), 2, '');
    if ($k === 't') $t = $v;
    if ($k === 'v1') $sigs[] = $v;
}
$ok = false;
if ($t !== null && ctype_digit($t) && abs(time() - (int)$t) <= 300) {
    $expected = hash_hmac('sha256', $t . '.' . $raw, $secret);
    foreach ($sigs as $s) if (hash_equals($expected, $s)) $ok = true;
}
if (!$ok) { http_response_code(400); exit; }
http_response_code(200);
```

## Retries

Success is any `2xx`. Anything else (other status, timeout after 10 s, connection or TLS error) is a failed attempt.
Redirects are **not** followed (a `3xx` is a failure). Only the first 2 KB of your answer is kept in the log.

| After failed attempt | Wait before the next |
| -------------------- | -------------------- |
| 1                    | 1 minute             |
| 2                    | 5 minutes            |
| 3                    | 30 minutes           |
| 4                    | 2 hours              |
| 5                    | 6 hours              |
| 6                    | 12 hours             |
| 7                    | 24 hours             |

That is 8 attempts in all, then the event is `failed`. Resend makes one extra attempt and does not start a new
cycle. An event for an endpoint that was turned off is marked `failed` (`endpoint_inactive`) without any request;
turn the endpoint on and resend it.

## At-least-once: what your server must do

- **Dedupe on `Webhook-Id`.** The same event can arrive twice (a retry after a slow answer, a resend, a worker
  restart).
- **No ordering.** `order.paid` can arrive before `order.utr_submitted`. Decide from `data.order.status`, and
  ignore an event that would move your own record backwards.
- **Answer fast** with a `2xx`, then do the work. Slow answers time out and are retried.
- **Never ship goods on the webhook alone if you can check:** you may also read the order with `GET /v1/orders/:ref`.

## Which URLs are allowed

The gateway refuses to call internal addresses (SSRF guard), both when you save the URL and again when it sends:

- `https` only, standard port 443, no username or password in the URL.
- Not `localhost`, not a name without a dot, not `.local`, `.internal`, `.localdomain`, `.home.arpa`.
- The name is resolved at send time and **every** address must be public. Loopback, private (10/8, 172.16/12,
  192.168/16), link-local (including the cloud metadata address 169.254.169.254), CGNAT, multicast, reserved and
  the IPv6 equivalents (including IPv4-mapped forms) are refused. The request goes to the address that was checked.
- Redirects are never followed.

## Local testing

Outside production only, set `WEBHOOK_ALLOW_INSECURE=true` for the API **and** the worker. It additionally allows
`http://`, any port and loopback addresses (`http://127.0.0.1:9000/hook`). Private ranges and the metadata address
stay blocked. It is ignored when `NODE_ENV=production`. Use a sandbox endpoint and the "send test event" route.

## Settings (worker and API, names only)

`REDIS_URL` (required by the worker), `WEBHOOK_ALLOW_INSECURE`, `WEBHOOK_WORKER_CONCURRENCY` (default 10),
`WEBHOOK_RETRY_SCHEDULE_SECONDS` (default `60,300,1800,7200,21600,43200,86400`), `WEBHOOK_QUEUE_NAME`,
`WEBHOOK_TIMEOUT_MS` (default 10000), `WEBHOOK_RELAY_INTERVAL_MS` (default 2000), `WEBHOOK_CLAIM_LEASE_MS`
(default 60000).

## Retention

A daily job in the worker (03:17 server time) deletes `delivered` events and their attempts after 30 days and
`failed` events after 90 days, 1000 rows at a time. `pending` events are never deleted. Secrets are never logged
or stored in the log.

## Scheduled jobs

Order expiry, provider polling and refund reconciliation (`@Interval` jobs) still run inside the API process.
Moving them into the worker is a Phase 6 follow-up. Only the daily webhook cleanup runs in the worker today.
