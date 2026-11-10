import type {
  CallbackResult,
  CheckoutSession,
  GatewayProvider,
  PaymentProvider,
  ProviderAccount,
  ProviderEvidence,
  ProviderOrder,
  ProviderRefundResult,
} from '../src/providers/payment-provider';

/**
 * In-memory stand-in for a gateway, used to test the provider-agnostic flow
 * (start checkout, status polling) without any HTTP. Never talks to a network.
 */
export class FakeProvider implements PaymentProvider {
  readonly allowsNewSession = true;

  constructor(readonly provider: GatewayProvider = 'RAZORPAY') {}

  calls = { create: 0, status: 0 };
  createDelayMs = 0;
  /** When set, createCheckout throws this (the message must never reach a client or log). */
  createError: Error | null = null;
  statusError: Error | null = null;
  /** How long a new session stays valid. Null = until the order expires. */
  sessionValidMs: number | null = 10 * 60_000;
  /** What checkStatus answers for an order. Default: still pending. */
  statusFor: (order: ProviderOrder) => Partial<ProviderEvidence> = () => ({ status: 'pending' });

  reset() {
    this.calls = { create: 0, status: 0 };
    this.createDelayMs = 0;
    this.createError = null;
    this.statusError = null;
    this.sessionValidMs = 10 * 60_000;
    this.statusFor = () => ({ status: 'pending' });
    this.refundCalls = [];
    this.checkRefundCalls = [];
    this.refundAnswer = () => ({ status: 'failed', providerRefundId: null, raw: {} });
    this.checkRefundAnswer = () => ({ status: 'failed', providerRefundId: null, raw: {} });
  }

  async createCheckout(order: ProviderOrder, _account: ProviderAccount): Promise<CheckoutSession> {
    this.calls.create += 1;
    const n = this.calls.create;
    if (this.createDelayMs) await new Promise((resolve) => setTimeout(resolve, this.createDelayMs));
    if (this.createError) throw this.createError;
    return {
      browser: { type: 'redirect', url: `https://pay.fake.test/session/${order.orderNo}/${n}` },
      internal: { providerOrderId: `po_${n}` },
      validUntil: this.sessionValidMs === null ? null : new Date(Date.now() + this.sessionValidMs),
    };
  }

  checkStatus(order: ProviderOrder, _account: ProviderAccount): Promise<ProviderEvidence> {
    this.calls.status += 1;
    if (this.statusError) return Promise.reject(this.statusError);
    return Promise.resolve({
      status: 'pending',
      orderNo: order.orderNo,
      amountPaise: order.amountPaise,
      currency: 'INR',
      providerTxnId: `fake_txn_${order.orderNo}`,
      occurredAt: new Date(),
      raw: { fake: true },
      ...this.statusFor(order),
    });
  }

  verifyCallback(): CallbackResult {
    return { authentic: false, orderNo: null };
  }

  /** Refund calls made, by our refund id. */
  refundCalls: string[] = [];
  checkRefundCalls: string[] = [];
  /** What `refund` / `checkRefund` answer. They may throw (an unknown outcome). Default: a clear failure. */
  refundAnswer: (id: string) => ProviderRefundResult = () => ({ status: 'failed', providerRefundId: null, raw: {} });
  checkRefundAnswer: (id: string) => ProviderRefundResult = () => ({
    status: 'failed',
    providerRefundId: null,
    raw: {},
  });

  async refund(_order: ProviderOrder, refund: { id: string }): Promise<ProviderRefundResult> {
    this.refundCalls.push(refund.id);
    await Promise.resolve(); // like a network call: a throwing answer becomes a rejection
    return this.refundAnswer(refund.id);
  }

  async checkRefund(_order: ProviderOrder, refund: { id: string }): Promise<ProviderRefundResult> {
    this.checkRefundCalls.push(refund.id);
    await Promise.resolve();
    return this.checkRefundAnswer(refund.id);
  }
}
