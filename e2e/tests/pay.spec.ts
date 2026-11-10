import { expect, test } from '@playwright/test';
import { approveUtr, createMerchant, createOrder, type Merchant } from '../seed';

let merchant: Merchant;

test.beforeAll(async () => {
  merchant = await createMerchant();
});

test('shows a clear message for an invalid payment link', async ({ page }) => {
  await page.goto('/pay/ORDAAAAAAAAAAAAAAAA2');
  await expect(page.getByRole('main').getByRole('alert')).toHaveText('This payment link is not valid.');
});

test('live order: QR, UTR validation, review, then paid', async ({ page }) => {
  const orderNo = await createOrder(merchant.live);
  await page.goto(`/pay/${orderNo}`);

  await expect(page.getByText('₹249.50')).toBeVisible();
  await expect(page.getByRole('img', { name: /UPI QR code/ })).toBeVisible();
  await expect(page.getByText(/Link expires in/)).toBeVisible();

  const utr = page.getByLabel(/12-digit UTR/);
  await utr.fill('12345');
  await page.getByRole('button', { name: 'Submit UTR' }).click();
  await expect(page.getByRole('main').getByRole('alert')).toContainText('12-digit');

  await utr.fill('4123 4567 8901');
  await page.getByRole('button', { name: 'Submit UTR' }).click();
  await expect(page.getByText('Checking your payment')).toBeVisible();
  await expect(page.getByRole('img', { name: /UPI QR code/ })).toHaveCount(0);

  await approveUtr(merchant.token, orderNo, '412345678901', '249.50');
  // The page polls every 4 seconds.
  await expect(page.getByText('Payment received')).toBeVisible({ timeout: 10_000 });
});

test('sandbox order: simulate payment, then redirect to the merchant', async ({ page }) => {
  const orderNo = await createOrder(merchant.sandbox, { redirect_url: 'https://shop.test/thanks' });
  await page.route('https://shop.test/**', (route) => route.fulfill({ body: 'merchant thank-you page' }));

  await page.goto(`/pay/${orderNo}`);
  await expect(page.getByText('Test mode: no real money moves.')).toBeVisible();
  await page.getByRole('button', { name: 'Mark as paid' }).click();

  await expect(page.getByText('Payment received')).toBeVisible();
  await page.waitForURL('https://shop.test/thanks', { timeout: 10_000 });
});

test('layout fits the screen and phones get UPI app buttons', async ({ page, isMobile }) => {
  const orderNo = await createOrder(merchant.live);
  await page.goto(`/pay/${orderNo}`);
  await expect(page.getByText('₹249.50')).toBeVisible();

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);

  const openApp = page.getByRole('link', { name: 'Open UPI app' });
  if (isMobile) {
    await expect(openApp).toHaveAttribute('href', /^upi:\/\/pay\?pa=chaipoint%40okaxis&pn=Chai%20Point&am=249\.50/);
    await expect(page.getByRole('link', { name: 'Google Pay' })).toHaveAttribute('href', /^tez:\/\/upi\/pay\?/);
  } else {
    await expect(openApp).toHaveCount(0);
  }
});
