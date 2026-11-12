'use server';

import { apiRequest } from '../../../lib/server/api';
import { assertSameOrigin } from '../../../lib/server/csrf';
import { failure, field, type FormState } from '../../../lib/server/form';

export async function forgotPasswordAction(_previous: FormState, form: FormData): Promise<FormState> {
  await assertSameOrigin();
  const email = field(form, 'email');
  try {
    await apiRequest('/auth/forgot-password', { body: { email } });
  } catch (error) {
    return failure(error, { email });
  }
  // The same words whether or not the address has an account.
  return { notice: 'If an account exists for that email, we have sent a link to reset the password.' };
}
