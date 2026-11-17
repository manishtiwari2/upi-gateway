# SmartUPI integration guide

Take payments with SmartUPI in five steps: create an order on your server, send the customer to our payment page,
and let a signed webhook tell you the result. Start in the sandbox, where no real money moves, then switch keys to
go live. The full list of fields and errors is in the [API reference](/docs).

All examples use `https://api.example.com` as the API address. Use the API URL shown in your dashboard.

## Quick start

### 1. Get a sandbox key

Sign up, then open **Dashboard → API keys** and create a **sandbox** key. You get two values:

- `X-Api-Key`: `test_...` (the key id, safe to log)
- `X-Api-Secret`: `sk_test_...` (shown **once**; store it like a password)

Call the API from your server only. Never put the secret in a browser, a mobile app or a public repository.

### 2. Create an order

Amounts are **rupee strings** (`"499"` or `"499.50"`), never numbers. `client_order_id` is your own order id and
must be unique. Send an `Idempotency-Key` so a retried request never creates a second order.

**curl**

```bash
curl -X POST https://api.example.com/v1/orders \
  -H "X-Api-Key: $SMARTUPI_KEY" \
  -H "X-Api-Secret: $SMARTUPI_SECRET" \
  -H "Idempotency-Key: order-1042" \
  -H "Content-Type: application/json" \
  -d '{"amount": "499.00", "client_order_id": "1042", "customer_email": "asha@example.com"}'
```

**Node (18+)**

```js
const res = await fetch('https://api.example.com/v1/orders', {
  method: 'POST',
  headers: {
    'X-Api-Key': process.env.SMARTUPI_KEY,
    'X-Api-Secret': process.env.SMARTUPI_SECRET,
    'Idempotency-Key': `order-${orderId}`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({ amount: '499.00', client_order_id: String(orderId) }),
});
if (!res.ok) throw new Error(`SmartUPI ${res.status}: ${(await res.json()).message}`);
const order = await res.json();
```

**PHP**

```php
$ch = curl_init('https://api.example.com/v1/orders');
curl_setopt_array($ch, [
    CURLOPT_POST => true,
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_HTTPHEADER => [
        'X-Api-Key: ' . getenv('SMARTUPI_KEY'),
        'X-Api-Secret: ' . getenv('SMARTUPI_SECRET'),
        'Idempotency-Key: order-' . $orderId,
        'Content-Type: application/json',
    ],
    CURLOPT_POSTFIELDS => json_encode(['amount' => '499.00', 'client_order_id' => (string) $orderId]),
]);
$order = json_decode(curl_exec($ch), true);
$status = curl_getinfo($ch, CURLINFO_HTTP_CODE);
curl_close($ch);
if ($status !== 201) { throw new Exception('SmartUPI ' . $status . ': ' . ($order['message'] ?? '')); }
```

The answer (`201`) is the order. The fields you need now:

```json
{
  "order_no": "TSTK7Q2M4P9XW3RT5Y8",
  "client_order_id": "1042",
  "environment": "sandbox",
  "status": "pending",
  "amount": "499.00",
  "currency": "INR",
  "payment_url": "https://smartupi.example.com/pay/TSTK7Q2M4P9XW3RT5Y8",
  "expires_at": "2026-11-16T10:15:00.000Z"
}
```

Save `order_no` next to your own order. Sandbox order numbers start with `TST`, live ones with `ORD`.

### 3. Send the customer to `payment_url`

Redirect the customer (HTTP 302 or a link) to `payment_url`. The page shows a UPI QR code and app buttons, or the
payment gateway you connected. To bring the customer back afterwards, pass `redirect_url` (https only) when you
create the order; its domain must be in **Settings → Allowed redirect domains**.

The redirect back is for the customer's comfort only. **Never mark an order paid because the customer came back.**
Wait for the webhook (step 4) or read the order (`GET /v1/orders/{order_no}`).

### 4. Receive the webhook

In **Dashboard → Webhooks**, add an https endpoint for the sandbox and copy its secret (`whsec_...`, shown once).
We POST a JSON event to it for every change: `order.paid`, `order.expired`, `order.cancelled`,
`order.utr_submitted`, `order.utr_rejected`, `refund.created`, `refund.processed`, `refund.failed`.

```json
{
  "id": "evt_01JD...",
  "type": "order.paid",
  "api_version": "2026-11-01",
  "created_at": "2026-11-16T10:05:12.000Z",
  "environment": "sandbox",
  "data": { "order": { "order_no": "TSTK7Q2M4P9XW3RT5Y8", "status": "paid", "amount": "499.00", "...": "..." } }
}
```

Your endpoint must:

- answer any `2xx` within 10 seconds, then do the work (slow or failed answers are retried for about 2 days);
- skip events it has already handled (same `id`; the same event can arrive more than once);
- decide from `data.order.status`, not from the order in which events arrive.

### 5. Verify the signature

Every webhook carries `Webhook-Signature: t=<unix seconds>,v1=<hex>`, where
`v1 = hex(HMAC-SHA256(secret, "<t>." + raw body))`. Check it **before** you trust the body:

1. Use the raw request body exactly as received, not re-encoded JSON.
2. Reject the request if `t` is more than 5 minutes away from your clock.
3. Compare in constant time. During a secret rotation there are two `v1=` values; one match is enough.

**Node (Express)**

