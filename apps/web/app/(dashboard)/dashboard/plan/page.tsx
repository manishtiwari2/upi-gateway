import type { Metadata } from 'next';
import { Badge } from '../../../../components/Badge';
import { Card } from '../../../../components/Card';
import { Table } from '../../../../components/Table';
import { formatDateTime } from '../../../../lib/format';
import { authedRequest } from '../../../../lib/server/api';
import page from '../page.module.css';

export const metadata: Metadata = { title: 'Plan & usage' };

interface PlanSummary {
  plan: string;
  name: string;
  limits: { live_orders_per_month: number; webhook_endpoints: number; team_members: number; payment_accounts: number };
  usage: { live_orders_this_month: number; webhook_endpoints: number; team_members: number; payment_accounts: number };
  period: { start: string; end: string };
}

const ROWS: { key: keyof PlanSummary['limits']; label: string; note: string }[] = [
  {
    key: 'live_orders_per_month',
    label: 'Live orders this month',
    note: 'Resets on the 1st, Indian time. Sandbox orders are free.',
  },
  { key: 'payment_accounts', label: 'Active payment accounts', note: 'Deactivate an account to free its slot.' },
  { key: 'webhook_endpoints', label: 'Webhook endpoints', note: 'Live and sandbox together.' },
  { key: 'team_members', label: 'Team members', note: 'People who joined, plus invites still waiting.' },
];

const usageKey: Record<keyof PlanSummary['limits'], keyof PlanSummary['usage']> = {
  live_orders_per_month: 'live_orders_this_month',
  payment_accounts: 'payment_accounts',
  webhook_endpoints: 'webhook_endpoints',
  team_members: 'team_members',
};

export default async function PlanPage() {
  const summary = await authedRequest<PlanSummary>('/merchant/plan');

  return (
    <>
      <div className={page.header}>
        <div>
          <h1 className={page.title}>
            Plan & usage <Badge tone="info">{summary.name}</Badge>
          </h1>
          <p className={page.sub}>
            This month: {formatDateTime(summary.period.start)} to {formatDateTime(summary.period.end)}.
          </p>
        </div>
      </div>

      <Card title="What you have used">
        <Table caption="Usage against the limits of your plan">
          <thead>
            <tr>
              <th scope="col">Limit</th>
              <th scope="col">Used</th>
              <th scope="col">Allowed</th>
              <th scope="col">Left</th>
            </tr>
          </thead>
          <tbody>
            {ROWS.map((row) => {
              const used = summary.usage[usageKey[row.key]];
              const limit = summary.limits[row.key];
              const full = used >= limit;
              return (
                <tr key={row.key}>
                  <td>
                    {row.label}
                    <div className={page.sub}>{row.note}</div>
                  </td>
                  <td>
                    <meter
                      min={0}
                      max={limit}
                      value={Math.min(used, limit)}
                      aria-label={`${row.label}: ${used} of ${limit}`}
                    />{' '}
                    {used}
                  </td>
                  <td>{limit.toLocaleString('en-IN')}</td>
                  <td>{full ? <Badge tone="danger">Full</Badge> : (limit - used).toLocaleString('en-IN')}</td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      </Card>

      <Card title="Need more?">
        <p>
          Plans are set by our team for now. Contact support to move to a bigger plan; the new limits apply straight
          away.
        </p>
      </Card>
    </>
  );
}
