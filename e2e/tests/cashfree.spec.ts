import { expect, test, type Page } from '@playwright/test';
import { createOrder, createPhonePeMerchant } from '../seed';

// Cashfree's checkout can only be opened with its own script. Here both the
// API answer and that script are replaced with route interception, so only our
// /pay page code is under test and nothing real is contacted.
let live: Awaited<ReturnType<typeof createPhonePeMerchant>>['live'];

test.beforeAll(async () => {
  ({ live } = await createPhonePeMerchant());
});

const SDK_URL = 'https://sdk.cashfree.com/js/v3/cashfree.js';

function stubStart(page: Page) {
  return page.route('**/v1/checkout/*/start', (route) =>
    route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        checkout: { type: 'cashfree_sdk', mode: 'sandbox', payment_session_id: 'session_TEST123' },
      }),
    }),
  );
}

test('cashfree: loads the official script once and opens checkout with the session id', async ({ page }) => {
  const orderNo = await createOrder(live);
  await stubStart(page);
  let scriptLoads = 0;
  await page.route(SDK_URL, (route) => {
    scriptLoads += 1;
    return route.fulfill({
      contentType: 'application/javascript',
      body: `window.__cashfree = [];
        window.Cashfree = (config) => ({ checkout: (options) => { window.__cashfree.push({ config, options }); } });`,
    });
  });

  await page.goto(`/pay/${orderNo}`);
  const button = page.getByRole('button', { name: /^Pay .* with / });
  await button.click();

  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __cashfree?: unknown[] }).__cashfree?.length))
    .toBe(1);
  const calls = await page.evaluate(() => (window as unknown as { __cashfree: unknown[] }).__cashfree);
  expect(calls).toEqual([
    { config: { mode: 'sandbox' }, options: { paymentSessionId: 'session_TEST123', redirectTarget: '_self' } },
  ]);
  expect(scriptLoads).toBe(1);
});

test('cashfree: shows an error and lets the customer retry when the SDK reports an error', async ({ page }) => {
  const orderNo = await createOrder(live);
  await stubStart(page);
  await page.route(SDK_URL, (route) =>
    route.fulfill({
      contentType: 'application/javascript',
      body: `window.Cashfree = () => ({ checkout: () => Promise.resolve({ error: { message: 'domain not whitelisted' } }) });`,
    }),
  );

  await page.goto(`/pay/${orderNo}`);
  await page.getByRole('button', { name: /^Pay .* with / }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'The payment page could not be opened' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Pay .* with / })).toBeEnabled();
});

test('cashfree: shows an error and lets the customer retry when the script cannot load', async ({ page }) => {
  const orderNo = await createOrder(live);
  await stubStart(page);
  await page.route(SDK_URL, (route) => route.abort());

  await page.goto(`/pay/${orderNo}`);
  await page.getByRole('button', { name: /^Pay .* with / }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Could not load the payment page' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Pay .* with / })).toBeEnabled();
});
