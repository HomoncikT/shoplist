import { writeFileSync } from 'node:fs';
import { test as base, expect, type APIRequestContext } from '@playwright/test';
import { ListPage } from './pages/ListPage';

/** Thin API client used to seed state quickly; the UI is what tests assert on. */
export class Api {
  constructor(private request: APIRequestContext) {}

  async createList(name = 'Test list') {
    const res = await this.request.post('/api/lists', { data: { name } });
    expect(res.status()).toBe(201);
    return (await res.json()) as { code: string; name: string };
  }

  async addItem(code: string, item: { name: string; quantity?: number; unit?: string; note?: string }) {
    const res = await this.request.post(`/api/lists/${code}/items`, { data: item });
    expect(res.status()).toBe(201);
    return (await res.json()) as { id: number };
  }

  async addPhoto(code: string, id: number, bytes: Buffer, type = 'image/png') {
    const res = await this.request.put(`/api/lists/${code}/items/${id}/photo`, { headers: { 'content-type': type }, data: bytes });
    expect(res.status()).toBe(200);
  }

  async deleteItem(code: string, id: number) {
    const res = await this.request.delete(`/api/lists/${code}/items/${id}`);
    expect(res.status()).toBe(204);
  }
}

export const test = base.extend<{ api: Api; listPage: ListPage; jsCoverage: void }>({
  /** Coverage runs only (scripts/coverage.mjs sets COVERAGE_WEB_DIR): record the app's JS coverage in Chromium. */
  jsCoverage: [
    async ({ page, browserName }, use, testInfo) => {
      const dir = process.env.COVERAGE_WEB_DIR;
      if (!dir || browserName !== 'chromium') return use();
      await page.coverage.startJSCoverage({ resetOnNavigation: false });
      await use();
      const entries = (await page.coverage.stopJSCoverage()).filter((e) => e.url.includes('/assets/'));
      writeFileSync(`${dir}/${testInfo.testId}-${testInfo.repeatEachIndex}-${testInfo.retry}.json`, JSON.stringify(entries));
    },
    { auto: true },
  ],
  api: async ({ request }, use) => use(new Api(request)),
  listPage: async ({ page }, use) => use(new ListPage(page)),
});

export { expect };
