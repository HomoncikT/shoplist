import { test, expect } from '../fixtures';

test.describe('resilience and accessibility', () => {
  test('shows the server error when adding fails', async ({ api, listPage, page }) => {
    const { code } = await api.createList();
    await listPage.goto(code);

    await page.route('**/api/lists/*/items', (route) =>
      route.request().method() === 'POST'
        ? route.fulfill({ status: 500, json: { error: 'Database is on fire' } })
        : route.continue(),
    );
    await listPage.add('Milk');
    await expect(page.getByTestId('list-error')).toHaveText('Database is on fire');
    await expect(listPage.item('Milk')).toHaveCount(0);
  });

  test('error banner clears after the next successful action', async ({ api, listPage, page }) => {
    const { code } = await api.createList();
    await listPage.goto(code);

    await page.route('**/api/lists/*/items', (route) =>
      route.request().method() === 'POST'
        ? route.fulfill({ status: 500, json: { error: 'Boom' } })
        : route.continue(),
    );
    await listPage.add('Milk');
    await expect(page.getByTestId('list-error')).toBeVisible();

    await page.unroute('**/api/lists/*/items');
    await listPage.add('Milk');
    await expect(listPage.item('Milk')).toBeVisible();
    await expect(page.getByTestId('list-error')).toHaveCount(0);
  });

  test('keeps showing the list when polling temporarily fails', async ({ api, listPage, page }) => {
    const { code } = await api.createList();
    await api.addItem(code, { name: 'Milk' });
    await listPage.goto(code);
    await expect(listPage.item('Milk')).toBeVisible();

    await page.route(`**/api/lists/${code}`, (route) => route.abort());
    // Wait for a real poll to fail (event-based, not a sleep), then verify the UI held steady.
    await page.waitForEvent('requestfailed', (r) => r.url().endsWith(`/api/lists/${code}`));
    await expect(listPage.item('Milk')).toBeVisible();
    await expect(page.getByTestId('list-not-found')).toHaveCount(0);
  });

  test('add form works with the keyboard only', async ({ api, listPage, page }) => {
    const { code } = await api.createList();
    await listPage.goto(code);
    await page.getByLabel('Item name').fill('Apples');
    await page.getByLabel('Item name').press('Enter');
    await expect(listPage.item('Apples')).toBeVisible();
  });

  test('checkboxes are exposed by role with a descriptive name', async ({ api, listPage, page }) => {
    const { code } = await api.createList();
    await api.addItem(code, { name: 'Milk' });
    await listPage.goto(code);
    const box = page.getByRole('checkbox', { name: 'Mark Milk as bought' });
    await expect(box).toBeVisible();
    await box.click();
    await expect(page.getByRole('checkbox', { name: 'Mark Milk as bought' })).toBeChecked();
  });
});
