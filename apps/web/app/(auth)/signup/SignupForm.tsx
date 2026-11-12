'use client';

import Link from 'next/link';
import { useActionState } from 'react';
import { Button } from '../../../components/Button';
import { Field } from '../../../components/Field';
import { FormMessage } from '../../../components/FormMessage';
import styles from '../auth.module.css';
import { signupAction } from './actions';

export function SignupForm() {
  const [state, action, pending] = useActionState(signupAction, {});
  const errors = state.fieldErrors ?? {};
  return (
    <form action={action} className={styles.form} noValidate>
      <FormMessage state={state} />
      <Field
        label="Your name"
        name="name"
        autoComplete="name"
        required
        defaultValue={state.values?.name}
        error={errors.name}
      />
      <Field
        label="Business name"
        name="business_name"
        autoComplete="organization"
        required
        defaultValue={state.values?.business_name}
        error={errors.business_name}
      />
      <Field
        label="Email"
        name="email"
        type="email"
        autoComplete="username"
        required
        defaultValue={state.values?.email}
        error={errors.email}
      />
      <Field
        label="Password"
        name="password"
        type="password"
        autoComplete="new-password"
        required
        hint="At least 10 characters."
        error={errors.password}
      />
      <Button type="submit" full loading={pending}>
        Create account
      </Button>
      <p className={styles.muted}>
        Already have an account? <Link href="/login">Log in</Link>
      </p>
    </form>
  );
}
