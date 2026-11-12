import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Badge, type BadgeTone } from '../../../../../components/Badge';
import { Card } from '../../../../../components/Card';
import { Table } from '../../../../../components/Table';
import { ApiError } from '../../../../../lib/api';
import { formatDateTime } from '../../../../../lib/format';
import { authedRequest } from '../../../../../lib/server/api';
import page from '../../../dashboard/page.module.css';
import { PlanForm, StatusActions } from '../../MerchantActions';

export const metadata: Metadata = { title: 'Merchant · Admin' };

interface Detail {
  id: string;
  name: string;
  status: string;
  plan: string;
  owner_email: string | null;
  owner_email_verified: boolean;
  created_at: string;
  plan_details: {
    limits: Record<string, number>;
    usage: Record<string, number>;
  };
  members: {
    user_id: string;
    name: string;
    email: string;
    role: string;
    email_verified: boolean;
    two_factor_enabled: boolean;
  }[];
  recent_activity: {
    id: string;
    created_at: string;
    actor_email: string;
    action: string;
    metadata: Record<string, unknown> | null;
  }[];
}

const TONE: Record<string, BadgeTone> = { active: 'success', pending_review: 'warning', suspended: 'danger' };

const USAGE_ROWS: [string, string, string][] = [
  ['Live orders this month', 'live_orders_this_month', 'live_orders_per_month'],
  ['Active payment accounts', 'payment_accounts', 'payment_accounts'],
  ['Webhook endpoints', 'webhook_endpoints', 'webhook_endpoints'],
  ['Team members (with open invites)', 'team_members', 'team_members'],
];

export default async function AdminMerchantPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let merchant: Detail;
  try {
    merchant = await authedRequest<Detail>(`/admin/merchants/${encodeURIComponent(id)}`);
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 400)) notFound();
    throw error;
  }

  return (
    <>
      <div className={page.header}>
        <div>
          <p>
            <Link href="/admin">← Merchants</Link>
          </p>
          <h1 className={page.title}>
            {merchant.name} <Badge tone={TONE[merchant.status] ?? 'neutral'}>{merchant.status.replace('_', ' ')}</Badge>
          </h1>
          <p className={page.sub}>
            Owner {merchant.owner_email}{' '}
            {merchant.owner_email_verified ? '(email verified)' : '(email NOT verified: approval is blocked)'} · signed
            up {formatDateTime(merchant.created_at)}
          </p>
        </div>
        <div className={page.actions}>
          <StatusActions id={merchant.id} status={merchant.status} />
        </div>
      </div>

      <div className={page.cols}>
        <Card title="Plan">
          <PlanForm id={merchant.id} plan={merchant.plan} />
          <Table caption="Usage against the plan">
            <thead>
              <tr>
                <th scope="col">Limit</th>
                <th scope="col">Used</th>
                <th scope="col">Allowed</th>
              </tr>
            </thead>
            <tbody>
              {USAGE_ROWS.map(([label, usageKey, limitKey]) => (
                <tr key={usageKey}>
                  <td>{label}</td>
                  <td>{merchant.plan_details.usage[usageKey]}</td>
                  <td>{merchant.plan_details.limits[limitKey]}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Card>

        <Card title="Members">
          <Table caption="Members">
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Role</th>
                <th scope="col">Email</th>
                <th scope="col">2FA</th>
              </tr>
            </thead>
            <tbody>
              {merchant.members.map((member) => (
                <tr key={member.user_id}>
                  <td>{member.name}</td>
                  <td>{member.role}</td>
                  <td>
                    {member.email} {member.email_verified ? null : <Badge tone="warning">not verified</Badge>}
                  </td>
                  <td>{member.two_factor_enabled ? 'On' : 'Off'}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Card>
      </div>

      <Card title="Recent admin activity">
        {merchant.recent_activity.length === 0 ? (
          <p className={page.sub}>Nothing yet.</p>
        ) : (
          <ul className={page.timeline}>
            {merchant.recent_activity.map((row) => (
              <li key={row.id}>
                <p className={page.timeTitle}>{row.action}</p>
                <p className={page.timeMeta}>
                  {formatDateTime(row.created_at)} · {row.actor_email}
                  {typeof row.metadata?.reason === 'string' ? ` · ${row.metadata.reason}` : ''}
                </p>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}
