import type { Metadata } from 'next';
import { BRAND } from '../../../components/Logo';
import styles from '../legal.module.css';

export const metadata: Metadata = { title: 'Terms of service' };

export default function TermsPage() {
  return (
    <>
      <h1>Terms of service</h1>
      <p className={styles.updated}>Last updated: [date]</p>

      <p className={styles.key}>
        <strong>We never hold your money.</strong> {BRAND} is software that creates payment requests and confirms
        payments. Customers pay directly into the merchant&apos;s own bank account (UPI) or the merchant&apos;s own
        payment gateway account. {BRAND} does not receive, hold, settle or pay out funds at any time.
      </p>

      <h2>1. Who we are</h2>
      <p>
        These terms are between you and [legal entity name], [registered address], [company identification number]
        (&quot;we&quot;, &quot;us&quot;). Contact: [support email].
      </p>

      <h2>2. The service</h2>
      <ul>
        <li>An API and dashboard to create orders, show a UPI QR code or payment link, and track payment status.</li>
        <li>
          Optional connections to payment gateways (for example PhonePe, Paytm, Razorpay or Cashfree) using your own
          merchant account with that gateway. Your agreement with each gateway is between you and that gateway.
        </li>
        <li>Signed webhooks, refunds requested through your gateway, team access and audit logs.</li>
      </ul>

      <h2>3. Your account</h2>
      <ul>
        <li>You must give accurate business details and keep your login, API secrets and webhook secrets safe.</li>
        <li>
          Live payments need a verified email and our approval. We may refuse, suspend or close accounts that break
          these terms or the law, with a written reason.
        </li>
        <li>You are responsible for everything done with your account, keys and team members.</li>
      </ul>

      <h2>4. Payments and your responsibilities</h2>
      <ul>
        <li>
          You are responsible for checking manual UPI payments (UTR review) against your own bank statement before you
          approve them.
        </li>
        <li>
          Refunds, chargebacks, disputes, taxes and invoices for your sales are your responsibility and, for gateway
          payments, are handled under your agreement with the gateway.
        </li>
        <li>You must follow the rules of NPCI, your bank and your payment gateway, and applicable Indian law.</li>
      </ul>

      <h2>5. Acceptable use</h2>
      <p>
        You may not use the service for illegal goods or services, fraud, money laundering, or anything your bank or
        gateway prohibits. [List of prohibited businesses].
      </p>

      <h2>6. Plans and fees</h2>
      <p>
        Plan limits are shown on our pricing page. [Fees, billing cycle, taxes and refund policy for subscription fees].
      </p>

      <h2>7. Availability and changes</h2>
      <p>
        We aim for high availability but do not guarantee the service will be uninterrupted. [Service level, if any]. We
        may change these terms with [notice period] notice.
      </p>

      <h2>8. Liability</h2>
      <p>[Limitation of liability, indemnity and warranty disclaimer, to be written by a lawyer.]</p>

      <h2>9. Law and disputes</h2>
      <p>These terms are governed by the laws of India. Courts at [city] have jurisdiction. [Grievance officer].</p>

      <h2>10. Trademarks</h2>
      <p>
        UPI is a trademark of the National Payments Corporation of India (NPCI). {BRAND} is not affiliated with,
        endorsed by or sponsored by NPCI. Payment app and gateway names are trademarks of their owners and are used only
        to describe compatibility.
      </p>
    </>
  );
}
