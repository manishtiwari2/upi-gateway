'use client';

import { useActionState, useEffect, useState } from 'react';
import { Button } from '../../../components/Button';
import { Dialog } from '../../../components/Dialog';
import { Field, SelectField, TextareaField } from '../../../components/Field';
import { FormMessage } from '../../../components/FormMessage';
import { useToast } from '../../../components/Toast';
import page from '../dashboard/page.module.css';
import { changePlanAction, setStatusAction } from './actions';

/** Approve or suspend. A reason is required: it is written to the audit log next to the admin's name. */
export function StatusActions({ id, status }: { id: string; status: string }) {
  const [open, setOpen] = useState<'approve' | 'suspend' | null>(null);
  return (
    <>
      {status !== 'active' ? <Button onClick={() => setOpen('approve')}>Approve</Button> : null}
      {status !== 'suspended' ? (
        <Button variant="danger" onClick={() => setOpen('suspend')}>
          Suspend
        </Button>
      ) : null}
      <Dialog
        open={open !== null}
        onClose={() => setOpen(null)}
        title={open === 'approve' ? 'Approve this merchant' : 'Suspend this merchant'}
      >
        {open ? <ReasonForm id={id} decision={open} onDone={() => setOpen(null)} /> : null}
      </Dialog>
    </>
  );
}

function ReasonForm({ id, decision, onDone }: { id: string; decision: 'approve' | 'suspend'; onDone: () => void }) {
  const [state, action, pending] = useActionState(setStatusAction, {});
  const toast = useToast();
  useEffect(() => {
    if (state.notice) {
      toast.success(state.notice);
      onDone();
    }
  }, [state, toast, onDone]);

  return (
    <form action={action} className={page.stacked} noValidate>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="decision" value={decision} />
      {state.error ? <FormMessage state={{ error: state.error }} /> : null}
      <p>
        {decision === 'approve'
          ? 'The merchant can create live API keys and take live payments.'
          : 'All of this merchant’s API keys stop working at once.'}
      </p>
      <TextareaField
        label="Reason (kept in the audit log)"
        name="reason"
        required
        maxLength={500}
        defaultValue={state.values?.reason}
        error={state.fieldErrors?.reason}
      />
      <Button type="submit" variant={decision === 'suspend' ? 'danger' : 'primary'} loading={pending}>
        {decision === 'approve' ? 'Approve merchant' : 'Suspend merchant'}
      </Button>
    </form>
  );
}

export function PlanForm({ id, plan }: { id: string; plan: string }) {
  const [state, action, pending] = useActionState(changePlanAction, {});
  const [value, setValue] = useState(plan);
  const toast = useToast();
  useEffect(() => {
    if (state.notice) toast.success(state.notice);
  }, [state, toast]);

  return (
    <form action={action} className={page.stacked} noValidate>
      <input type="hidden" name="id" value={id} />
      {state.error ? <FormMessage state={{ error: state.error }} /> : null}
      <SelectField label="Plan" name="plan" value={value} onChange={(event) => setValue(event.target.value)}>
        <option value="free">Free</option>
        <option value="starter">Starter</option>
        <option value="pro">Pro</option>
      </SelectField>
      <Field
        label="Reason for the plan change (kept in the audit log)"
        name="reason"
        required
        maxLength={500}
        error={state.fieldErrors?.reason}
      />
      <div>
        <Button type="submit" variant="secondary" disabled={value === plan} loading={pending}>
          Change plan
        </Button>
      </div>
    </form>
  );
}
