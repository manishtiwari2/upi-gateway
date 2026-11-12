import type { Metadata } from 'next';
import Link from 'next/link';
import { Alert } from '../../../components/Alert';
import styles from '../auth.module.css';
import { ResetPasswordForm } from './ResetPasswordForm';

export const metadata: Metadata = { title: 'Choose a new password' };

export default async function ResetPasswordPage({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const { token } = await searchParams;
  return (
    <>
      <h1 className={styles.title}>Choose a new password</h1>
      {token ? (
        <ResetPasswordForm token={token} />
      ) : (
        <>
          <Alert tone="error">This link is incomplete. Open the link from the email again.</Alert>
          <Link href="/forgot-password">Ask for a new link</Link>
        </>
      )}
    </>
  );
}
