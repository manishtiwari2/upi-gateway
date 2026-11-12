import type { Metadata } from 'next';
import { Badge } from '../../../../components/Badge';
import { Card } from '../../../../components/Card';
import { Table } from '../../../../components/Table';
import { formatDateTime } from '../../../../lib/format';
import { authedRequest } from '../../../../lib/server/api';
import { requireMe } from '../../../../lib/server/me';
import page from '../page.module.css';
import {
  LeaveMerchant,
  LogoutOthers,
  PasswordForm,
  ProfileForm,
  RevokeSession,
  TwoFactorSection,
} from './AccountForms';

export const metadata: Metadata = { title: 'Account' };

interface Session {
  id: string;
  created_at: string;
  last_seen_at: string;
  ip: string | null;
  user_agent: string | null;
  current: boolean;
}

/** A short device description from the user agent, which is otherwise a long unreadable string. */
function device(userAgent: string | null): string {
  if (!userAgent) return 'Unknown device';
  const browser = /Edg\//.test(userAgent)
    ? 'Edge'
    : /Chrome\//.test(userAgent)
      ? 'Chrome'
      : /Firefox\//.test(userAgent)
        ? 'Firefox'
        : /Safari\//.test(userAgent)
          ? 'Safari'
          : 'Browser';
  const system = /Windows/.test(userAgent)
    ? 'Windows'
    : /Android/.test(userAgent)
      ? 'Android'
      : /iPhone|iPad/.test(userAgent)
        ? 'iOS'
        : /Mac OS/.test(userAgent)
          ? 'macOS'
          : /Linux/.test(userAgent)
            ? 'Linux'
            : '';
  return system ? `${browser} on ${system}` : browser;
}

export default async function AccountPage() {
  const me = await requireMe();
  const [sessions, twoFactor] = await Promise.all([
    authedRequest<{ data: Session[] }>('/auth/sessions'),
    authedRequest<{ enabled: boolean; recovery_codes_remaining: number }>('/auth/2fa'),
  ]);

  return (
    <>
      <div>
        <h1 className={page.title}>Account</h1>
        <p className={page.sub}>Your own login. It follows you across every business you belong to.</p>
      </div>

      <div className={page.cols}>
        <Card title="Profile">
          <ProfileForm name={me.user.name} email={me.user.email} verified={me.user.email_verified} />
        </Card>
        <Card title="Password">
          <PasswordForm />
        </Card>
      </div>

      <Card title="Two-factor authentication">
        <TwoFactorSection enabled={twoFactor.enabled} remaining={twoFactor.recovery_codes_remaining} />
      </Card>

      <Card title="Where you are logged in">
        <Table caption="Your sessions">
          <thead>
            <tr>
              <th scope="col">Device</th>
              <th scope="col">Address</th>
              <th scope="col">Started</th>
              <th scope="col">Last active</th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {sessions.data.map((session) => (
              <tr key={session.id}>
                <td>
                  {device(session.user_agent)} {session.current ? <Badge tone="info">This device</Badge> : null}
                </td>
                <td className={page.mono}>{session.ip ?? ''}</td>
                <td>{formatDateTime(session.created_at)}</td>
                <td>{formatDateTime(session.last_seen_at)}</td>
                <td>{session.current ? null : <RevokeSession id={session.id} />}</td>
              </tr>
            ))}
          </tbody>
        </Table>
        {sessions.data.length > 1 ? (
          <div>
            <LogoutOthers />
          </div>
        ) : null}
      </Card>

      {me.merchant ? (
        <Card title="This business">
          <p>
            You are {me.user.role === 'owner' ? 'an owner' : `a ${me.user.role}`} of <strong>{me.merchant.name}</strong>
            .
          </p>
          <div>
            <LeaveMerchant merchantName={me.merchant.name} />
          </div>
        </Card>
      ) : null}
    </>
  );
}
