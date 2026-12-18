import { test, expect } from '../fixtures';

test.describe('home: create, join, recent', () => {
  test('creates a list with the default name', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('create-list').click();
    await expect(page).toHaveURL(/\/list\/[A-HJ-NP-Z2-9]{6}$/);
    await expect(page.getByTestId('list-name')).toHaveText('Shopping list');
  });

  test('creates a list with a custom name', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('new-list-name').fill('Weekend BBQ');
    await page.getByTestId('create-list').click();
    await expect(page.getByTestId('list-name')).toHaveText('Weekend BBQ');
  });

  test('joins an existing list by code', async ({ api, page }) => {
    const { code } = await api.createList('Party');
    await page.goto('/');
    await page.getByTestId('join-code').fill(code);
    await page.getByTestId('join-list').click();
    await expect(page).toHaveURL(new RegExp(`/list/${code}$`));
    await expect(page.getByTestId('list-name')).toHaveText('Party');
  });

  test('join code is case-insensitive and ignores surrounding spaces', async ({ api, page }) => {
    const { code } = await api.createList('Party');
    await page.goto('/');
    await page.getByTestId('join-code').fill(`  ${code.toLowerCase()} `);
    await page.getByTestId('join-list').click();
    await expect(page.getByTestId('list-code')).toHaveText(code);
  });

  test('unknown code shows an error and stays on home', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('join-code').fill('ZZZZZZ');
    await page.getByTestId('join-list').click();
    await expect(page.getByTestId('home-error')).toHaveText('No list with that code');
    await expect(page).toHaveURL('/');
  });

  test('empty code asks for a code', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('join-list').click();
    await expect(page.getByTestId('home-error')).toHaveText('Enter a code');
  });

  test('visited lists appear under "Recent lists" and reopen', async ({ api, page }) => {
    const { code } = await api.createList('Groceries');
    await page.goto(`/list/${code}`);
    await expect(page.getByTestId('list-name')).toHaveText('Groceries');

    await page.getByTestId('back-home').click();
    const recent = page.getByTestId(`recent-${code}`);
    await expect(recent).toContainText('Groceries');

    await recent.click();
    await expect(page.getByTestId('list-code')).toHaveText(code);
  });

  test('recent lists are ordered newest first and capped at 10', async ({ api, listPage, page }) => {
    for (let i = 1; i <= 11; i++) {
      const { code } = await api.createList(`List ${i}`);
      await listPage.goto(code); // visiting is what records it
    }
    await page.getByTestId('back-home').click();
    const links = page.getByTestId('recent-lists').getByRole('link');
    await expect(links).toHaveCount(10);
    await expect(links.first()).toContainText('List 11');
    await expect(links.last()).toContainText('List 2');
    // Anchored: a plain 'List 1' substring would also match 'List 10' and 'List 11'.
    await expect(links.filter({ hasText: /^List 1\s[A-Z0-9]{6}$/ })).toHaveCount(0);
  });
});
