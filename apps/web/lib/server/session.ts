import { cookies } from 'next/headers';
import { CHALLENGE_COOKIE, COOKIE_SECURE, ENV_COOKIE, SESSION_COOKIE, THEME_COOKIE } from './config';

const base = { httpOnly: true, sameSite: 'lax' as const, secure: COOKIE_SECURE, path: '/' };

export async function getSessionToken(): Promise<string | null> {
  return (await cookies()).get(SESSION_COOKIE)?.value ?? null;
}

export async function setSessionCookie(token: string, expiresAt: string): Promise<void> {
  (await cookies()).set(SESSION_COOKIE, token, { ...base, expires: new Date(expiresAt) });
}

export async function clearSessionCookie(): Promise<void> {
  (await cookies()).delete(SESSION_COOKIE);
}

export async function getChallengeToken(): Promise<string | null> {
  return (await cookies()).get(CHALLENGE_COOKIE)?.value ?? null;
}

/** The challenge lasts 5 minutes in the API; the cookie is dropped at the same time. */
export async function setChallengeCookie(token: string): Promise<void> {
  (await cookies()).set(CHALLENGE_COOKIE, token, { ...base, maxAge: 5 * 60 });
}

export async function clearChallengeCookie(): Promise<void> {
  (await cookies()).delete(CHALLENGE_COOKIE);
}

export type DashboardEnvironment = 'live' | 'sandbox';

/** Sandbox is the default: a new merchant has nothing live yet. */
export async function getEnvironment(): Promise<DashboardEnvironment> {
  return (await cookies()).get(ENV_COOKIE)?.value === 'live' ? 'live' : 'sandbox';
}

export type Theme = 'light' | 'dark' | 'system';
export const THEMES: Theme[] = ['light', 'dark', 'system'];

/** Light is the default (design/DESIGN.md); "system" lets the operating system decide. */
export async function getTheme(): Promise<Theme> {
  const value = (await cookies()).get(THEME_COOKIE)?.value;
  return value === 'dark' || value === 'system' ? value : 'light';
}

export async function setTheme(theme: Theme): Promise<void> {
  (await cookies()).set(THEME_COOKIE, theme, {
    httpOnly: true,
    sameSite: 'lax',
    secure: COOKIE_SECURE,
    path: '/',
    maxAge: 365 * 24 * 60 * 60,
  });
}

export async function setEnvironment(environment: DashboardEnvironment): Promise<void> {
  (await cookies()).set(ENV_COOKIE, environment, {
    httpOnly: true,
    sameSite: 'lax',
    secure: COOKIE_SECURE,
    path: '/',
    maxAge: 365 * 24 * 60 * 60,
  });
}
