'use server';

import { redirect } from 'next/navigation';
import { apiRequest } from '../../../lib/server/api';
import { assertSameOrigin } from '../../../lib/server/csrf';
import { failure, field, type FormState } from '../../../lib/server/form';
import { setSessionCookie } from '../../../lib/server/session';

export async function signupAction(_previous: FormState, form: FormData): Promise<FormState> {
  await assertSameOrigin();
  const values = {
    name: field(form, 'name'),
    business_name: field(form, 'business_name'),
    email: field(form, 'email'),
  };

  let session: { access_token: string; expires_at: string };
  try {
    session = await apiRequest('/auth/signup', { body: { ...values, password: field(form, 'password') } });
  } catch (error) {
    return failure(error, values);
  }
  await setSessionCookie(session.access_token, session.expires_at);
  redirect('/dashboard');
}
