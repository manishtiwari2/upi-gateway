import type { Metadata } from 'next';
import { Badge } from '../../../../components/Badge';
import { Card } from '../../../../components/Card';
import { EmptyState } from '../../../../components/EmptyState';
import { NoAccess } from '../../../../components/NoAccess';
import { Table } from '../../../../components/Table';
import { formatDateTime } from '../../../../lib/format';
import { authedRequest } from '../../../../lib/server/api';
import { requireMe } from '../../../../lib/server/me';
import { can } from '../../../../lib/server/roles';
import page from '../page.module.css';
import { InviteForm, RemoveMember, RevokeInvite, RoleForm } from './TeamForms';

export const metadata: Metadata = { title: 'Team' };

interface Member {
  user_id: string;
  name: string;
  email: string;
  role: string;
  joined_at: string;
  you: boolean;
}
interface Invite {
  id: string;
  email: string;
  role: string;
  status: string;
  expires_at: string;
}

export default async function TeamPage() {
  const me = await requireMe();
  if (!can(me, 'team')) return <NoAccess what="the team" />;
  const [members, invites] = await Promise.all([
    authedRequest<{ data: Member[] }>('/merchant/team/members'),
    authedRequest<{ data: Invite[] }>('/merchant/team/invites'),
  ]);

  return (
    <>
      <div>
        <h1 className={page.title}>Team</h1>
        <p className={page.sub}>Who can use {me.merchant?.name}, and what they can do.</p>
      </div>

      <Card title="Invite someone">
        <InviteForm />
      </Card>

      <Card title="Members">
        <Table caption="Team members">
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Email</th>
              <th scope="col">Role</th>
              <th scope="col">Joined</th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {members.data.map((member) => (
              <tr key={member.user_id}>
                <td>
                  {member.name} {member.you ? <Badge tone="info">You</Badge> : null}
                </td>
                <td>{member.email}</td>
                <td>
                  <RoleForm userId={member.user_id} role={member.role} />
                </td>
                <td>{formatDateTime(member.joined_at)}</td>
                <td>{member.you ? null : <RemoveMember userId={member.user_id} name={member.name} />}</td>
              </tr>
            ))}
          </tbody>
        </Table>
      </Card>

      <Card title="Waiting to join">
        {invites.data.length === 0 ? (
          <EmptyState title="No open invites">People you invite appear here until they accept.</EmptyState>
        ) : (
          <Table caption="Open invites">
            <thead>
              <tr>
                <th scope="col">Email</th>
                <th scope="col">Role</th>
                <th scope="col">Status</th>
                <th scope="col">Expires</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {invites.data.map((invite) => (
                <tr key={invite.id}>
                  <td>{invite.email}</td>
                  <td>{invite.role}</td>
                  <td>
                    <Badge tone={invite.status === 'pending' ? 'warning' : 'neutral'}>{invite.status}</Badge>
                  </td>
                  <td>{formatDateTime(invite.expires_at)}</td>
                  <td>
                    <RevokeInvite id={invite.id} email={invite.email} />
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </>
  );
}
