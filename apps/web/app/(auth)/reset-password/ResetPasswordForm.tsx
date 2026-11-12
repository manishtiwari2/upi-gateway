'use client';

import { useActionState } from 'react';
import { Button } from '../../../components/Button';
import { Field } from '../../../components/Field';
import { FormMessage } from '../../../components/FormMessage';
import styles from '../auth.module.css';
import { resetPasswordAction } from './actions';

export function ResetPasswordForm({ token }: { token: string }) {
  const [state, action, pending] = useActionState(resetPasswordAction, {});
  return (
    <form action={action} className={styles.form} noValidate>
      <FormMessage state={state} />
      <input type="hidden" name="token" value={token} />
      <Field
        label="New password"
        name="new_password"
        type="password"
        autoComplete="new-password"
        required
        hint="At least 10 characters."
        error={state.fieldErrors?.new_password}
      />
      <Button type="submit" full loading={pending}>
        Change password
      </Button>
    </form>
  );
}
