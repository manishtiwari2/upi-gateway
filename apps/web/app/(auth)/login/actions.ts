'use server';

import { redirect } from 'next/navigation';
import { apiRequest } from '../../../lib/server/api';
import { assertSameOrigin } from '../../../lib/server/csrf';
import { failure, field, safeNext, type FormState } from '../../../lib/server/form';
import { setChallengeCookie, setSessionCookie } from '../../../lib/server/session';

type LoginResult =
  { access_token: string; expires_at: string } | { requires_two_factor: true; challenge_token: string };

export async function loginAction(_previous: FormState, form: FormData): Promise<FormState> {
  await assertSameOrigin();
  const email = field(form, 'email');
  const next = safeNext(field(form, 'next'));

  let result: LoginResult;
  try {
    result = await apiRequest<LoginResult>('/auth/login', { body: { email, password: field(form, 'password') } });
  } catch (error) {
    return failure(error, { email });
  }

  if ('requires_two_factor' in result) {
    await setChallengeCookie(result.challenge_token); // httpOnly: the browser's scripts never see it
    redirect(`/2fa?next=${encodeURIComponent(next)}`);
  }
  await setSessionCookie(result.access_token, result.expires_at);
  redirect(next);
}
