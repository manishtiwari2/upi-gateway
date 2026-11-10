import {
  BadGatewayException,
  ConflictException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Order, PaymentAccount, Prisma } from '@prisma/client';
import { CredentialsCipher } from '../common/credentials-cipher.service';
import { PrismaService } from '../prisma/prisma.service';
import { callbackUrl, publicApiUrl } from './callback-url';
import { LATE_PAYMENT_WINDOW_MS, PaymentEvidenceService } from './payment-evidence.service';
import { describeError } from './provider-error';
import {
  ProviderRegistry,
  type BrowserCheckout,
  type PaymentProvider,
  type ProviderAccount,
  type ProviderOrder,
} from './payment-provider';

type OrderWithAccount = Order & { paymentAccount: PaymentAccount | null };

/** The provider is asked about one order at most this often, however many people poll. */
export const STATUS_CHECK_MIN_INTERVAL_MS = 5_000;

/** What we keep in `Order.providerCheckout`. `internal` never leaves the server. */
interface StoredCheckout {
  browser: BrowserCheckout;
  internal: Record<string, string>;
  validUntil: string | null;
}

function isSessionValid(stored: StoredCheckout): boolean {
  return !stored.validUntil || new Date(stored.validUntil) > new Date();
}

function readStored(value: Prisma.JsonValue | null): StoredCheckout | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const stored = value as Partial<StoredCheckout>;
  if (!stored.browser || typeof stored.browser !== 'object' || !('type' in stored.browser)) return null;
  return {
    browser: stored.browser,
    internal: stored.internal ?? {},
    validUntil: typeof stored.validUntil === 'string' ? stored.validUntil : null,
  };
}

/**
 * Talks to the payment gateway on behalf of an order: starts hosted checkout
 * sessions and asks for payment status. Provider credentials are decrypted
 * only inside these calls and never logged.
 */
