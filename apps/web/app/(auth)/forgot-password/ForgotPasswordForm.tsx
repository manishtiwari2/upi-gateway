'use client';

import Link from 'next/link';
import { useActionState } from 'react';
import { Button } from '../../../components/Button';
import { Field } from '../../../components/Field';
import { FormMessage } from '../../../components/FormMessage';
import styles from '../auth.module.css';
import { forgotPasswordAction } from './actions';

export function ForgotPasswordForm() {
  const [state, action, pending] = useActionState(forgotPasswordAction, {});
  return (
    <form action={action} className={styles.form} noValidate>
      <FormMessage state={state} />
      <Field
        label="Email"
        name="email"
        type="email"
        autoComplete="username"
        required
        defaultValue={state.values?.email}
        error={state.fieldErrors?.email}
      />
      <Button type="submit" full loading={pending}>
        Send reset link
      </Button>
      <Link href="/login">Back to log in</Link>
    </form>
  );
}
