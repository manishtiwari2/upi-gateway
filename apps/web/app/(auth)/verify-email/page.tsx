import type { Metadata } from 'next';
import Link from 'next/link';
import { Alert } from '../../../components/Alert';
import styles from '../auth.module.css';
import { VerifyEmailForm } from './VerifyEmailForm';

export const metadata: Metadata = { title: 'Verify your email' };

export default async function VerifyEmailPage({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const { token } = await searchParams;
  return (
    <>
      <h1 className={styles.title}>Verify your email</h1>
      {token ? (
        <>
          <p className={styles.muted}>Confirm that this is your email address to finish setting up your account.</p>
          <VerifyEmailForm token={token} />
        </>
      ) : (
        <>
          <Alert tone="error">This link is incomplete. Open the link from the email again.</Alert>
          <Link href="/login">Back to log in</Link>
        </>
      )}
    </>
  );
}
