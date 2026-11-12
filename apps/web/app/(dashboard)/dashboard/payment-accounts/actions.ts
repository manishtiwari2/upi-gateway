'use server';

import { GATEWAY_FIELDS } from '../../../../lib/providers';
import { authedRequest } from '../../../../lib/server/api';
import { perform } from '../../../../lib/server/action';
import { field, type FormState } from '../../../../lib/server/form';

const REFRESH = ['/dashboard/payment-accounts'];

/** Credentials are collected by the provider's field names and sent once; the API stores them encrypted and never returns them. */
function credentialsFrom(form: FormData, provider: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const item of GATEWAY_FIELDS[provider] ?? []) out[item.name] = field(form, `cred_${item.name}`);
  return out;
}

const dailyLimit = (form: FormData) => field(form, 'daily_limit').trim() || null;

export async function createAccountAction(_previous: FormState, form: FormData): Promise<FormState> {
  const provider = field(form, 'provider');
  const values = {
    provider,
    label: field(form, 'label'),
    upi_id: field(form, 'upi_id'),
    payee_name: field(form, 'payee_name'),
    daily_limit: field(form, 'daily_limit'),
  };
  const common = { label: values.label, daily_limit: dailyLimit(form), is_default: field(form, 'is_default') === 'on' };
  const body =
    provider === 'manual_upi'
      ? { ...common, provider, upi_id: values.upi_id, payee_name: values.payee_name }
      : {
          ...common,
          provider,
          credentials: credentialsFrom(form, provider),
          test_mode: field(form, 'test_mode') === 'on',
        };
  return perform(() => authedRequest('/merchant/payment-accounts', { body }), {
    notice: 'Payment account added.',
    refresh: REFRESH,
    values,
  });
}

/** One action for every edit: the `intent` says which change was asked for. */
export async function updateAccountAction(_previous: FormState, form: FormData): Promise<FormState> {
  const id = field(form, 'id');
  const intent = field(form, 'intent');
  const provider = field(form, 'provider');

  let body: Record<string, unknown>;
  let notice = 'Saved.';
  switch (intent) {
    case 'details':
      body = { label: field(form, 'label'), daily_limit: dailyLimit(form) };
      if (provider !== 'manual_upi') body.test_mode = field(form, 'test_mode') === 'on';
      break;
    case 'activate':
      body = { active: true };
      notice = 'Account activated.';
      break;
    case 'deactivate':
      body = { active: false };
      notice = 'Account deactivated. New orders will not use it.';
      break;
    case 'default':
      body = { is_default: true };
      notice = 'This is now the default account.';
      break;
    case 'rotate':
      body = { credentials: credentialsFrom(form, provider) };
      notice = 'Credentials replaced.';
      break;
    default:
      return { error: 'Unknown change.' };
  }
  return perform(
    () => authedRequest(`/merchant/payment-accounts/${encodeURIComponent(id)}`, { method: 'PATCH', body }),
    {
      notice,
      refresh: REFRESH,
      values: { label: field(form, 'label'), daily_limit: field(form, 'daily_limit') },
    },
  );
}
