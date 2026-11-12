'use server';

import { revalidatePath } from 'next/cache';
import { authedRequest } from '../../../../lib/server/api';
import { assertSameOrigin } from '../../../../lib/server/csrf';
import { perform } from '../../../../lib/server/action';
import { failure, field, type FormState } from '../../../../lib/server/form';

export interface NewKeyState extends FormState {
  /** The secret, returned once. Only its SHA-256 is stored on our side. */
  created?: { key: string; secret: string; environment: string };
}

export async function createKeyAction(_previous: NewKeyState, form: FormData): Promise<NewKeyState> {
  await assertSameOrigin();
  const environment = field(form, 'environment') === 'live' ? 'live' : 'sandbox';
  try {
    const created = await authedRequest<{ key: string; secret: string; environment: string }>('/merchant/api-keys', {
      body: { environment },
    });
    revalidatePath('/dashboard/api-keys');
    return { created: { key: created.key, secret: created.secret, environment: created.environment } };
  } catch (error) {
    return failure(error);
  }
}

export async function revokeKeyAction(_previous: FormState, form: FormData): Promise<FormState> {
  const id = field(form, 'id');
  return perform(() => authedRequest(`/merchant/api-keys/${encodeURIComponent(id)}`, { method: 'DELETE' }), {
    notice: 'API key revoked. Requests using it now fail.',
    refresh: ['/dashboard/api-keys'],
  });
}
