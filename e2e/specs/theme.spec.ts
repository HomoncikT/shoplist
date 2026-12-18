import { test, expect } from '../fixtures';
import type { Page } from '@playwright/test';

const THEMES = {
  light: { bg: 'rgb(243, 237, 227)', text: 'rgb(47, 37, 28)' },
  dark: { bg: 'rgb(23, 19, 16)', text: 'rgb(244, 236, 224)' },
} as const;

/** WCAG contrast ratio of an element's text against its composited background. */
async function contrast(page: Page, testId: string): Promise<number> {
  return page.getByTestId(testId).first().evaluate((el) => {
    const parse = (c: string) => (c.match(/[\d.]+/g) ?? []).map(Number);
    const lum = ([r, g, b]: number[]) => {
      const f = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const layers: number[][] = [];
    for (let n: Element | null = el; n; n = n.parentElement) {
      const [r, g, b, a = 1] = parse(getComputedStyle(n).backgroundColor);
      if (a > 0) layers.push([r, g, b, a]);
      if (a >= 1) break;
    }
    let bg = [255, 255, 255];
    for (const [r, g, b, a] of layers.reverse()) bg = [r, g, b].map((c, i) => a * c + (1 - a) * bg[i]);
    const fg = parse(getComputedStyle(el).color);
    const [hi, lo] = [lum(fg), lum(bg)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  });
}

for (const [scheme, colors] of Object.entries(THEMES) as [keyof typeof THEMES, (typeof THEMES)[keyof typeof THEMES]][]) {
  test.describe(`${scheme} mode`, () => {
    test.use({ colorScheme: scheme });

    test('follows the OS colour scheme', async ({ api, listPage, page }) => {
      const { code } = await api.createList();
      await api.addItem(code, { name: 'Milk' });
      await listPage.goto(code);
      await expect(page.locator('body')).toHaveCSS('background-color', colors.bg);
      await expect(page.locator('body')).toHaveCSS('color', colors.text);
      await expect(listPage.item('Milk')).toBeVisible();
    });

    test('text meets WCAG AA contrast (4.5:1)', async ({ api, listPage, page }) => {
      const { code } = await api.createList();
      await api.addItem(code, { name: 'Milk', note: 'lactose-free' });
      await listPage.goto(code);
      for (const id of ['item-name', 'item-note', 'item-quantity', 'progress-text', 'list-code']) {
        expect(await contrast(page, id), `${id} contrast`).toBeGreaterThanOrEqual(4.5);
      }
    });
  });
}

/**
 * axe cannot evaluate text over gradients (it reports "incomplete" and moves on), so gradient
 * contrast is measured here from the RENDERED gradient stops, not from our CSS variables.
 *  - primary buttons: solid text over a gradient background  -> AA normal text, 4.5:1 at BOTH stops
 *  - the page title: gradient-filled large text over the page -> AA large text, 3:1 at BOTH stops
 */
// Runs inside the page (serialised by locator.evaluate): must be self-contained, no closures.
const gradientContrast = (el: Element, mode: string) => {
  const parse = (c: string) => (c.match(/[\d.]+/g) ?? []).map(Number).slice(0, 3);
  const lum = ([r, g, b]: number[]) => {
    const f = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const ratio = (a: number[], b: number[]) => {
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  const stops = (getComputedStyle(el).backgroundImage.match(/rgba?\([^)]*\)/g) ?? []).map(parse);
  if (stops.length < 2) throw new Error(`no gradient found: ${getComputedStyle(el).backgroundImage}`);
  const bodyBg = parse(getComputedStyle(document.body).backgroundColor);
  return mode === 'text-over-gradient'
    ? stops.map((stop) => ratio(parse(getComputedStyle(el).color), stop))
    : stops.map((stop) => ratio(stop, bodyBg));
};

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`gradient contrast, ${scheme} mode`, () => {
    test.use({ colorScheme: scheme, reducedMotion: 'reduce' });

    test('primary buttons on the home page meet 4.5:1 at both gradient stops', async ({ page }) => {
      await page.goto('/');
      for (const id of ['create-list', 'join-list']) {
        const ratios = await page.getByTestId(id).evaluate(gradientContrast, 'text-over-gradient');
        expect(ratios.length, `${id} stops`).toBeGreaterThanOrEqual(2);
        for (const r of ratios) expect(r, `${id} ratios ${ratios.map((x: number) => x.toFixed(2))}`).toBeGreaterThanOrEqual(4.5);
      }
    });

    test('the Add button on a list meets 4.5:1 at both gradient stops', async ({ api, listPage, page }) => {
      const { code } = await api.createList();
      await listPage.goto(code);
      const ratios = await page.getByTestId('add-submit').evaluate(gradientContrast, 'text-over-gradient');
      for (const r of ratios) expect(r, `add ratios ${ratios.map((x: number) => x.toFixed(2))}`).toBeGreaterThanOrEqual(4.5);
    });

    test('the gradient page title meets 3:1 (large text) at both stops', async ({ api, listPage, page }) => {
      const { code } = await api.createList();
      await listPage.goto(code);
      const ratios = await page.getByTestId('list-name').evaluate(gradientContrast, 'gradient-text');
      expect(ratios.length).toBeGreaterThanOrEqual(2);
      for (const r of ratios) expect(r, `title ratios ${ratios.map((x: number) => x.toFixed(2))}`).toBeGreaterThanOrEqual(3);
    });
  });
}
