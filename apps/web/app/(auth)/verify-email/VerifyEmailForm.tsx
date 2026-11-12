'use client';

import { useActionState } from 'react';
import { Button, ButtonLink } from '../../../components/Button';
import { FormMessage } from '../../../components/FormMessage';
import styles from '../auth.module.css';
import { verifyEmailAction } from './actions';

/** The link in the email opens this page; the token is only spent when the person clicks the button. */
export function VerifyEmailForm({ token }: { token: string }) {
  const [state, action, pending] = useActionState(verifyEmailAction, {});

  if (state.notice) {
    return (
      <div className={styles.form}>
        <FormMessage state={state} />
        <ButtonLink href="/dashboard" full>
          Continue to the dashboard
        </ButtonLink>
      </div>
    );
  }

  return (
    <form action={action} className={styles.form}>
      <FormMessage state={state} />
      <input type="hidden" name="token" value={token} />
      <Button type="submit" full loading={pending}>
        Verify my email
      </Button>
    </form>
  );
}
