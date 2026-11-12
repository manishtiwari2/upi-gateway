import type { Metadata } from 'next';
import { Alert } from '../../../../components/Alert';
import { Badge } from '../../../../components/Badge';
import { EmptyState } from '../../../../components/EmptyState';
import { NoAccess } from '../../../../components/NoAccess';
import { Table } from '../../../../components/Table';
import { PROVIDER_NAMES, formatRupees } from '../../../../lib/format';
import { authedRequest } from '../../../../lib/server/api';
import { requireMe } from '../../../../lib/server/me';
import { can } from '../../../../lib/server/roles';
import page from '../page.module.css';
import { AddAccount, CallbackUrl, EditAccount, QuickAction, type Account } from './AccountForms';

export const metadata: Metadata = { title: 'Payment accounts' };

export default async function PaymentAccountsPage() {
  const me = await requireMe();
  if (!can(me, 'paymentAccounts')) return <NoAccess what="payment accounts" />;
  const manage = can(me, 'paymentAccountsManage');
  const accounts = await authedRequest<Account[]>('/merchant/payment-accounts');
  const withCallback = accounts.filter((account) => account.callback_url);

  return (
    <>
      <div className={page.header}>
        <div>
          <h1 className={page.title}>Payment accounts</h1>
          <p className={page.sub}>Where live customer payments go. Credentials are write-only and never shown again.</p>
        </div>
        {manage ? <AddAccount /> : null}
      </div>

      {!manage ? <Alert tone="info">Only an owner can add or change payment accounts.</Alert> : null}

      {accounts.length === 0 ? (
        <EmptyState title="No payment accounts yet">
          Add a UPI ID (you confirm each payment) or connect a payment gateway to take live payments.
        </EmptyState>
      ) : (
        <Table caption="Payment accounts">
          <thead>
            <tr>
              <th scope="col">Label</th>
              <th scope="col">Type</th>
              <th scope="col">Identifier</th>
              <th scope="col">Daily limit</th>
              <th scope="col">Status</th>
              {manage ? (
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {accounts.map((account) => (
              <tr key={account.id}>
                <td>{account.label}</td>
                <td>
                  {PROVIDER_NAMES[account.provider] ?? account.provider}
                  {account.test_mode ? ' (test mode)' : ''}
                </td>
                <td className={page.mono}>
                  {account.upi_id ?? (account.credential_hint ? `…${account.credential_hint}` : '')}
                </td>
                <td>{account.daily_limit ? formatRupees(account.daily_limit) : 'None'}</td>
                <td>
                  {account.active ? <Badge tone="success">Active</Badge> : <Badge>Inactive</Badge>}{' '}
                  {account.is_default ? <Badge tone="info">Default</Badge> : null}
                </td>
                {manage ? (
                  <td>
                    <div className={page.actions}>
                      <EditAccount account={account} />
                      {account.active && !account.is_default ? (
                        <QuickAction account={account} intent="default" label="Make default" />
                      ) : null}
                      {account.active ? (
                        <QuickAction account={account} intent="deactivate" label="Deactivate" />
                      ) : (
                        <QuickAction account={account} intent="activate" label="Activate" />
                      )}
                    </div>
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </Table>
      )}

      {withCallback.map((account) => (
        <div key={account.id} className={page.stacked}>
          <h2>{account.label}: gateway callback</h2>
          <CallbackUrl url={account.callback_url as string} />
        </div>
      ))}
    </>
  );
}
