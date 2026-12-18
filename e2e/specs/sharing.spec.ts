import { test, expect } from '../fixtures';
import { ListPage } from '../pages/ListPage';

test.describe('sharing', () => {
  test('a second person joins by code and edits sync both ways', async ({ browser, api }) => {
    const { code } = await api.createList('Party');
    const alice = new ListPage(await (await browser.newContext()).newPage());
    const bob = new ListPage(await (await browser.newContext()).newPage());

    // Bob joins through the real "Join with a code" form.
    await bob.page.goto('/');
    await bob.page.getByTestId('join-code').fill(code);
    await bob.page.getByTestId('join-list').click();
    await expect(bob.page.getByTestId('list-name')).toHaveText('Party');

    // Alice adds -> Bob sees it after a poll cycle (assertion auto-retries).
    await alice.goto(code);
    await alice.add('Chips');
    await expect(bob.item('Chips')).toBeVisible();

    // Bob checks it -> Alice sees it in the basket.
    await bob.toggle('Chips');
    await expect(alice.page.getByTestId('done-items')).toContainText('Chips');

    // Alice deletes it -> it disappears for Bob.
    await alice.item('Chips').getByTestId('item-delete').click();
    await expect(bob.item('Chips')).toHaveCount(0);
  });

  test('direct link opens the list', async ({ api, listPage, page }) => {
    const { code } = await api.createList('Linked');
    await api.addItem(code, { name: 'Tea' });
    await page.goto(`/list/${code}`);
    await expect(page.getByTestId('list-name')).toHaveText('Linked');
    await expect(listPage.item('Tea')).toBeVisible();
  });

  test('direct link is case-insensitive', async ({ api, page }) => {
    const { code } = await api.createList('Linked');
    await page.goto(`/list/${code.toLowerCase()}`);
    await expect(page.getByTestId('list-code')).toHaveText(code);
  });

  test('unknown list URL shows a not-found message and a way back', async ({ page }) => {
    await page.goto('/list/NOPE22');
    await expect(page.getByTestId('list-not-found')).toContainText('NOPE22');
    await page.getByTestId('back-home').click();
    await expect(page.getByTestId('create-list')).toBeVisible();
  });

  test('copy link gives feedback', async ({ api, listPage, page }) => {
    const { code } = await api.createList();
    await listPage.goto(code);
    await page.getByTestId('copy-link').click();
    await expect(page.getByTestId('copy-link')).toContainText('Copied');
  });
});
