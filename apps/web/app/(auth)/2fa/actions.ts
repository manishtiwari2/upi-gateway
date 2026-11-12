'use server';

import { redirect } from 'next/navigation';
import { ApiError } from '../../../lib/api';
import { apiRequest } from '../../../lib/server/api';
import { assertSameOrigin } from '../../../lib/server/csrf';
import { failure, field, safeNext, type FormState } from '../../../lib/server/form';
import { clearChallengeCookie, getChallengeToken, setSessionCookie } from '../../../lib/server/session';

export async function twoFactorAction(_previous: FormState, form: FormData): Promise<FormState> {
  await assertSameOrigin();
  const challenge = await getChallengeToken();
  if (!challenge) redirect('/login?expired=1');

  let session: { access_token: string; expires_at: string };
  try {
    session = await apiRequest('/auth/2fa/challenge', {
      body: { challenge_token: challenge, code: field(form, 'code') },
    });
  } catch (error) {
    if (error instanceof ApiError && error.details.code === 'challenge_expired') {
      await clearChallengeCookie();
      redirect('/login?expired=1');
    }
    return failure(error);
  }

  await clearChallengeCookie();
  await setSessionCookie(session.access_token, session.expires_at);
  redirect(safeNext(field(form, 'next')));
}
