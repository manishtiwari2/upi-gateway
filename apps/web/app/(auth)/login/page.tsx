import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { Alert } from '../../../components/Alert';
import { safeNext } from '../../../lib/server/form';
import { getMe } from '../../../lib/server/me';
import styles from '../auth.module.css';
import { LoginForm } from './LoginForm';

export const metadata: Metadata = { title: 'Log in' };

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; expired?: string; reset?: string }>;
}) {
  const { next, expired, reset } = await searchParams;
  const destination = safeNext(next);
  if (await getMe()) redirect(destination);

  return (
    <>
      <h1 className={styles.title}>Log in</h1>
      {reset ? <Alert tone="success">Your password was changed. Log in with the new one.</Alert> : null}
      {expired ? <Alert tone="info">Your session ended. Please log in again.</Alert> : null}
      <LoginForm next={destination} />
    </>
  );
}
