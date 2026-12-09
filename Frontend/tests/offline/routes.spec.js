import { expect, test } from '@playwright/test';

const appRoutes = [
  '/',
  '/dashboard',
  '/practice',
  '/questions',
  '/notes',
  '/resume',
  '/interview/setup',
  '/interview/offline-coach',
  '/interview/offline',
  '/interview/sample/check',
  '/interview/sample',
  '/reports',
  '/reports/progress',
  '/reports/compare',
  '/reports/sample',
  '/feedback',
  '/help',
  '/profile',
  '/settings',
  '/admin',
  '/admin/questions',
  '/403',
  '/login',
  '/register',
  '/not-a-route'
];

test('all app routes load without attempting a non-loopback browser request', async ({ page }) => {
  const blockedRequests = [];
  const pageErrors = [];
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)) {
      await route.continue();
      return;
    }
    blockedRequests.push(url.href);
    await route.abort('blockedbyclient');
  });
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await page.goto('/login');
  await page.getByRole('button', { name: 'Continue as guest' }).click();
  await expect(page).toHaveURL(/\/$/u);

  for (const route of appRoutes) {
    await page.goto(route, { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading').first()).toBeVisible();
    if (route.startsWith('/admin')) await expect(page).toHaveURL(/\/login$/u);
  }

  expect(blockedRequests).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('new destinations work in the mobile drawer and the desktop sidebar collapses', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/login');
  await page.getByRole('button', { name: 'Continue as guest' }).click();
  await page.goto('/dashboard');

  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  const drawer = page.getByRole('dialog', { name: 'Application navigation' });
  await expect(drawer.getByRole('link', { name: 'AI feedback' })).toBeVisible();
  await drawer.getByRole('link', { name: 'AI feedback' }).click();
  await expect(page).toHaveURL(/\/feedback$/u);
  await expect(page.getByRole('heading', { name: 'AI feedback' })).toBeVisible();

  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('dialog', { name: 'Application navigation' })
    .getByRole('link', { name: 'Help & support' }).click();
  await expect(page).toHaveURL(/\/help$/u);
  await expect(page.getByRole('heading', { name: 'Help & support' })).toBeVisible();

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  await expect(page.locator('#desktop-navigation')).toHaveClass(/w-20/u);
  await expect(page.getByRole('link', { name: 'My notes' })).toHaveAttribute('title', 'My notes');
});
