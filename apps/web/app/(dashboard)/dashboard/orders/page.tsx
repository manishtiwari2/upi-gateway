import type { Metadata } from 'next';
import Link from 'next/link';
import { Badge, type BadgeTone } from '../../../../components/Badge';
import { Button, ButtonLink } from '../../../../components/Button';
import { EmptyState } from '../../../../components/EmptyState';
import { Field, SelectField } from '../../../../components/Field';
import { Table } from '../../../../components/Table';
import { formatDateTime, formatRupees } from '../../../../lib/format';
import { authedRequest } from '../../../../lib/server/api';
import { getEnvironment } from '../../../../lib/server/session';
import page from '../page.module.css';

export const metadata: Metadata = { title: 'Orders' };

export interface OrderSummary {
  order_no: string;
  client_order_id: string;
  status: string;
  amount: string;
  created_at: string;
  utr_review: { awaiting_review: boolean };
}

const TONE: Record<string, BadgeTone> = {
  paid: 'success',
  pending: 'warning',
  expired: 'neutral',
  cancelled: 'neutral',
};

type Search = { status?: string; q?: string; from?: string; to?: string; awaiting?: string; cursor?: string };

/** Keeps the filters when moving between pages of results. */
function link(search: Search, cursor?: string): string {
  const params = new URLSearchParams();
  for (const key of ['status', 'q', 'from', 'to', 'awaiting'] as const) if (search[key]) params.set(key, search[key]);
  if (cursor) params.set('cursor', cursor);
  const text = params.toString();
  return `/dashboard/orders${text ? `?${text}` : ''}`;
}

export default async function OrdersPage({ searchParams }: { searchParams: Promise<Search> }) {
  const search = await searchParams;
  const environment = await getEnvironment();

  const query = new URLSearchParams({ environment, limit: '20' });
  if (search.status) query.set('status', search.status);
  if (search.q) query.set('q', search.q);
  if (search.from) query.set('from', search.from);
  if (search.to) query.set('to', search.to);
  if (search.awaiting === 'true') query.set('awaiting_review', 'true');
  if (search.cursor) query.set('cursor', search.cursor);

  const { data, next_cursor } = await authedRequest<{ data: OrderSummary[]; next_cursor: string | null }>(
    `/merchant/orders?${query.toString()}`,
  );
  const filtered = Boolean(search.status || search.q || search.from || search.to || search.awaiting);

  return (
    <>
      <div className={page.header}>
        <div>
          <h1 className={page.title}>Orders</h1>
          <p className={page.sub}>Showing {environment === 'live' ? 'live' : 'sandbox'} orders, newest first.</p>
        </div>
        {search.awaiting === 'true' ? <Badge tone="warning">Awaiting UTR review</Badge> : null}
      </div>

      <form method="get" className={page.filters}>
        <SelectField label="Status" name="status" defaultValue={search.status ?? ''}>
          <option value="">All</option>
          <option value="pending">Pending</option>
          <option value="paid">Paid</option>
          <option value="expired">Expired</option>
          <option value="cancelled">Cancelled</option>
        </SelectField>
        <Field label="Search" name="q" defaultValue={search.q} placeholder="Order no, your order id, UTR" />
        <Field label="From" name="from" type="date" defaultValue={search.from} />
        <Field label="To" name="to" type="date" defaultValue={search.to} />
        <SelectField label="UTR review" name="awaiting" defaultValue={search.awaiting ?? ''}>
          <option value="">Any</option>
          <option value="true">Awaiting review</option>
        </SelectField>
        <div className={page.actions}>
          <Button type="submit">Filter</Button>
          {filtered ? (
            <ButtonLink href="/dashboard/orders" variant="secondary">
              Clear
            </ButtonLink>
          ) : null}
        </div>
      </form>

      {data.length === 0 ? (
        <EmptyState title={filtered ? 'No orders match these filters' : 'No orders yet'}>
          {filtered
            ? 'Try widening the dates or clearing the search.'
            : 'Orders you create through the API appear here. Create a sandbox API key to try it.'}
        </EmptyState>
      ) : (
        <Table caption="Orders">
          <thead>
            <tr>
              <th scope="col">Order</th>
              <th scope="col">Your order id</th>
              <th scope="col">Amount</th>
              <th scope="col">Status</th>
              <th scope="col">Created</th>
            </tr>
          </thead>
          <tbody>
            {data.map((order) => (
              <tr key={order.order_no}>
                <td>
                  <Link href={`/dashboard/orders/${order.order_no}`} className={page.mono}>
                    {order.order_no}
                  </Link>
                </td>
                <td className={page.mono}>{order.client_order_id}</td>
                <td>{formatRupees(order.amount)}</td>
                <td>
                  <Badge tone={TONE[order.status] ?? 'neutral'}>{order.status}</Badge>{' '}
                  {order.utr_review.awaiting_review ? <Badge tone="info">UTR to review</Badge> : null}
                </td>
                <td>{formatDateTime(order.created_at)}</td>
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
