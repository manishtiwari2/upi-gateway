import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getMe } from '../../../lib/server/me';
import styles from '../auth.module.css';
import { SignupForm } from './SignupForm';

export const metadata: Metadata = { title: 'Create account' };

export default async function SignupPage() {
  if (await getMe()) redirect('/dashboard');
  return (
    <>
      <h1 className={styles.title}>Create your account</h1>
      <p className={styles.muted}>Start in sandbox right away. Live payments open after we approve your business.</p>
      <SignupForm />
    </>
  );
}
