import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { makePng, upload } from '../support/images';

/**
 * Automated accessibility audit (axe-core, WCAG 2.0/2.1/2.2 A + AA rules) of every key UI state,
 * in light and dark mode. axe finds roughly a third of real-world a11y problems; the keyboard and
 * role-based tests elsewhere cover some of the rest. A violation here is an APP BUG.
 */
async function audit(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  const report = violations.map(
    (v) => `${v.id} (${v.impact}): ${v.help}\n` + v.nodes.map((n) => `    ${n.target.join(' ')}  ${n.failureSummary?.split('\n')[1] ?? ''}`).join('\n'),
  );
  expect(violations, `\n${report.join('\n')}\n`).toEqual([]);
}

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`${scheme} mode`, () => {
    // reducedMotion: the page fades in; axe must not sample colours mid-animation.
    test.use({ colorScheme: scheme, reducedMotion: 'reduce' });

    test('home page', async ({ page }) => {
      await page.goto('/');
      await expect(page.getByTestId('create-list')).toBeVisible();
      await audit(page);
    });

    test('home page with an error and recent lists', async ({ api, page }) => {
      const { code } = await api.createList('Groceries');
      await page.goto(`/list/${code}`);
      await expect(page.getByTestId('list-name')).toBeVisible();
      await page.getByTestId('back-home').click();
      await page.getByTestId('join-code').fill('ZZZZZZ');
      await page.getByTestId('join-list').click();
      await expect(page.getByTestId('home-error')).toBeVisible();
      await expect(page.getByTestId('recent-lists')).toBeVisible();
      await audit(page);
    });

    test('empty list', async ({ api, listPage, page }) => {
      const { code } = await api.createList();
      await listPage.goto(code);
      await expect(page.getByTestId('empty-todo')).toBeVisible();
      await audit(page);
    });

    test('list with open and bought items', async ({ api, listPage, page }) => {
      const { code } = await api.createList('Weekend BBQ');
      await api.addItem(code, { name: 'Burger buns', quantity: 2, note: 'sesame' });
      await api.addItem(code, { name: 'Lemonade', quantity: 6 });
      await listPage.goto(code);
      await listPage.toggle('Lemonade');
      await expect(page.getByTestId('done-items')).toContainText('Lemonade');
      await audit(page);
    });

    test('list with measured units and item photos', async ({ api, listPage, page }) => {
      const { code } = await api.createList('Weekend BBQ');
      const { id } = await api.addItem(code, { name: 'Flour', quantity: 1.5, unit: 'kg', note: 'plain' });
      await api.addItem(code, { name: 'Milk', quantity: 750, unit: 'ml' });
      await api.addPhoto(code, id, makePng(64, 64));
      await listPage.goto(code);
      await expect(listPage.item('Flour').getByTestId('item-photo')).toBeVisible();
      await expect(listPage.item('Flour').getByTestId('item-quantity')).toHaveText('1.5 kg');
      await audit(page);
    });

    test('add form with a photo attached', async ({ api, listPage, page }) => {
      const { code } = await api.createList();
      await listPage.goto(code);
      await page.getByTestId('add-photo').setInputFiles(upload('receipt-photo.png', makePng(32, 32)));
      await expect(page.getByTestId('add-photo-chip')).toBeVisible();
      await audit(page);
    });

    test('photo viewer dialog', async ({ api, listPage, page }) => {
      const { code } = await api.createList();
      const { id } = await api.addItem(code, { name: 'Soap' });
      await api.addPhoto(code, id, makePng(120, 80));
      await listPage.goto(code);
      await listPage.item('Soap').getByTestId('item-photo').click();
      await expect(page.getByTestId('photo-dialog')).toBeVisible();
      await expect.poll(() => page.getByTestId('photo-dialog').locator('img').evaluate((i: HTMLImageElement) => i.complete)).toBe(true);
      await audit(page);
    });

    test('list while renaming an item', async ({ api, listPage, page }) => {
      const { code } = await api.createList();
      await api.addItem(code, { name: 'Milk' });
      await listPage.goto(code);
      await listPage.item('Milk').getByTestId('item-edit').click();
      await expect(page.getByTestId('item-edit-input')).toBeFocused();
      await audit(page);
    });

    test('list with an error banner', async ({ api, listPage, page }) => {
      const { code } = await api.createList();
      await listPage.goto(code);
      await page.route('**/api/lists/*/items', (r) => (r.request().method() === 'POST' ? r.fulfill({ status: 500, json: { error: 'Database is on fire' } }) : r.continue()));
      await listPage.add('Milk');
      await expect(page.getByTestId('list-error')).toBeVisible();
      await audit(page);
    });

    test('list not found', async ({ page }) => {
      await page.goto('/list/NOPE22');
      await expect(page.getByTestId('list-not-found')).toBeVisible();
      await audit(page);
    });
  });
}
