// A tiny stand-in for PhonePe's server APIs, used only by the e2e run. The API
// is pointed here through PHONEPE_API_BASE_URL / PHONEPE_AUTH_URL (ignored in
// production). Shapes follow PhonePe's Standard Checkout v2 docs. The hosted
// payment page the browser visits is mocked in the test with route interception.
import { createServer } from 'node:http';

const port = Number(process.env.MOCK_PHONEPE_PORT ?? 4200);
/** merchantOrderId -> { orderId, amount, state, txnId, timestamp } */
const orders = new Map();
let counter = 0;

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://localhost:${port}`);
  const path = url.pathname;

  if (path === '/health') return send(res, 200, { ok: true });

  if (req.method === 'POST' && path === '/v1/oauth/token') {
    await readBody(req);
    const now = Math.floor(Date.now() / 1000);
    return send(res, 200, {
      access_token: 'e2e-token',
      issued_at: now,
      expires_at: now + 3600,
      token_type: 'O-Bearer',
    });
  }

  if (req.headers.authorization !== 'O-Bearer e2e-token' && path !== '/_test/complete') {
    if (!path.startsWith('/_test/')) return send(res, 401, { code: 'UNAUTHORIZED' });
  }

  if (req.method === 'POST' && path === '/checkout/v2/pay') {
    const body = JSON.parse(await readBody(req));
    counter += 1;
    const order = { orderId: `OMO_E2E_${counter}`, amount: body.amount, state: 'PENDING', txnId: '', timestamp: 0 };
    orders.set(body.merchantOrderId, order);
    return send(res, 200, {
      orderId: order.orderId,
      state: 'PENDING',
      expireAt: Date.now() + body.expireAfter * 1000,
      redirectUrl: `https://mercury-uat.phonepe.com/transact/uat_v2?token=${body.merchantOrderId}`,
    });
  }

  const status = /^\/checkout\/v2\/order\/([^/]+)\/status$/.exec(path);
  if (req.method === 'GET' && status) {
    const order = orders.get(decodeURIComponent(status[1]));
    if (!order) return send(res, 404, { code: 'INVALID_MERCHANT_ORDER_ID' });
    const attempts =
      order.state === 'COMPLETED'
        ? [
            {
              paymentMode: 'UPI_INTENT',
              transactionId: order.txnId,
              timestamp: order.timestamp,
              amount: order.amount,
              state: 'COMPLETED',
              rail: { type: 'UPI', utr: '412345678901' },
            },
          ]
        : [];
    return send(res, 200, {
      orderId: order.orderId,
      state: order.state,
      amount: order.amount,
      expireAt: Date.now() + 600_000,
      paymentDetails: attempts,
    });
  }

  // Test control: the customer "paid" at PhonePe.
  const complete = /^\/_test\/complete\/([^/]+)$/.exec(path);
  if (req.method === 'POST' && complete) {
    const orderNo = decodeURIComponent(complete[1]);
    const order = orders.get(orderNo);
    if (!order) return send(res, 404, { error: 'unknown order' });
    order.state = 'COMPLETED';
    order.txnId = `OM_E2E_${orderNo}`;
    order.timestamp = Date.now();
    return send(res, 200, { ok: true });
  }

  return send(res, 404, { code: 'NOT_FOUND' });
}).listen(port, () => process.stdout.write(`mock PhonePe listening on ${port}\n`));
