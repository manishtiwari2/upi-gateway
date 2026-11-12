/**
 * The credential fields each payment gateway needs, for the "add account" and "replace credentials" forms.
 * Mirrors providerCredentialSchemas in @upi/shared (which the API checks); kept here so the browser bundle does
 * not have to ship the validation library. Credentials are write-only: the API never sends them back.
 */
export interface CredentialField {
  name: string;
  label: string;
  secret: boolean;
  hint?: string;
}

export const GATEWAY_FIELDS: Record<string, CredentialField[]> = {
  phonepe_pg: [
    { name: 'client_id', label: 'Client ID', secret: false },
    { name: 'client_secret', label: 'Client secret', secret: true },
    { name: 'client_version', label: 'Client version', secret: false },
    { name: 'webhook_username', label: 'Webhook username', secret: false },
    { name: 'webhook_password', label: 'Webhook password', secret: true },
  ],
  paytm_pg: [
    { name: 'merchant_id', label: 'Merchant ID', secret: false },
    { name: 'merchant_key', label: 'Merchant key', secret: true, hint: 'Exactly 16 characters.' },
    { name: 'website', label: 'Website name', secret: false, hint: 'For example WEBSTAGING or DEFAULT.' },
  ],
  razorpay: [
    { name: 'key_id', label: 'Key ID', secret: false },
    { name: 'key_secret', label: 'Key secret', secret: true },
    { name: 'webhook_secret', label: 'Webhook secret', secret: true },
  ],
  cashfree: [
    { name: 'client_id', label: 'Client ID (App ID)', secret: false },
    { name: 'client_secret', label: 'Client secret', secret: true },
  ],
};

export const GATEWAYS = Object.keys(GATEWAY_FIELDS);

/** Event types a webhook endpoint can subscribe to (the same list the API accepts). */
export const WEBHOOK_EVENT_TYPES = [
  'order.paid',
  'order.expired',
  'order.cancelled',
  'order.utr_submitted',
  'order.utr_rejected',
  'refund.created',
  'refund.processed',
  'refund.failed',
] as const;
