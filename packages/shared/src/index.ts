import { z } from 'zod';
import { orderResponseSchema, refundResponseSchema } from './responses';

export * from './responses';

const RUPEES_RE = /^\d+(\.\d{1,2})?$/;

/** Money is always integer paise. Never use floats for amounts. */
export function rupeesToPaise(rupees: string): bigint {
  if (!RUPEES_RE.test(rupees)) {
    throw new Error(`Invalid rupee amount: ${rupees}`);
  }
  const [whole, fraction = ''] = rupees.split('.');
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
}

/** 49900n -> "499.00" (no currency symbol; for APIs and UPI `am`). */
export function paiseToRupees(paise: bigint): string {
  const sign = paise < 0n ? '-' : '';
  const abs = paise < 0n ? -paise : paise;
  return `${sign}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
}

/** 49900n -> "₹499.00" (for display). */
export function formatPaise(paise: bigint): string {
  const rupees = paiseToRupees(paise);
  return rupees.startsWith('-') ? `-₹${rupees.slice(1)}` : `₹${rupees}`;
}

export const MIN_ORDER_PAISE = 100n; // ₹1
export const MAX_ORDER_PAISE = 10_000_000n; // ₹1,00,000

const rupeeAmount = z.string().regex(RUPEES_RE, 'Amount must be a string like "499" or "499.50"');

// ── Auth ──────────────────────────────────────────────────────────────────────
export const signupSchema = z.object({
  name: z.string().trim().min(1).max(100),
  business_name: z.string().trim().min(1).max(150),
  email: z.string().trim().toLowerCase().email().max(255),
  password: z.string().min(10, 'Password must be at least 10 characters').max(200),
});
export type SignupInput = z.infer<typeof signupSchema>;

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(255),
  password: z.string().min(1).max(200),
});
export type LoginInput = z.infer<typeof loginSchema>;

export const changePasswordSchema = z.object({
  current_password: z.string().min(1).max(200),
  new_password: z.string().min(10, 'Password must be at least 10 characters').max(200),
});
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;

/** One-time link tokens are 32 random bytes, base64url (43 characters). The cap only stops absurd input. */
const linkToken = z.string().trim().min(20).max(200);

export const verifyEmailSchema = z.object({ token: linkToken });
export type VerifyEmailInput = z.infer<typeof verifyEmailSchema>;

export const forgotPasswordSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(255),
});
export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>;

export const resetPasswordSchema = z.object({
  token: linkToken,
  new_password: z.string().min(10, 'Password must be at least 10 characters').max(200),
});
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;

/** A 6-digit authenticator code, or a recovery code like ABCDE-FGHJK. Which one is decided by its shape. */
const secondFactorCode = z.string().trim().min(6).max(20);

export const twoFactorConfirmSchema = z.object({
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'Enter the 6-digit code'),
});
export type TwoFactorConfirmInput = z.infer<typeof twoFactorConfirmSchema>;

export const twoFactorChallengeSchema = z.object({
  challenge_token: linkToken,
  code: secondFactorCode,
});
export type TwoFactorChallengeInput = z.infer<typeof twoFactorChallengeSchema>;

export const twoFactorDisableSchema = z.object({
  password: z.string().min(1).max(200),
  code: secondFactorCode,
});
export type TwoFactorDisableInput = z.infer<typeof twoFactorDisableSchema>;

// ── Plans and the admin panel ─────────────────────────────────────────────────
export const PLAN_IDS = ['free', 'starter', 'pro'] as const;
export type PlanId = (typeof PLAN_IDS)[number];

/** A plan as the public pricing page shows it (GET /v1/plans). The numbers come from the API's plans.ts. */
export interface PublicPlan {
  id: PlanId;
  name: string;
  limits: {
    live_orders_per_month: number;
    webhook_endpoints: number;
    team_members: number;
    payment_accounts: number;
  };
}

export const changePlanSchema = z.object({ plan: z.enum(PLAN_IDS), reason: z.string().trim().min(1).max(500) });
export type ChangePlanInput = z.infer<typeof changePlanSchema>;

/** Approving or suspending a merchant needs a written reason: it goes to the audit log. */
export const adminReasonSchema = z.object({ reason: z.string().trim().min(1).max(500) });
export type AdminReasonInput = z.infer<typeof adminReasonSchema>;

export const MERCHANT_STATUS_FILTERS = ['pending_review', 'active', 'suspended'] as const;

export const adminMerchantsQuerySchema = z.object({
  status: z.enum(MERCHANT_STATUS_FILTERS).optional(),
  /** Matches the business name, the id, or an owner's email. */
  q: z.string().trim().min(1).max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().uuid().optional(),
});
export type AdminMerchantsQuery = z.infer<typeof adminMerchantsQuerySchema>;

export const adminAuditQuerySchema = z.object({
  /** Exact action (`merchant.approve`) or a prefix ending in a dot (`team.`). */
  action: z.string().trim().min(1).max(64).optional(),
  target_type: z.string().trim().min(1).max(64).optional(),
  target_id: z.string().trim().min(1).max(64).optional(),
  /** Part of the actor's email. */
  actor: z.string().trim().min(1).max(100).optional(),
  from: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-11-12')
    .optional(),
  to: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-11-12')
    .optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().uuid().optional(),
});
export type AdminAuditQuery = z.infer<typeof adminAuditQuerySchema>;

// ── Team ──────────────────────────────────────────────────────────────────────
export const MEMBER_ROLES = ['owner', 'developer', 'support'] as const;
export type MemberRoleValue = (typeof MEMBER_ROLES)[number];

export const inviteMemberSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(255),
  role: z.enum(MEMBER_ROLES),
});
export type InviteMemberInput = z.infer<typeof inviteMemberSchema>;

export const changeRoleSchema = z.object({ role: z.enum(MEMBER_ROLES) });
export type ChangeRoleInput = z.infer<typeof changeRoleSchema>;

/** `name` and `password` are only for people who do not have an account yet. */
export const acceptInviteSchema = z.object({
  token: linkToken,
  name: z.string().trim().min(1).max(100).optional(),
  password: z.string().min(10, 'Password must be at least 10 characters').max(200).optional(),
});
export type AcceptInviteInput = z.infer<typeof acceptInviteSchema>;

export const updateProfileSchema = z.object({ name: z.string().trim().min(1).max(100) });
export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;

export const switchMerchantSchema = z.object({ merchant_id: z.string().uuid() });
export type SwitchMerchantInput = z.infer<typeof switchMerchantSchema>;

// ── Merchant ──────────────────────────────────────────────────────────────────
const domain = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^(?=.{1,253}$)([a-z0-9-]{1,63}\.)+[a-z]{2,63}$/, 'Must be a domain like shop.example.com');

export const merchantSettingsSchema = z
  .object({
    /** Business name. Owners only (checked in the API). */
    name: z.string().trim().min(1).max(150).optional(),
    rotation_mode: z.enum(['random', 'default_first']).optional(),
    allowed_redirect_domains: z.array(domain).max(20).optional(),
  })
  .strict();
export type MerchantSettingsInput = z.infer<typeof merchantSettingsSchema>;

export const createApiKeySchema = z.object({
  environment: z.enum(['live', 'sandbox']),
});
export type CreateApiKeyInput = z.infer<typeof createApiKeySchema>;

// ── Payment accounts (Phase 1: manual UPI only) ───────────────────────────────
export const UPI_ID_RE = /^[a-zA-Z0-9._-]{2,256}@[a-zA-Z][a-zA-Z0-9]{1,63}$/;

/** Providers that use an official gateway instead of a plain UPI ID. */
export const GATEWAY_PROVIDERS = ['phonepe_pg', 'paytm_pg', 'razorpay', 'cashfree'] as const;
export type GatewayProviderValue = (typeof GATEWAY_PROVIDERS)[number];

const credential = z.string().trim().min(1).max(256);

/**
 * Credential fields per gateway. They are write-only: encrypted on save and
 * never returned by the API. Each provider milestone checks these against the
 * provider's official docs.
 */
export const providerCredentialSchemas = {
  phonepe_pg: z
    .object({
      client_id: credential,
      client_secret: credential,
      client_version: credential,
      webhook_username: credential,
      webhook_password: credential,
    })
    .strict(),
  paytm_pg: z
    .object({
      merchant_id: credential,
      merchant_key: z.string().trim().length(16, 'Paytm merchant keys are 16 characters'),
      website: credential,
    })
    .strict(),
  razorpay: z
    .object({
      key_id: credential,
      key_secret: credential,
      webhook_secret: credential,
    })
    .strict(),
  cashfree: z
    .object({
      client_id: credential,
      client_secret: credential,
    })
    .strict(),
} as const satisfies Record<GatewayProviderValue, z.ZodType>;

/** Which credential field holds the public identifier we show (last 4 characters only). */
export const CREDENTIAL_IDENTIFIER_FIELD: Record<GatewayProviderValue, string> = {
  phonepe_pg: 'client_id',
  paytm_pg: 'merchant_id',
  razorpay: 'key_id',
  cashfree: 'client_id',
};

const accountBase = {
  label: z.string().trim().min(1).max(100),
  daily_limit: rupeeAmount.nullable().optional(),
  is_default: z.boolean().optional(),
};

const gatewayAccount = <P extends GatewayProviderValue>(provider: P) =>
  z.object({
    ...accountBase,
    provider: z.literal(provider),
    credentials: providerCredentialSchemas[provider],
    test_mode: z.boolean().optional(),
  });

export const createPaymentAccountSchema = z.discriminatedUnion('provider', [
  z.object({
    ...accountBase,
    provider: z.literal('manual_upi'),
    upi_id: z.string().trim().regex(UPI_ID_RE, 'Invalid UPI ID'),
    payee_name: z.string().trim().min(1).max(100),
  }),
  gatewayAccount('phonepe_pg'),
  gatewayAccount('paytm_pg'),
  gatewayAccount('razorpay'),
  gatewayAccount('cashfree'),
]);
export type CreatePaymentAccountInput = z.infer<typeof createPaymentAccountSchema>;

export const updatePaymentAccountSchema = z
  .object({
    label: z.string().trim().min(1).max(100).optional(),
    daily_limit: rupeeAmount.nullable().optional(),
    is_default: z.literal(true).optional(),
    active: z.boolean().optional(),
    /** Gateway accounts only: replaces ALL credentials (checked against the account's provider). */
    credentials: z.record(z.string(), z.string()).optional(),
    /** Gateway accounts only. */
    test_mode: z.boolean().optional(),
  })
  .strict();
export type UpdatePaymentAccountInput = z.infer<typeof updatePaymentAccountSchema>;

// ── Orders ────────────────────────────────────────────────────────────────────
/** Request body for POST /v1/orders (amount in rupees as a string, e.g. "499.00"). */
export const createOrderSchema = z.object({
  // Zod still runs refinements after a regex failure, so skip the range
  // check for badly formatted values (the regex already reported them).
  amount: rupeeAmount.refine((value) => {
    if (!RUPEES_RE.test(value)) return true;
    const paise = rupeesToPaise(value);
    return paise >= MIN_ORDER_PAISE && paise <= MAX_ORDER_PAISE;
  }, 'Amount must be between 1.00 and 100000.00'),
  client_order_id: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9_-]+$/),
  payment_account_id: z.string().uuid().optional(),
  customer_name: z.string().trim().max(100).optional(),
  customer_email: z.string().trim().email().max(255).optional(),
  customer_mobile: z
    .string()
    .trim()
    .regex(/^\+?[0-9]{7,15}$/, 'Invalid mobile number')
    .optional(),
  note: z.string().trim().max(50).optional(),
  redirect_url: z.string().url().startsWith('https://', 'Redirect URL must use https').max(500).optional(),
});
export type CreateOrderInput = z.infer<typeof createOrderSchema>;

/**
 * Request body for POST /v1/orders/:orderNo/refunds. `client_refund_id` is the merchant's own reference: sending
 * the same one again returns the same refund instead of creating a second one.
 */
export const createRefundSchema = z.object({
  amount: rupeeAmount.refine((value) => {
    if (!RUPEES_RE.test(value)) return true;
    const paise = rupeesToPaise(value);
    return paise > 0n && paise <= MAX_ORDER_PAISE;
  }, 'Amount must be greater than 0 and at most 100000.00'),
  client_refund_id: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9_-]+$/),
  reason: z.string().trim().min(1).max(100).optional(),
});
export type CreateRefundInput = z.infer<typeof createRefundSchema>;

export const ORDER_STATUSES = ['pending', 'paid', 'expired', 'cancelled'] as const;
export type OrderStatusValue = (typeof ORDER_STATUSES)[number];

export const listOrdersQuerySchema = z.object({
  status: z.enum(ORDER_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().uuid().optional(),
});
export type ListOrdersQuery = z.infer<typeof listOrdersQuerySchema>;

/** An IST calendar date, YYYY-MM-DD. */
const istDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-11-12')
  .refine((value) => !Number.isNaN(Date.parse(value + 'T00:00:00Z')), 'Not a real date');

export const merchantOrdersQuerySchema = listOrdersQuerySchema.extend({
  environment: z.enum(['live', 'sandbox']).default('live'),
  /** Matches our order number, the merchant's own order id (start of it), or an exact UTR. */
  q: z.string().trim().min(1).max(64).optional(),
  /** Orders created from this IST date (inclusive) ... */
  from: istDate.optional(),
  /** ... to this IST date (inclusive). */
  to: istDate.optional(),
  awaiting_review: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
});
export type MerchantOrdersQuery = z.infer<typeof merchantOrdersQuerySchema>;

/** For dashboard routes that only need to know which environment to look in. */
export const environmentQuerySchema = z.object({ environment: z.enum(['live', 'sandbox']).default('live') });
export type EnvironmentQuery = z.infer<typeof environmentQuerySchema>;

// ── Checkout and manual UTR review ───────────────────────────────────────────
/** UPI reference (RRN/UTR) shown in the payer's app: 12 digits. */
export const UTR_RE = /^\d{12}$/;
export const MAX_UTR_ATTEMPTS = 3;

/** Strips spaces and dashes people copy from their UPI app. */
export function normalizeUtr(value: string): string {
  return value.replace(/[\s-]/g, '');
}

const utr = z
  .string()
  .max(40)
  .transform(normalizeUtr)
  .refine((value) => UTR_RE.test(value), 'UTR must be the 12-digit reference shown in your UPI app');

export const submitUtrSchema = z.object({ utr });
export type SubmitUtrInput = z.infer<typeof submitUtrSchema>;

export const approveUtrSchema = z.object({
  utr,
  amount_received: rupeeAmount,
});
export type ApproveUtrInput = z.infer<typeof approveUtrSchema>;

export const rejectUtrSchema = z.object({
  reason: z.string().trim().min(1).max(200),
});
export type RejectUtrInput = z.infer<typeof rejectUtrSchema>;

export const simulatePaymentSchema = z.object({
  outcome: z.enum(['paid', 'expired']),
});
export type SimulatePaymentInput = z.infer<typeof simulatePaymentSchema>;

/**
 * How the browser starts a gateway payment. Never holds credentials.
 * `cashfree_sdk`: the page loads Cashfree's own script and opens its checkout with the payment session id
 * (Cashfree offers no redirect or form for orders). The session id is meant for the browser.
 */
export type GatewayCheckoutAction =
  | { type: 'redirect'; url: string }
  | { type: 'form'; action: string; method: 'POST'; fields: Record<string, string> }
  | { type: 'cashfree_sdk'; mode: 'sandbox' | 'production'; payment_session_id: string };

/** Response of POST /v1/checkout/:orderNo/start. */
export interface StartCheckoutResponse {
  checkout: GatewayCheckoutAction;
}

/** Public data the /pay page needs. Holds nothing private about the customer. */
export interface CheckoutView {
  /** `upi_qr`: QR / UPI app / UTR (manual UPI and sandbox). `gateway`: pay on the provider's hosted page. */
  payment_method: 'upi_qr' | 'gateway';
  /** Customer-facing gateway name, e.g. "PhonePe". Null unless `payment_method` is `gateway`. */
  provider_name: string | null;
  order_no: string;
  status: OrderStatusValue;
  environment: 'live' | 'sandbox';
  amount: string;
  currency: 'INR';
  merchant_name: string;
  payee_name: string | null;
  upi_intent: string | null;
  expires_at: string;
  paid_at: string | null;
  /** Only set once the order is paid, so the page can send the customer back. */
  redirect_url: string | null;
  utr: {
    enabled: boolean;
    submitted: boolean;
    attempts_left: number;
    review_note: string | null;
  };
}

// ── Webhooks ──────────────────────────────────────────────────────────────────
/** Event types a merchant can subscribe to. Only state changes: there is no `order.created`. */
export const WEBHOOK_EVENTS = [
  'order.paid',
  'order.expired',
  'order.cancelled',
  'order.utr_submitted',
  'order.utr_rejected',
  'refund.created',
  'refund.processed',
  'refund.failed',
] as const;

export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

/** Sent only to one endpoint when the merchant presses "send test event". Not subscribable. */
export const WEBHOOK_TEST_EVENT = 'webhook.test';

export const WEBHOOK_API_VERSION = '2026-11-01';

/**
 * The JSON body of every webhook. `data.order` / `data.refund` are the same shapes the public API returns
 * (`toOrderResponse` / `toRefundResponse`) taken at the moment the event happened.
 */
export interface WebhookPayload {
  id: string;
  type: WebhookEvent | typeof WEBHOOK_TEST_EVENT;
  api_version: typeof WEBHOOK_API_VERSION;
  created_at: string;
  environment: 'live' | 'sandbox';
  data: { order?: Record<string, unknown>; refund?: Record<string, unknown>; message?: string };
}

/** The same body as a schema, for the OpenAPI document (dates as ISO strings, order/refund fully typed). */
export const webhookPayloadSchema = z
  .object({
    id: z.string().meta({ description: 'Event id. The same event can arrive more than once: use it to skip repeats.' }),
    type: z.enum([...WEBHOOK_EVENTS, WEBHOOK_TEST_EVENT]),
    api_version: z.literal(WEBHOOK_API_VERSION),
    created_at: z.iso.datetime({ offset: true }),
    environment: z.enum(['live', 'sandbox']),
    data: z.object({
      order: orderResponseSchema.optional().meta({ description: 'The order at the moment of the event.' }),
      refund: refundResponseSchema.optional().meta({ description: 'Only on refund.* events.' }),
      message: z.string().optional().meta({ description: 'Only on webhook.test.' }),
    }),
  })
  .meta({ id: 'WebhookPayload' });

/** At most this many endpoints per merchant and environment. */
export const MAX_WEBHOOK_ENDPOINTS = 5;
/** After a secret rotation the old secret keeps signing (a second `v1=`) for this long. */
export const WEBHOOK_SECRET_OVERLAP_HOURS = 24;

const webhookUrl = z.string().trim().min(1).max(2048);
const webhookEventList = z
  .array(z.enum(WEBHOOK_EVENTS))
  .max(WEBHOOK_EVENTS.length)
  .transform((events) => [...new Set(events)]);

export const createWebhookEndpointSchema = z.object({
  url: webhookUrl,
  environment: z.enum(['live', 'sandbox']).default('live'),
  /** Event types to receive. Empty or missing = every event. */
  events: webhookEventList.default([]),
  description: z.string().trim().max(200).optional(),
});
export type CreateWebhookEndpointInput = z.infer<typeof createWebhookEndpointSchema>;

export const updateWebhookEndpointSchema = z
  .object({
    url: webhookUrl.optional(),
    events: webhookEventList.optional(),
    description: z.string().trim().max(200).nullable().optional(),
    active: z.boolean().optional(),
  })
  .refine((value) => Object.values(value).some((field) => field !== undefined), {
    message: 'Send at least one field to change.',
  });
export type UpdateWebhookEndpointInput = z.infer<typeof updateWebhookEndpointSchema>;

export const WEBHOOK_EVENT_STATUSES = ['pending', 'delivered', 'failed'] as const;

export const listWebhookEventsQuerySchema = z.object({
  environment: z.enum(['live', 'sandbox']).optional(),
  endpoint: z.string().uuid().optional(),
  type: z.enum([...WEBHOOK_EVENTS, WEBHOOK_TEST_EVENT]).optional(),
  status: z.enum(WEBHOOK_EVENT_STATUSES).optional(),
  /** An order_no. */
  order: z.string().trim().min(1).max(64).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().uuid().optional(),
});
export type ListWebhookEventsQuery = z.infer<typeof listWebhookEventsQuerySchema>;
