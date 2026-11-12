import { headers } from 'next/headers';

function hostOf(origin: string | null): string | null {
  if (!origin) return null;
  try {
    return new URL(origin).host;
  } catch {
    return null;
  }
}

/**
 * Cross-site request forgery check for every mutation (server actions and route handlers).
 * The browser sends an `Origin` header on every POST; it must name this site. A missing Origin is refused too.
 * SameSite=Lax cookies are the first line of defence; this is the second.
 */
export async function assertSameOrigin(): Promise<void> {
  const incoming = await headers();
  const origin = incoming.get('origin');
  const host = incoming.get('x-forwarded-host') ?? incoming.get('host');

  const originHost = hostOf(origin);
  if (!originHost || !host || originHost !== host) {
    throw new Error('Cross-site request refused.');
  }
}
