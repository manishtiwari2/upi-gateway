'use client';

import Link from 'next/link';
import { useActionState } from 'react';
import { Button } from '../../../components/Button';
import { Field } from '../../../components/Field';
import { FormMessage } from '../../../components/FormMessage';
import styles from '../auth.module.css';
import { twoFactorAction } from './actions';

export function TwoFactorForm({ next }: { next: string }) {
  const [state, action, pending] = useActionState(twoFactorAction, {});
  return (
    <form action={action} className={styles.form} noValidate>
      <FormMessage state={state} />
      <input type="hidden" name="next" value={next} />
      <Field
        label="Code"
        name="code"
        autoComplete="one-time-code"
        autoCapitalize="characters"
        spellCheck={false}
        required
        autoFocus
        hint="The 6-digit code from your authenticator app, or one of your recovery codes."
        error={state.fieldErrors?.code}
      />
      <Button type="submit" full loading={pending}>
        Verify and log in
      </Button>
      <Link href="/login">Start over</Link>
    </form>
  );
}
