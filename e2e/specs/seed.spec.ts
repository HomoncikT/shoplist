import { test, expect } from '../fixtures';

/**
 * Seed for Playwright's planner/generator agents. They run this test first to put the
 * browser in a known starting state, then explore from there. It uses the same fixtures as
 * the real suite, so generated tests inherit our conventions (API seeding, page object, testids).
 */
test.describe('seed', () => {
  test('seed: an open list with one item', async ({ api, listPage }) => {
    const { code } = await api.createList('Seed list');
    await api.addItem(code, { name: 'Milk', quantity: 2, note: 'lactose-free' });
    await listPage.goto(code);
    await expect(listPage.item('Milk')).toBeVisible();
  });
});
