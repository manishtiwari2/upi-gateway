/**
 * Some routes carry a credential in the URL path: the invite token (GET /v1/auth/invites/:token) and a payment
 * account's callback token (POST /v1/callbacks/:provider/:token). Logs and error reports get the URL with those
 * parts and the whole query string replaced, so reading logs never hands out an invite or a callback URL.
 */
const SECRET_PATHS: [RegExp, string][] = [
  [/^(\/v1\/auth\/invites\/)(?!accept(?:$|\/))[^/]+/, '$1[REDACTED]'],
  [/^(\/v1\/callbacks\/[^/]+\/)[^/]+/, '$1[REDACTED]'],
];

export function redactUrl(url: string | undefined): string {
  if (!url) return '';
  let full = url;
  let origin = '';
  // Absolute URLs (Sentry sends them): keep scheme and host, redact the path and query.
  const absolute = /^[a-z]+:\/\/[^/]+/i.exec(full);
  if (absolute) {
    origin = absolute[0];
    full = full.slice(origin.length) || '/';
  }
  const queryAt = full.indexOf('?');
  let path = queryAt === -1 ? full : full.slice(0, queryAt);
  for (const [pattern, replacement] of SECRET_PATHS) path = path.replace(pattern, replacement);
  return origin + path + (queryAt === -1 ? '' : '?[REDACTED]');
}