@Injectable()
export class ProviderGatewayService {
  private readonly logger = new Logger(ProviderGatewayService.name);
  private readonly webUrl: string;
  private readonly apiUrl: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: ProviderRegistry,
    private readonly cipher: CredentialsCipher,
    private readonly evidence: PaymentEvidenceService,
    config: ConfigService,
  ) {
    this.webUrl = String(config.get('PUBLIC_WEB_URL') ?? 'http://localhost:3000').replace(/\/$/, '');
    this.apiUrl = publicApiUrl(config);
  }

  /** True for live orders paid through an official gateway (not manual UPI, not sandbox). */
  isGatewayOrder(order: OrderWithAccount): boolean {
    return order.environment === 'LIVE' && !!order.paymentAccount && order.paymentAccount.provider !== 'MANUAL_UPI';
  }

  /**
   * Returns what the browser needs to start paying. A still-valid session is
   * reused; otherwise exactly one new session is created, even when many
   * requests arrive together (the order row is locked meanwhile).
   *
   * A lapsed session is only replaced after the provider was asked whether the
   * customer already paid, and never for providers that reject a second order
   * with the same id (see `PaymentProvider.allowsNewSession`).
   */
  async start(orderId: string): Promise<BrowserCheckout> {
    const before = await this.prisma.order.findUniqueOrThrow({
      where: { id: orderId },
      include: { paymentAccount: true },
    });
    const lapsed = readStored(before.providerCheckout);
    if (before.status === 'PENDING' && lapsed && !isSessionValid(lapsed)) {
      // Outside the lock below: applying evidence takes the same row lock.
      await this.confirmNow(before);
    }

    return this.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${orderId} FOR UPDATE`;
        const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, include: { paymentAccount: true } });

        if (order.status !== 'PENDING') throw new ConflictException(`This order is ${order.status.toLowerCase()}.`);
        if (order.expiresAt <= new Date()) throw new ConflictException('This payment link has expired.');

        const stored = readStored(order.providerCheckout);
        if (stored && isSessionValid(stored)) return stored.browser;

        const ctx = this.context(order);
        if (stored && !ctx.provider.allowsNewSession) {
          throw new ConflictException('This payment session has expired. Ask the merchant for a new payment link.');
        }

        const merchant = await tx.merchant.findUnique({ where: { id: order.merchantId }, select: { name: true } });
        let session;
        try {
          session = await ctx.provider.createCheckout(
            { ...ctx.providerOrder, merchantName: merchant?.name },
            ctx.account,
          );
        } catch (error) {
          // Name only: provider error text may contain request details.
          this.logger.warn(`createCheckout failed for ${order.orderNo}: ${describeError(error)}`);
          throw new BadGatewayException('Could not start the payment. Please try again.');
        }

        const next: StoredCheckout = {
          browser: session.browser,
          internal: session.internal,
          validUntil: session.validUntil?.toISOString() ?? null,
        };
        await tx.order.update({
          where: { id: order.id },
          data: { providerCheckout: next as unknown as Prisma.InputJsonValue },
        });
        return session.browser;
      },
      // The provider call (token + create, with one possible token retry) happens while the row is locked.
      { timeout: 45_000, maxWait: 15_000 },
    );
  }

  /**
   * Asks the provider about a gateway order that could still be paid (pending,
   * or expired within the late-payment window) and applies the answer. Only one
   * caller per order per interval gets through (conditional update on
   * `lastCheckedAt`); everyone else returns immediately. Never throws.
   */
  async refreshStatus(order: OrderWithAccount, minIntervalMs: number = STATUS_CHECK_MIN_INTERVAL_MS): Promise<void> {
    if (!this.isGatewayOrder(order) || !order.providerCheckout) return;
    try {
      const now = new Date();
      const lateCutoff = new Date(now.getTime() - LATE_PAYMENT_WINDOW_MS);
      const { count } = await this.prisma.order.updateMany({
        where: {
          id: order.id,
          AND: [
            {
              OR: [{ status: 'PENDING' }, { status: { in: ['EXPIRED', 'CANCELLED'] }, expiresAt: { gte: lateCutoff } }],
            },
            {
              OR: [{ lastCheckedAt: null }, { lastCheckedAt: { lte: new Date(now.getTime() - minIntervalMs) } }],
            },
          ],
        },
        data: { lastCheckedAt: now },
      });
      if (count === 0) return;
      await this.checkAndApply(order);
    } catch (error) {
      this.logger.warn(`Status check failed for ${order.orderNo}: ${describeError(error)}`);
    }
  }

  /**
   * Asks the provider right now (no rate gate) and applies the answer. Used
   * before decisions that would be wrong if the customer had already paid, such
   * as cancelling or replacing a session. Never throws.
   */
  async confirmNow(order: OrderWithAccount): Promise<void> {
    if (!this.isGatewayOrder(order) || !order.providerCheckout) return;
    try {
      await this.checkAndApply(order);
    } catch (error) {
      this.logger.warn(`Status check failed for ${order.orderNo}: ${describeError(error)}`);
    }
  }

  /** Provider status call, then the evidence service decides. Errors mean "still pending". */
  async checkAndApply(order: OrderWithAccount): Promise<void> {
    const ctx = this.context(order);
    const evidence = await ctx.provider.checkStatus(ctx.providerOrder, ctx.account);
    await this.evidence.apply(ctx.account.id, evidence);
    // A second successful payment on the same order is recorded as a duplicate (after the first has been applied).
    for (const other of evidence.others ?? []) await this.evidence.apply(ctx.account.id, other);
  }

  /** Decrypts an account's credentials for one provider call. Never log the result. */
  accountContext(stored: PaymentAccount): ProviderAccount {
    if (!stored.credentialsEnc || !stored.callbackToken) {
      throw new ServiceUnavailableException('This payment method is not available.');
    }
    return {
      id: stored.id,
      testMode: stored.providerTestMode,
      credentials: this.cipher.decrypt<Record<string, string>>(stored.credentialsEnc),
      callbackUrl: callbackUrl(this.apiUrl, stored.provider, stored.callbackToken),
    };
  }

  /** Provider implementation + decrypted credentials + our order details for one call. */
  context(order: OrderWithAccount): {
    provider: PaymentProvider;
    account: ProviderAccount;
    providerOrder: ProviderOrder;
  } {
    const stored = order.paymentAccount;
    if (!stored) throw new ServiceUnavailableException('This payment method is not available.');
    const provider = this.registry.get(stored.provider);
    if (!provider) throw new ServiceUnavailableException('This payment method is not available.');

    return {
      provider,
      account: this.accountContext(stored),
      providerOrder: {
        orderNo: order.orderNo,
        amountPaise: order.amountPaise,
        createdAt: order.createdAt,
        expiresAt: order.expiresAt,
        customer: { name: order.customerName, email: order.customerEmail, mobile: order.customerMobile },
        returnUrl: `${this.webUrl}/pay/${order.orderNo}?returned=1`,
        internal: readStored(order.providerCheckout)?.internal ?? {},
        providerTxnId: order.providerTxnId,
      },
    };
  }
}
