'use client';

import { useRouter } from 'next/navigation';
import { useActionState, useEffect, useState } from 'react';
import { Alert } from '../../../../components/Alert';
import { Button } from '../../../../components/Button';
import { ConfirmButton } from '../../../../components/ConfirmButton';
import { CopyButton } from '../../../../components/CopyButton';
import { Dialog } from '../../../../components/Dialog';
import { Field } from '../../../../components/Field';
import { FormMessage } from '../../../../components/FormMessage';
import { useToast } from '../../../../components/Toast';
import type { FormState } from '../../../../lib/server/form';
import page from '../page.module.css';
import {
  changePasswordAction,
  confirmTwoFactorAction,
  disableTwoFactorAction,
  leaveMerchantAction,
  logoutOthersAction,
  revokeSessionAction,
  startTwoFactorAction,
  updateProfileAction,
  type ConfirmState,
  type SetupState,
} from './actions';

function useNotice(state: FormState) {
  const toast = useToast();
  useEffect(() => {
    if (state.notice) toast.success(state.notice);
  }, [state, toast]);
}

export function ProfileForm({ name, email, verified }: { name: string; email: string; verified: boolean }) {
  const [state, action, pending] = useActionState(updateProfileAction, {});
  useNotice(state);
  return (
    <form action={action} className={page.stacked} noValidate>
      {state.error ? <FormMessage state={{ error: state.error }} /> : null}
      <Field
        label="Name"
        name="name"
        required
        defaultValue={state.values?.name ?? name}
        error={state.fieldErrors?.name}
      />
      <Field
        label="Email"
        value={email}
        readOnly
        disabled
        hint={verified ? 'Verified.' : 'Not verified yet. Use the banner at the top to get a new link.'}
      />
      <div>
        <Button type="submit" loading={pending}>
          Save profile
        </Button>
      </div>
    </form>
  );
}

export function PasswordForm() {
  const [state, action, pending] = useActionState(changePasswordAction, {});
  useNotice(state);
  const errors = state.fieldErrors ?? {};
  return (
    <form key={state.notice ? 'done' : 'edit'} action={action} className={page.stacked} noValidate>
      {state.error ? <FormMessage state={{ error: state.error }} /> : null}
      <Field
        label="Current password"
        name="current_password"
        type="password"
        autoComplete="current-password"
        required
        error={errors.current_password}
      />
      <Field
        label="New password"
        name="new_password"
        type="password"
        autoComplete="new-password"
        required
        hint="At least 10 characters. Changing it logs out your other devices."
        error={errors.new_password}
      />
      <div>
        <Button type="submit" loading={pending}>
          Change password
        </Button>
      </div>
    </form>
  );
}

export function RevokeSession({ id }: { id: string }) {
  return (
    <ConfirmButton
      small
      label="Log out"
      title="Log out this device?"
      confirmLabel="Log out device"
      action={revokeSessionAction}
      hidden={{ id }}
    >
      <p>Whoever is using that session will have to log in again.</p>
    </ConfirmButton>
  );
}

export function LogoutOthers() {
  return (
    <ConfirmButton
      label="Log out all other devices"
      title="Log out every other device?"
      confirmLabel="Log them out"
      action={logoutOthersAction}
    >
      <p>You stay signed in here. Every other browser and device will have to log in again.</p>
    </ConfirmButton>
  );
}

export function LeaveMerchant({ merchantName }: { merchantName: string }) {
  return (
    <ConfirmButton
      danger
      label="Leave this business"
      title={`Leave ${merchantName}?`}
      confirmLabel="Leave"
      action={leaveMerchantAction}
    >
      <p>You will lose access to {merchantName}. An owner can invite you again. The last owner cannot leave.</p>
    </ConfirmButton>
  );
}

// ── two-factor ───────────────────────────────────────────────────────────────

export function TwoFactorSection({ enabled, remaining }: { enabled: boolean; remaining: number }) {
  return enabled ? <TwoFactorOn remaining={remaining} /> : <TwoFactorOff />;
}

