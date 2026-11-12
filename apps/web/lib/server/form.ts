import { ApiError } from '../api';

/** What a form action hands back to its form. `values` refills the inputs (never passwords). */
export interface FormState {
  error?: string;
  fieldErrors?: Record<string, string>;
  notice?: string;
  values?: Record<string, string>;
}

export function field(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

/** Turns an API failure into form state. Anything else is not ours to explain, so it is not swallowed. */
export function failure(error: unknown, values?: Record<string, string>): FormState {
  if (!(error instanceof ApiError)) throw error;
  const { fields } = error.details;
  return fields ? { fieldErrors: fields, values } : { error: error.message, values };
}

/**
 * Only same-site paths inside the app are allowed as a post-login destination,
 * so a crafted link cannot send someone to another site after they sign in.
 */
export function safeNext(value: string | null | undefined, fallback = '/dashboard'): string {
  if (!value || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return fallback;
  return /^\/(dashboard|admin|invite)(\/|\?|$)/.test(value) ? value : fallback;
}
