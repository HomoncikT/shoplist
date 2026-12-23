import { test, expect } from '../fixtures';
import { makePng } from '../support/images';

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

test.describe('units and photos', () => {
  test.beforeEach(async ({ api, listPage, page }) => {
    const { code } = await api.createList('Pantry run');
    const flour = await api.addItem(code, { name: 'Flour', quantity: 1.5, unit: 'kg', note: 'type 00' });
    await api.addItem(code, { name: 'Olive oil', quantity: 750, unit: 'ml' });
    const paint = await api.addItem(code, { name: 'Wall paint', quantity: 2, unit: 'l', note: 'this exact shade' });
    await api.addPhoto(code, flour.id, makePng(120, 120, [214, 170, 110]));
    await api.addPhoto(code, paint.id, makePng(160, 120, [96, 140, 120]));
    await listPage.goto(code);
    await expect(page.getByTestId('item-photo')).toHaveCount(2);
    await expect.poll(() => page.getByTestId('item-photo').locator('img').evaluateAll((imgs) => imgs.every((i) => (i as HTMLImageElement).complete && (i as HTMLImageElement).naturalWidth > 0))).toBe(true);
  });

  test('list with measured units and photo thumbnails', async ({ page }) => {
    await expect(page).toHaveScreenshot('list-units-photos.png', { mask: [page.getByTestId('list-code')] });
  });

  test('photo viewer', async ({ listPage, page }) => {
    await listPage.item('Wall paint').getByTestId('item-photo').click();
    const img = page.getByTestId('photo-dialog').locator('img');
    await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0)).toBe(true);
    await expect(page).toHaveScreenshot('photo-viewer.png', { mask: [page.getByTestId('list-code')] });
  });
});
