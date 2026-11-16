import { expect, test } from '@playwright/test';
import { API_URL } from '../env';
import {
  customerSubmitsUtr,
  hasNoHorizontalOverflow,
  logInAndWait,
  logInInBrowser,
  logOutInBrowser,
  openDialog,
  PASSWORD,
  showEnvironment,
  signUpInBrowser,
  totp,
  waitForMail,
} from '../helpers';
import { createAdmin, createMerchant, createOrder, createPendingMerchant, type Merchant } from '../seed';

// Logging in, mail, and several pages per test: give each a little more than the default.
test.describe.configure({ timeout: 90_000 });

let merchant: Merchant;
test.beforeAll(async () => {
  merchant = await createMerchant();
});

test('1. signup, verify the email from the link in the mail, log in, see the overview', async ({ page }) => {
  const { email, password } = await signUpInBrowser(page);
  await expect(page.getByText(/Verify your email address to get live API keys/)).toBeVisible();

  const mail = await waitForMail(email, 'Verify your email');
  await page.goto(mail.link);
  await page.getByRole('button', { name: 'Verify my email' }).click();
  await expect(page.getByText('Your email address is verified.')).toBeVisible();
  // The verify page stands alone (no account menu): go back to the dashboard to log out.
  await page.getByRole('link', { name: 'Continue to the dashboard' }).click();
  await expect(page.getByRole('heading', { name: /Welcome, Browser Owner/ })).toBeVisible();

  await logOutInBrowser(page);
  await logInInBrowser(page, email, password);
  await expect(page.getByRole('heading', { name: /Welcome, Browser Owner/ })).toBeVisible();
  await expect(page.getByText(/Verify your email address to get live API keys/)).toHaveCount(0);
  await expect(page.getByText('Paid today')).toBeVisible();
});

