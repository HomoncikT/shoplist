import { test, expect } from '../fixtures';

/** Units (pcs, g, kg, ml, l) and decimal quantities, through the UI. */
test.describe('units and quantities', () => {
  test('pieces keep the original ×N look and are the default', async ({ api, listPage, page }) => {
    const { code } = await api.createList();
    await listPage.goto(code);
    await expect(page.getByTestId('add-unit')).toHaveValue('pcs');
    await listPage.add('Bread', { quantity: 3 });
    await expect(listPage.item('Bread').getByTestId('item-quantity')).toHaveText('×3');
  });

  for (const [unit, quantity, shown] of [
    ['kg', 1.5, '1.5 kg'],
    ['g', 250, '250 g'],
    ['l', 0.75, '0.75 l'],
    ['ml', 330, '330 ml'],
    ['kg', 0.001, '0.001 kg'],
  ] as const) {
    test(`adds ${quantity} ${unit} and shows "${shown}"`, async ({ api, listPage }) => {
      const { code } = await api.createList();
      await listPage.goto(code);
      await listPage.add('Thing', { quantity, unit });
      await expect(listPage.item('Thing').getByTestId('item-quantity')).toHaveText(shown);
    });
  }

  test('measured units accept decimals, pieces do not (native validation, nothing is added)', async ({ api, listPage, page }) => {
    const { code } = await api.createList();
    await listPage.goto(code);
    const qty = page.getByTestId('add-quantity');

    await page.getByTestId('add-name').fill('Flour');
    await qty.fill('1.5');
    await page.getByTestId('add-submit').click();
    await expect(qty).toHaveJSProperty('validity.stepMismatch', true);
    await expect(page.getByTestId('item')).toHaveCount(0);

    await page.getByTestId('add-unit').selectOption('kg');
    await expect(qty).toHaveJSProperty('validity.stepMismatch', false);
    await page.getByTestId('add-submit').click();
    await expect(listPage.item('Flour').getByTestId('item-quantity')).toHaveText('1.5 kg');
  });

  test('the allowed range follows the unit: 1000 pcs is blocked, 1000 g is fine', async ({ api, listPage, page }) => {
    const { code } = await api.createList();
    await listPage.goto(code);
    const qty = page.getByTestId('add-quantity');
    await page.getByTestId('add-name').fill('Rice');
    await qty.fill('1000');
    await page.getByTestId('add-submit').click();
    await expect(qty).toHaveJSProperty('validity.rangeOverflow', true);

    await page.getByTestId('add-unit').selectOption('g');
    await page.getByTestId('add-submit').click();
    await expect(listPage.item('Rice').getByTestId('item-quantity')).toHaveText('1000 g');

    await page.getByTestId('add-name').fill('Back');
    await page.getByTestId('add-unit').selectOption('pcs');
    await qty.fill('1000');
    await expect(qty).toHaveJSProperty('validity.rangeOverflow', true);
  });

  test('after adding, the form returns to 1 pcs', async ({ api, listPage, page }) => {
    const { code } = await api.createList();
    await listPage.goto(code);
    await listPage.add('Oil', { quantity: 2.5, unit: 'l' });
    await expect(listPage.item('Oil')).toBeVisible();
    await expect(page.getByTestId('add-unit')).toHaveValue('pcs');
    await expect(page.getByTestId('add-quantity')).toHaveValue('1');
    // and the pieces rules are active again
    await page.getByTestId('add-name').fill('Egg');
    await page.getByTestId('add-quantity').fill('1.5');
    await page.getByTestId('add-submit').click();
    await expect(page.getByTestId('add-quantity')).toHaveJSProperty('validity.stepMismatch', true);
  });

  test('items created through the API with units show correctly, and another viewer sees them via polling', async ({ api, browser, listPage }) => {
    const { code } = await api.createList();
    await api.addItem(code, { name: 'Flour', quantity: 2.5, unit: 'kg' });
    await listPage.goto(code);
    await expect(listPage.item('Flour').getByTestId('item-quantity')).toHaveText('2.5 kg');

    const other = await browser.newContext();
    const page2 = await other.newPage();
    await page2.goto(`/list/${code}`);
    await expect(page2.getByTestId('item').filter({ hasText: 'Flour' }).getByTestId('item-quantity')).toHaveText('2.5 kg');
    await other.close();
  });

  test('every unit is offered, in a fixed order', async ({ api, listPage, page }) => {
    const { code } = await api.createList();
    await listPage.goto(code);
    await expect(page.getByTestId('add-unit').locator('option')).toHaveText(['pcs', 'g', 'kg', 'ml', 'l']);
  });
});
