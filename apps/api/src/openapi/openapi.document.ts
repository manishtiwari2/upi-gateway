import {
  createOrderSchema,
  createRefundSchema,
  errorResponseSchema,
  listOrdersQuerySchema,
  orderListResponseSchema,
  orderResponseSchema,
  refundListResponseSchema,
  refundResponseSchema,
  WEBHOOK_EVENTS,
  webhookPayloadSchema,
} from '@upi/shared';
import { WEBHOOK_SIGNATURE_HEADER } from '@upi/shared/dist/webhook-signature';
import { z } from 'zod';
import {
  createDocument,
  type ZodOpenApiOperationObject,
  type ZodOpenApiPathsObject,
  type ZodOpenApiResponseObject,
  type ZodOpenApiResponsesObject,
} from 'zod-openapi';

type ErrorCode = 400 | 401 | 403 | 404 | 409 | 422 | 429;

const ERROR_TEXT: Record<ErrorCode, string> = {
  400: 'Validation failed, a bad cursor, or a malformed `Idempotency-Key`.',
  401: 'Missing or wrong `X-Api-Key` / `X-Api-Secret`.',
  403: 'The merchant is suspended, or a live key is used before the account is approved.',
  404: 'Not found. Also returned for other merchants’ orders and refunds.',
  409: 'State conflict, e.g. `client_order_id` already used, or the order cannot change in its current state.',
  422: 'Business rule failed, e.g. plan limit reached, refund over the paid amount, or a reused key with a new body.',
  429: 'Too many requests. Wait the seconds in `Retry-After`, then retry with backoff.',
};

function errors(...codes: ErrorCode[]): ZodOpenApiResponsesObject {
  const responses: Record<string, ZodOpenApiResponseObject> = {};
  for (const code of [401, 403, ...codes, 429] as ErrorCode[]) {
    responses[String(code)] = {
      description: ERROR_TEXT[code],
      content: { 'application/json': { schema: errorResponseSchema } },
    };
  }
  return responses;
}

function json(description: string, schema: z.ZodType) {
  return { description, content: { 'application/json': { schema } } };
}

const orderRef = z.object({
  ref: z.string().meta({ description: 'Our `order_no`, or your `client_order_id`.', example: 'ORDK7Q2M4P9XW3RT5Y8' }),
});

const idempotencyHeader = z.object({
  'idempotency-key': z
    .string()
    .min(1)
    .max(255)
    .optional()
    .meta({
      description:
        'Optional. 1–255 printable characters, unique per request. Sending the same key and body again returns the ' +
        'first response with `Idempotent-Replayed: true` instead of creating a second order. The same key with a ' +
        'different body is a 422.',
      example: 'order-1042-attempt-1',
    }),
});

const replayedHeader = z.object({
  'Idempotent-Replayed': z
    .literal('true')
    .optional()
    .meta({ description: 'Present (`true`) when this response is a replay of an earlier request.' }),
});

const createOrder: ZodOpenApiOperationObject = {
  operationId: 'createOrder',
  tags: ['Orders'],
  summary: 'Create an order',
  description:
    'Creates an order and returns its `payment_url`. Redirect the customer there to pay. ' +
    'The result arrives by webhook (`order.paid`, `order.expired`) or by fetching the order.',
  requestParams: { header: idempotencyHeader },
  requestBody: { required: true, content: { 'application/json': { schema: createOrderSchema } } },
  responses: {
    '201': {
      ...json('The new order (or a replay of it, see `Idempotent-Replayed`).', orderResponseSchema),
      headers: replayedHeader,
    },
    ...errors(400, 409, 422),
  },
};

const listOrders: ZodOpenApiOperationObject = {
  operationId: 'listOrders',
  tags: ['Orders'],
  summary: 'List orders',
  description: 'Newest first. Cursor pagination: pass `next_cursor` from one page as `cursor` to get the next.',
  requestParams: { query: listOrdersQuerySchema },
  responses: { '200': json('One page of orders.', orderListResponseSchema), ...errors(400) },
};

const getOrder: ZodOpenApiOperationObject = {
  operationId: 'getOrder',
  tags: ['Orders'],
  summary: 'Get an order',
  requestParams: { path: orderRef },
  responses: { '200': json('The order.', orderResponseSchema), ...errors(404) },
};

const cancelOrder: ZodOpenApiOperationObject = {
  operationId: 'cancelOrder',
  tags: ['Orders'],
  summary: 'Cancel an order',
  description: 'Only a pending order without a submitted UTR can be cancelled. A cancelled order never changes again.',
  requestParams: { path: orderRef },
  responses: { '200': json('The cancelled order.', orderResponseSchema), ...errors(404, 409) },
};

const createRefund: ZodOpenApiOperationObject = {
  operationId: 'createRefund',
  tags: ['Refunds'],
  summary: 'Refund an order',
  description:
    'Live, paid gateway orders only. `client_refund_id` makes this safe to retry: the same value returns the same ' +
    'refund (200 with `Idempotent-Replayed: true`). The total of all refunds can never exceed the order amount. ' +
    'Limited to 30 requests per minute.',
  requestParams: { path: orderRef },
  requestBody: { required: true, content: { 'application/json': { schema: createRefundSchema } } },
  responses: {
    '201': json('The new refund. Its status is usually `pending` at first.', refundResponseSchema),
    '200': {
      ...json('This `client_refund_id` was already used: the existing refund.', refundResponseSchema),
      headers: replayedHeader,
    },
    ...errors(400, 404, 422),
  },
};

