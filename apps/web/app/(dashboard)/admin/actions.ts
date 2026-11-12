'use server';

import { authedRequest } from '../../../lib/server/api';
import { perform } from '../../../lib/server/action';
import { field, type FormState } from '../../../lib/server/form';

export async function setStatusAction(_previous: FormState, form: FormData): Promise<FormState> {
  const id = field(form, 'id');
  const decision = field(form, 'decision') === 'approve' ? 'approve' : 'suspend';
  const values = { reason: field(form, 'reason') };
  return perform(() => authedRequest(`/admin/merchants/${encodeURIComponent(id)}/${decision}`, { body: values }), {
    notice: decision === 'approve' ? 'Merchant approved.' : 'Merchant suspended.',
    refresh: ['/admin', `/admin/merchants/${id}`, '/admin/audit-logs'],
    values,
  });
}

export async function changePlanAction(_previous: FormState, form: FormData): Promise<FormState> {
  const id = field(form, 'id');
  return perform(
    () =>
      authedRequest(`/admin/merchants/${encodeURIComponent(id)}/plan`, {
        method: 'PATCH',
        body: { plan: field(form, 'plan'), reason: field(form, 'reason') },
      }),
    { notice: 'Plan changed.', refresh: ['/admin', `/admin/merchants/${id}`, '/admin/audit-logs'] },
  );
}
