import { test, expect } from '../fixtures';

// Runs on the mobile-chrome (Pixel 7) and mobile-safari (iPhone 14) projects only.
test.describe('mobile', () => {
  const noHorizontalScroll = (page: import('@playwright/test').Page) =>
    page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

  test('full flow works with touch input', async ({ api, listPage, page }) => {
    const { code } = await api.createList('On the go');
    await listPage.goto(code);
    await page.getByTestId('add-name').tap();
    await listPage.add('Bananas', { quantity: 6 });
    await expect(listPage.item('Bananas').getByTestId('item-quantity')).toHaveText('×6');
    await listPage.item('Bananas').getByTestId('item-check').tap();
    await expect(page.getByTestId('done-items')).toContainText('Bananas');
    await page.getByTestId('clear-checked').tap();
    await expect(listPage.item('Bananas')).toHaveCount(0);
  });

  test('home and list pages do not scroll sideways', async ({ api, listPage, page }) => {
    await page.goto('/');
    expect(await noHorizontalScroll(page)).toBe(true);
    const { code } = await api.createList('Narrow');
    await api.addItem(code, { name: 'Milk', quantity: 2, note: 'lactose-free' });
    await listPage.goto(code);
    expect(await noHorizontalScroll(page)).toBe(true);
  });

  test('a very long unbroken item name does not break the layout', async ({ api, listPage, page }) => {
    const { code } = await api.createList();
    await api.addItem(code, { name: 'W'.repeat(100), note: 'N'.repeat(150) });
    await listPage.goto(code);
    await expect(page.getByTestId('item')).toBeVisible();
    expect(await noHorizontalScroll(page)).toBe(true);
    // The action buttons must stay reachable inside the viewport.
    const vw = page.viewportSize()!.width;
    const del = await page.getByTestId('item-delete').boundingBox();
    expect(del!.x + del!.width).toBeLessThanOrEqual(vw);
  });

  test('the add form stays inside the viewport', async ({ api, listPage, page }) => {
    const { code } = await api.createList();
    await listPage.goto(code);
    const vw = page.viewportSize()!.width;
    for (const id of ['add-name', 'add-quantity', 'add-note', 'add-submit']) {
      const box = await page.getByTestId(id).boundingBox();
      expect(box!.x, id).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width, id).toBeLessThanOrEqual(vw);
    }
  });

  test('touch targets are at least 24x24 CSS px (WCAG 2.2 AA)', async ({ api, listPage, page }) => {
    const { code } = await api.createList();
    await api.addItem(code, { name: 'Milk' });
    await listPage.goto(code);
    for (const id of ['item-check', 'item-edit', 'item-delete', 'add-submit', 'copy-link']) {
      const box = await page.getByTestId(id).boundingBox();
      expect(box!.width, `${id} width`).toBeGreaterThanOrEqual(24);
      expect(box!.height, `${id} height`).toBeGreaterThanOrEqual(24);
    }
  });
});
