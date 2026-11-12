import { redirect } from 'next/navigation';
import { getMe } from '../lib/server/me';

/** The site root has nothing of its own: signed-in people go to the dashboard, everyone else to login. */
export default async function HomePage() {
  redirect((await getMe()) ? '/dashboard' : '/login');
}
