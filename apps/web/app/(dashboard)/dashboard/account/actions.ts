'use server';

import QRCode from 'qrcode';
import { redirect } from 'next/navigation';
import { authedRequest } from '../../../../lib/server/api';
import { assertSameOrigin } from '../../../../lib/server/csrf';
import { perform } from '../../../../lib/server/action';
import { failure, field, type FormState } from '../../../../lib/server/form';

const REFRESH = ['/dashboard/account', '/dashboard'];

export async function updateProfileAction(_previous: FormState, form: FormData): Promise<FormState> {
  const name = field(form, 'name');
  return perform(() => authedRequest('/auth/profile', { method: 'PATCH', body: { name } }), {
    notice: 'Profile saved.',
    refresh: REFRESH,
    values: { name },
  });
}

export async function changePasswordAction(_previous: FormState, form: FormData): Promise<FormState> {
  return perform(
    () =>
      authedRequest('/auth/change-password', {
        body: { current_password: field(form, 'current_password'), new_password: field(form, 'new_password') },
      }),
    { notice: 'Password changed. Your other devices were logged out.', refresh: REFRESH },
  );
}

export async function revokeSessionAction(_previous: FormState, form: FormData): Promise<FormState> {
  return perform(() => authedRequest(`/auth/sessions/${encodeURIComponent(field(form, 'id'))}`, { method: 'DELETE' }), {
    notice: 'That device was logged out.',
    refresh: REFRESH,
  });
}

export async function logoutOthersAction(): Promise<FormState> {
  return perform(() => authedRequest('/auth/logout-others', { method: 'POST' }), {
    notice: 'Every other device was logged out.',
    refresh: REFRESH,
  });
}

/** Leaving the active merchant. The API refuses if you are its last owner. */
export async function leaveMerchantAction(): Promise<FormState> {
  const result = await perform(() => authedRequest('/merchant/team/leave', { method: 'POST' }), {
    notice: 'You left this business.',
    refresh: ['/dashboard'],
  });
  if (result.notice) redirect('/dashboard'); // the session moved to another merchant, or ended: start from the top
  return result;
}

// ── two-factor ───────────────────────────────────────────────────────────────

export interface SetupState extends FormState {
  setup?: { secret: string; qr: string };
}

/** The QR is drawn here, on the server, from the otpauth URI, so the secret never goes to a third-party QR service. */
export async function startTwoFactorAction(_previous: SetupState): Promise<SetupState> {
  await assertSameOrigin();
  try {
    const { secret, otpauth_uri } = await authedRequest<{ secret: string; otpauth_uri: string }>('/auth/2fa/setup', {
      method: 'POST',
    });
    return { setup: { secret, qr: await QRCode.toDataURL(otpauth_uri, { margin: 1, width: 220 }) } };
  } catch (error) {
    return failure(error);
  }
}

export interface ConfirmState extends FormState {
  recoveryCodes?: string[];
}

export async function confirmTwoFactorAction(_previous: ConfirmState, form: FormData): Promise<ConfirmState> {
  await assertSameOrigin();
  try {
    const result = await authedRequest<{ recovery_codes: string[] }>('/auth/2fa/confirm', {
      body: { code: field(form, 'code') },
    });
    // No revalidatePath here: refreshing now would re-render the page as "2FA on" and unmount the dialog
    // that shows the recovery codes before the user saw them. The dialog refreshes the page when it closes.
    return { recoveryCodes: result.recovery_codes };
  } catch (error) {
    return failure(error);
  }
}

export async function disableTwoFactorAction(_previous: FormState, form: FormData): Promise<FormState> {
  return perform(
    () =>
      authedRequest('/auth/2fa/disable', {
        body: { password: field(form, 'password'), code: field(form, 'code') },
      }),
    { notice: 'Two-factor authentication is off.', refresh: REFRESH },
  );
}
