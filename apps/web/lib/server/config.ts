/**
 * Settings for the server side of the dashboard (the backend-for-frontend).
 * The browser never sees the session token: it lives in an httpOnly cookie that only these server files read.
 */

/** Where the Next.js server reaches the API. Not public: the browser only ever talks to Next. */
export const API_INTERNAL_URL = (
  process.env.API_INTERNAL_URL ??
  process.env.NEXT_PUBLIC_API_URL ??
  'http://localhost:4000'
).replace(/\/$/, '');

/** `__Host-` cookies must be Secure, so the prefix is used only when the site itself is served over https. */
export const COOKIE_SECURE = (process.env.PUBLIC_WEB_URL ?? '').startsWith('https://');

const prefix = COOKIE_SECURE ? '__Host-' : '';
export const SESSION_COOKIE = `${prefix}upi_session`;
/** Holds the 2FA login challenge for a few minutes between the password step and the code step. */
export const CHALLENGE_COOKIE = `${prefix}upi_2fa`;
/** Live or sandbox view. Not a secret: it only decides which orders the dashboard shows. */
export const ENV_COOKIE = 'upi_env';
/** Light, dark or system colour theme. Not a secret; read on the server so the page renders in the right theme. */
export const THEME_COOKIE = 'smartupi_theme';

/** Names the middleware accepts as "has a session cookie" (the real check is the API). */
export const SESSION_COOKIE_NAMES = ['upi_session', '__Host-upi_session'];
