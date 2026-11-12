import type { Metadata } from 'next';
import Link from 'next/link';
import { Badge, type BadgeTone } from '../../../../../components/Badge';
import { Button, ButtonLink } from '../../../../../components/Button';
import { EmptyState } from '../../../../../components/EmptyState';
import { Field, SelectField } from '../../../../../components/Field';
import { NoAccess } from '../../../../../components/NoAccess';
import { Table } from '../../../../../components/Table';
import { formatDateTime } from '../../../../../lib/format';
import { WEBHOOK_EVENT_TYPES } from '../../../../../lib/providers';
import { authedRequest } from '../../../../../lib/server/api';
import { requireMe } from '../../../../../lib/server/me';
import { can } from '../../../../../lib/server/roles';
import { getEnvironment } from '../../../../../lib/server/session';
import page from '../../page.module.css';

export const metadata: Metadata = { title: 'Webhook events' };

interface EventRow {
  id: string;
  type: string;
  status: string;
  attempts: number;
  order_no: string | null;
  created_at: string;
  last_error: string | null;
}
type Search = { status?: string; type?: string; order?: string; cursor?: string };

const TONE: Record<string, BadgeTone> = { delivered: 'success', pending: 'warning', failed: 'danger' };

function link(search: Search, cursor?: string): string {
  const params = new URLSearchParams();
  for (const key of ['status', 'type', 'order'] as const) if (search[key]) params.set(key, search[key]);
  if (cursor) params.set('cursor', cursor);
  const text = params.toString();
  return `/dashboard/webhooks/events${text ? `?${text}` : ''}`;
}

export default async function WebhookEventsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const me = await requireMe();
  if (!can(me, 'webhooks')) return <NoAccess what="webhooks" />;
  const search = await searchParams;
  const environment = await getEnvironment();

  const query = new URLSearchParams({ environment, limit: '20' });
  for (const key of ['status', 'type', 'order', 'cursor'] as const) if (search[key]) query.set(key, search[key]);
  const { data, next_cursor } = await authedRequest<{ data: EventRow[]; next_cursor: string | null }>(
    `/merchant/webhook-events?${query.toString()}`,
  );
  const filtered = Boolean(search.status || search.type || search.order);

  return (
    <>
      <div className={page.header}>
        <div>
          <p>
            <Link href="/dashboard/webhooks">← Endpoints</Link>
          </p>
          <h1 className={page.title}>Webhook events</h1>
          <p className={page.sub}>Every event we tried to send to your {environment} endpoints.</p>
        </div>
      </div>

      <form method="get" className={page.filters}>
        <SelectField label="Status" name="status" defaultValue={search.status ?? ''}>
          <option value="">All</option>
          <option value="pending">Pending</option>
          <option value="delivered">Delivered</option>
          <option value="failed">Failed</option>
        </SelectField>
        <SelectField label="Event type" name="type" defaultValue={search.type ?? ''}>
          <option value="">All</option>
          {[...WEBHOOK_EVENT_TYPES, 'webhook.test'].map((type) => (
            <option key={type} value={type}>
              {type}
            </option>
          ))}
        </SelectField>
        <Field label="Order number" name="order" defaultValue={search.order} />
        <div className={page.actions}>
          <Button type="submit">Filter</Button>
          {filtered ? (
            <ButtonLink href="/dashboard/webhooks/events" variant="secondary">
              Clear
            </ButtonLink>
          ) : null}
        </div>
      </form>

      {data.length === 0 ? (
        <EmptyState title={filtered ? 'No events match these filters' : 'No events yet'}>
          {filtered ? 'Try clearing the filters.' : 'Events appear here when orders are paid, expire or are refunded.'}
        </EmptyState>
      ) : (
        <Table caption="Webhook events">
          <thead>
            <tr>
              <th scope="col">Event</th>
              <th scope="col">Order</th>
              <th scope="col">Status</th>
              <th scope="col">Attempts</th>
              <th scope="col">Created</th>
            </tr>
          </thead>
          <tbody>
            {data.map((event) => (
              <tr key={event.id}>
                <td>
                  <Link href={`/dashboard/webhooks/events/${event.id}`} className={page.mono}>
                    {event.type}
                  </Link>
                </td>
                <td className={page.mono}>{event.order_no ?? ''}</td>
                <td>
                  <Badge tone={TONE[event.status] ?? 'neutral'}>{event.status}</Badge>
                </td>
                <td>{event.attempts}</td>
                <td>{formatDateTime(event.created_at)}</td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}

      <div className={page.pager}>
        {search.cursor ? <Link href={link(search)}>← First page</Link> : <span />}
        {next_cursor ? <Link href={link(search, next_cursor)}>Next page →</Link> : <span />}
      </div>
    </>
  );
}
