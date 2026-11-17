import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { hasNoHorizontalOverflow, logInAndWait } from '../helpers';
import { createMerchant, createOrder, type Merchant } from '../seed';

/**
 * Accessibility: axe-core must find no serious or critical WCAG 2.x A/AA problems on the main pages, in light and
 * dark, on desktop and phone (the two Playwright projects).
 */
test.describe.configure({ timeout: 90_000 });

let merchant: Merchant;
test.beforeAll(async () => {
  merchant = await createMerchant();
});

async function expectNoSeriousViolations(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  const serious = results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
  expect(serious, `${label}: axe violations`).toEqual([]);
  expect(await hasNoHorizontalOverflow(page), `${label}: page wider than the screen`).toBe(true);
}

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`${scheme} theme`, () => {
    test.use({ colorScheme: scheme });

    test.beforeEach(async ({ context }) => {
      // Light is the site default; "system" lets the emulated colour scheme decide, so dark mode is tested too.
      const url = new URL(test.info().project.use.baseURL ?? 'http://localhost:3100');
      await context.addCookies([{ name: 'smartupi_theme', value: 'system', domain: url.hostname, path: '/' }]);
    });

    test('landing page', async ({ page }) => {
      await page.goto('/');
      await expect(page.getByRole('heading', { level: 1 })).toContainText('UPI payments');
      await expect(page.getByRole('heading', { name: 'Start free. Grow when you need to.' })).toBeVisible();
      await expectNoSeriousViolations(page, '/');
    });

    test('login page', async ({ page }) => {
      await page.goto('/login');
      await expect(page.getByRole('heading', { name: 'Log in' })).toBeVisible();
      await expectNoSeriousViolations(page, '/login');
    });

    test('dashboard overview and orders', async ({ page }) => {
      await createOrder(merchant.sandbox);
      await logInAndWait(page, merchant.email, merchant.password);
      await expectNoSeriousViolations(page, '/dashboard');
      await page.goto('/dashboard/orders');
      await expect(page.getByRole('heading', { name: 'Orders' })).toBeVisible();
      await expectNoSeriousViolations(page, '/dashboard/orders');
    });

    test('pay page', async ({ page }) => {
      const orderNo = await createOrder(merchant.sandbox);
      await page.goto(`/pay/${orderNo}`);
      await expect(page.getByText('Test mode: no real money moves.')).toBeVisible();
      await expectNoSeriousViolations(page, '/pay');
    });
  });
}
