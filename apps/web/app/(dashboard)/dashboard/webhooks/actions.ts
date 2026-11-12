'use server';

import { revalidatePath } from 'next/cache';
import { authedRequest } from '../../../../lib/server/api';
import { assertSameOrigin } from '../../../../lib/server/csrf';
import { perform } from '../../../../lib/server/action';
import { failure, field, type FormState } from '../../../../lib/server/form';

const REFRESH = ['/dashboard/webhooks'];

/** Endpoint forms list event types as repeated `events` checkboxes. None ticked means "all events". */
const eventsFrom = (form: FormData) => form.getAll('events').filter((v): v is string => typeof v === 'string');

export interface SecretState extends FormState {
  /** A signing secret, returned once by create and rotate. */
  secret?: string;
}

export async function createEndpointAction(_previous: SecretState, form: FormData): Promise<SecretState> {
  await assertSameOrigin();
  const values = { url: field(form, 'url'), description: field(form, 'description') };
  try {
    const created = await authedRequest<{ secret: string }>('/merchant/webhook-endpoints', {
      body: {
        url: values.url,
        environment: field(form, 'environment') === 'live' ? 'live' : 'sandbox',
        events: eventsFrom(form),
        ...(values.description ? { description: values.description } : {}),
      },
    });
    revalidatePath('/dashboard/webhooks');
    return { secret: created.secret };
  } catch (error) {
    return failure(error, values);
  }
}

export async function rotateSecretAction(_previous: SecretState, form: FormData): Promise<SecretState> {
  await assertSameOrigin();
  try {
    const rotated = await authedRequest<{ secret: string }>(
      `/merchant/webhook-endpoints/${encodeURIComponent(field(form, 'id'))}/rotate-secret`,
      { method: 'POST' },
    );
    revalidatePath('/dashboard/webhooks');
    return { secret: rotated.secret };
  } catch (error) {
    return failure(error);
  }
}

export async function updateEndpointAction(_previous: FormState, form: FormData): Promise<FormState> {
  const values = { url: field(form, 'url'), description: field(form, 'description') };
  return perform(
    () =>
      authedRequest(`/merchant/webhook-endpoints/${encodeURIComponent(field(form, 'id'))}`, {
        method: 'PATCH',
        body: {
          url: values.url,
          events: eventsFrom(form),
          description: values.description || null,
          active: field(form, 'active') === 'on',
        },
      }),
    { notice: 'Endpoint saved.', refresh: REFRESH, values },
  );
}

export async function deleteEndpointAction(_previous: FormState, form: FormData): Promise<FormState> {
  return perform(
    () => authedRequest(`/merchant/webhook-endpoints/${encodeURIComponent(field(form, 'id'))}`, { method: 'DELETE' }),
    { notice: 'Endpoint deleted.', refresh: REFRESH },
  );
}

export async function sendTestAction(_previous: FormState, form: FormData): Promise<FormState> {
  return perform(
    () =>
      authedRequest(`/merchant/webhook-endpoints/${encodeURIComponent(field(form, 'id'))}/test`, { method: 'POST' }),
    { notice: 'Test event queued. It appears in the event log in a moment.', refresh: ['/dashboard/webhooks/events'] },
  );
}

export async function resendEventAction(_previous: FormState, form: FormData): Promise<FormState> {
  const id = field(form, 'id');
  return perform(() => authedRequest(`/merchant/webhook-events/${encodeURIComponent(id)}/resend`, { method: 'POST' }), {
    notice: 'Queued to be sent again.',
    refresh: ['/dashboard/webhooks/events', `/dashboard/webhooks/events/${id}`, '/dashboard'],
  });
}
