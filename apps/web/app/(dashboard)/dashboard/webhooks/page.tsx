import type { Metadata } from 'next';
import Link from 'next/link';
import { Badge } from '../../../../components/Badge';
import { ConfirmButton } from '../../../../components/ConfirmButton';
import { EmptyState } from '../../../../components/EmptyState';
import { NoAccess } from '../../../../components/NoAccess';
import { Table } from '../../../../components/Table';
import { formatDateTime } from '../../../../lib/format';
import { authedRequest } from '../../../../lib/server/api';
import { requireMe } from '../../../../lib/server/me';
import { can } from '../../../../lib/server/roles';
import { getEnvironment } from '../../../../lib/server/session';
import page from '../page.module.css';
import { deleteEndpointAction, sendTestAction } from './actions';
import { AddEndpoint, EditEndpoint, RotateSecret, type Endpoint } from './EndpointForms';

export const metadata: Metadata = { title: 'Webhooks' };

export default async function WebhooksPage() {
  const me = await requireMe();
  if (!can(me, 'webhooks')) return <NoAccess what="webhooks" />;
  const environment = await getEnvironment();
  const { data: endpoints } = await authedRequest<{ data: Endpoint[] }>(
    `/merchant/webhook-endpoints?environment=${environment}`,
  );

  return (
    <>
      <div className={page.header}>
        <div>
          <h1 className={page.title}>Webhooks</h1>
          <p className={page.sub}>
            Where we send signed {environment === 'live' ? 'live' : 'sandbox'} events.{' '}
            <Link href="/dashboard/webhooks/events">View the event log</Link>
          </p>
        </div>
        <AddEndpoint defaultEnvironment={environment} />
      </div>

      {endpoints.length === 0 ? (
        <EmptyState title={`No ${environment} endpoints yet`}>
          Add an https URL on your server to hear about paid, expired and refunded orders.
        </EmptyState>
      ) : (
        <Table caption="Webhook endpoints">
          <thead>
            <tr>
              <th scope="col">URL</th>
              <th scope="col">Events</th>
              <th scope="col">Status</th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {endpoints.map((endpoint) => (
              <tr key={endpoint.id}>
                <td>
                  <span className={page.mono}>{endpoint.url}</span>
                  {endpoint.description ? <div className={page.sub}>{endpoint.description}</div> : null}
                </td>
                <td>{endpoint.events.length === 0 ? 'All events' : `${endpoint.events.length} selected`}</td>
                <td>
                  {endpoint.active ? <Badge tone="success">Active</Badge> : <Badge>Paused</Badge>}{' '}
                  {endpoint.previous_secret_expires_at ? (
                    <Badge tone="info">
                      Old secret valid until {formatDateTime(endpoint.previous_secret_expires_at)}
                    </Badge>
                  ) : null}
                </td>
                <td>
                  <div className={page.actions}>
                    <EditEndpoint endpoint={endpoint} />
                    <RotateSecret endpoint={endpoint} />
                    <ConfirmButton
                      small
                      label="Send test"
                      title="Send a test event"
                      confirmLabel="Send test"
                      action={sendTestAction}
                      hidden={{ id: endpoint.id }}
                    >
                      <p>We will send a &quot;webhook.test&quot; event to this URL so you can check your server.</p>
                    </ConfirmButton>
                    <ConfirmButton
                      small
                      danger
                      label="Delete"
                      title="Delete this endpoint?"
                      confirmLabel="Delete endpoint"
                      action={deleteEndpointAction}
                      hidden={{ id: endpoint.id }}
                    >
                      <p>Events stop going to this URL, and its delivery history is removed.</p>
                    </ConfirmButton>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </>
  );
}
