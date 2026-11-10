import { expect, test, type Page } from '@playwright/test';
import { WEB_URL } from '../env';
import { completeAtPhonePe, createOrder, createPhonePeMerchant } from '../seed';

// The API talks to a mock PhonePe server (mock-phonepe.mjs). The hosted
// payment page the customer visits is mocked here with route interception, so
// nothing real is ever contacted.
let live: Awaited<ReturnType<typeof createPhonePeMerchant>>['live'];

test.beforeAll(async () => {
  ({ live } = await createPhonePeMerchant());
});

function mockHostedPage(page: Page, orderNo: string) {
  return page.route('https://mercury-uat.phonepe.com/**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><title>Mock PhonePe</title><h1>Mock PhonePe checkout</h1>
        <a href="${WEB_URL}/pay/${orderNo}?returned=1">Back to merchant</a>`,
    }),
  );
}

test('gateway order: button, hosted page, return, confirming, then paid', async ({ page }) => {
  const orderNo = await createOrder(live);
  await mockHostedPage(page, orderNo);

  await page.goto(`/pay/${orderNo}`);
  await expect(page.getByText('₹249.50', { exact: true })).toBeVisible();
  await expect(page.getByText(/Link expires in/)).toBeVisible();
  // No QR or UTR form on a gateway order.
  await expect(page.getByRole('img', { name: /UPI QR code/ })).toHaveCount(0);
  await expect(page.getByLabel(/12-digit UTR/)).toHaveCount(0);

  await page.getByRole('button', { name: 'Pay ₹249.50 with PhonePe' }).click();
  await expect(page.getByRole('heading', { name: 'Mock PhonePe checkout' })).toBeVisible();

  await page.getByRole('link', { name: 'Back to merchant' }).click();
  await expect(page.getByText('Confirming your payment…')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Payment not completed? Try again' })).toBeVisible();

  await completeAtPhonePe(orderNo);
  // The page polls every 4 seconds; the API asks PhonePe at most every 5.
  await expect(page.getByText('Payment received')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText('Confirming your payment…')).toHaveCount(0);
});

test('gateway order: a returning customer can try again', async ({ page }) => {
  const orderNo = await createOrder(live);
  await mockHostedPage(page, orderNo);

  await page.goto(`/pay/${orderNo}?returned=1`);
  await expect(page.getByText('Confirming your payment…')).toBeVisible();
  await page.getByRole('button', { name: 'Payment not completed? Try again' }).click();
  await expect(page.getByRole('heading', { name: 'Mock PhonePe checkout' })).toBeVisible();
});

test('gateway page fits the screen in light and dark mode', async ({ page }) => {
  const orderNo = await createOrder(live);
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.goto(`/pay/${orderNo}`);
    await expect(page.getByRole('button', { name: 'Pay ₹249.50 with PhonePe' })).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  }
});
