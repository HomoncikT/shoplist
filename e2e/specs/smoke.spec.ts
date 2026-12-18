import { test, expect } from '../fixtures';

// The one happy path through the real UI: create -> add -> check -> clear.
test('@smoke create a list, add an item, check it off, clear it', async ({ page, listPage }) => {
  await page.goto('/');
  await page.getByTestId('new-list-name').fill('Smoke list');
  await page.getByTestId('create-list').click();

  await expect(page.getByTestId('list-name')).toHaveText('Smoke list');
  await expect(page.getByTestId('list-code')).toHaveText(/^[A-HJ-NP-Z2-9]{6}$/);

  await listPage.add('Milk', { quantity: 2, note: 'lactose-free' });
  const milk = listPage.item('Milk');
  await expect(milk.getByTestId('item-quantity')).toHaveText('×2');
  await expect(milk.getByTestId('item-note')).toHaveText('lactose-free');

  await listPage.toggle('Milk');
  await expect(page.getByTestId('done-items')).toContainText('Milk');
  await expect(page.getByTestId('progress-text')).toHaveText('1 of 1 in basket');

  await page.getByTestId('clear-checked').click();
  await expect(listPage.item('Milk')).toHaveCount(0);
  await expect(page.getByTestId('empty-todo')).toBeVisible();
});
