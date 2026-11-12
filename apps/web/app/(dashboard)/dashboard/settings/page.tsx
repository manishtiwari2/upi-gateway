import type { Metadata } from 'next';
import { NoAccess } from '../../../../components/NoAccess';
import { authedRequest } from '../../../../lib/server/api';
import { requireMe } from '../../../../lib/server/me';
import { can } from '../../../../lib/server/roles';
import page from '../page.module.css';
import { SettingsForm } from './SettingsForm';

export const metadata: Metadata = { title: 'Settings' };

interface Settings {
  name: string;
  rotation_mode: string;
  allowed_redirect_domains: string[];
}

export default async function SettingsPage() {
  const me = await requireMe();
  if (!can(me, 'settings')) return <NoAccess what="business settings" />;
  const settings = await authedRequest<Settings>('/merchant/settings');

  return (
    <>
      <div>
        <h1 className={page.title}>Settings</h1>
        <p className={page.sub}>How your business appears and how new orders pick a payment account.</p>
      </div>
      <SettingsForm
        name={settings.name}
        rotationMode={settings.rotation_mode}
        domains={settings.allowed_redirect_domains}
        canEditName={can(me, 'businessName')}
      />
    </>
  );
}
