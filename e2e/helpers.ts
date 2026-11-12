import { createHmac, randomUUID } from 'node:crypto';
import { expect, type Page } from '@playwright/test';
import { MAILPIT_URL } from './env';

// ── two-factor codes ─────────────────────────────────────────────────────────

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Decode(text: string): Buffer {
  let bits = '';
  for (const char of text.replace(/=+$/, '').toUpperCase()) bits += BASE32.indexOf(char).toString(2).padStart(5, '0');
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

/**
 * The 6-digit code an authenticator app shows (RFC 6238: HMAC-SHA1, 30 second steps).
 * `stepOffset` 1 is the next step: a code can be used only once, so a test that already used this step's
 * code (for example to turn 2FA on) uses the next one to log in.
 */
export function totp(secret: string, stepOffset = 0): string {
  const counter = Math.floor(Date.now() / 1000 / 30) + stepOffset;
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const hash = createHmac('sha1', base32Decode(secret)).update(message).digest();
  const offset = hash[hash.length - 1] & 0x0f;
  const value = ((hash[offset] & 0x7f) << 24) | (hash[offset + 1] << 16) | (hash[offset + 2] << 8) | hash[offset + 3];
  return String(value % 1_000_000).padStart(6, '0');
}

// ── email from Mailpit ───────────────────────────────────────────────────────

/** The newest email to an address whose subject contains `subject`, read through Mailpit's HTTP API. */
export async function waitForMail(to: string, subject: string): Promise<{ text: string; link: string }> {
  for (let attempt = 0; attempt < 50; attempt++) {
    const search = await fetch(`${MAILPIT_URL}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`);
    const { messages } = (await search.json()) as { messages: { ID: string; Subject: string }[] };
    const match = messages.find((m) => m.Subject.includes(subject));
    if (match) {
      const full = (await (await fetch(`${MAILPIT_URL}/api/v1/message/${match.ID}`)).json()) as { Text: string };
      const link = /https?:\/\/\S+/.exec(full.Text)?.[0];
      if (!link) throw new Error(`The email to ${to} has no link.`);
      return { text: full.Text, link };
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`No email to ${to} about "${subject}" reached Mailpit.`);
}

// ── browser steps ────────────────────────────────────────────────────────────

export const PASSWORD = 'e2e-password-123';

/** Signs up through the form. Lands on the dashboard, already logged in. */
export async function signUpInBrowser(page: Page, businessName = 'E2E Chai Shop') {
  const email = `e2e-ui-${randomUUID()}@shop.test`;
  await page.goto('/signup');
  await page.getByLabel('Your name').fill('Browser Owner');
  await page.getByLabel('Business name').fill(businessName);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('heading', { name: /Welcome, Browser Owner/ })).toBeVisible();
  return { email, password: PASSWORD };
}

export async function logInInBrowser(page: Page, email: string, password: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Log in' }).click();
}

/** Logs in and waits until the dashboard is showing, so the next step does not race the session cookie. */
export async function logInAndWait(page: Page, email: string, password: string) {
  await logInInBrowser(page, email, password);
  await expect(page.getByRole('heading', { name: /Welcome/ })).toBeVisible();
}

export async function logOutInBrowser(page: Page) {
  // The menu is a <details>/<summary>, which is not exposed as a button.
  await page.locator('summary[aria-label="Account menu"]').click();
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/login/);
}

/** Switches the dashboard between Sandbox and Live data (a cookie, so it sticks). */
export async function showEnvironment(page: Page, environment: 'Sandbox' | 'Live') {
  const button = page.getByRole('group', { name: 'Environment' }).getByRole('button', { name: environment });
  await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
}

/** A customer opens the pay page of a live manual-UPI order and reports the UTR they paid with. */
export async function customerSubmitsUtr(page: Page, orderNo: string, utr: string) {
  await page.goto(`/pay/${orderNo}`);
  await page.getByLabel(/12-digit UTR/).fill(utr);
  await page.getByRole('button', { name: 'Submit UTR' }).click();
  await expect(page.getByText('Checking your payment')).toBeVisible();
}

/** True when nothing on the page is wider than the window (no sideways scrolling on phones). */
export async function hasNoHorizontalOverflow(page: Page): Promise<boolean> {
  return page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
}
