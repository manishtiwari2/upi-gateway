/**
 * The API reference viewer on /docs: Scalar from jsDelivr, pinned to one exact version. The page loads this URL
 * and middleware.ts allows exactly this URL in that page's CSP, so a version bump is a change in this one place.
 */
export const SCALAR_SCRIPT = 'https://cdn.jsdelivr.net/npm/@scalar/api-reference@1.76.4';
