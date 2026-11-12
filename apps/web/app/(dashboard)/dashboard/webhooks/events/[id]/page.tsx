import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Badge, type BadgeTone } from '../../../../../../components/Badge';
import { Card } from '../../../../../../components/Card';
import { ConfirmButton } from '../../../../../../components/ConfirmButton';
import { NoAccess } from '../../../../../../components/NoAccess';
import { Table } from '../../../../../../components/Table';
import { ApiError } from '../../../../../../lib/api';
import { formatDateTime } from '../../../../../../lib/format';
import { authedRequest } from '../../../../../../lib/server/api';
import { requireMe } from '../../../../../../lib/server/me';
import { can } from '../../../../../../lib/server/roles';
import page from '../../../page.module.css';
import { resendEventAction } from '../../actions';

export const metadata: Metadata = { title: 'Webhook event' };

interface EventDetail {
  id: string;
  event_id: string;
  type: string;
  status: string;
  attempts: number;
  order_no: string | null;
  last_error: string | null;
  created_at: string;
  delivered_at: string | null;
  payload: unknown;
  deliveries: {
    attempt: number;
    success: boolean;
    response_code: number | null;
    response_body: string | null;
    error: string | null;
    duration_ms: number | null;
    created_at: string;
  }[];
}

const TONE: Record<string, BadgeTone> = { delivered: 'success', pending: 'warning', failed: 'danger' };

export default async function WebhookEventPage({ params }: { params: Promise<{ id: string }> }) {
  const me = await requireMe();
  if (!can(me, 'webhooks')) return <NoAccess what="webhooks" />;
  const { id } = await params;

  let event: EventDetail;
  try {
    event = await authedRequest<EventDetail>(`/merchant/webhook-events/${encodeURIComponent(id)}`);
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 400)) notFound();
    throw error;
  }

  return (
    <>
      <div className={page.header}>
        <div>
          <p>
            <Link href="/dashboard/webhooks/events">← Events</Link>
          </p>
          <h1 className={page.title}>
            <span className={page.mono}>{event.type}</span>{' '}
            <Badge tone={TONE[event.status] ?? 'neutral'}>{event.status}</Badge>
          </h1>
        </div>
        <ConfirmButton
          label="Resend"
          title="Send this event again?"
          confirmLabel="Resend"
          variant="primary"
          action={resendEventAction}
          hidden={{ id: event.id }}
        >
          <p>The same event, with the same id, is queued to be delivered again. Your server must handle repeats.</p>
        </ConfirmButton>
      </div>

      <Card title="Details">
        <dl className={page.kv}>
          <dt>Event id</dt>
          <dd className={page.mono}>{event.event_id}</dd>
          <dt>Order</dt>
          <dd className={page.mono}>
            {event.order_no ? <Link href={`/dashboard/orders/${event.order_no}`}>{event.order_no}</Link> : 'None'}
          </dd>
          <dt>Created</dt>
          <dd>{formatDateTime(event.created_at)}</dd>
          {event.delivered_at ? (
            <>
              <dt>Delivered</dt>
              <dd>{formatDateTime(event.delivered_at)}</dd>
            </>
          ) : null}
          {event.last_error ? (
            <>
              <dt>Last error</dt>
              <dd>{event.last_error}</dd>
            </>
          ) : null}
        </dl>
      </Card>

      <Card title="Delivery attempts">
        {event.deliveries.length === 0 ? (
          <p className={page.sub}>No attempt has been made yet.</p>
        ) : (
          <Table caption="Delivery attempts">
            <thead>
              <tr>
                <th scope="col">#</th>
                <th scope="col">Result</th>
                <th scope="col">Response</th>
                <th scope="col">Time</th>
                <th scope="col">When</th>
              </tr>
            </thead>
            <tbody>
              {event.deliveries.map((attempt) => (
                <tr key={attempt.attempt}>
                  <td>{attempt.attempt}</td>
                  <td>
                    <Badge tone={attempt.success ? 'success' : 'danger'}>{attempt.success ? 'OK' : 'Failed'}</Badge>
                  </td>
                  <td>{attempt.response_code ?? attempt.error ?? ''}</td>
                  <td>{attempt.duration_ms != null ? `${attempt.duration_ms} ms` : ''}</td>
                  <td>{formatDateTime(attempt.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>

      <Card title="Payload sent">
        <pre className={page.pre}>{JSON.stringify(event.payload, null, 2)}</pre>
      </Card>
    </>
  );
}
