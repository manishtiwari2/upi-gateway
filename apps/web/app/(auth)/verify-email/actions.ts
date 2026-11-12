'use server';

import { apiRequest } from '../../../lib/server/api';
import { assertSameOrigin } from '../../../lib/server/csrf';
import { failure, field, type FormState } from '../../../lib/server/form';

export async function verifyEmailAction(_previous: FormState, form: FormData): Promise<FormState> {
  await assertSameOrigin();
  try {
    await apiRequest('/auth/verify-email', { body: { token: field(form, 'token') } });
  } catch (error) {
    return failure(error);
  }
  return { notice: 'Your email address is verified.' };
}
