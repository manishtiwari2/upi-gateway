import { paiseToRupees } from '@upi/shared';
import type { OrderWithAccount } from './orders.service';

export function upiIntent(order: OrderWithAccount): string | null {
  const account = order.paymentAccount;
  if (
    order.environment !== 'LIVE' ||
    order.status !== 'PENDING' ||
    account?.provider !== 'MANUAL_UPI' ||
    !account.upiId
  ) {
    return null;
  }
  // Built by hand so spaces encode as %20; some UPI apps mis-read "+".
  // `tr` is left out for personal VPAs, which many apps reject.
  const params: [string, string][] = [
    ['pa', account.upiId],
    ['pn', account.payeeName ?? ''],
    ['am', paiseToRupees(order.amountPaise)],
    ['cu', 'INR'],
    ['tn', order.note || order.orderNo],
  ];
  return 'upi://pay?' + params.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
}

/** Public API shape of an order. Never return Prisma rows directly (BigInt, internals). */
export function toOrderResponse(order: OrderWithAccount, publicWebUrl: string) {
  return {
    order_no: order.orderNo,
    client_order_id: order.clientOrderId,
    environment: order.environment.toLowerCase(),
    status: order.status.toLowerCase(),
    amount: paiseToRupees(order.amountPaise),
    currency: 'INR',
    payment_url: `${publicWebUrl.replace(/\/$/, '')}/pay/${order.orderNo}`,
    upi_intent: upiIntent(order),
    payment_account_id: order.paymentAccountId,
    // true when the gateway account uses the provider's sandbox: such a payment moves no real money.
    provider_test_mode:
      order.paymentAccount && order.paymentAccount.provider !== 'MANUAL_UPI'
        ? order.paymentAccount.providerTestMode
        : null,
    customer: {
      name: order.customerName,
      email: order.customerEmail,
      mobile: order.customerMobile,
    },
    note: order.note,
    redirect_url: order.redirectUrl,
    utr: order.utr,
    verified_by: order.verifiedBy?.toLowerCase() ?? null,
    utr_review: {
      awaiting_review: order.status === 'PENDING' && order.customerUtr !== null,
      customer_utr: order.customerUtr,
      submitted_at: order.utrSubmittedAt,
      attempts: order.utrAttempts,
      last_rejection_reason: order.reviewNote,
    },
    paid_at: order.paidAt,
    expires_at: order.expiresAt,
    created_at: order.createdAt,
  };
}
