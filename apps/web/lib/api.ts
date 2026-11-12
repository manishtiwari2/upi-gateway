export const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000').replace(/\/$/, '');

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** `fields`: first message per invalid input name. `code`: machine-readable reason some endpoints add. */
    readonly details: { fields?: Record<string, string>; code?: string } = {},
  ) {
    super(message);
  }
}

const FALLBACK_MESSAGE = 'Something went wrong. Please try again.';

/** Picks a readable message from the API's error body (zod or Nest format). */
export function errorMessage(body: unknown): string {
  if (!body || typeof body !== 'object') return FALLBACK_MESSAGE;
  const { errors, message } = body as { errors?: unknown; message?: unknown };
  if (Array.isArray(errors)) {
    const first: unknown = errors[0];
    if (first && typeof first === 'object' && typeof (first as { message?: unknown }).message === 'string') {
      return (first as { message: string }).message;
    }
  }
  return typeof message === 'string' ? message : FALLBACK_MESSAGE;
}

/** Per-input messages from the API's zod errors: { password: 'Password must be ...' }. */
export function errorFields(body: unknown): Record<string, string> | undefined {
  if (!body || typeof body !== 'object') return undefined;
  const { errors } = body as { errors?: unknown };
  if (!Array.isArray(errors)) return undefined;
  const fields: Record<string, string> = {};
  for (const item of errors as unknown[]) {
    if (!item || typeof item !== 'object') continue;
    const { field, message } = item as { field?: unknown; message?: unknown };
    if (typeof field === 'string' && field && typeof message === 'string' && !(field in fields))
      fields[field] = message;
  }
  return Object.keys(fields).length > 0 ? fields : undefined;
}

/** The machine-readable `code` some API errors carry (for example login_required). */
export function errorCode(body: unknown): string | undefined {
  const code = (body as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : undefined;
}

/** Small fetch wrapper: JSON in/out, API error messages surfaced as ApiError. */
export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}/v1${path}`, {
      ...init,
      headers: { 'Content-Type': 'application/json', ...init.headers },
      cache: 'no-store',
    });
  } catch {
    throw new ApiError(0, 'Could not reach the payment server. Check your connection.');
  }

  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, errorMessage(body), { fields: errorFields(body), code: errorCode(body) });
  return body as T;
}
