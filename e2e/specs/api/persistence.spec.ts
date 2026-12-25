import { test, expect } from '@playwright/test';
import { rmSync } from 'node:fs';
import { startServer } from '../../support/server';
import { makePng } from '../../support/images';

/** Each test boots its own server process and DB file, then stops and restarts it. */
test.describe('persistence', () => {
  async function seed(url: string) {
    const { code } = await (await fetch(`${url}/api/lists`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"name":"Durable"}' })).json();
    for (const name of ['Milk', 'Eggs']) {
      await fetch(`${url}/api/lists/${code}/items`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, quantity: 2 }) });
    }
    return code as string;
  }
  const names = async (url: string, code: string) => ((await (await fetch(`${url}/api/lists/${code}`)).json()) as any).items.map((i: any) => i.name);

  for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
    test(`data survives a restart (${signal === 'SIGKILL' ? 'crash, no clean shutdown' : 'clean stop'})`, async () => {
      const first = await startServer();
      try {
        const code = await seed(first.url);
        await first.stop(signal);
        await expect(fetch(`${first.url}/api/health`), 'the first server must really be gone').rejects.toThrow();

        const second = await startServer({ dbPath: first.dbPath });
        try {
          expect(await names(second.url, code)).toEqual(['Milk', 'Eggs']);
        } finally {
          await second.stop();
        }
      } finally {
        await first.stop().catch(() => {});
        for (const suffix of ['', '-wal', '-shm']) rmSync(first.dbPath + suffix, { force: true });
      }
    });
  }

  test('item ids are never reused after a restart', async () => {
    const first = await startServer();
    try {
      const { code } = await (await fetch(`${first.url}/api/lists`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json();
      const add = async (url: string) =>
        ((await (await fetch(`${url}/api/lists/${code}/items`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"name":"x"}' })).json()) as any).id as number;
      const lastId = await add(first.url);
      await fetch(`${first.url}/api/lists/${code}/items/${lastId}`, { method: 'DELETE' });
      await first.stop();

      const second = await startServer({ dbPath: first.dbPath });
      try {
        expect(await add(second.url)).toBeGreaterThan(lastId);
      } finally {
        await second.stop();
      }
    } finally {
      await first.stop().catch(() => {});
      for (const suffix of ['', '-wal', '-shm']) rmSync(first.dbPath + suffix, { force: true });
    }
  });
  test('photos and units survive a crash (SIGKILL) restart', async () => {
    const first = await startServer();
    try {
      const { code } = await (await fetch(`${first.url}/api/lists`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"name":"Durable"}' })).json();
      const item = await (await fetch(`${first.url}/api/lists/${code}/items`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Flour', quantity: 1.5, unit: 'kg' }) })).json();
      const png = makePng(20, 20);
      const put = await fetch(`${first.url}/api/lists/${code}/items/${item.id}/photo`, { method: 'PUT', headers: { 'content-type': 'image/png' }, body: new Uint8Array(png) });
      const { photoRev } = await put.json();
      await first.stop('SIGKILL');
      await expect(fetch(`${first.url}/api/health`), 'the crashed server must really be gone').rejects.toThrow();

      const second = await startServer({ dbPath: first.dbPath });
      try {
        const list = (await (await fetch(`${second.url}/api/lists/${code}`)).json()) as any;
        expect(list.items[0]).toMatchObject({ name: 'Flour', quantity: 1.5, unit: 'kg', photoRev });
        const img = Buffer.from(await (await fetch(`${second.url}/api/lists/${code}/items/${item.id}/photo`)).arrayBuffer());
        expect(img.equals(png)).toBe(true);
      } finally {
        await second.stop();
      }
    } finally {
      await first.stop().catch(() => {});
      for (const suffix of ['', '-wal', '-shm']) rmSync(first.dbPath + suffix, { force: true });
    }
  });
});
