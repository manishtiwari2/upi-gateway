import type { PublicPlan } from '@upi/shared';
import type { Metadata } from 'next';
import Link from 'next/link';
import { Icon, type IconName } from '../components/Icon';
import { BRAND } from '../components/Logo';
import { SiteFooter, SiteHeader } from '../components/SiteChrome';
import { apiRequest } from '../lib/server/api';
import { getMe } from '../lib/server/me';
import styles from './landing.module.css';

export const metadata: Metadata = {
  title: { absolute: `${BRAND} · UPI payments straight to your bank` },
  description:
    'Create a UPI payment link with one API call. Customers pay with any UPI app, the money lands in your own bank account, and you get a signed webhook.',
};

const STEPS: { title: string; text: string }[] = [
  {
    title: 'Create an order',
    text: 'Your server calls POST /v1/orders with the amount. You get back a payment link for this one order.',
  },
  {
    title: 'Customer pays',
    text: 'They open the link and pay with any UPI app, a QR code, or your own PhonePe, Paytm, Razorpay or Cashfree account.',
  },
  {
    title: 'You get a signed webhook',
    text: 'We confirm the payment with the provider, mark the order paid, and send your server a signed event.',
  },
];

const FEATURES: { icon: IconName; title: string; text: string }[] = [
  {
    icon: 'bank',
    title: 'Your money, your account',
    text: 'Payments settle to your own bank or gateway account. No wallet, no payout delay, nothing held by us.',
  },
  {
    icon: 'link',
    title: 'Four gateways, one API',
    text: 'Connect PhonePe, Paytm, Razorpay or Cashfree, or start today with a plain UPI QR and UTR review.',
  },
  {
    icon: 'code',
    title: 'Built for developers',
    text: 'Idempotent orders, refunds, a full sandbox, signed webhooks with retries, and a typed Node SDK.',
  },
];

const SECURITY: { icon: IconName; title: string; text: string }[] = [
  {
    icon: 'shield',
    title: 'Verified before it counts',
    text: 'An order is marked paid only after the exact amount, order number and a signed provider answer match.',
  },
  {
    icon: 'lock',
    title: 'Secrets stay secret',
    text: 'API secrets are stored as hashes, gateway credentials are encrypted, and secrets are shown once.',
  },
  {
    icon: 'users',
    title: 'Teams and two-factor login',
    text: 'Owner, developer and support roles, two-factor login, and an audit log for every money action.',
  },
  {
    icon: 'hook',
    title: 'Webhooks you can trust',
    text: 'Every event is signed with HMAC-SHA256, retried on failure, and never sent to private networks.',
  },
];

const FAQ: { q: string; a: string }[] = [
  {
    q: `Does ${BRAND} hold my money?`,
    a: `No. Customers pay into your own bank account (UPI QR) or your own payment gateway account. ${BRAND} never receives, holds or pays out your funds.`,
  },
  {
    q: 'Do I need a payment gateway account?',
    a: 'No. You can start with a plain UPI ID and confirm payments by checking the customer’s UTR against your bank statement. Connect a gateway later for automatic confirmation.',
  },
  {
    q: 'Can I test without real money?',
    a: 'Yes. Every account starts in sandbox mode with test API keys. You can mark sandbox orders as paid or expired and receive the same webhooks as live ones.',
  },
  {
    q: 'How do I know a payment is real?',
    a: 'Gateway payments are confirmed by asking the provider directly, never by trusting a redirect. Manual UPI payments are confirmed by your team after checking the UTR.',
  },
  {
    q: 'When can I take live payments?',
    a: 'After you verify your email and we approve your business. Sandbox works from the first minute.',
  },
];

async function loadPlans(): Promise<PublicPlan[] | null> {
  try {
    return (await apiRequest<{ data: PublicPlan[] }>('/plans')).data;
  } catch {
    return null; // the page still renders; the pricing section says to check back
  }
}

const NUMBER = new Intl.NumberFormat('en-IN');

