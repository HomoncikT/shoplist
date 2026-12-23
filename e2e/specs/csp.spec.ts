import { test, expect } from '../fixtures';
import { makePng, upload } from '../support/images';

/**
 * The strict CSP (no inline script/style, no eval) must not break the app, and must actually block
 * injected script. Violations are collected from the browser, not inferred from the header text.
 */
test.describe('content security policy in a real browser', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      (window as unknown as { __csp: string[] }).__csp = [];
      document.addEventListener('securitypolicyviolation', (e) =>
        (window as unknown as { __csp: string[] }).__csp.push(`${e.violatedDirective} ${e.blockedURI}`),
      );
    });
  });

  const violations = (page: import('@playwright/test').Page) =>
    page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);

  test('the main flows run with zero CSP violations and zero console errors', async ({ page, api, listPage }) => {
    const consoleErrors: string[] = [];
    page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));
    page.on('pageerror', (e) => consoleErrors.push(e.message));

    const { code } = await api.createList('CSP flow');
    await api.addItem(code, { name: 'Milk', quantity: 2, note: 'semi-skimmed' });
    await listPage.goto(code);
    await listPage.add('Bread');
    await expect(listPage.item('Bread')).toBeVisible();
    await listPage.toggle('Milk');
    await expect(page.getByTestId('progress-text')).toBeVisible();
    await listPage.rename('Milk', 'Oat milk');
    await expect(listPage.item('Oat milk')).toBeVisible();

    await page.goto('/');
    await expect(page.getByTestId('new-list-name')).toBeVisible();

    expect(await violations(page)).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test('the photo flow (shrink, upload, thumbnail, viewer, replace, remove) runs with zero CSP violations', async ({ page, api, listPage }) => {
    const consoleErrors: string[] = [];
    page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));
    page.on('pageerror', (e) => consoleErrors.push(e.message));
    const { code } = await api.createList('CSP photos');
    await listPage.goto(code);
    await listPage.add('Flour', { quantity: 1.5, unit: 'kg', photo: upload('big.png', makePng(1600, 1200)) });
    const row = listPage.item('Flour');
    await expect(row.getByTestId('item-photo')).toBeVisible();
    await row.getByTestId('item-photo').click();
    await expect.poll(() => page.getByTestId('photo-dialog').locator('img').evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0)).toBe(true);
    const chooser = page.waitForEvent('filechooser');
    await page.getByTestId('photo-replace').click();
    await (await chooser).setFiles(upload('two.png', makePng(40, 40, [10, 120, 60])));
    await expect(row.getByTestId('item-photo')).toBeVisible();
    await row.getByTestId('item-photo').click();
    await page.getByTestId('photo-remove').click();
    await expect(row.getByTestId('item-photo')).toHaveCount(0);
    expect(await violations(page)).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test('injected inline script cannot run and is reported as a violation', async ({ page, api, listPage }) => {
    const { code } = await api.createList('XSS probe');
    await listPage.goto(code);
    const ran = await page.evaluate(() => {
      (window as unknown as { __pwned?: boolean }).__pwned = false;
      const s = document.createElement('script');
      s.textContent = 'window.__pwned = true';
      document.body.append(s);
      const img = document.createElement('img');
      img.setAttribute('onerror', 'window.__pwned = true');
      img.src = 'x:invalid';
      document.body.append(img);
      return new Promise<boolean>((r) => setTimeout(() => r((window as unknown as { __pwned: boolean }).__pwned), 300));
    });
    expect(ran, 'inline script/handler executed despite CSP').toBe(false);
    expect((await violations(page)).some((v) => v.startsWith('script-src'))).toBe(true);
  });

  test('item text containing markup is rendered as text, never as HTML', async ({ page, api, listPage }) => {
    const { code } = await api.createList('Markup');
    const payload = '<img src=x onerror="window.__pwned=true"><b>bold</b>';
    await api.addItem(code, { name: payload, note: '<script>window.__pwned=true</script>' });
    await listPage.goto(code);
    await expect(listPage.item('bold')).toContainText(payload);
    expect(await page.locator('[data-testid="item"] b, [data-testid="item"] img').count()).toBe(0);
    expect(await page.evaluate(() => (window as unknown as { __pwned?: boolean }).__pwned)).toBeUndefined();
  });

  test('the app cannot be embedded in a frame (clickjacking)', async ({ page, baseURL }) => {
    await page.goto('/');
    const blocked = await page.evaluate(
      (url) =>
        new Promise<boolean>((resolve) => {
          const f = document.createElement('iframe');
          f.src = url;
          f.onload = () => {
            try {
              // A blocked frame loads an error document that is cross-origin/inaccessible or empty.
              resolve(!f.contentDocument || f.contentDocument.body?.innerHTML === '' || !f.contentDocument.querySelector('#root'));
            } catch {
              resolve(true);
            }
          };
          document.body.append(f);
        }),
      baseURL!,
    );
    expect(blocked).toBe(true);
  });
});
