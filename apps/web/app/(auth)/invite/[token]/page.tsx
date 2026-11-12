import type { Metadata } from 'next';
import Link from 'next/link';
import { Alert } from '../../../../components/Alert';
import { Button, ButtonLink } from '../../../../components/Button';
import { ApiError } from '../../../../lib/api';
import { apiRequest } from '../../../../lib/server/api';
import { getMe } from '../../../../lib/server/me';
import { logoutAction } from '../../../(dashboard)/actions';
import styles from '../../auth.module.css';
import { InviteForm } from './InviteForm';

export const metadata: Metadata = { title: 'Join a team', robots: { index: false, follow: false } };

interface Preview {
  merchant_name: string;
  email: string;
  role: string;
  account_exists: boolean;
}

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;

  let invite: Preview;
  try {
    invite = await apiRequest<Preview>(`/auth/invites/${encodeURIComponent(token)}`);
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 404) throw error;
    return (
      <>
        <h1 className={styles.title}>This invite is not valid</h1>
        <Alert tone="error">
          It may have expired, been withdrawn, or already been used. Ask the owner for a new one.
        </Alert>
        <Link href="/login">Go to log in</Link>
      </>
    );
  }

  const me = await getMe();
  const next = `/invite/${token}`;

  let body;
  if (me && me.user.email.toLowerCase() === invite.email) {
    body = <InviteForm token={token} needsAccount={false} label={`Join ${invite.merchant_name}`} />;
  } else if (me) {
    body = (
      <>
        <Alert tone="warning">
          This invite was sent to {invite.email}, but you are signed in as {me.user.email}.
        </Alert>
        <form action={logoutAction}>
          <input type="hidden" name="next" value={next} />
          <Button type="submit" variant="secondary" full>
            Log out and continue
          </Button>
        </form>
      </>
    );
  } else if (invite.account_exists) {
    body = (
      <>
        <p className={styles.muted}>You already have an account with {invite.email}. Log in to accept.</p>
        <ButtonLink href={`/login?next=${encodeURIComponent(next)}`} full>
          Log in to continue
        </ButtonLink>
      </>
    );
  } else {
    body = <InviteForm token={token} needsAccount label="Create account and join" />;
  }

  return (
    <>
      <h1 className={styles.title}>Join {invite.merchant_name}</h1>
      <p className={styles.muted}>
        You were invited as <strong>{invite.role}</strong> ({invite.email}).
      </p>
      {body}
    </>
  );
}
