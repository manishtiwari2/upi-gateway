'use client';

import { useActionState } from 'react';
import { Button } from '../../../../components/Button';
import { Field } from '../../../../components/Field';
import { FormMessage } from '../../../../components/FormMessage';
import { acceptInviteAction } from '../../../(dashboard)/actions';
import styles from '../../auth.module.css';

/** `needsAccount`: the invited person has no account yet, so they choose a name and password here. */
export function InviteForm({ token, needsAccount, label }: { token: string; needsAccount: boolean; label: string }) {
  const [state, action, pending] = useActionState(acceptInviteAction, {});
  const errors = state.fieldErrors ?? {};
  return (
    <form action={action} className={styles.form} noValidate>
      <FormMessage state={state} />
      <input type="hidden" name="token" value={token} />
      {needsAccount ? (
        <>
          <Field
            label="Your name"
            name="name"
            autoComplete="name"
            required
            defaultValue={state.values?.name}
            error={errors.name}
          />
          <Field
            label="Choose a password"
            name="password"
            type="password"
            autoComplete="new-password"
            required
            hint="At least 10 characters."
            error={errors.password}
          />
        </>
      ) : null}
      <Button type="submit" full loading={pending}>
        {label}
      </Button>
    </form>
  );
}
