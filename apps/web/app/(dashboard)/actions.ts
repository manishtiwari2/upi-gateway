'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { ApiError } from '../../lib/api';
import { apiRequest, authedRequest } from '../../lib/server/api';
import { assertSameOrigin } from '../../lib/server/csrf';
import { failure, field, safeNext, type FormState } from '../../lib/server/form';
import { clearSessionCookie, getSessionToken, setEnvironment, setSessionCookie } from '../../lib/server/session';

/** Ends this session on the server (so a stolen cookie is useless), then forgets the cookie. */
export async function logoutAction(form: FormData): Promise<void> {
  await assertSameOrigin();
  const token = await getSessionToken();
  if (token) {
    try {
      await apiRequest('/auth/logout', { method: 'POST', token });
    } catch (error) {
      // Already expired or revoked is fine; anything else should not stop the person logging out here.
      if (!(error instanceof ApiError)) throw error;
    }
  }
  await clearSessionCookie();
  const next = safeNext(field(form, 'next'), '');
  redirect(next ? `/login?next=${encodeURIComponent(next)}` : '/login');
}

export async function switchMerchantAction(form: FormData): Promise<void> {
  await assertSameOrigin();
  await authedRequest('/auth/switch-merchant', { body: { merchant_id: field(form, 'merchant_id') } });
  revalidatePath('/dashboard', 'layout');
  redirect('/dashboard'); // the role can differ in the other merchant, so start from the overview
}

export async function setEnvironmentAction(form: FormData): Promise<void> {
  await assertSameOrigin();
  await setEnvironment(field(form, 'environment') === 'live' ? 'live' : 'sandbox');
  revalidatePath('/dashboard', 'layout');
}

export async function resendVerificationAction(): Promise<FormState> {
  await assertSameOrigin();
  try {
    await authedRequest('/auth/resend-verification', { method: 'POST' });
  } catch (error) {
    return failure(error);
  }
  return { notice: 'We sent a new link. Check your inbox.' };
}

/** Joins a merchant from an invite link. Signed in: join and switch to it. New person: create the account. */
export async function acceptInviteAction(_previous: FormState, form: FormData): Promise<FormState> {
  await assertSameOrigin();
  const token = field(form, 'token');
  const session = await getSessionToken();

  if (session) {
    let joined: { merchant: { id: string } };
    try {
      joined = await apiRequest('/auth/invites/accept', { body: { token }, token: session });
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        // The cookie is stale (expired or logged out elsewhere). Forget it and show the invite as a signed-out visitor.
        await clearSessionCookie();
        redirect(`/invite/${encodeURIComponent(token)}`);
      }
      return failure(error);
    }
    await authedRequest('/auth/switch-merchant', { body: { merchant_id: joined.merchant.id } });
    redirect('/dashboard');
  }

  const values = { name: field(form, 'name') };
  let created: { access_token: string; expires_at: string };
  try {
    created = await apiRequest('/auth/invites/accept', {
      body: { token, name: values.name, password: field(form, 'password') },
    });
  } catch (error) {
    return failure(error, values);
  }
  await setSessionCookie(created.access_token, created.expires_at);
  redirect('/dashboard');
}
