'use server';

import { authedRequest } from '../../../../lib/server/api';
import { perform } from '../../../../lib/server/action';
import { field, type FormState } from '../../../../lib/server/form';

const REFRESH = ['/dashboard/team'];

export async function inviteAction(_previous: FormState, form: FormData): Promise<FormState> {
  const values = { email: field(form, 'email'), role: field(form, 'role') };
  return perform(() => authedRequest('/merchant/team/invites', { body: values }), {
    notice: `Invite sent to ${values.email}.`,
    refresh: REFRESH,
    values,
  });
}

export async function revokeInviteAction(_previous: FormState, form: FormData): Promise<FormState> {
  return perform(
    () => authedRequest(`/merchant/team/invites/${encodeURIComponent(field(form, 'id'))}`, { method: 'DELETE' }),
    { notice: 'Invite withdrawn.', refresh: REFRESH },
  );
}

export async function changeRoleAction(_previous: FormState, form: FormData): Promise<FormState> {
  return perform(
    () =>
      authedRequest(`/merchant/team/members/${encodeURIComponent(field(form, 'user_id'))}`, {
        method: 'PATCH',
        body: { role: field(form, 'role') },
      }),
    { notice: 'Role updated.', refresh: [...REFRESH, '/dashboard'] },
  );
}

export async function removeMemberAction(_previous: FormState, form: FormData): Promise<FormState> {
  return perform(
    () => authedRequest(`/merchant/team/members/${encodeURIComponent(field(form, 'user_id'))}`, { method: 'DELETE' }),
    { notice: 'Member removed. Their sessions here were ended.', refresh: REFRESH },
  );
}
