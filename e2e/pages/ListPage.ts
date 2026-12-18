import { expect, type Locator, type Page } from '@playwright/test';

/** Page object for /list/:code. Locators and user actions only; assertions stay in specs. */
export class ListPage {
  constructor(readonly page: Page) {}

  item(name: string): Locator {
    return this.page.getByTestId('item').filter({ hasText: name });
  }

  async goto(code: string) {
    await this.page.goto(`/list/${code}`);
    await expect(this.page.getByTestId('list-code')).toHaveText(code);
  }

  async add(name: string, opts: { quantity?: number; note?: string } = {}) {
    await this.page.getByTestId('add-name').fill(name);
    if (opts.quantity !== undefined) await this.page.getByTestId('add-quantity').fill(String(opts.quantity));
    if (opts.note !== undefined) await this.page.getByTestId('add-note').fill(opts.note);
    await this.page.getByTestId('add-submit').click();
  }

  /**
   * Toggle an item's checkbox. Uses click(), not check(): ticking moves the item to the
   * "In basket" list (a different DOM node), so check()'s "same element is now checked"
   * verification would fail. Assert the item's new location in the spec instead.
   */
  async toggle(name: string) {
    await this.item(name).getByTestId('item-check').click();
  }

  async rename(from: string, to: string) {
    await this.item(from).getByTestId('item-edit').click();
    const input = this.page.getByTestId('item-edit-input');
    await input.fill(to);
    await input.press('Enter');
  }
}
