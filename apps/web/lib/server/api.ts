import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { ApiError, errorCode, errorFields, errorMessage } from '../api';
import { API_INTERNAL_URL } from './config';
import { getSessionToken } from './session';

interface RequestOptions {
  method?: string;
  body?: unknown;
  /** Session (or other bearer) token. Server-side only. */
  token?: string | null;
}

/**
 * Calls the API from the Next.js server. Passes on the visitor's user agent and the forwarded address, so
 * "your sessions" shows the real device and the API's per-address limits do not all land on this server.
 */
export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const incoming = await headers();
  const forwardedFor = incoming.get('x-forwarded-for');
  const userAgent = incoming.get('user-agent');

  let res: Response;
  try {
    res = await fetch(`${API_INTERNAL_URL}/v1${path}`, {
      method: options.method ?? (options.body !== undefined ? 'POST' : 'GET'),
      headers: {
        ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
        ...(userAgent ? { 'User-Agent': userAgent } : {}),
        ...(forwardedFor ? { 'X-Forwarded-For': forwardedFor } : {}),
      },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      cache: 'no-store',
    });
  } catch {
    throw new ApiError(0, 'Could not reach the server. Please try again.');
  }

  if (res.status === 204) return undefined as T;
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(res.status, errorMessage(body), { fields: errorFields(body), code: errorCode(body) });
  }
  return body as T;
}

/**
 * Same, with the signed-in user's session. No cookie, or a session the API no longer accepts, sends the
 * visitor to the login page (so every page that uses this is protected, not only by the middleware).
 */
export async function authedRequest<T>(path: string, options: Omit<RequestOptions, 'token'> = {}): Promise<T> {
  const token = await getSessionToken();
  if (!token) redirect('/login');
  try {
    return await apiRequest<T>(path, { ...options, token });
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) redirect('/login?expired=1');
    throw error;
  }
}
