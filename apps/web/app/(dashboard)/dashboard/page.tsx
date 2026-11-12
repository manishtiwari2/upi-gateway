import type { Metadata } from 'next';
import Link from 'next/link';
import { Alert } from '../../../components/Alert';
import { Badge, type BadgeTone } from '../../../components/Badge';
import { Card } from '../../../components/Card';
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

function Stat({ label, value, note, href }: { label: string; value: string; note?: string; href?: string }) {
  const body = (
    <>
      <span className={styles.statLabel}>{label}</span>
      <span className={styles.statValue}>{value}</span>
      {note ? <span className={styles.statLabel}>{note}</span> : null}
    </>
  );
  return href ? (
    <Link href={href} className={styles.stat} style={{ color: 'inherit', textDecoration: 'none' }}>
      {body}
    </Link>
  ) : (
    <div className={styles.stat}>{body}</div>
  );
}

export default async function OverviewPage() {
  const me = await requireMe();
  const environment = await getEnvironment();
  const stats = await authedRequest<Stats>(`/merchant/stats?environment=${environment}`);
  const status = STATUS[me.merchant?.status ?? ''] ?? { label: 'Unknown', tone: 'neutral' as const };
  const reviewLink = can(me, 'utrReview') ? '/dashboard/orders?awaiting=true' : undefined;

  return (
    <>
      <div>
        <h1 className={styles.pageTitle}>Welcome, {me.user.name}</h1>
        <p className={styles.statLabel}>
          {me.merchant?.name} · <Badge tone={status.tone}>{status.label}</Badge> · Viewing{' '}
          {environment === 'live' ? 'live' : 'sandbox'} data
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
          value={formatRupees(stats.paid_today.amount)}
          note={`${stats.paid_today.count} order${stats.paid_today.count === 1 ? '' : 's'}`}
        />
        <Stat
          label="Paid this month"
          value={formatRupees(stats.paid_this_month.amount)}
          note={`${stats.paid_this_month.count} order${stats.paid_this_month.count === 1 ? '' : 's'}`}
        />
        <Stat label="Pending orders" value={String(stats.pending_orders)} href="/dashboard/orders?status=pending" />
        <Stat label="Awaiting UTR review" value={String(stats.awaiting_utr_review)} href={reviewLink} />
        <Stat
          label="Failed webhook events"
          value={String(stats.failed_webhook_events)}
          href={can(me, 'webhooks') ? '/dashboard/webhooks/events?status=failed' : undefined}
        />
      </div>

      <Card title="Getting started">
        <ol className={styles.list}>
          <li>{me.user.email_verified ? 'Email verified.' : 'Verify your email address (check your inbox).'}</li>
          <li>Create a sandbox API key and make a test order.</li>
          <li>
            {me.merchant?.status === 'active'
              ? 'Add a payment account to take live payments.'
              : 'Wait for approval, then add a payment account for live payments.'}
          </li>
        </ol>
      </Card>
    </>
  );
}
