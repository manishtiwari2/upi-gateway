import { paiseToRupees } from '@upi/shared';
import type { RefundWithOrder } from './refunds.service';

/** Public API shape of a refund. Never return Prisma rows directly (BigInt, internals). */
export function toRefundResponse(refund: RefundWithOrder) {
  return {
    refund_id: refund.id,
    order_no: refund.order.orderNo,
    client_refund_id: refund.idempotencyKey,
    amount: paiseToRupees(refund.amountPaise),
    currency: 'INR',
    // pending: asked for, not final yet. processed / failed are final.
    status: refund.status.toLowerCase(),
    reason: refund.reason,
    created_at: refund.createdAt,
    updated_at: refund.updatedAt,
  };
}
