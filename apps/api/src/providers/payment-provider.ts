import { Injectable } from '@nestjs/common';
import type { Provider } from '@prisma/client';
import type { GatewayCheckoutAction } from '@upi/shared';

/** Providers that take payments through an official gateway (everything except manual UPI). */
export type GatewayProvider = Exclude<Provider, 'MANUAL_UPI'>;

/**
 * Normalized proof from a provider that a payment happened (or not). Providers
 * build this from a verified callback or a status API response. Anything the
 * provider does not state clearly must map to `status: 'pending'`.
 */
export interface ProviderEvidence {
  status: 'paid' | 'pending' | 'failed';
  /** Our order number, echoed by the provider. */
  orderNo: string;
  amountPaise: bigint;
  /** Currency as reported by the provider, e.g. "INR". */
  currency: string;
  providerTxnId: string;
  /** Bank UTR / RRN, when the provider returns one. */
  utr?: string;
  /** When the provider says the payment happened. Null means unknown, so it cannot mark an order paid. */
  occurredAt: Date | null;
  /** The provider payload, already stripped of credentials and signatures. */
  raw: unknown;
  /**
   * Further successful payments of the same order (the customer paid twice). Each is applied after this one, so a
   * second provider transaction on a paid order is recorded as a duplicate payment for the merchant to refund.
   */
  others?: ProviderEvidence[];
}

/** Decrypted account details handed to a provider for one call. Never log this. */
export interface ProviderAccount {
  id: string;
  testMode: boolean;
  /** Provider credentials (decrypted just before the call). */
  credentials: Record<string, string>;
  /** The public URL the provider should call back, for providers that take it per request. */
  callbackUrl: string;
}

/** What a provider needs to know about our order. */
export interface ProviderOrder {
  orderNo: string;
  amountPaise: bigint;
  createdAt: Date;
  expiresAt: Date;
  /** The merchant's name, for providers whose payment page shows a business name. Only set when a checkout is created. */
  merchantName?: string;
  customer: { name: string | null; email: string | null; mobile: string | null };
  /** Where the provider sends the customer back to, e.g. `${PUBLIC_WEB_URL}/pay/ORD…?returned=1`. */
  returnUrl: string;
  /** Provider-side ids saved when the checkout was created (see `CheckoutSession.internal`). */
  internal: Record<string, string>;
  providerTxnId: string | null;
}

/**
 * What the browser needs to start paying. Contains no credentials. A script
 * variant (provider JS checkout) exists only where a provider's docs require it (Cashfree).
 */
export type BrowserCheckout = GatewayCheckoutAction;

export interface CheckoutSession {
  browser: BrowserCheckout;
  /** Provider ids we keep server-side (never sent to the browser). */
  internal: Record<string, string>;
  /** After this time the session cannot be reused and a new one is needed. */
  validUntil: Date | null;
}

export interface CallbackResult {
  /** The signature or equivalent proof of origin checked out. */
  authentic: boolean;
  /**
   * Our order number named by a payment callback, or null for anything else
   * (refund events, unreadable bodies). The callback's own claims are never
   * used as proof: the order is confirmed with `checkStatus` instead.
   */
  orderNo: string | null;
  /**
   * For providers whose callback names the provider's own order id instead of ours: the key and value we saved in
   * `CheckoutSession.internal`. The callback service finds our order by it (only within the account the callback
   * was verified for). Use only with values taken from verified data.
   */
  internalRef?: { key: string; value: string };
  /**
   * True when the callback is the customer's own browser (a form POST from the gateway): the answer must send
   * the browser back to the pay page instead of returning JSON.
   */
  browserRedirect?: boolean;
}

export interface ProviderRefundRequest {
  /** Our refund id, sent as the merchant's refund reference so retries are safe. */
  id: string;
  amountPaise: bigint;
  reason: string | null;
}

export interface ProviderRefundResult {
  /**
   * `failed` must mean the provider says THIS refund was refused or did not happen, never "the request was
   * rejected for some other reason" (duplicate, already in progress, bad credentials, outage). Anything unclear is
   * `pending`, or an error is thrown.
   */
  status: 'processed' | 'pending' | 'failed';
  /**
   * Set by `checkRefund` ONLY when the provider positively answers "no such refund" (a 404 or a documented
   * "record not found" code). An outage, a throttle or a refusal is not "not found". A refund may be sent again
   * only after such an answer.
   */
  notFound?: boolean;
  providerRefundId: string | null;
  raw: unknown;
}

export interface PaymentProvider {
  readonly provider: GatewayProvider;
  /**
   * Whether a second checkout session may be created for the same order after
   * the first lapsed. False when the provider rejects a repeated merchant order
   * id (the customer then needs a new payment link).
   */
  readonly allowsNewSession: boolean;
  /** One call only, no automatic retries: a retry could create a second payment session. */
  createCheckout(order: ProviderOrder, account: ProviderAccount): Promise<CheckoutSession>;
  /** Asks the provider for the order's state. Errors and unknown states return `pending`. */
  checkStatus(order: ProviderOrder, account: ProviderAccount): Promise<ProviderEvidence>;
  /** Checks that a callback really came from the provider. Never throws on bad input. */
  verifyCallback(
    rawBody: Buffer,
    headers: Record<string, string | undefined>,
    account: ProviderAccount,
  ): CallbackResult;
  refund(order: ProviderOrder, refund: ProviderRefundRequest, account: ProviderAccount): Promise<ProviderRefundResult>;
  checkRefund(
    order: ProviderOrder,
    refund: ProviderRefundRequest,
    account: ProviderAccount,
  ): Promise<ProviderRefundResult>;
}

/** Looks up the implementation for a provider. Each provider registers itself when the app starts. */
@Injectable()
export class ProviderRegistry {
  private readonly providers = new Map<GatewayProvider, PaymentProvider>();

  register(provider: PaymentProvider): void {
    this.providers.set(provider.provider, provider);
  }

  get(provider: Provider): PaymentProvider | null {
    return provider === 'MANUAL_UPI' ? null : (this.providers.get(provider) ?? null);
  }
}
