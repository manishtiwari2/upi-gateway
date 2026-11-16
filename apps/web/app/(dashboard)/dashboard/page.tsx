import type { Metadata } from 'next';
import Link from 'next/link';
import { Alert } from '../../../components/Alert';
import { Badge, type BadgeTone } from '../../../components/Badge';
import { Card } from '../../../components/Card';
import { Icon, type IconName } from '../../../components/Icon';
import { formatRupees } from '../../../lib/format';
import { authedRequest } from '../../../lib/server/api';
import { requireMe } from '../../../lib/server/me';
import { can } from '../../../lib/server/roles';
import { getEnvironment } from '../../../lib/server/session';
import styles from './shell.module.css';

export const metadata: Metadata = { title: 'Overview' };

interface Stats {
  paid_today: { count: number; amount: string };
  paid_this_month: { count: number; amount: string };
  pending_orders: number;
  awaiting_utr_review: number;
  failed_webhook_events: number;
}

const STATUS: Record<string, { label: string; tone: BadgeTone }> = {
  active: { label: 'Approved', tone: 'success' },
  pending_review: { label: 'Waiting for approval', tone: 'warning' },
  suspended: { label: 'Suspended', tone: 'danger' },
};

function Stat({
  label,
  value,
  note,
  href,
  icon,
}: {
  label: string;
  value: string;
  note?: string;
  href?: string;
  icon: IconName;
}) {
  const body = (
    <>
      <span className={styles.statTop}>
        <span className={styles.statLabel}>{label}</span>
        <span className={styles.statIcon}>
          <Icon name={icon} size={18} />
        </span>
      </span>
      <span className={styles.statValue}>{value}</span>
      {note ? <span className={styles.statNote}>{note}</span> : null}
    </>
  );
  return href ? (
    <Link href={href} className={styles.stat}>
      {body}
    </Link>
  ) : (
    <div className={styles.stat}>{body}</div>
  );
}

function plural(count: number, word: string) {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

export default async function OverviewPage() {
  const me = await requireMe();
  const environment = await getEnvironment();
  const stats = await authedRequest<Stats>(`/merchant/stats?environment=${environment}`);
  const status = STATUS[me.merchant?.status ?? ''] ?? { label: 'Unknown', tone: 'neutral' as const };
  const reviewLink = can(me, 'utrReview') ? '/dashboard/orders?awaiting=true' : undefined;
  const today = new Intl.DateTimeFormat('en-IN', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'Asia/Kolkata',
  }).format(new Date());
  const steps = [
    {
      done: me.user.email_verified,
      text: me.user.email_verified ? 'Email verified.' : 'Verify your email address (check your inbox).',
    },
    { done: false, text: 'Create a sandbox API key and make a test order.' },
    {
      done: false,
      text:
        me.merchant?.status === 'active'
          ? 'Add a payment account to take live payments.'
          : 'Wait for approval, then add a payment account for live payments.',
    },
  ];

  return (
    <>
      <div>
        <p className={styles.eyebrow}>{today}</p>
        <h1 className={styles.pageTitle}>Welcome, {me.user.name}</h1>
        <p className={styles.headMeta}>
          <span>{me.merchant?.name}</span>
          <Badge tone={status.tone}>{status.label}</Badge>
          <span>Viewing {environment === 'live' ? 'live' : 'sandbox'} data</span>
        </p>
      </div>

      {stats.awaiting_utr_review > 0 && reviewLink ? (
        <Alert tone="warning">
          {stats.awaiting_utr_review} payment{stats.awaiting_utr_review === 1 ? ' is' : 's are'} waiting for your
          review. <Link href={reviewLink}>Review now</Link>
        </Alert>
      ) : null}

      <div className={styles.grid}>
        <Stat
          label="Paid today"
          icon="check"
          value={formatRupees(stats.paid_today.amount)}
          note={plural(stats.paid_today.count, 'order')}
        />
        <Stat
          label="Paid this month"
          icon="chart"
          value={formatRupees(stats.paid_this_month.amount)}
          note={plural(stats.paid_this_month.count, 'order')}
        />
        <Stat
          label="Pending orders"
          icon="clock"
          value={String(stats.pending_orders)}
          note="Waiting for the customer"
          href="/dashboard/orders?status=pending"
        />
        <Stat
          label="Awaiting UTR review"
          icon="shield"
          value={String(stats.awaiting_utr_review)}
          note="Check against your bank"
          href={reviewLink}
        />
        <Stat
          label="Failed webhook events"
          icon="hook"
          value={String(stats.failed_webhook_events)}
          note="Not delivered after retries"
          href={can(me, 'webhooks') ? '/dashboard/webhooks/events?status=failed' : undefined}
        />
      </div>

      <Card title="Getting started">
        <ol className={styles.list}>
          {steps.map((step, index) => (
            <li key={step.text} className={`${styles.step} ${step.done ? styles.stepDone : ''}`}>
              <span className={styles.stepMark} aria-hidden="true">
                {step.done ? <Icon name="check" size={14} /> : index + 1}
              </span>
              <span>{step.text}</span>
            </li>
          ))}
        </ol>
      </Card>
    </>
  );
}
