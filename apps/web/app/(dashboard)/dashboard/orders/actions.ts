'use server';

import { authedRequest } from '../../../../lib/server/api';
import { perform } from '../../../../lib/server/action';
import { field, type FormState } from '../../../../lib/server/form';

const refresh = (orderNo: string) => ['/dashboard', '/dashboard/orders', `/dashboard/orders/${orderNo}`];

/** The UTR and amount are typed again on purpose: approving marks the order paid, so both must match what the bank shows. */
export async function approveUtrAction(_previous: FormState, form: FormData): Promise<FormState> {
  const orderNo = field(form, 'order_no');
  const values = { utr: field(form, 'utr'), amount_received: field(form, 'amount_received') };
  return perform(
    () =>
      authedRequest(`/merchant/orders/${encodeURIComponent(orderNo)}/approve-utr`, {
        body: { utr: values.utr, amount_received: values.amount_received },
      }),
    { notice: 'Payment approved. The order is now paid.', refresh: refresh(orderNo), values },
  );
}

export async function rejectUtrAction(_previous: FormState, form: FormData): Promise<FormState> {
  const orderNo = field(form, 'order_no');
  const values = { reason: field(form, 'reason') };
  return perform(() => authedRequest(`/merchant/orders/${encodeURIComponent(orderNo)}/reject-utr`, { body: values }), {
    notice: 'UTR rejected. The customer can try again.',
    refresh: refresh(orderNo),
    values,
  });
}

/** `client_refund_id` is chosen once when the dialog opens, so pressing the button twice cannot refund twice. */
export async function refundAction(_previous: FormState, form: FormData): Promise<FormState> {
  const orderNo = field(form, 'order_no');
  const values = { amount: field(form, 'amount'), reason: field(form, 'reason') };
  return perform(
    () =>
      authedRequest(`/merchant/orders/${encodeURIComponent(orderNo)}/refunds`, {
        body: {
          amount: values.amount,
          client_refund_id: field(form, 'client_refund_id'),
          ...(values.reason ? { reason: values.reason } : {}),
        },
      }),
    { notice: 'Refund requested. It may take a moment to be confirmed.', refresh: refresh(orderNo), values },
  );
}
