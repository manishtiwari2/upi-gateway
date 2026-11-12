'use client';

import { useActionState, useEffect, useState } from 'react';
import { Button } from '../../../../components/Button';
import { ConfirmButton } from '../../../../components/ConfirmButton';
import { CopyButton } from '../../../../components/CopyButton';
import { Dialog } from '../../../../components/Dialog';
import { Field, SelectField } from '../../../../components/Field';
import { FormMessage } from '../../../../components/FormMessage';
import { useToast } from '../../../../components/Toast';
import { GATEWAY_FIELDS, GATEWAYS } from '../../../../lib/providers';
import { PROVIDER_NAMES } from '../../../../lib/format';
import type { FormState } from '../../../../lib/server/form';
import page from '../page.module.css';
import { createAccountAction, updateAccountAction } from './actions';

export interface Account {
  id: string;
  provider: string;
  label: string;
  upi_id: string | null;
  payee_name: string | null;
  daily_limit: string | null;
  is_default: boolean;
  active: boolean;
  test_mode: boolean | null;
  credential_hint: string | null;
  callback_url: string | null;
}

function useDone(state: FormState, onDone: () => void) {
  const toast = useToast();
  useEffect(() => {
    if (state.notice) {
      toast.success(state.notice);
      onDone();
    }
  }, [state, toast, onDone]);
}

function CredentialFields({ provider, errors }: { provider: string; errors?: Record<string, string> }) {
  return (
    <>
      {(GATEWAY_FIELDS[provider] ?? []).map((item) => (
        <Field
          key={item.name}
          label={item.label}
          name={`cred_${item.name}`}
          type={item.secret ? 'password' : 'text'}
          autoComplete="off"
          required
          hint={item.hint}
          error={errors?.[`credentials.${item.name}`]}
        />
      ))}
    </>
  );
}

export function AddAccount() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>Add payment account</Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Add a payment account">
        <AddForm onDone={() => setOpen(false)} />
      </Dialog>
    </>
  );
}

function AddForm({ onDone }: { onDone: () => void }) {
  const [state, action, pending] = useActionState(createAccountAction, {});
  const [provider, setProvider] = useState(state.values?.provider ?? 'manual_upi');
  useDone(state, onDone);
  const errors = state.fieldErrors ?? {};
  const gateway = provider !== 'manual_upi';

  return (
    <form action={action} className={page.stacked} noValidate>
      <FormMessage state={state} />
      <SelectField label="Type" name="provider" value={provider} onChange={(event) => setProvider(event.target.value)}>
        <option value="manual_upi">Manual UPI (you confirm each payment)</option>
        {GATEWAYS.map((name) => (
          <option key={name} value={name}>
            {PROVIDER_NAMES[name]} (payment gateway)
          </option>
        ))}
      </SelectField>
      <Field label="Label" name="label" required defaultValue={state.values?.label} error={errors.label} />
      {gateway ? (
        <>
          <CredentialFields provider={provider} errors={errors} />
          <label className={page.check}>
            <input type="checkbox" name="test_mode" /> Use the gateway&apos;s test mode (no real money moves)
          </label>
        </>
      ) : (
        <>
          <Field
            label="UPI ID"
            name="upi_id"
            required
            placeholder="shop@okaxis"
            defaultValue={state.values?.upi_id}
            error={errors.upi_id}
          />
          <Field
            label="Name shown to customers"
            name="payee_name"
            required
            defaultValue={state.values?.payee_name}
            error={errors.payee_name}
          />
        </>
      )}
      <Field
        label="Daily limit (₹, optional)"
        name="daily_limit"
        inputMode="decimal"
        defaultValue={state.values?.daily_limit}
        hint="New orders stop using this account once it reaches the limit for the day."
        error={errors.daily_limit}
      />
      <label className={page.check}>
        <input type="checkbox" name="is_default" /> Make this the default account
      </label>
      <Button type="submit" loading={pending}>
        Add account
      </Button>
    </form>
  );
}

export function EditAccount({ account }: { account: Account }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button small variant="secondary" onClick={() => setOpen(true)}>
        Edit
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title={`Edit ${account.label}`}>
        <EditForms account={account} onDone={() => setOpen(false)} />
      </Dialog>
    </>
  );
}

function EditForms({ account, onDone }: { account: Account; onDone: () => void }) {
  const gateway = account.provider !== 'manual_upi';
  const [details, detailsAction, detailsPending] = useActionState(updateAccountAction, {});
  const [rotate, rotateAction, rotatePending] = useActionState(updateAccountAction, {});
  useDone(details, onDone);
  useDone(rotate, onDone);

  return (
    <div className={page.stacked}>
      <form action={detailsAction} className={page.stacked} noValidate>
        <input type="hidden" name="id" value={account.id} />
        <input type="hidden" name="intent" value="details" />
        <input type="hidden" name="provider" value={account.provider} />
        <FormMessage state={details} />
        <Field label="Label" name="label" required defaultValue={account.label} error={details.fieldErrors?.label} />
        <Field
          label="Daily limit (₹, empty for none)"
          name="daily_limit"
          inputMode="decimal"
          defaultValue={account.daily_limit ?? ''}
          error={details.fieldErrors?.daily_limit}
        />
        {gateway ? (
          <label className={page.check}>
            <input type="checkbox" name="test_mode" defaultChecked={Boolean(account.test_mode)} /> Gateway test mode
          </label>
        ) : null}
        <Button type="submit" loading={detailsPending}>
          Save changes
        </Button>
      </form>

      {gateway ? (
        <form action={rotateAction} className={page.stacked} noValidate>
          <hr style={{ width: '100%', border: 0, borderTop: '1px solid var(--border)' }} />
          <h3>Replace credentials</h3>
          <p className={page.sub}>
            Saved credentials are never shown again. Enter all of them to replace the current ones
            {account.credential_hint ? ` (current ID ends in ${account.credential_hint})` : ''}.
          </p>
          <input type="hidden" name="id" value={account.id} />
          <input type="hidden" name="intent" value="rotate" />
          <input type="hidden" name="provider" value={account.provider} />
          <FormMessage state={rotate} />
          <CredentialFields provider={account.provider} errors={rotate.fieldErrors} />
          <Button type="submit" variant="secondary" loading={rotatePending}>
            Replace credentials
          </Button>
        </form>
      ) : null}
    </div>
  );
}

/** Activate / deactivate / make default: one click each, no extra form. */
export function QuickAction({ account, intent, label }: { account: Account; intent: string; label: string }) {
  return (
    <ConfirmButton
      small
      label={label}
      title={label}
      confirmLabel={label}
      action={updateAccountAction}
      hidden={{ id: account.id, intent, provider: account.provider }}
      danger={intent === 'deactivate'}
    >
      <p>
        {intent === 'deactivate'
          ? `New orders will stop using "${account.label}". Orders already created are not affected.`
          : intent === 'default'
            ? `New orders will use "${account.label}" unless another account is chosen.`
            : `"${account.label}" will be used for new orders again.`}
      </p>
    </ConfirmButton>
  );
}

export function CallbackUrl({ url }: { url: string }) {
  return (
    <div className={page.secretBox}>
      <span>Callback URL to set in the gateway&apos;s dashboard</span>
      <span className={page.secretValue}>{url}</span>
      <CopyButton value={url} label="Copy URL" />
    </div>
  );
}
