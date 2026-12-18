import { test, expect } from '../fixtures';
import { ListPage } from '../pages/ListPage';

// Gap-review additions (see specs/shoplist-test-plan.md, section "Gaps").
test.describe('edge cases', () => {
  test('item names are trimmed', async ({ api, listPage }) => {
    const { code } = await api.createList();
    await listPage.goto(code);
    await listPage.add('   Milk   ');
    await expect(listPage.item('Milk')).toHaveAttribute('data-item-name', 'Milk');
  });

  test('duplicate names are allowed', async ({ api, listPage, page }) => {
    const { code } = await api.createList();
    await listPage.goto(code);
    await listPage.add('Milk');
    await listPage.add('Milk');
    await expect(page.getByTestId('item')).toHaveCount(2);
  });

  test('items keep the order they were added in', async ({ api, listPage, page }) => {
    const { code } = await api.createList();
    await listPage.goto(code);
    for (const name of ['Apples', 'Bread', 'Cheese']) await listPage.add(name);
    await expect(page.getByTestId('item-name')).toHaveText(['Apples', 'Bread', 'Cheese']);
  });

  test('unicode and emoji names round-trip', async ({ api, listPage, page }) => {
    const { code } = await api.createList();
    await listPage.goto(code);
    await listPage.add('Café 🥑 日本語');
    await expect(page.getByTestId('item-name')).toHaveText('Café 🥑 日本語');
    await page.reload();
    await expect(page.getByTestId('item-name')).toHaveText('Café 🥑 日本語');
  });

  test('HTML in a name is shown as text, never executed', async ({ api, listPage, page }) => {
    const payload = '<img src=x onerror="window.__xss=1">';
    const { code } = await api.createList();
    await listPage.goto(code);
    await listPage.add(payload);
    await expect(page.getByTestId('item-name')).toHaveText(payload);
    await expect(page.locator('[data-testid=todo-items] img')).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
  });

  test.describe('renaming', () => {
    test('an empty name reverts to the original', async ({ api, listPage }) => {
      const { code } = await api.createList();
      await api.addItem(code, { name: 'Milk' });
      await listPage.goto(code);
      await listPage.rename('Milk', '   ');
      await expect(listPage.item('Milk')).toBeVisible();
    });

    test('clicking away (blur) saves the new name', async ({ api, listPage, page }) => {
      const { code } = await api.createList();
      await api.addItem(code, { name: 'Mlik' });
      await listPage.goto(code);
      await listPage.item('Mlik').getByTestId('item-edit').click();
      await page.getByTestId('item-edit-input').fill('Milk');
      await page.getByTestId('list-name').click();
      await expect(listPage.item('Milk')).toBeVisible();
    });

    test('a checked item can be renamed and stays checked', async ({ api, listPage, page }) => {
      const { code } = await api.createList();
      await api.addItem(code, { name: 'Mlik' });
      await listPage.goto(code);
      await listPage.toggle('Mlik');
      await expect(page.getByTestId('done-items')).toContainText('Mlik');
      await listPage.rename('Mlik', 'Milk');
      await expect(page.getByTestId('done-items')).toContainText('Milk');
    });

    test('a rename reaches the other person', async ({ browser, api }) => {
      const { code } = await api.createList();
      await api.addItem(code, { name: 'Mlik' });
      const alice = new ListPage(await (await browser.newContext()).newPage());
      const bob = new ListPage(await (await browser.newContext()).newPage());
      await alice.goto(code);
      await bob.goto(code);
      await alice.rename('Mlik', 'Milk');
      await expect(bob.item('Milk')).toBeVisible();
      await expect(bob.item('Mlik')).toHaveCount(0);
    });
  });

  test('deleting an item someone else already deleted ends with it gone', async ({ browser, api }) => {
    const { code } = await api.createList();
    const { id } = await api.addItem(code, { name: 'Milk' });
    const bob = new ListPage(await (await browser.newContext()).newPage());
    await bob.goto(code);
    await expect(bob.item('Milk')).toBeVisible();

    // Freeze Bob's polling so his view is deterministically stale when he clicks.
    await bob.page.route(`**/api/lists/${code}`, (route) => route.abort());
    await api.deleteItem(code, id);
    await bob.item('Milk').getByTestId('item-delete').click();

    await bob.page.unroute(`**/api/lists/${code}`);
    await expect(bob.item('Milk')).toHaveCount(0);
  });

  // Stress for the "second add never appeared" flake: many submits back-to-back, no waiting between.
  test('rapid-fire adds all arrive', async ({ api, listPage, page }) => {
    const { code } = await api.createList();
    await listPage.goto(code);
    const names = Array.from({ length: 12 }, (_, i) => `rapid ${i + 1}`);
    for (const name of names) await listPage.add(name);
    await expect(page.getByTestId('item-name')).toHaveText(names);
  });
});
