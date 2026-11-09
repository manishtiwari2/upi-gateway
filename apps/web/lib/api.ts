export const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000').replace(/\/$/, '');

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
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

  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const message = Array.isArray(body?.errors) && body.errors[0]?.message
      ? body.errors[0].message
      : typeof body?.message === 'string'
        ? body.message
        : 'Something went wrong. Please try again.';
    throw new ApiError(res.status, message);
  }
  return body as T;
}
