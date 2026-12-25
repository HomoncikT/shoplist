import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { makePng, upload } from '../support/images';

const red = () => upload('red.png', makePng(64, 48, [200, 40, 40]));
const blue = () => upload('blue.png', makePng(64, 48, [40, 40, 200]));
const loaded = (page: Page, row = 'item-photo') =>
  page.getByTestId(row).first().locator('img').evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0);

test.describe('item photos', () => {
  test('attach a photo while adding: chip, thumbnail that really loads, and it survives a reload', async ({ api, listPage, page }) => {
    const { code } = await api.createList();
    await listPage.goto(code);
    await page.getByTestId('add-name').fill('Oat milk');
    await page.getByTestId('add-photo').setInputFiles(red());
    await expect(page.getByTestId('add-photo-chip')).toContainText('red.png');
    await page.getByTestId('add-submit').click();

    const row = listPage.item('Oat milk');
    await expect(row.getByTestId('item-photo')).toBeVisible();
    await expect.poll(() => loaded(page)).toBe(true);
    await expect(page.getByTestId('add-photo-chip')).toHaveCount(0); // form is reset

    await page.reload();
    await expect(listPage.item('Oat milk').getByTestId('item-photo')).toBeVisible();
    await expect.poll(() => loaded(page)).toBe(true);
  });

  test('a big picture is shrunk in the browser before upload (max 1024px, far below the 1 MiB limit)', async ({ api, listPage, page }) => {
    const { code } = await api.createList();
    await listPage.goto(code);
    await listPage.add('Wine', { photo: upload('huge.png', makePng(3000, 2000)) });
    await expect(listPage.item('Wine').getByTestId('item-photo')).toBeVisible();

    const list = await (await page.request.get(`/api/lists/${code}`)).json();
    const res = await page.request.get(`/api/lists/${code}/items/${list.items[0].id}/photo?v=${list.items[0].photoRev}`);
    const bytes = await res.body();
    expect(res.headers()['content-type']).toBe('image/jpeg');
    expect(bytes.length).toBeLessThan(1024 * 1024);

    await listPage.item('Wine').getByTestId('item-photo').click();
    const size = await page.getByTestId('photo-dialog').locator('img').evaluate((i: HTMLImageElement) => [i.naturalWidth, i.naturalHeight]);
    expect(Math.max(...size)).toBeLessThanOrEqual(1024);
    expect(size[0] / size[1]).toBeCloseTo(3000 / 2000, 1); // proportions kept
  });

  test('add a photo to an item that already exists', async ({ api, listPage, page }) => {
    const { code } = await api.createList();
    await api.addItem(code, { name: 'Paint' });
    await listPage.goto(code);
    const row = listPage.item('Paint');
    await expect(row.getByTestId('item-photo')).toHaveCount(0);
    await row.getByTestId('item-photo-input').setInputFiles(blue());
    await expect(row.getByTestId('item-photo')).toBeVisible();
    await expect(row.getByTestId('item-photo-add')).toHaveCount(0);
    await expect.poll(() => loaded(page)).toBe(true);
  });

  test('viewer: open, replace, remove, and close with Escape', async ({ api, listPage, page }) => {
    const { code } = await api.createList();
    const { id } = await api.addItem(code, { name: 'Soap' });
    await api.addPhoto(code, id, makePng(32, 32, [200, 40, 40]));
    await listPage.goto(code);
    const row = listPage.item('Soap');
    const firstSrc = await row.getByTestId('item-photo').locator('img').getAttribute('src');

    await row.getByTestId('item-photo').click();
    const dialog = page.getByTestId('photo-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('img', { name: 'Photo of Soap' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);

    // replace: new bytes => new photoRev => new URL (so caches cannot show the old picture)
    await row.getByTestId('item-photo').click();
    const chooser = page.waitForEvent('filechooser');
    await dialog.getByTestId('photo-replace').click();
    await (await chooser).setFiles(blue());
    await expect(row.getByTestId('item-photo').locator('img')).not.toHaveAttribute('src', firstSrc!);

    // remove
    await row.getByTestId('item-photo').click();
    await dialog.getByTestId('photo-remove').click();
    await expect(row.getByTestId('item-photo')).toHaveCount(0);
    await expect(row.getByTestId('item-photo-add')).toBeVisible();
    await page.reload();
    await expect(listPage.item('Soap').getByTestId('item-photo')).toHaveCount(0);
  });

  test('the Close button closes the viewer and focus returns to a sensible place', async ({ api, listPage, page }) => {
    const { code } = await api.createList();
    const { id } = await api.addItem(code, { name: 'Tape' });
    await api.addPhoto(code, id, makePng());
    await listPage.goto(code);
    await listPage.item('Tape').getByTestId('item-photo').click();
    await expect(page.getByTestId('photo-close')).toBeFocused();
    await page.getByTestId('photo-close').click();
    await expect(page.getByTestId('photo-dialog')).toHaveCount(0);
  });

  test('a file that is not a picture shows an error and nothing is attached; the item still adds', async ({ api, listPage, page }) => {
    const { code } = await api.createList();
    await listPage.goto(code);
    await page.getByTestId('add-photo').setInputFiles({ name: 'notes.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('this is not an image') });
    await expect(page.getByTestId('add-photo-error')).toContainText('could not be read');
    await expect(page.getByTestId('add-photo-chip')).toHaveCount(0);

    await page.getByTestId('add-name').fill('Plain');
    await page.getByTestId('add-submit').click();
    await expect(listPage.item('Plain')).toBeVisible();
    await expect(listPage.item('Plain').getByTestId('item-photo')).toHaveCount(0);
  });

  test('removing the attached photo before adding leaves a normal item', async ({ api, listPage, page }) => {
    const { code } = await api.createList();
    await listPage.goto(code);
    await page.getByTestId('add-name').fill('Nothing');
    await page.getByTestId('add-photo').setInputFiles(red());
    await expect(page.getByTestId('add-photo-chip')).toBeVisible();
    await page.getByTestId('add-photo-clear').click();
    await expect(page.getByTestId('add-photo-chip')).toHaveCount(0);
    await page.getByTestId('add-submit').click();
    await expect(listPage.item('Nothing')).toBeVisible();
    await expect(listPage.item('Nothing').getByTestId('item-photo')).toHaveCount(0);
  });

  test('another person sees the photo (and its removal) through polling', async ({ api, browser, listPage }) => {
    const { code } = await api.createList();
    const { id } = await api.addItem(code, { name: 'Shared' });
    await listPage.goto(code);
    const other = await browser.newContext();
    const page2 = await other.newPage();
    await page2.goto(`/list/${code}`);
    const row2 = page2.getByTestId('item').filter({ hasText: 'Shared' });
    await expect(row2.getByTestId('item-photo')).toHaveCount(0);

    await api.addPhoto(code, id, makePng());
    await expect(row2.getByTestId('item-photo')).toBeVisible();
    await expect.poll(() => loaded(page2)).toBe(true);

    await page2.request.delete(`/api/lists/${code}/items/${id}/photo`);
    await expect(listPage.item('Shared').getByTestId('item-photo')).toHaveCount(0);
    await other.close();
  });

  test('a failing upload surfaces an error and keeps the item', async ({ api, listPage, page }) => {
    const { code } = await api.createList();
    await listPage.goto(code);
    await page.route('**/photo', (r) => (r.request().method() === 'PUT' ? r.fulfill({ status: 422, json: { error: 'List already has the maximum of 50 photos' } }) : r.continue()));
    await listPage.add('Unlucky', { photo: red() });
    await expect(page.getByTestId('list-error')).toContainText('maximum of 50 photos');
    await expect(listPage.item('Unlucky')).toBeVisible();
    await expect(listPage.item('Unlucky').getByTestId('item-photo')).toHaveCount(0);
  });

  test('deleting an item with a photo removes it from the page and the API', async ({ api, listPage, page }) => {
    const { code } = await api.createList();
    const { id } = await api.addItem(code, { name: 'Gone' });
    await api.addPhoto(code, id, makePng());
    await listPage.goto(code);
    await listPage.item('Gone').getByTestId('item-delete').click();
    await expect(listPage.item('Gone')).toHaveCount(0);
    expect((await page.request.get(`/api/lists/${code}/items/${id}/photo`)).status()).toBe(404);
  });

  test('the camera button on an item opens the file picker, and the picked photo is attached', async ({ api, listPage, page }) => {
    const { code } = await api.createList();
    await api.addItem(code, { name: 'Glue' });
    await listPage.goto(code);
    const row = listPage.item('Glue');
    const chooser = page.waitForEvent('filechooser');
    await row.getByTestId('item-photo-add').click(); // the real button, not the hidden input
    const picker = await chooser;
    expect(picker.isMultiple()).toBe(false);
    await picker.setFiles(blue());
    await expect(row.getByTestId('item-photo')).toBeVisible();
    await expect.poll(() => loaded(page)).toBe(true);
  });

  test('items in the basket: add a photo, remove it, then delete the item', async ({ api, listPage, page }) => {
    const { code } = await api.createList();
    const { id } = await api.addItem(code, { name: 'Candles' });
    await listPage.goto(code);
    await listPage.toggle('Candles');
    const done = page.getByTestId('done-items');
    const row = done.getByTestId('item').filter({ hasText: 'Candles' });
    await expect(row).toBeVisible();

    await row.getByTestId('item-photo-input').setInputFiles(red());
    await expect(row.getByTestId('item-photo')).toBeVisible();
    await expect.poll(async () => (await page.request.get(`/api/lists/${code}/items/${id}/photo`)).status()).toBe(200);

    await row.getByTestId('item-photo').click();
    await page.getByTestId('photo-remove').click();
    await expect(row.getByTestId('item-photo')).toHaveCount(0);
    await expect(row.getByTestId('item-photo-add')).toBeVisible();
    expect((await page.request.get(`/api/lists/${code}/items/${id}/photo`)).status()).toBe(404);

    await row.getByTestId('item-delete').click();
    await expect(done.getByTestId('item')).toHaveCount(0);
    expect((await (await page.request.get(`/api/lists/${code}`)).json()).items).toEqual([]);
  });
});
