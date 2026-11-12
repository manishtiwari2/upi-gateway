'use client';

import { useActionState, useState, type ReactNode } from 'react';
import type { FormState } from '../lib/server/form';
import { Button } from './Button';
import { Dialog } from './Dialog';
import { FormMessage } from './FormMessage';
import { useToast } from './Toast';

interface Props {
  /** Text on the button that opens the dialog. */
  label: string;
  title: string;
  children: ReactNode;
  /** A server action. Hidden fields below are sent with it. */
  action: (previous: FormState, form: FormData) => Promise<FormState>;
  hidden?: Record<string, string>;
  confirmLabel: string;
  danger?: boolean;
  small?: boolean;
  variant?: 'primary' | 'secondary' | 'danger' | 'ghost';
}

/** A button that asks "are you sure?" in a dialog before running a server action. */
export function ConfirmButton({
  label,
  title,
  children,
  action,
  hidden = {},
  confirmLabel,
  danger,
  small,
  variant = 'secondary',
}: Props) {
  const [open, setOpen] = useState(false);
  const toast = useToast();
  // Close and confirm in the action's own completion, not in an effect that reacts to its result.
  const [state, formAction, pending] = useActionState(async (previous: FormState, form: FormData) => {
    const result = await action(previous, form);
    if (result.notice) {
      toast.success(result.notice);
      setOpen(false);
    }
    return result;
  }, {});

  return (
    <>
      <Button small={small} variant={danger ? 'danger' : variant} onClick={() => setOpen(true)}>
        {label}
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title={title}>
        <form action={formAction} style={{ display: 'grid', gap: 16 }}>
          {Object.entries(hidden).map(([name, value]) => (
            <input key={name} type="hidden" name={name} value={value} />
          ))}
          <div>{children}</div>
          {state.error ? <FormMessage state={{ error: state.error }} /> : null}
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
            <Button variant="secondary" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant={danger ? 'danger' : 'primary'} loading={pending}>
              {confirmLabel}
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