test('2. a sandbox API key is shown once, makes an order through the API, and the order shows in the list', async ({
  page,
}) => {
  await signUpInBrowser(page);
  await page.goto('/dashboard/api-keys');
  await openDialog(page, 'Create API key');
  await page.getByRole('button', { name: 'Create key' }).click();

  await expect(page.getByText(/Copy your secret now/)).toBeVisible();
  // The key is also in the table behind the dialog, so look inside the dialog only.
  const dialog = page.getByRole('dialog');
  const key = (await dialog.getByText(/^test_[0-9a-f]+$/).textContent()) as string;
  const secret = (await dialog.getByText(/^sk_test_/).textContent()) as string;
  await page.getByRole('button', { name: 'I have saved it' }).click();

  // Gone for good: not on the page after a reload.
  await page.reload();
  await expect(page.getByText(key)).toBeVisible();
  await expect(page.getByText(secret)).toHaveCount(0);

  const clientOrderId = `e2e-key-${Date.now()}`;
  const res = await fetch(`${API_URL}/v1/orders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Api-Key': key, 'X-Api-Secret': secret },
    body: JSON.stringify({ amount: '99.00', client_order_id: clientOrderId }),
  });
  expect(res.status).toBe(201);
  const order = (await res.json()) as { order_no: string };

  await page.goto('/dashboard/orders');
  await expect(page.getByRole('link', { name: order.order_no })).toBeVisible();
  await expect(page.getByText(clientOrderId)).toBeVisible();
});

test('3. a live UTR is approved in the dashboard and the order shows as paid', async ({ page, context }) => {
  await logInAndWait(page, merchant.email, merchant.password);

  const orderNo = await createOrder(merchant.live);
  await customerSubmitsUtr(await context.newPage(), orderNo, '4123 4567 8901');

  await showEnvironment(page, 'Live');
  await page.goto('/dashboard/orders?awaiting=true');
  await page.getByRole('link', { name: orderNo }).click();
  await openDialog(page, 'Approve payment');

  // The dialog asks for the UTR and the amount again, exactly as the bank shows them.
  await page.getByLabel('UTR (12 digits)').fill('412345678901');
  await page.getByLabel(/Amount received/).fill('249.50');
  await page.getByRole('button', { name: 'Mark as paid' }).click();

  await expect(page.getByRole('heading', { level: 1 }).getByText('paid')).toBeVisible();
  await expect(page.getByText('Verified by merchant utr review')).toBeVisible();
});

test('4. turn on 2FA, log out, log in again with a code from the authenticator', async ({ page }) => {
  const { email, password } = await signUpInBrowser(page);
  await page.goto('/dashboard/account');
  await openDialog(page, 'Set up two-factor authentication');
  await page.getByRole('button', { name: 'Show QR code' }).click();

  await expect(page.getByRole('img', { name: /QR code/ })).toBeVisible();
  const secret = (await page.getByText(/^[A-Z2-7]{16,}$/).textContent()) as string;
  await page.getByLabel('Code').fill(totp(secret));
  await page.getByRole('button', { name: 'Turn on' }).click();

  await expect(page.getByText(/Save these recovery codes now/)).toBeVisible();
  await expect(page.getByText(/^[A-HJ-NP-Z2-9]{5}-[A-HJ-NP-Z2-9]{5}/)).toBeVisible();
  await page.getByRole('button', { name: 'I have saved them' }).click();
  // Closing the dialog refreshes the page: it now says 2FA is on, and the codes are gone from the page for good.
  await expect(page.getByText(/Two-factor authentication is on\. 10 recovery codes left\./)).toBeVisible();
  await expect(page.getByText(/^[A-HJ-NP-Z2-9]{5}-[A-HJ-NP-Z2-9]{5}/)).toHaveCount(0);

  await logOutInBrowser(page);
  await logInInBrowser(page, email, password);
  await expect(page).toHaveURL(/\/2fa/);

  // The code of this 30 s step was just used to turn 2FA on, so the next one is used to log in.
  await page.getByLabel('Code').fill(totp(secret, 1));
  await page.getByRole('button', { name: 'Verify and log in' }).click();
  await expect(page.getByRole('heading', { name: /Welcome/ })).toBeVisible();
});

test('5. an invited support teammate can approve UTRs but has no API keys page', async ({ page, browser, context }) => {
  await logInAndWait(page, merchant.email, merchant.password);
  await page.goto('/dashboard/team');
  const teammate = `e2e-support-${Date.now()}@shop.test`;
  await page.getByLabel('Email').fill(teammate);
  await page.getByRole('button', { name: 'Send invite' }).click();
  await expect(page.getByText(`Invite sent to ${teammate}.`)).toBeVisible();

  // The teammate has no account: they open the link from the mail and create one.
  const invite = await waitForMail(teammate, 'invited you');
  const supportContext = await browser.newContext();
  const support = await supportContext.newPage();
  await support.goto(invite.link);
  await expect(support.getByRole('heading', { name: /Join Chai Point E2E/ })).toBeVisible();
  await support.getByLabel('Your name').fill('Support Person');
  await support.getByLabel('Choose a password').fill(PASSWORD);
  await support.getByRole('button', { name: 'Create account and join' }).click();
  await expect(support.getByRole('heading', { name: /Welcome, Support Person/ })).toBeVisible();

  // No link to API keys, and the page itself refuses them.
  const nav = support.getByRole('navigation', { name: 'Main' });
  await expect(nav.getByRole('link', { name: 'Orders' })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'API keys' })).toHaveCount(0);
  await support.goto('/dashboard/api-keys');
  await expect(support.getByText('You do not have access to this page')).toBeVisible();

  // But they can review a payment.
  const orderNo = await createOrder(merchant.live);
  await customerSubmitsUtr(await context.newPage(), orderNo, '512345678901');
  await showEnvironment(support, 'Live');
  await support.goto(`/dashboard/orders/${orderNo}`);
  await openDialog(support, 'Approve payment');
  await support.getByLabel('UTR (12 digits)').fill('512345678901');
  await support.getByLabel(/Amount received/).fill('249.50');
  await support.getByRole('button', { name: 'Mark as paid' }).click();
  await expect(support.getByRole('heading', { level: 1 }).getByText('paid')).toBeVisible();
  await supportContext.close();
});

test('6. an admin approves a waiting merchant from the admin panel', async ({ page }) => {
  const admin = await createAdmin(totp);
  const pending = await createPendingMerchant();

  await logInInBrowser(page, admin.email, admin.password);
  await expect(page).toHaveURL(/\/2fa/);
  await page.getByLabel('Code').fill(totp(admin.secret, 1));
  await page.getByRole('button', { name: 'Verify and log in' }).click();
  await expect(page.getByRole('heading', { name: /Welcome/ })).toBeVisible();

  await page.goto('/admin');
  await page.getByLabel('Search').fill(pending.name);
  await page.getByRole('button', { name: 'Filter' }).click();
  await page.getByRole('link', { name: pending.name }).click();
  await expect(page.getByRole('heading', { level: 1 }).getByText('pending review')).toBeVisible();

  await openDialog(page, 'Approve');
  // The plan form on the same page has its own reason field, so look inside the dialog only.
  await page
    .getByRole('dialog')
    .getByLabel(/Reason/)
    .fill('Documents checked in the e2e test');
  await page.getByRole('button', { name: 'Approve merchant' }).click();
  await expect(page.getByRole('heading', { level: 1 }).getByText('active')).toBeVisible();

  await page.goto('/admin/audit-logs?action=merchant.approve');
  // Other tests approve merchants too, so more than one row may match.
  await expect(page.getByText('merchant.approve').first()).toBeVisible();
});

test('7. login, overview and orders fit a 375 px phone and a desktop with no sideways scrolling', async ({ page }) => {
  for (const width of [375, 1280]) {
    await page.setViewportSize({ width, height: 800 });

    await page.context().clearCookies();
    await page.goto('/login');
    await expect(page.getByRole('heading', { name: 'Log in' })).toBeVisible();
    expect(await hasNoHorizontalOverflow(page), `login at ${width}px`).toBe(true);

    await logInInBrowser(page, merchant.email, merchant.password);
    await expect(page.getByRole('heading', { name: /Welcome/ })).toBeVisible();
    expect(await hasNoHorizontalOverflow(page), `overview at ${width}px`).toBe(true);

    await page.goto('/dashboard/orders');
    await expect(page.getByRole('heading', { name: 'Orders' })).toBeVisible();
    expect(await hasNoHorizontalOverflow(page), `orders at ${width}px`).toBe(true);
  }
});
