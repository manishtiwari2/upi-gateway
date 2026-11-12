import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { safeNext } from '../../../lib/server/form';
import { getChallengeToken } from '../../../lib/server/session';
import styles from '../auth.module.css';
import { TwoFactorForm } from './TwoFactorForm';

export const metadata: Metadata = { title: 'Two-factor authentication' };

export default async function TwoFactorPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  // No challenge cookie means the password step was not done (or it timed out): start again.
  if (!(await getChallengeToken())) redirect('/login');
  const { next } = await searchParams;
  return (
    <>
      <h1 className={styles.title}>Two-factor authentication</h1>
      <TwoFactorForm next={safeNext(next)} />
    </>
  );
}
