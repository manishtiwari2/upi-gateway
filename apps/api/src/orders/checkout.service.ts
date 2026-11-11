import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import {
  MAX_UTR_ATTEMPTS,
  paiseToRupees,
  type CheckoutView,
  type SimulatePaymentInput,
  type StartCheckoutResponse,
} from '@upi/shared';
import { randomInt } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { ProviderGatewayService } from '../providers/provider-gateway.service';
import { PROVIDER_DISPLAY_NAMES } from '../providers/provider-names';
import { WebhookEventsService } from '../webhooks/webhook-events.service';
import { upiIntent } from './order.mapper';
import { OrdersService, type OrderWithAccount } from './orders.service';
import { UtrReviewService } from './utr-review.service';

/** Public, unauthenticated checkout. Anyone with the order number can see this. */
@Injectable()
export class CheckoutService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: OrdersService,
    private readonly utrReview: UtrReviewService,
    private readonly gateway: ProviderGatewayService,
    private readonly webhooks: WebhookEventsService,
  ) {}

  async view(orderNo: string): Promise<CheckoutView> {
    let loaded = await this.load(orderNo);
    // Gateway orders: ask the provider (rate limited per order) before showing the state.
    if ((loaded.status === 'PENDING' || loaded.status === 'EXPIRED') && this.gateway.isGatewayOrder(loaded)) {
      await this.gateway.refreshStatus(loaded);
      loaded = await this.load(orderNo);
    }
    const order = await this.orders.expireIfDue(loaded);
    const merchant = await this.prisma.merchant.findUniqueOrThrow({
      where: { id: order.merchantId },
      select: { name: true },
    });
    return this.toView(order, merchant.name);
  }

  /** Starts (or resumes) the provider's hosted checkout for a gateway order. */
  async start(orderNo: string): Promise<StartCheckoutResponse> {
    const order = await this.orders.expireIfDue(await this.load(orderNo));
    if (!this.gateway.isGatewayOrder(order)) {
      throw new UnprocessableEntityException('This order does not use a payment gateway.');
    }
    return { checkout: await this.gateway.start(order.id) };
  }

  async submitUtr(orderNo: string, utr: string): Promise<CheckoutView> {
    const order = await this.load(orderNo);
    await this.utrReview.submit(order.id, utr);
    return this.view(orderNo);
  }

  /** Sandbox only: lets developers finish a test payment without real money. */
  async simulate(orderNo: string, input: SimulatePaymentInput): Promise<CheckoutView> {
    const order = await this.load(orderNo);
    if (order.environment !== 'SANDBOX') throw new NotFoundException('Order not found.');

    const { count } = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${order.id} FOR UPDATE`;
      const result = await tx.order.updateMany({
        where: { id: order.id, status: 'PENDING' },
        data:
          input.outcome === 'paid'
            ? {
                status: 'PAID',
                verifiedBy: 'SANDBOX',
                paidAt: new Date(),
                utr: String(randomInt(100_000_000, 999_999_999)) + String(randomInt(100, 999)),
              }
            : { status: 'EXPIRED' },
      });
      if (result.count === 1) {
        await this.webhooks.record(tx, {
          type: input.outcome === 'paid' ? 'order.paid' : 'order.expired',
          orderId: order.id,
        });
      }
      return result;
    });
    if (count === 0) throw new ConflictException(`This order is ${order.status.toLowerCase()}.`);
    return this.view(orderNo);
  }

  private async load(orderNo: string): Promise<OrderWithAccount> {
    // Order numbers are 19 chars (ORD/TST + 16); reject junk before querying.
    if (!/^(ORD|TST)[A-Z2-9]{16}$/.test(orderNo)) throw new NotFoundException('Order not found.');
    const order = await this.prisma.order.findUnique({ where: { orderNo }, include: { paymentAccount: true } });
    if (!order) throw new NotFoundException('Order not found.');
    return order;
  }

  private toView(order: OrderWithAccount, merchantName: string): CheckoutView {
    const manualUpi = order.environment === 'LIVE' && order.paymentAccount?.provider === 'MANUAL_UPI';
    const awaitingReview = order.status === 'PENDING' && order.customerUtr !== null;
    const gateway = this.gateway.isGatewayOrder(order);
    return {
      payment_method: gateway ? 'gateway' : 'upi_qr',
      provider_name: gateway && order.paymentAccount ? PROVIDER_DISPLAY_NAMES[order.paymentAccount.provider] : null,
      order_no: order.orderNo,
      status: order.status.toLowerCase() as CheckoutView['status'],
      environment: order.environment === 'LIVE' ? 'live' : 'sandbox',
      amount: paiseToRupees(order.amountPaise),
      currency: 'INR',
      merchant_name: merchantName,
      payee_name: order.paymentAccount?.payeeName ?? null,
      // No new payment link while a UTR is under review.
      upi_intent: awaitingReview ? null : upiIntent(order),
      expires_at: order.expiresAt.toISOString(),
      paid_at: order.paidAt?.toISOString() ?? null,
      redirect_url: order.status === 'PAID' ? order.redirectUrl : null,
      utr: {
        enabled: manualUpi,
        submitted: awaitingReview,
        attempts_left: Math.max(0, MAX_UTR_ATTEMPTS - order.utrAttempts),
        review_note: order.reviewNote,
      },
    };
  }
}
