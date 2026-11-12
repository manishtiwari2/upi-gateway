import type { Metadata } from 'next';
import styles from '../auth.module.css';
import { ForgotPasswordForm } from './ForgotPasswordForm';

export const metadata: Metadata = { title: 'Forgot password' };

export default function ForgotPasswordPage() {
  return (
    <>
      <h1 className={styles.title}>Forgot your password?</h1>
      <p className={styles.muted}>Enter your email and we will send you a link to choose a new one.</p>
      <ForgotPasswordForm />
    </>
  );
}
