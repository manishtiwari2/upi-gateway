'use server';

import { redirect } from 'next/navigation';
import { apiRequest } from '../../../lib/server/api';
import { assertSameOrigin } from '../../../lib/server/csrf';
import { failure, field, type FormState } from '../../../lib/server/form';

export async function resetPasswordAction(_previous: FormState, form: FormData): Promise<FormState> {
  await assertSameOrigin();
  try {
    await apiRequest('/auth/reset-password', {
      body: { token: field(form, 'token'), new_password: field(form, 'new_password') },
    });
  } catch (error) {
    return failure(error);
  }
  redirect('/login?reset=1'); // every session was ended by the reset, so log in fresh
}
