import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Badge, type BadgeTone } from '../../../../../components/Badge';
import { Card } from '../../../../../components/Card';
import { EmptyState } from '../../../../../components/EmptyState';
import { ApiError } from '../../../../../lib/api';
import { formatDateTime, formatRupees } from '../../../../../lib/format';
import { authedRequest } from '../../../../../lib/server/api';
import { requireMe } from '../../../../../lib/server/me';
import { can } from '../../../../../lib/server/roles';
import { getEnvironment } from '../../../../../lib/server/session';
import page from '../../page.module.css';
import { OrderActions } from './OrderActions';

export const metadata: Metadata = { title: 'Order' };

interface Order {
  order_no: string;
  client_order_id: string;
  environment: string;
  status: string;
  amount: string;
  provider_test_mode: boolean | null;
  customer: { name: string | null; email: string | null; mobile: string | null };
  note: string | null;
  utr: string | null;
  verified_by: string | null;
  utr_review: {
    awaiting_review: boolean;
    customer_utr: string | null;
    attempts: number;
    last_rejection_reason: string | null;
  };
  paid_at: string | null;
  expires_at: string;
  created_at: string;
}
interface TimelineEvent {
  at: string;
  kind: string;
  title: string;
  detail: string | null;
}
interface Refund {
  refund_id: string;
  amount: string;
  status: string;
  reason: string | null;
  created_at: string;
}

const TONE: Record<string, BadgeTone> = {
  paid: 'success',
  pending: 'warning',
  expired: 'neutral',
  cancelled: 'neutral',
};
const REFUND_TONE: Record<string, BadgeTone> = { processed: 'success', pending: 'warning', failed: 'danger' };

export default async function OrderPage({ params }: { params: Promise<{ orderNo: string }> }) {
  const { orderNo } = await params;
  const me = await requireMe();
  const environment = await getEnvironment();
  const path = `/merchant/orders/${encodeURIComponent(orderNo)}`;

  let order: Order;
  try {
    order = await authedRequest<Order>(`${path}?environment=${environment}`);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }
  const isLive = order.environment === 'live';
  const isGateway = order.provider_test_mode !== null;

  const [timeline, refunds] = await Promise.all([
    authedRequest<{ data: TimelineEvent[] }>(`${path}/timeline?environment=${environment}`),
    isLive ? authedRequest<{ data: Refund[] }>(`${path}/refunds`) : Promise.resolve({ data: [] as Refund[] }),
  ]);

  const awaiting = isLive && order.utr_review.awaiting_review;
  return (
    <>
      <div className={page.header}>
        <div>
          <p>
            <Link href="/dashboard/orders">← Orders</Link>
          </p>
          <h1 className={page.title}>
            <span className={page.mono}>{order.order_no}</span>{' '}
            <Badge tone={TONE[order.status] ?? 'neutral'}>{order.status}</Badge>
          </h1>
        </div>
        <div className={page.actions}>
          <OrderActions
            orderNo={order.order_no}
            amount={order.amount}
            customerUtr={order.utr_review.customer_utr}
            canReview={awaiting && can(me, 'utrReview')}
            canRefund={isLive && order.status === 'paid' && isGateway && can(me, 'refunds')}
          />
        </div>
      </div>

      <div className={page.cols}>
        <Card title="Details">
          <dl className={page.kv}>
            <dt>Amount</dt>
            <dd>{formatRupees(order.amount)}</dd>
            <dt>Your order id</dt>
            <dd className={page.mono}>{order.client_order_id}</dd>
            <dt>Environment</dt>
            <dd>
              {order.environment}
              {order.provider_test_mode ? ' (gateway test mode)' : ''}
            </dd>
            <dt>Created</dt>
            <dd>{formatDateTime(order.created_at)}</dd>
            <dt>{order.status === 'pending' ? 'Expires' : 'Expiry'}</dt>
            <dd>{formatDateTime(order.expires_at)}</dd>
            {order.paid_at ? (
              <>
                <dt>Paid</dt>
                <dd>{formatDateTime(order.paid_at)}</dd>
              </>
            ) : null}
            {order.utr ? (
              <>
                <dt>Confirmed UTR</dt>
                <dd className={page.mono}>{order.utr}</dd>
              </>
            ) : null}
            {order.utr_review.customer_utr && !order.utr ? (
              <>
                <dt>UTR from customer</dt>
                <dd className={page.mono}>{order.utr_review.customer_utr}</dd>
              </>
            ) : null}
            {order.utr_review.last_rejection_reason ? (
              <>
                <dt>Last rejection</dt>
                <dd>{order.utr_review.last_rejection_reason}</dd>
              </>
            ) : null}
            {order.customer.name || order.customer.email || order.customer.mobile ? (
              <>
                <dt>Customer</dt>
                <dd>
                  {[order.customer.name, order.customer.email, order.customer.mobile].filter(Boolean).join(' · ')}
                </dd>
              </>
            ) : null}
            {order.note ? (
              <>
                <dt>Note</dt>
                <dd>{order.note}</dd>
              </>
            ) : null}
          </dl>
        </Card>

        <Card title="Timeline">
          <ol className={page.timeline}>
            {timeline.data.map((event, index) => (
              <li key={index}>
                <p className={page.timeTitle}>{event.title}</p>
                <p className={page.timeMeta}>
                  {formatDateTime(event.at)}
                  {event.detail ? ` · ${event.detail}` : ''}
                </p>
              </li>
            ))}
          </ol>
        </Card>
      </div>

      {isLive && isGateway ? (
        <Card title="Refunds">
          {refunds.data.length === 0 ? (
            <EmptyState title="No refunds">Refunds you send for this order are listed here.</EmptyState>
          ) : (
            <ul className={page.timeline}>
              {refunds.data.map((refund) => (
                <li key={refund.refund_id}>
                  <p className={page.timeTitle}>
                    {formatRupees(refund.amount)}{' '}
                    <Badge tone={REFUND_TONE[refund.status] ?? 'neutral'}>{refund.status}</Badge>
                  </p>
                  <p className={page.timeMeta}>
                    {formatDateTime(refund.created_at)}
                    {refund.reason ? ` · ${refund.reason}` : ''}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </Card>
      ) : null}
    </>
  );
}