export default async function HomePage() {
  const [me, plans] = await Promise.all([getMe(), loadPlans()]);
  const signedIn = Boolean(me);

  return (
    <div className={styles.page}>
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      <div className={styles.bandWrap}>
        <div className={styles.band}>
          <SiteHeader signedIn={signedIn} onBand />
          <div className={styles.hero}>
            <div className={styles.heroCopy}>
              <p className={styles.pill}>
                <span>New</span> Node SDK and signed webhooks
              </p>
              <h1 className={styles.heroTitle}>
                UPI payments, <span>straight to your bank.</span>
              </h1>
              <p className={styles.lead}>
                Create a payment link with one API call. Your customer pays with any UPI app. You get a signed webhook
                the moment the money lands. We never hold your funds.
              </p>
              <div className={styles.cta}>
                <Link href={signedIn ? '/dashboard' : '/signup'} className={styles.ctaPrimary}>
                  {signedIn ? 'Open the dashboard' : 'Create free account'}
                </Link>
                <Link href="/docs" className={styles.ctaGlass}>
                  Read the docs
                </Link>
              </div>
              <ul className={styles.trust}>
                <li>
                  <Icon name="shield" size={16} /> No funds held
                </li>
                <li>
                  <Icon name="lock" size={16} /> 2FA and audit log
                </li>
                <li>
                  <Icon name="bolt" size={16} /> Sandbox from minute one
                </li>
              </ul>
            </div>
            <PhoneMockup />
          </div>
        </div>
      </div>

      <main id="main" className={styles.main}>
        <p className={styles.rails}>
          <span>Works with</span>
          <strong>PhonePe</strong>
          <strong>Paytm</strong>
          <strong>Razorpay</strong>
          <strong>Cashfree</strong>
          <strong>Any UPI app</strong>
        </p>

        <section id="how-it-works" className={styles.section} aria-labelledby="how-title">
          <p className={styles.kicker}>How it works</p>
          <h2 id="how-title" className={styles.sectionTitle}>
            Live in three steps
          </h2>
          <ol className={styles.steps}>
            {STEPS.map((step, index) => (
              <li key={step.title} className={styles.card}>
                <span className={styles.stepNo}>{index + 1}</span>
                <h3>{step.title}</h3>
                <p>{step.text}</p>
              </li>
            ))}
          </ol>
        </section>

        <section className={styles.section} aria-labelledby="features-title">
          <p className={styles.kicker}>Why {BRAND}</p>
          <h2 id="features-title" className={styles.sectionTitle}>
            Everything you need to collect UPI payments
          </h2>
          <ul className={styles.features}>
            {FEATURES.map((feature) => (
              <li key={feature.title} className={styles.card}>
                <span className={styles.chip}>
                  <Icon name={feature.icon} />
                </span>
                <h3>{feature.title}</h3>
                <p>{feature.text}</p>
              </li>
            ))}
          </ul>
        </section>

        <section className={`${styles.section} ${styles.securityBand}`} aria-labelledby="security-title">
          <p className={styles.kicker}>Security</p>
          <h2 id="security-title" className={styles.sectionTitle}>
            Built so money is never marked paid by mistake
          </h2>
          <ul className={styles.security}>
            {SECURITY.map((item) => (
              <li key={item.title}>
                <span className={styles.chip}>
                  <Icon name={item.icon} />
                </span>
                <div>
                  <h3>{item.title}</h3>
                  <p>{item.text}</p>
                </div>
              </li>
            ))}
          </ul>
        </section>

        <section id="pricing" className={styles.section} aria-labelledby="pricing-title">
          <p className={styles.kicker}>Pricing</p>
          <h2 id="pricing-title" className={styles.sectionTitle}>
            Start free. Grow when you need to.
          </h2>
          {plans ? (
            <ul className={styles.plans}>
              {plans.map((plan) => (
                <li key={plan.id} className={`${styles.card} ${plan.id === 'starter' ? styles.featured : ''}`}>
                  {plan.id === 'starter' ? <span className={styles.tag}>Most popular</span> : null}
                  <h3>{plan.name}</h3>
                  <p className={styles.planBig}>{NUMBER.format(plan.limits.live_orders_per_month)}</p>
                  <p className={styles.planPer}>live orders a month</p>
                  <ul className={styles.planList}>
                    <li>
                      <Icon name="check" size={16} /> {plan.limits.webhook_endpoints} webhook endpoints
                    </li>
                    <li>
                      <Icon name="check" size={16} /> {plan.limits.team_members} team members
                    </li>
                    <li>
                      <Icon name="check" size={16} /> {plan.limits.payment_accounts} payment accounts
                    </li>
                    <li>
                      <Icon name="check" size={16} /> Unlimited sandbox orders
                    </li>
                  </ul>
                </li>
              ))}
            </ul>
          ) : (
            <p className={styles.muted}>Plans could not be loaded right now. Please check back in a moment.</p>
          )}
          <p className={styles.muted}>
            Every account starts on Free. Contact us from your dashboard to move to a bigger plan.
          </p>
        </section>

        <section id="faq" className={styles.section} aria-labelledby="faq-title">
          <p className={styles.kicker}>FAQ</p>
          <h2 id="faq-title" className={styles.sectionTitle}>
            Questions merchants ask
          </h2>
          <div className={styles.faq}>
            {FAQ.map((item) => (
              <details key={item.q} className={styles.faqItem}>
                <summary>
                  {item.q}
                  <Icon name="chevron" size={18} className={styles.faqIcon} />
                </summary>
                <p>{item.a}</p>
              </details>
            ))}
          </div>
        </section>

        <section className={styles.final} aria-labelledby="final-title">
          <h2 id="final-title">Take your first sandbox payment today.</h2>
          <p>Free account, test keys in a minute, no card needed.</p>
          <div className={styles.cta}>
            <Link href={signedIn ? '/dashboard' : '/signup'} className={styles.ctaPrimary}>
              {signedIn ? 'Open the dashboard' : 'Create free account'}
            </Link>
            <Link href="/docs/guide" className={styles.ctaGlass}>
              Integration guide
            </Link>
          </div>
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}

/** Decorative preview of the checkout. Hidden from screen readers; the copy around it says the same thing. */
function PhoneMockup() {
  return (
    <div className={styles.phone} aria-hidden="true">
      <div className={styles.screen}>
        <div className={styles.status}>
          <span>9:41</span>
          <span className={styles.notch} />
          <span>5G</span>
        </div>
        <div className={styles.miniBand}>
          <span className={styles.miniMark}>SK</span>
          <div>
            <div className={styles.miniName}>Sharma Kirana Store</div>
            <div className={styles.miniSub}>Secure checkout</div>
          </div>
        </div>
        <div className={styles.miniCard}>
          <div className={styles.miniEyebrow}>Amount to pay</div>
          <div className={styles.miniAmount}>₹1,249.00</div>
        </div>
        <div className={styles.miniList}>
          <div>
            <i />
            PhonePe
          </div>
          <div>
            <i />
            Google Pay
          </div>
          <div>
            <i />
            Paytm
          </div>
        </div>
        <div className={styles.miniPay}>
          <span>Open UPI app</span>
        </div>
      </div>
    </div>
  );
}
