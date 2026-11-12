import type { ReactNode } from 'react';
import { ToastProvider } from '../../../components/Toast';
import { requireMe } from '../../../lib/server/me';
import { getEnvironment } from '../../../lib/server/session';
import { Shell } from './Shell';

/** Everything under /dashboard needs a valid session: no session sends the visitor to log in. */
export default async function DashboardLayout({ children }: { children: ReactNode }) {
  const me = await requireMe();
  const environment = await getEnvironment();
  return (
    <ToastProvider>
      <Shell me={me} environment={environment}>
        {children}
      </Shell>
    </ToastProvider>
  );
}