const listRefunds: ZodOpenApiOperationObject = {
  operationId: 'listRefunds',
  tags: ['Refunds'],
  summary: 'List refunds of an order',
  requestParams: { path: orderRef },
  responses: { '200': json('All refunds of the order.', refundListResponseSchema), ...errors(404) },
};

const getRefund: ZodOpenApiOperationObject = {
  operationId: 'getRefund',
  tags: ['Refunds'],
  summary: 'Get a refund',
  requestParams: { path: z.object({ id: z.string().meta({ description: 'The `refund_id`.' }) }) },
  responses: { '200': json('The refund.', refundResponseSchema), ...errors(404) },
};

const signatureHeader = z.object({
  'webhook-id': z
    .string()
    .meta({ description: 'The event id (same as `id` in the body). Same on every retry: use it to skip repeats.' }),
  'webhook-event': z.string().meta({ description: 'The event type, e.g. `order.paid`.' }),
  'webhook-timestamp': z.string().meta({ description: 'Unix seconds when this attempt was signed.' }),
  [WEBHOOK_SIGNATURE_HEADER]: z.string().meta({
    description:
      '`t=<unix seconds>,v1=<hex>`. `v1` = hex(HMAC-SHA256(secret, "<t>.<raw body>")) with your endpoint secret ' +
      '(`whsec_...`, used as shown). Reject when `t` is more than 5 minutes off. During a secret rotation there are ' +
      'two `v1=` values; one match is enough. Compare in constant time and use the raw body, not re-encoded JSON.',
    example: 't=1767225600,v1=5257a869e7ecebeda32affa62cdca3fa51cad7e77a0e56ff536d0ce8e108d8bd',
  }),
});

function webhookOperation(event: string): ZodOpenApiOperationObject {
  return {
    operationId: `webhook_${event.replace('.', '_')}`,
    tags: ['Webhooks'],
    summary: event,
    description:
      'Sent as a POST to your endpoint. Delivery is at least once: dedupe by the event `id`. ' +
      'Answer with any 2xx within 10 seconds; anything else is retried with backoff.',
    requestParams: { header: signatureHeader },
    requestBody: { required: true, content: { 'application/json': { schema: webhookPayloadSchema } } },
    responses: { '200': { description: 'Any 2xx tells us the event arrived.' } },
  };
}

const DESCRIPTION = `
The SmartUPI merchant API. Call it from your server only: never put the secret in a browser or app.

**Authentication.** Send both headers on every request: \`X-Api-Key\` (\`test_...\` or \`live_...\`) and
\`X-Api-Secret\` (\`sk_test_...\` or \`sk_live_...\`). Create keys in the dashboard; the secret is shown once.

**Sandbox and live.** \`test_\` keys work on sandbox orders: no real money moves and you can simulate the result
on the payment page. \`live_\` keys need an approved account and a verified owner email.

**Money.** Amounts are rupee strings with up to two decimals (\`"499"\`, \`"499.50"\`); responses always use two
decimals (\`"499.00"\`). Never send numbers. Currency is always INR.

**Retries.** Send an \`Idempotency-Key\` header when creating orders, and a unique \`client_refund_id\` when
creating refunds, so a retried request never creates a second one.

**Pagination.** \`GET /v1/orders\` returns \`{ data, next_cursor }\`; pass \`next_cursor\` as \`cursor\` until it is null.

**Rate limits.** Each API key may make a number of requests per minute set by the plan (Free 60, Starter 300,
Pro 1200); every answer carries \`X-RateLimit-Limit\` and \`X-RateLimit-Remaining\`. On top of that, 600 requests
per minute per IP address, and 30 refund creates per minute. Over a limit you get a 429 with \`Retry-After\`.

**Errors.** 400 validation, 401 bad credentials, 403 not allowed, 404 not found (also for other merchants' data),
409 state conflict, 422 business rule, 429 rate limit.

**Webhooks.** See the Webhooks section: every state change is POSTed to your endpoints, signed with
\`webhook-signature\`.
`.trim();

/** The OpenAPI 3.1 document for the API-key routes and webhooks. `serverUrl` is the API origin (no `/v1`). */
export function buildOpenApiDocument(serverUrl: string) {
  const paths: ZodOpenApiPathsObject = {
    '/v1/orders': { post: createOrder, get: listOrders },
    '/v1/orders/{ref}': { get: getOrder },
    '/v1/orders/{ref}/cancel': { post: cancelOrder },
    '/v1/orders/{ref}/refunds': { post: createRefund, get: listRefunds },
    '/v1/refunds/{id}': { get: getRefund },
  };

  const webhooks: ZodOpenApiPathsObject = {};
  for (const event of WEBHOOK_EVENTS) webhooks[event] = { post: webhookOperation(event) };

  return createDocument(
    {
      openapi: '3.1.0',
      info: { title: 'SmartUPI API', version: '1.0.0', description: DESCRIPTION },
      servers: [{ url: serverUrl.replace(/\/$/, '') }],
      security: [{ ApiKey: [], ApiSecret: [] }],
      tags: [
        { name: 'Orders', description: 'Create orders and follow their status.' },
        { name: 'Refunds', description: 'Refund paid gateway orders.' },
        { name: 'Webhooks', description: 'Events we POST to your endpoints.' },
      ],
      paths,
      webhooks,
      components: {
        securitySchemes: {
          ApiKey: { type: 'apiKey', in: 'header', name: 'X-Api-Key', description: '`test_...` or `live_...`' },
          ApiSecret: {
            type: 'apiKey',
            in: 'header',
            name: 'X-Api-Secret',
            description: '`sk_test_...` or `sk_live_...`',
          },
        },
      },
    },
    { reused: 'ref' },
  );
}
