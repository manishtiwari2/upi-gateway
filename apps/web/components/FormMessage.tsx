import { Alert } from './Alert';
import type { FormState } from '../lib/server/form';

/** The form-level message of an action: a success notice or an error that belongs to no single input. */
export function FormMessage({ state }: { state: FormState }) {
  if (state.error) return <Alert tone="error">{state.error}</Alert>;
  if (state.notice) return <Alert tone="success">{state.notice}</Alert>;
  return null;
}
