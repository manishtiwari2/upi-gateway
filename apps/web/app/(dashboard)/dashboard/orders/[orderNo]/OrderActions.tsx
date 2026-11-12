'use client';

import { useActionState, useEffect, useState } from 'react';
import { Button } from '../../../../../components/Button';
import { Dialog } from '../../../../../components/Dialog';
import { Field } from '../../../../../components/Field';
import { FormMessage } from '../../../../../components/FormMessage';
import { useToast } from '../../../../../components/Toast';
import { formatRupees } from '../../../../../lib/format';
import type { FormState } from '../../../../../lib/server/form';
import { approveUtrAction, refundAction, rejectUtrAction } from '../actions';

type Kind = 'approve' | 'reject' | 'refund';

interface Props {
  orderNo: string;
  amount: string;
  customerUtr: string | null;
  canReview: boolean;
  canRefund: boolean;
}

/** One dialog per action. Each form closes itself and shows a toast when the API accepts it. */
export function OrderActions({ orderNo, amount, customerUtr, canReview, canRefund }: Props) {
  const [open, setOpen] = useState<Kind | null>(null);
  const close = () => setOpen(null);

  return (
    <>
      {canReview ? (
        <>
          <Button onClick={() => setOpen('approve')}>Approve payment</Button>
          <Button variant="secondary" onClick={() => setOpen('reject')}>
            Reject UTR
          </Button>
        </>
      ) : null}
      {canRefund ? (
        <Button variant="secondary" onClick={() => setOpen('refund')}>
          Refund
        </Button>
      ) : null}

      <Dialog open={open === 'approve'} onClose={close} title="Approve this payment">
        <ActionForm action={approveUtrAction} orderNo={orderNo} onDone={close} submit="Mark as paid">
          {(state) => (
            <>
              <p>
                The customer reported UTR <strong>{customerUtr}</strong> for <strong>{formatRupees(amount)}</strong>.
                Check your bank statement, then type both again exactly as the bank shows them.
              </p>
              <Field
                label="UTR (12 digits)"
                name="utr"
                inputMode="numeric"
                autoComplete="off"
                required
                defaultValue={state.values?.utr}
                error={state.fieldErrors?.utr}
              />
              <Field
                label="Amount received (₹)"
                name="amount_received"
                inputMode="decimal"
                autoComplete="off"
                required
                placeholder={amount}
                defaultValue={state.values?.amount_received}
                error={state.fieldErrors?.amount_received}
              />
            </>
          )}
        </ActionForm>
      </Dialog>

      <Dialog open={open === 'reject'} onClose={close} title="Reject this UTR">
        <ActionForm action={rejectUtrAction} orderNo={orderNo} onDone={close} submit="Reject" danger>
          {(state) => (
            <>
              <p>The customer will be told the UTR was not accepted and may try again.</p>
              <Field
                label="Reason (shown to the customer)"
                name="reason"
                required
                maxLength={200}
                defaultValue={state.values?.reason}
                error={state.fieldErrors?.reason}
              />
            </>
          )}
        </ActionForm>
      </Dialog>

      <Dialog open={open === 'refund'} onClose={close} title="Refund this order">
        <RefundForm orderNo={orderNo} amount={amount} onDone={close} />
      </Dialog>
    </>
  );
}

function ActionForm({
  action,
  orderNo,
  onDone,
  submit,
  danger,
  children,
}: {
  action: (previous: FormState, form: FormData) => Promise<FormState>;
  orderNo: string;
  onDone: () => void;
  submit: string;
  danger?: boolean;
  children: (state: FormState) => React.ReactNode;
}) {
  const [state, formAction, pending] = useActionState(action, {});
  const toast = useToast();
  useEffect(() => {
    if (state.notice) {
      toast.success(state.notice);
      onDone();
    }
  }, [state, toast, onDone]);

  return (
    <form action={formAction} style={{ display: 'grid', gap: 16 }} noValidate>
      <input type="hidden" name="order_no" value={orderNo} />
      {state.error ? <FormMessage state={{ error: state.error }} /> : null}
      {children(state)}
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
        <Button variant="secondary" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" variant={danger ? 'danger' : 'primary'} loading={pending}>
          {submit}
        </Button>
      </div>
    </form>
  );
}

function RefundForm({ orderNo, amount, onDone }: { orderNo: string; amount: string; onDone: () => void }) {
  // Chosen once per opening: a double click or a retry sends the same id, and the API treats it as the same refund.
  const [refundId] = useState(() => crypto.randomUUID());
  return (
    <ActionForm action={refundAction} orderNo={orderNo} onDone={onDone} submit="Send refund">
      {(state) => (
        <>
          <input type="hidden" name="client_refund_id" value={refundId} />
          <p>The refund goes back to the customer through the payment gateway. Order total: {formatRupees(amount)}.</p>
          <Field
            label="Refund amount (₹)"
            name="amount"
            inputMode="decimal"
            autoComplete="off"
            required
            defaultValue={state.values?.amount ?? amount}
            error={state.fieldErrors?.amount}
          />
          <Field
            label="Reason (optional)"
            name="reason"
            maxLength={100}
            defaultValue={state.values?.reason}
            error={state.fieldErrors?.reason}
          />
        </>
      )}
    </ActionForm>
  );
}
