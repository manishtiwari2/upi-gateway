import type { Metadata } from 'next';
import Link from 'next/link';
import { Badge, type BadgeTone } from '../../../components/Badge';
import { Button, ButtonLink } from '../../../components/Button';
import { EmptyState } from '../../../components/EmptyState';
import { Field, SelectField } from '../../../components/Field';
import { Table } from '../../../components/Table';
import { formatDateTime } from '../../../lib/format';
import { authedRequest } from '../../../lib/server/api';
import page from '../dashboard/page.module.css';

export const metadata: Metadata = { title: 'Merchants · Admin' };

interface MerchantRow {
  id: string;
  name: string;
  status: string;
  plan: string;
  owner_email: string | null;
  owner_email_verified: boolean;
  created_at: string;
}
type Search = { status?: string; q?: string; cursor?: string };

const TONE: Record<string, BadgeTone> = { active: 'success', pending_review: 'warning', suspended: 'danger' };
const LABEL: Record<string, string> = { active: 'Active', pending_review: 'Pending review', suspended: 'Suspended' };

function link(search: Search, cursor?: string): string {
  const params = new URLSearchParams();
  if (search.status) params.set('status', search.status);
  if (search.q) params.set('q', search.q);
  if (cursor) params.set('cursor', cursor);
  const text = params.toString();
  return `/admin${text ? `?${text}` : ''}`;
}

export default async function AdminMerchantsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const search = await searchParams;
  const query = new URLSearchParams({ limit: '20' });
  for (const key of ['status', 'q', 'cursor'] as const) if (search[key]) query.set(key, search[key]);
  const { data, next_cursor } = await authedRequest<{ data: MerchantRow[]; next_cursor: string | null }>(
    `/admin/merchants?${query.toString()}`,
  );
  const filtered = Boolean(search.status || search.q);

  return (
    <>
      <div>
        <h1 className={page.title}>Merchants</h1>
        <p className={page.sub}>Review new businesses and manage their plan. Newest first.</p>
      </div>

      <form method="get" className={page.filters}>
        <SelectField label="Status" name="status" defaultValue={search.status ?? ''}>
          <option value="">All</option>
          <option value="pending_review">Pending review</option>
          <option value="active">Active</option>
          <option value="suspended">Suspended</option>
        </SelectField>
        <Field label="Search" name="q" defaultValue={search.q} placeholder="Business name, id or owner email" />
        <div className={page.actions}>
          <Button type="submit">Filter</Button>
          {filtered ? (
            <ButtonLink href="/admin" variant="secondary">
              Clear
            </ButtonLink>
          ) : null}
        </div>
      </form>

      {data.length === 0 ? (
        <EmptyState title={filtered ? 'No merchants match' : 'No merchants yet'} />
      ) : (
        <Table caption="Merchants">
          <thead>
            <tr>
              <th scope="col">Business</th>
              <th scope="col">Status</th>
              <th scope="col">Plan</th>
              <th scope="col">Owner</th>
              <th scope="col">Signed up</th>
            </tr>
          </thead>
          <tbody>
            {data.map((merchant) => (
              <tr key={merchant.id}>
                <td>
                  <Link href={`/admin/merchants/${merchant.id}`}>{merchant.name}</Link>
                </td>
                <td>
                  <Badge tone={TONE[merchant.status] ?? 'neutral'}>{LABEL[merchant.status] ?? merchant.status}</Badge>
                </td>
                <td>{merchant.plan}</td>
                <td>
                  {merchant.owner_email}{' '}
                  {merchant.owner_email_verified ? (
                    <Badge tone="success">verified</Badge>
                  ) : (
                    <Badge tone="warning">not verified</Badge>
                  )}
                </td>
                <td>{formatDateTime(merchant.created_at)}</td>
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
