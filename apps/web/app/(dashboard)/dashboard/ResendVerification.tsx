'use client';

import { useActionState } from 'react';
import { Button } from '../../../components/Button';
import { resendVerificationAction } from '../actions';
import styles from './shell.module.css';

export function ResendVerification() {
  const [state, action, pending] = useActionState(resendVerificationAction, {});
  return (
    <form action={action} className={styles.inlineForm}>
      <Button type="submit" small variant="secondary" loading={pending}>
        Send the link again
      </Button>
      {state.notice ? <span role="status">{state.notice}</span> : null}
      {state.error ? <span role="alert">{state.error}</span> : null}
    </form>
  );
}
