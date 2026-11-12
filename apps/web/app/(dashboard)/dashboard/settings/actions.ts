'use server';

import { authedRequest } from '../../../../lib/server/api';
import { perform } from '../../../../lib/server/action';
import { field, type FormState } from '../../../../lib/server/form';

export async function saveSettingsAction(_previous: FormState, form: FormData): Promise<FormState> {
  const domains = field(form, 'allowed_redirect_domains')
    .split(/[\s,]+/)
    .map((d) => d.trim())
    .filter(Boolean);
  const name = field(form, 'name');
  const body: Record<string, unknown> = {
    rotation_mode: field(form, 'rotation_mode'),
    allowed_redirect_domains: domains,
  };
  // Only owners send the name (the field is disabled for others, so it is absent from their form).
  if (form.has('name')) body.name = name;

  return perform(() => authedRequest('/merchant/settings', { method: 'PATCH', body }), {
    notice: 'Settings saved.',
    refresh: ['/dashboard', '/dashboard/settings'],
    values: { name, allowed_redirect_domains: field(form, 'allowed_redirect_domains') },
  });
}
