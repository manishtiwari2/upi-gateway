import type { Metadata } from 'next';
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
import { revokeKeyAction } from './actions';
import { CreateKey } from './CreateKey';

export const metadata: Metadata = { title: 'API keys' };

interface ApiKey {
  id: string;
  key: string;
  environment: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

export default async function ApiKeysPage() {
  const me = await requireMe();
  if (!can(me, 'apiKeys')) return <NoAccess what="API keys" />;
  const environment = await getEnvironment();
  const keys = await authedRequest<ApiKey[]>('/merchant/api-keys');

  return (
    <>
      <div className={page.header}>
        <div>
          <h1 className={page.title}>API keys</h1>
          <p className={page.sub}>
            Your server uses a key and secret to create orders. Secrets are shown once, when created.
          </p>
        </div>
        <CreateKey defaultEnvironment={environment} />
      </div>

      {keys.length === 0 ? (
        <EmptyState title="No API keys yet">Create a sandbox key to start making test orders.</EmptyState>
      ) : (
        <Table caption="API keys">
          <thead>
            <tr>
              <th scope="col">Key</th>
              <th scope="col">Environment</th>
              <th scope="col">Created</th>
              <th scope="col">Last used</th>
              <th scope="col">Status</th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {keys.map((key) => (
              <tr key={key.id}>
                <td className={page.mono}>{key.key}</td>
                <td>{key.environment}</td>
                <td>{formatDateTime(key.created_at)}</td>
                <td>{key.last_used_at ? formatDateTime(key.last_used_at) : 'Never'}</td>
                <td>{key.revoked_at ? <Badge tone="danger">Revoked</Badge> : <Badge tone="success">Active</Badge>}</td>
                <td>
                  {key.revoked_at ? null : (
                    <ConfirmButton
                      small
                      danger
                      label="Revoke"
                      title="Revoke this API key?"
                      confirmLabel="Revoke key"
                      action={revokeKeyAction}
                      hidden={{ id: key.id }}
                    >
                      <p>
                        Any server still using <span className={page.mono}>{key.key}</span> will stop working at once.
                        This cannot be undone.
                      </p>
                    </ConfirmButton>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </>
  );
}
