import { test, expect } from '../fixtures';

// Pixel baselines (visual project only). Intentional UI changes: review the diff, then a HUMAN runs
//   npm run test:visual:update
// Agents (including /e2e-fix) must never update snapshots.
for (const scheme of ['light', 'dark'] as const) {
  test.describe(`${scheme} theme`, () => {
    test.use({ colorScheme: scheme });

    test('home page', async ({ page }) => {
      await page.goto('/');
      await expect(page.getByTestId('create-list')).toBeVisible();
      await expect(page).toHaveScreenshot(`home-${scheme}.png`);
    });

    test('list page with open and bought items', async ({ api, listPage, page }) => {
      const { code } = await api.createList('Weekend BBQ');
      await api.addItem(code, { name: 'Burger buns', quantity: 2, note: 'sesame' });
      await api.addItem(code, { name: 'Halloumi' });
      await api.addItem(code, { name: 'Lemonade', quantity: 6 });
      await listPage.goto(code);
      await listPage.toggle('Lemonade');
      await expect(page.getByTestId('done-items')).toContainText('Lemonade');
      await expect(page).toHaveScreenshot(`list-${scheme}.png`, {
        mask: [page.getByTestId('list-code')], // random per run
      });
    });
  });
}

test('empty list', async ({ api, listPage, page }) => {
  const { code } = await api.createList('Empty');
  await listPage.goto(code);
  await expect(page.getByTestId('empty-todo')).toBeVisible();
  await expect(page).toHaveScreenshot('list-empty.png', { mask: [page.getByTestId('list-code')] });
});