```js
import crypto from 'node:crypto';
import express from 'express';

function verify(rawBody, header, secret, toleranceSec = 300) {
  const parts = (header ?? '').split(',').map((part) => part.split('='));
  const t = parts.find(([key]) => key === 't')?.[1];
  const signatures = parts.filter(([key]) => key === 'v1').map(([, value]) => value);
  if (!t || !/^\d+$/.test(t) || Math.abs(Date.now() / 1000 - Number(t)) > toleranceSec) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${t}.`).update(rawBody).digest();
  return signatures.some((sig) => {
    const given = Buffer.from(sig, 'hex');
    return given.length === expected.length && crypto.timingSafeEqual(given, expected);
  });
}

const app = express();
app.post('/hooks/smartupi', express.raw({ type: 'application/json' }), (req, res) => {
  if (!verify(req.body, req.get('webhook-signature'), process.env.SMARTUPI_WEBHOOK_SECRET)) {
    return res.sendStatus(400);
  }
  const event = JSON.parse(req.body.toString('utf8'));
  res.sendStatus(200); // answer first ...
  void handleEvent(event); // ... then work: dedupe on event.id, update your order from event.data.order.status
});
```

**PHP**

```php
$raw    = file_get_contents('php://input');
$header = $_SERVER['HTTP_WEBHOOK_SIGNATURE'] ?? '';
$secret = getenv('SMARTUPI_WEBHOOK_SECRET');

$t = null; $sigs = [];
foreach (explode(',', $header) as $part) {
    [$k, $v] = array_pad(explode('=', $part, 2), 2, '');
    if ($k === 't') $t = $v;
    if ($k === 'v1') $sigs[] = $v;
}
$ok = false;
if ($t !== null && ctype_digit($t) && abs(time() - (int) $t) <= 300) {
    $expected = hash_hmac('sha256', $t . '.' . $raw, $secret);
    foreach ($sigs as $s) if (hash_equals($expected, $s)) $ok = true;
}
if (!$ok) { http_response_code(400); exit; }

$event = json_decode($raw, true);
http_response_code(200);
// Dedupe on $event['id'], then update your order from $event['data']['order']['status'].
```

### 6. Go live

When the sandbox flow works end to end, follow the [going-live checklist](#going-live-checklist) and swap the
sandbox key for a live one. The code stays the same.

## Testing in the sandbox

Sandbox orders (created with a `test_` key) never move real money and never reach live webhook endpoints.

- **Pay or expire an order.** Open the order's `payment_url`: the sandbox page has **Mark as paid** and
  **Mark as expired** buttons. They change the order exactly like a real payment would and send the matching
  webhook (`order.paid` or `order.expired`).
- **From a script.** The page uses a public sandbox-only endpoint you can also call:

  ```bash
  curl -X POST https://api.example.com/v1/checkout/TSTK7Q2M4P9XW3RT5Y8/simulate \
    -H "Content-Type: application/json" -d '{"outcome": "paid"}'
  ```

  `outcome` is `paid` or `expired`. It only works on pending sandbox orders (a live order answers 404).

- **Test your endpoint.** **Dashboard → Webhooks → Send test event** sends a signed `webhook.test` event.
- **See what was sent.** The webhook delivery log shows every event, every attempt, your endpoint's answer, and lets
  you resend an event.
- **Refunds** work on live gateway orders only; a sandbox order answers 422.

## Going-live checklist

- [ ] Your account is **approved** (Dashboard shows it) and the owner email is **verified**.
- [ ] A **payment account** is set up: a UPI ID, or your own PhonePe / Paytm / Razorpay / Cashfree merchant account.
- [ ] You created a **live** API key (`live_...` / `sk_live_...`) and stored the secret in your server's secret store.
- [ ] A **live** webhook endpoint is added (https), and its secret is in your server config.
- [ ] Your endpoint verifies the signature, rejects old timestamps, answers `2xx` fast and dedupes on the event `id`.
- [ ] You never mark an order paid from the customer's redirect alone.
- [ ] Every create request sends an `Idempotency-Key` (orders) or a unique `client_refund_id` (refunds).
- [ ] Your redirect domains are listed in **Settings**, if you use `redirect_url`.
- [ ] Errors are logged with the HTTP status and `message`, and 429 / 5xx are retried with backoff.
- [ ] You made one small real payment with the live key and saw the `order.paid` webhook arrive.

## Common errors

| Status | Example message                                                        | What to do                                                                                                      |
| ------ | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| 400    | `Validation failed` (see `errors[]` for each field)                    | Fix the field. Amounts must be strings like `"499.00"`.                                                         |
| 400    | `The redirect URL domain is not in your allowed domains.`              | Add the domain in Settings, or leave out `redirect_url`.                                                        |
| 401    | `Invalid API key or secret.`                                           | Send both headers; check for a sandbox/live mix-up or a revoked key.                                            |
| 403    | `Live API access requires an approved account.`                        | Wait for approval, or keep using the sandbox key.                                                               |
| 404    | `Order not found.`                                                     | Wrong `order_no` / `client_order_id`, or another environment's key.                                             |
| 409    | `client_order_id has already been used.`                               | Use a new id, or fetch the existing order.                                                                      |
| 409    | `Only pending orders can be cancelled. This order is paid.`            | Read the order; it already changed.                                                                             |
| 422    | `This Idempotency-Key was already used with a different request body.` | Use a new key for a new request.                                                                                |
| 422    | `Only paid orders can be refunded.`                                    | Refund only after `order.paid`.                                                                                 |
| 429    | `Too Many Requests`                                                    | Wait `Retry-After` seconds, then retry. Limits: per key by plan (60/300/1200 a minute) and 600 a minute per IP. |

Errors are JSON with a `message`. A key with the wrong prefix for the order's environment simply does not see that
order (404): sandbox and live data are fully separate.
