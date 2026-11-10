import { Injectable, Logger } from '@nestjs/common';
import { GATEWAY_PROVIDERS } from '@upi/shared';
import { PrismaService } from '../prisma/prisma.service';
import { ProviderRegistry } from './payment-provider';
import { ProviderGatewayService } from './provider-gateway.service';
import { describeError } from './provider-error';

export type CallbackOutcome = { result: 'accepted'; redirectOrderNo: string | null } | { result: 'unauthorized' };

const UNAUTHORIZED: CallbackOutcome = { result: 'unauthorized' };

/**
 * Handles provider callbacks (webhooks). A callback only says "look at this
 * order": once its origin is verified we ask the provider's status API and let
 * PaymentEvidenceService decide. Unknown tokens, wrong providers and failed
 * verification all give the same answer, so nothing about our data leaks.
 */
@Injectable()
export class CallbacksService {
  private readonly logger = new Logger(CallbacksService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: ProviderRegistry,
    private readonly gateway: ProviderGatewayService,
  ) {}

  async handle(
    providerPath: string,
    token: string,
    rawBody: Buffer,
    headers: Record<string, string | undefined>,
  ): Promise<CallbackOutcome> {
    if (!(GATEWAY_PROVIDERS as readonly string[]).includes(providerPath) || token.length > 128) return UNAUTHORIZED;

    const account = await this.prisma.paymentAccount.findUnique({ where: { callbackToken: token } });
    if (!account || account.provider.toLowerCase() !== providerPath) return UNAUTHORIZED;
    const provider = this.registry.get(account.provider);
    if (!provider) return UNAUTHORIZED;

    let orderNo: string | null;
    let browserRedirect: boolean;
    try {
      const ctx = this.gateway.accountContext(account);
      const result = provider.verifyCallback(rawBody, headers, ctx);
      if (!result.authentic) return UNAUTHORIZED;
      orderNo = result.orderNo;
      browserRedirect = result.browserRedirect === true;
    } catch (error) {
      this.logger.warn(`Callback verification error: ${describeError(error)}`);
      return UNAUTHORIZED;
    }

    if (orderNo) await this.confirm(account.id, orderNo);
    // Only a verified callback gets here, and the order number was inside the verified data.
    return { result: 'accepted', redirectOrderNo: browserRedirect ? orderNo : null };
  }

  /** Asks the provider about the named order (only if it belongs to this account). Never throws. */
  private async confirm(accountId: string, orderNo: string): Promise<void> {
    try {
      const order = await this.prisma.order.findFirst({
        where: { orderNo, paymentAccountId: accountId, environment: 'LIVE' },
        include: { paymentAccount: true },
      });
      if (!order || order.status === 'PAID') return;
      await this.gateway.checkAndApply(order);
    } catch (error) {
      // The status job will pick the order up again.
      this.logger.warn(`Callback confirmation failed for ${orderNo}: ${describeError(error)}`);
    }
  }
}