function TwoFactorOff() {
  const [open, setOpen] = useState(false);
  const router = useRouter();
  // Refresh only once the dialog closes, so the recovery codes stay on screen until the user has saved them.
  // The dialog's own close event can fire after Setup already closed it: refresh once.
  const close = () => {
    if (!open) return;
    setOpen(false);
    router.refresh();
  };
  return (
    <div className={page.stacked}>
      <p>Add a second step at login using an authenticator app (like Google Authenticator or Authy).</p>
      <div>
        <Button onClick={() => setOpen(true)}>Set up two-factor authentication</Button>
      </div>
      <Dialog open={open} onClose={close} title="Set up two-factor authentication">
        <Setup onClose={close} />
      </Dialog>
    </div>
  );
}

/** QR and recovery codes live only in this component's memory, which is dropped when the dialog closes. */
function Setup({ onClose }: { onClose: () => void }) {
  const [started, start, starting] = useActionState<SetupState>(startTwoFactorAction, {});
  const [confirmed, confirm, confirming] = useActionState<ConfirmState, FormData>(confirmTwoFactorAction, {});

  if (confirmed.recoveryCodes) {
    const all = confirmed.recoveryCodes.join('\n');
    return (
      <div className={page.stacked}>
        <Alert tone="success">Two-factor authentication is on. Your other devices were logged out.</Alert>
        <Alert tone="warning">
          Save these recovery codes now. Each works once if you lose your phone. They are shown only once.
        </Alert>
        <div className={page.secretBox}>
          <span className={page.secretValue} style={{ whiteSpace: 'pre-line' }}>
            {all}
          </span>
          <CopyButton value={all} label="Copy all codes" />
        </div>
        <Button onClick={onClose}>I have saved them</Button>
      </div>
    );
  }

  if (!started.setup) {
    return (
      <form action={start} className={page.stacked}>
        <FormMessage state={started} />
        <p>We will show a QR code to scan with your authenticator app.</p>
        <Button type="submit" loading={starting}>
          Show QR code
        </Button>
      </form>
    );
  }

  return (
    <form action={confirm} className={page.stacked} noValidate>
      <FormMessage state={confirmed} />
      <p>1. Scan this code with your authenticator app.</p>
      {/* eslint-disable-next-line @next/next/no-img-element -- a data: URL drawn on our server; nothing to optimise */}
      <img src={started.setup.qr} alt="QR code for your authenticator app" width={220} height={220} />
      <p>Or type this key in by hand:</p>
      <div className={page.secretBox}>
        <span className={page.secretValue}>{started.setup.secret}</span>
        <CopyButton value={started.setup.secret} label="Copy key" />
      </div>
      <p>2. Enter the 6-digit code the app shows.</p>
      <Field
        label="Code"
        name="code"
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={6}
        required
        error={confirmed.fieldErrors?.code}
      />
      <Button type="submit" loading={confirming}>
        Turn on
      </Button>
    </form>
  );
}

function TwoFactorOn({ remaining }: { remaining: number }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={page.stacked}>
      <Alert tone="success">
        Two-factor authentication is on. {remaining} recovery code{remaining === 1 ? '' : 's'} left.
      </Alert>
      <div>
        <Button variant="secondary" onClick={() => setOpen(true)}>
          Turn off two-factor authentication
        </Button>
      </div>
      <Dialog open={open} onClose={() => setOpen(false)} title="Turn off two-factor authentication">
        <DisableForm onDone={() => setOpen(false)} />
      </Dialog>
    </div>
  );
}

function DisableForm({ onDone }: { onDone: () => void }) {
  const [state, action, pending] = useActionState(disableTwoFactorAction, {});
  const toast = useToast();
  useEffect(() => {
    if (state.notice) {
      toast.success(state.notice);
      onDone();
    }
  }, [state, toast, onDone]);
  const errors = state.fieldErrors ?? {};
  return (
    <form action={action} className={page.stacked} noValidate>
      {state.error ? <FormMessage state={{ error: state.error }} /> : null}
      <Field
        label="Password"
        name="password"
        type="password"
        autoComplete="current-password"
        required
        error={errors.password}
      />
      <Field
        label="Code from your app (or a recovery code)"
        name="code"
        autoComplete="one-time-code"
        required
        error={errors.code}
      />
      <Button type="submit" variant="danger" loading={pending}>
        Turn off
      </Button>
    </form>
  );
}
