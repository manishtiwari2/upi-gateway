import type { Metadata } from 'next';
import { BRAND } from '../../../components/Logo';
import styles from '../legal.module.css';

export const metadata: Metadata = { title: 'Privacy policy' };

export default function PrivacyPage() {
  return (
    <>
      <h1>Privacy policy</h1>
      <p className={styles.updated}>Last updated: [date]</p>

      <p className={styles.key}>
        <strong>We never hold your money, and we do not need your customers&apos; bank details.</strong> Payments go
        straight to the merchant&apos;s own bank account or payment gateway account. {BRAND} only stores what is needed
        to match a payment to an order.
      </p>

      <h2>1. Who is responsible</h2>
      <p>[Legal entity name], [registered address]. Grievance officer / data protection contact: [name], [email].</p>

      <h2>2. What we collect</h2>
      <ul>
        <li>
          <strong>Merchants and team members:</strong> name, email, business name, login and security data (hashed
          password, two-factor settings, sessions with device and IP address), and an audit log of actions.
        </li>
        <li>
          <strong>Orders:</strong> amount, the merchant&apos;s order reference, status, timestamps, and any customer
          details the merchant chooses to send (for example a name, email or phone number).
        </li>
        <li>
          <strong>Payment evidence:</strong> the UPI transaction reference (UTR) and the payment gateway&apos;s
          transaction id and status. We do not receive card numbers, bank account numbers or UPI PINs.
        </li>
        <li>
          <strong>Gateway credentials:</strong> stored encrypted (AES-256-GCM) and used only to talk to that gateway.
        </li>
      </ul>

      <h2>3. Why we use it</h2>
      <ul>
        <li>To run the service: create orders, confirm payments, send webhooks and process refunds.</li>
        <li>To keep accounts secure and to prevent fraud and abuse.</li>
        <li>To meet legal and regulatory obligations.</li>
      </ul>

      <h2>4. Who we share it with</h2>
      <ul>
        <li>The merchant whose order it is, and the payment gateway the merchant chose.</li>
        <li>
          Service providers that host or operate the service: [hosting provider], [email provider], [error tracking].
        </li>
        <li>Authorities, when the law requires it.</li>
      </ul>
      <p>We do not sell personal data.</p>

      <h2>5. How long we keep it</h2>
      <p>
        [Retention periods for orders, audit logs, sessions and webhook logs, aligned with legal record-keeping
        requirements.]
      </p>

      <h2>6. Your rights</h2>
      <p>
        You can ask to access, correct or delete your personal data, subject to legal retention duties, by writing to
        [email]. Customers of a merchant should contact that merchant first.
      </p>

      <h2>7. Security</h2>
      <p>
        Secrets are stored as hashes or encrypted, connections use HTTPS, logins can use two-factor authentication, and
        access is limited by role. No system is perfectly secure; we will notify affected users of a breach as the law
        requires.
      </p>

      <h2>8. Cookies</h2>
      <p>
        We use only necessary cookies: your login session, your sandbox or live view, and your colour theme. [Analytics
        cookies, if any.]
      </p>
    </>
  );
}
