import type { Metadata } from 'next';
import Link from 'next/link';
import { Button, ButtonLink } from '../../../../components/Button';
import { EmptyState } from '../../../../components/EmptyState';
import { Field } from '../../../../components/Field';
import { Table } from '../../../../components/Table';
import { formatDateTime } from '../../../../lib/format';
import { authedRequest } from '../../../../lib/server/api';
import page from '../../dashboard/page.module.css';

export const metadata: Metadata = { title: 'Audit log · Admin' };

interface Row {
  id: string;
  created_at: string;
  actor_email: string;
  action: string;
  target_type: string;
  target_id: string;
  metadata: unknown;
  ip: string | null;
}
type Search = {
  action?: string;
  target_type?: string;
  target_id?: string;
  actor?: string;
  from?: string;
  to?: string;
  cursor?: string;
};
const FILTERS = ['action', 'target_type', 'target_id', 'actor', 'from', 'to'] as const;

function link(search: Search, cursor?: string): string {
  const params = new URLSearchParams();
  for (const key of FILTERS) if (search[key]) params.set(key, search[key]);
  if (cursor) params.set('cursor', cursor);
  const text = params.toString();
  return `/admin/audit-logs${text ? `?${text}` : ''}`;
}

export default async function AuditLogPage({ searchParams }: { searchParams: Promise<Search> }) {
  const search = await searchParams;
  const query = new URLSearchParams({ limit: '50' });
  for (const key of [...FILTERS, 'cursor'] as const) if (search[key]) query.set(key, search[key]);
  const { data, next_cursor } = await authedRequest<{ data: Row[]; next_cursor: string | null }>(
    `/admin/audit-logs?${query.toString()}`,
  );
  const filtered = FILTERS.some((key) => search[key]);

  return (
    <>
      <div>
        <h1 className={page.title}>Audit log</h1>
        <p className={page.sub}>Every admin, team, refund and review action, newest first.</p>
      </div>

      <form method="get" className={page.filters}>
        <Field label="Action" name="action" defaultValue={search.action} placeholder="merchant.approve or team." />
        <Field
          label="Target type"
          name="target_type"
          defaultValue={search.target_type}
          placeholder="merchant, order…"
        />
        <Field label="Target id" name="target_id" defaultValue={search.target_id} />
        <Field label="Actor email" name="actor" defaultValue={search.actor} />
        <Field label="From" name="from" type="date" defaultValue={search.from} />
        <Field label="To" name="to" type="date" defaultValue={search.to} />
        <div className={page.actions}>
          <Button type="submit">Filter</Button>
          {filtered ? (
            <ButtonLink href="/admin/audit-logs" variant="secondary">
              Clear
            </ButtonLink>
          ) : null}
        </div>
      </form>

      {data.length === 0 ? (
        <EmptyState title="No entries match" />
      ) : (
        <Table caption="Audit log">
          <thead>
            <tr>
              <th scope="col">When</th>
              <th scope="col">Who</th>
              <th scope="col">Action</th>
              <th scope="col">Target</th>
              <th scope="col">Details</th>
            </tr>
          </thead>
          <tbody>
            {data.map((row) => (
              <tr key={row.id}>
                <td>{formatDateTime(row.created_at)}</td>
                <td>{row.actor_email}</td>
                <td className={page.mono}>{row.action}</td>
                <td className={page.mono}>
                  {row.target_type === 'merchant' ? (
                    <Link href={`/admin/merchants/${row.target_id}`}>merchant</Link>
                  ) : (
                    row.target_type
                  )}{' '}
                  {row.target_id.slice(0, 8)}
                </td>
                <td>
                  {row.metadata ? (
                    <details>
                      <summary>Show</summary>
                      <pre className={page.pre}>{JSON.stringify(row.metadata, null, 2)}</pre>
                    </details>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}

      <div className={page.pager}>
        {search.cursor ? <Link href={link(search)}>← Newest</Link> : <span />}
        {next_cursor ? <Link href={link(search, next_cursor)}>Older →</Link> : <span />}
      </div>
    </>
  );
}
