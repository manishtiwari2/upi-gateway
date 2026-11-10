// Fixed settings for the e2e run. Uses its own database and ports so it never
// touches the dev database or running dev servers. No real secrets here.
export const API_PORT = 4100;
export const WEB_PORT = 3100;
export const API_URL = `http://localhost:${API_PORT}`;
export const WEB_URL = `http://localhost:${WEB_PORT}`;

/** Server URL without a database name; the e2e database is created on it. */
export const PG_SERVER_URL = process.env.E2E_PG_URL ?? 'postgresql://upi:upi_dev_password@localhost:5433';
export const E2E_DB_NAME = 'upi_gateway_e2e';
export const DATABASE_URL = `${PG_SERVER_URL}/${E2E_DB_NAME}?schema=public`;

/** Mock PhonePe server APIs (see mock-phonepe.mjs). The API talks to it; the browser page is mocked in the test. */
export const MOCK_PHONEPE_PORT = 4200;
export const MOCK_PHONEPE_URL = `http://localhost:${MOCK_PHONEPE_PORT}`;

export const API_ENV = {
  NODE_ENV: 'test',
  PORT: String(API_PORT),
  DATABASE_URL,
  PUBLIC_WEB_URL: WEB_URL,
  JWT_SECRET: 'e2e-only-jwt-secret-that-is-long-enough-123456',
  JWT_TTL_SECONDS: '3600',
  ORDER_EXPIRY_MINUTES: '15',
  // Test-only key (32 bytes, base64). Not a secret.
  CREDENTIALS_ENCRYPTION_KEY: 'ZTJlLW9ubHkta2V5LTMyLWJ5dGVzLWxvbmctMTIzNDU=',
  THROTTLE_DISABLED: 'true',
  PHONEPE_API_BASE_URL: MOCK_PHONEPE_URL,
  PHONEPE_AUTH_URL: `${MOCK_PHONEPE_URL}/v1/oauth/token`,
};
