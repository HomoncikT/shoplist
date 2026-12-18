import { test, expect } from '../fixtures';

test.describe('items', () => {
  test('new list shows the empty state', async ({ api, listPage, page }) => {
    const { code } = await api.createList();
    await listPage.goto(code);
    await expect(page.getByTestId('empty-todo')).toBeVisible();
    await expect(page.getByTestId('todo-count')).toHaveText('(0)');
    await expect(page.getByTestId('progress-text')).toHaveText('0 of 0 in basket');
  });

  test('adds an item with quantity and note', async ({ api, listPage, page }) => {
    const { code } = await api.createList();
    await listPage.goto(code);
    await listPage.add('Milk', { quantity: 3, note: 'lactose-free' });

    const milk = listPage.item('Milk');
    await expect(milk.getByTestId('item-quantity')).toHaveText('×3');
    await expect(milk.getByTestId('item-note')).toHaveText('lactose-free');
    await expect(page.getByTestId('todo-count')).toHaveText('(1)');
  });

  test('defaults to quantity 1 and shows no note', async ({ api, listPage }) => {
    const { code } = await api.createList();
    await listPage.goto(code);
    await listPage.add('Bread');
    await expect(listPage.item('Bread').getByTestId('item-quantity')).toHaveText('×1');
    await expect(listPage.item('Bread').getByTestId('item-note')).toHaveCount(0);
  });

  test('form is cleared after adding', async ({ api, listPage, page }) => {
    const { code } = await api.createList();
    await listPage.goto(code);
    await listPage.add('Milk', { quantity: 4, note: 'bio' });
    await expect(listPage.item('Milk')).toBeVisible();
    await expect(page.getByTestId('add-name')).toHaveValue('');
    await expect(page.getByTestId('add-quantity')).toHaveValue('1');
    await expect(page.getByTestId('add-note')).toHaveValue('');
  });

  test('blank names are not added', async ({ api, listPage, page }) => {
    const { code } = await api.createList();
    await listPage.goto(code);
    await listPage.add('   ');
    await expect(page.getByTestId('item')).toHaveCount(0);
    await expect(page.getByTestId('empty-todo')).toBeVisible();
  });

  test('quantity outside 1..999 is rejected by the form; 999 is accepted', async ({ api, listPage, page }) => {
    const { code } = await api.createList();
    await listPage.goto(code);
    const qty = page.getByTestId('add-quantity');

    // Native validation (min/max) blocks submit, so nothing is added and the field is flagged.
    await listPage.add('Zero', { quantity: 0 });
    await expect(qty).toHaveJSProperty('validity.rangeUnderflow', true);
    await qty.fill('1000');
    await page.getByTestId('add-submit').click();
    await expect(qty).toHaveJSProperty('validity.rangeOverflow', true);
    await expect(page.getByTestId('item')).toHaveCount(0);

    await qty.fill('999');
    await page.getByTestId('add-submit').click();
    await expect(listPage.item('Zero').getByTestId('item-quantity')).toHaveText('×999');
  });

  test('checking moves an item to the basket; unchecking moves it back', async ({ api, listPage, page }) => {
    const { code } = await api.createList();
    await api.addItem(code, { name: 'Bread' });
    await listPage.goto(code);

    await listPage.toggle('Bread');
    await expect(page.getByTestId('done-items')).toContainText('Bread');
    await expect(page.getByTestId('todo-items')).not.toContainText('Bread');
    await expect(page.getByTestId('progress-text')).toHaveText('1 of 1 in basket');

    await listPage.toggle('Bread');
    await expect(page.getByTestId('todo-items')).toContainText('Bread');
    await expect(page.getByTestId('done-items')).toHaveCount(0);
  });

  test('renaming with Enter saves the new name', async ({ api, listPage }) => {
    const { code } = await api.createList();
    await api.addItem(code, { name: 'Mlik' });
    await listPage.goto(code);
    await listPage.rename('Mlik', 'Milk');
    await expect(listPage.item('Milk')).toBeVisible();
    await expect(listPage.item('Mlik')).toHaveCount(0);
  });

  test('Escape cancels a rename', async ({ api, listPage, page }) => {
    const { code } = await api.createList();
    await api.addItem(code, { name: 'Milk' });
    await listPage.goto(code);
    await listPage.item('Milk').getByTestId('item-edit').click();
    await page.getByTestId('item-edit-input').fill('Something else');
    await page.getByTestId('item-edit-input').press('Escape');
    await expect(listPage.item('Milk')).toBeVisible();
    await expect(page.getByTestId('item-edit-input')).toHaveCount(0);
  });

  test('deletes an item', async ({ api, listPage }) => {
    const { code } = await api.createList();
    await api.addItem(code, { name: 'Milk' });
    await api.addItem(code, { name: 'Eggs' });
    await listPage.goto(code);
    await listPage.item('Milk').getByTestId('item-delete').click();
    await expect(listPage.item('Milk')).toHaveCount(0);
    await expect(listPage.item('Eggs')).toBeVisible();
  });

  test('clear checked removes only bought items', async ({ api, listPage, page }) => {
    const { code } = await api.createList();
    await api.addItem(code, { name: 'Milk' });
    await api.addItem(code, { name: 'Eggs' });
    await listPage.goto(code);
    await listPage.toggle('Milk');
    await expect(page.getByTestId('done-count')).toHaveText('(1)');

    await page.getByTestId('clear-checked').click();
    await expect(listPage.item('Milk')).toHaveCount(0);
    await expect(listPage.item('Eggs')).toBeVisible();
    await expect(page.getByTestId('clear-checked')).toHaveCount(0);
  });

  test('state survives a reload', async ({ api, listPage, page }) => {
    const { code } = await api.createList();
    await api.addItem(code, { name: 'Milk', quantity: 2 });
    await listPage.goto(code);
    await listPage.toggle('Milk');
    await expect(page.getByTestId('done-items')).toContainText('Milk');

    await page.reload();
    await expect(page.getByTestId('done-items')).toContainText('Milk');
    await expect(listPage.item('Milk').getByTestId('item-quantity')).toHaveText('×2');
  });
});
