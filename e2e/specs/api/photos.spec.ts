import { test, expect, type APIRequestContext } from '@playwright/test';
import Ajv from 'ajv';
import * as contract from '@shoplist/contract';
import { FAKE_JPEG, FAKE_WEBP, makePng } from '../../support/images';

/** Units and photos over real HTTP, validated against the shared schemas. */
const ajv = new Ajv({ allErrors: true, strict: true });
const validItem = ajv.compile(contract.itemSchema);
const validList = ajv.compile(contract.listSchema);
const validError = ajv.compile(contract.errorSchema);

const newList = async (request: APIRequestContext) => ((await (await request.post('/api/lists', { data: { name: 'P' } })).json()) as contract.CreatedList).code;
const newItem = async (request: APIRequestContext, code: string, data: object = { name: 'Milk' }) => {
  const res = await request.post(`/api/lists/${code}/items`, { data });
  expect(res.status(), await res.text()).toBe(201);
  const body = await res.json();
  expect(validItem(body), JSON.stringify(validItem.errors)).toBe(true);
  return body as contract.Item;
};
const put = (request: APIRequestContext, code: string, id: number, data: Buffer | string, type = 'image/png') =>
  request.put(`/api/lists/${code}/items/${id}/photo`, { headers: { 'content-type': type }, data });
const url = (code: string, id: number) => `/api/lists/${code}/items/${id}/photo`;

test.describe('units', () => {
  test('items carry unit (default pcs) and photoRev null; the list validates against the schema', async ({ request }) => {
    const code = await newList(request);
    const item = await newItem(request, code);
    expect(item).toMatchObject({ unit: 'pcs', quantity: 1, photoRev: null });
    const list = await (await request.get(`/api/lists/${code}`)).json();
    expect(validList(list), JSON.stringify(validList.errors)).toBe(true);
  });

  for (const [unit, quantity] of [['kg', 1.5], ['g', 250], ['l', 0.75], ['ml', 330], ['kg', 0.001], ['g', 99999]] as const) {
    test(`accepts ${quantity} ${unit}`, async ({ request }) => {
      const code = await newList(request);
      expect(await newItem(request, code, { name: 'x', quantity, unit })).toMatchObject({ quantity, unit });
    });
  }

  for (const [label, data] of [
    ['1.5 pcs', { name: 'x', quantity: 1.5 }],
    ['1000 pcs', { name: 'x', quantity: 1000, unit: 'pcs' }],
    ['0 kg', { name: 'x', quantity: 0, unit: 'kg' }],
    ['100000 g', { name: 'x', quantity: 100000, unit: 'g' }],
    ['4 decimals', { name: 'x', quantity: 1.2345, unit: 'kg' }],
    ['unknown unit', { name: 'x', unit: 'oz' }],
    ['uppercase unit', { name: 'x', unit: 'KG' }],
    ['unit as number', { name: 'x', unit: 1 }],
    ['unit with SQL', { name: 'x', unit: "kg'; DROP TABLE items;--" }],
  ] as const) {
    test(`rejects ${label} (400 + error schema)`, async ({ request }) => {
      const code = await newList(request);
      const res = await request.post(`/api/lists/${code}/items`, { data });
      expect(res.status()).toBe(400);
      expect(validError(await res.json())).toBe(true);
    });
  }

  test('PATCH re-validates quantity against the (new) unit', async ({ request }) => {
    const code = await newList(request);
    const item = await newItem(request, code, { name: 'Flour', quantity: 1.5, unit: 'kg' });
    expect((await request.patch(`/api/lists/${code}/items/${item.id}`, { data: { unit: 'pcs' } })).status()).toBe(400);
    const ok = await request.patch(`/api/lists/${code}/items/${item.id}`, { data: { unit: 'g', quantity: 1500 } });
    expect(ok.status()).toBe(200);
    expect(await ok.json()).toMatchObject({ unit: 'g', quantity: 1500 });
  });
});

test.describe('photo endpoints', () => {
  test('upload returns the item with photoRev; the image comes back byte-for-byte with safe headers', async ({ request }) => {
    const code = await newList(request);
    const item = await newItem(request, code);
    const png = makePng(16, 16);
    const res = await put(request, code, item.id, png);
    expect(res.status()).toBe(200);
    const updated = await res.json();
    expect(validItem(updated), JSON.stringify(validItem.errors)).toBe(true);
    expect(updated.photoRev).toEqual(expect.any(Number));

    const get = await request.get(`${url(code, item.id)}?v=${updated.photoRev}`);
    expect(get.status()).toBe(200);
    expect((await get.body()).equals(png)).toBe(true);
    const h = get.headers();
    expect(h['content-type']).toBe('image/png');
    expect(h['cache-control']).toBe('private, max-age=31536000, immutable');
    expect(h['content-security-policy']).toBe("default-src 'none'; sandbox");
    expect(h['x-content-type-options']).toBe('nosniff');
  });

  test('photoRev changes on replace and again on remove + re-add (so cached URLs never go stale)', async ({ request }) => {
    const code = await newList(request);
    const item = await newItem(request, code);
    const revs = [(await (await put(request, code, item.id, makePng(8, 8))).json()).photoRev, (await (await put(request, code, item.id, makePng(9, 9))).json()).photoRev];
    const removed = await request.delete(url(code, item.id));
    expect((await removed.json()).photoRev).toBeNull();
    revs.push((await (await put(request, code, item.id, makePng(10, 10))).json()).photoRev);
    expect(new Set(revs).size).toBe(3);
  });

  test('the list endpoint exposes only photoRev, never image bytes', async ({ request }) => {
    const code = await newList(request);
    const item = await newItem(request, code);
    await put(request, code, item.id, makePng(200, 200));
    const text = await (await request.get(`/api/lists/${code}`)).text();
    expect(text.length).toBeLessThan(400);
  });

  test('webp and jpeg are accepted by their magic bytes too', async ({ request }) => {
    const code = await newList(request);
    const a = await newItem(request, code, { name: 'a' });
    const b = await newItem(request, code, { name: 'b' });
    expect((await put(request, code, a.id, FAKE_JPEG, 'image/jpeg')).status()).toBe(200);
    expect((await put(request, code, b.id, FAKE_WEBP, 'image/webp')).status()).toBe(200);
  });

  test('GET with no photo is 404 JSON', async ({ request }) => {
    const code = await newList(request);
    const item = await newItem(request, code);
    const res = await request.get(url(code, item.id));
    expect(res.status()).toBe(404);
    expect(validError(await res.json())).toBe(true);
  });
});

test.describe('photo upload safety', () => {
  for (const [label, body, type] of [
    ['HTML as image/jpeg', '<html><script>alert(1)</script></html>', 'image/jpeg'],
    ['SVG as image/png', '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>', 'image/png'],
    ['a real PNG labelled image/jpeg', makePng(), 'image/jpeg'],
    ['SVG with its honest type', '<svg xmlns="http://www.w3.org/2000/svg"/>', 'image/svg+xml'],
    ['HTML with its honest type', '<html></html>', 'text/html'],
    ['GIF', 'GIF89a......', 'image/gif'],
  ] as const) {
    test(`rejects ${label} and stores nothing`, async ({ request }) => {
      const code = await newList(request);
      const item = await newItem(request, code);
      const res = await put(request, code, item.id, body as Buffer | string, type);
      expect(res.status()).toBeGreaterThanOrEqual(400);
      expect(res.status()).toBeLessThan(500);
      expect(validError(await res.json())).toBe(true);
      expect((await request.get(url(code, item.id))).status()).toBe(404);
    });
  }

  test('413 above 1 MiB, success exactly at 1 MiB; JSON routes keep their 8 KiB limit', async ({ request }) => {
    const code = await newList(request);
    const item = await newItem(request, code);
    const atLimit = Buffer.concat([FAKE_JPEG, Buffer.alloc(contract.MAX_PHOTO_BYTES - FAKE_JPEG.length)]);
    expect((await put(request, code, item.id, atLimit, 'image/jpeg')).status()).toBe(200);
    const over = await put(request, code, item.id, Buffer.concat([atLimit, Buffer.from([0])]), 'image/jpeg');
    expect(over.status()).toBe(413);
    expect(validError(await over.json())).toBe(true);
    const json = await request.post(`/api/lists/${code}/items`, { headers: { 'content-type': 'application/json' }, data: JSON.stringify({ name: 'x', pad: 'y'.repeat(20_000) }) });
    expect(json.status()).toBe(413);
    expect((await request.get('/api/health')).status()).toBe(200);
  });

  test(`a list holds at most ${contract.MAX_PHOTOS_PER_LIST} photos (422); replacing is still allowed; freeing a slot works`, async ({ request }) => {
    const code = await newList(request);
    const items = await Promise.all(Array.from({ length: contract.MAX_PHOTOS_PER_LIST + 1 }, (_, i) => newItem(request, code, { name: `i${i}` })));
    const statuses = await Promise.all(items.slice(0, contract.MAX_PHOTOS_PER_LIST).map((it) => put(request, code, it.id, FAKE_JPEG, 'image/jpeg').then((r) => r.status())));
    expect(new Set(statuses)).toEqual(new Set([200]));
    const over = await put(request, code, items.at(-1)!.id, FAKE_JPEG, 'image/jpeg');
    expect(over.status()).toBe(422);
    expect(await over.json()).toEqual({ error: `List already has the maximum of ${contract.MAX_PHOTOS_PER_LIST} photos` });
    expect((await put(request, code, items[0].id, makePng(), 'image/png')).status(), 'replace').toBe(200);
    await request.delete(url(code, items[1].id));
    expect((await put(request, code, items.at(-1)!.id, FAKE_JPEG, 'image/jpeg')).status()).toBe(200);
  });
});

test.describe('photo isolation between lists', () => {
  test("B's code can neither read, replace nor delete A's photo", async ({ request }) => {
    const a = await newList(request);
    const b = await newList(request);
    const item = await newItem(request, a, { name: 'secret' });
    const png = makePng(12, 12);
    await put(request, a, item.id, png);

    expect((await request.get(url(b, item.id))).status()).toBe(404);
    expect((await put(request, b, item.id, makePng(5, 5))).status()).toBe(404);
    expect((await request.delete(url(b, item.id))).status()).toBe(404);

    const still = await request.get(url(a, item.id));
    expect((await still.body()).equals(png)).toBe(true);
  });

  test('sweeping nearby item ids with the wrong code finds no photo', async ({ request }) => {
    const victim = await newList(request);
    const item = await newItem(request, victim);
    await put(request, victim, item.id, makePng());
    const attacker = await newList(request);
    const statuses = await Promise.all(Array.from({ length: 20 }, (_, k) => request.get(url(attacker, item.id - 10 + k)).then((r) => r.status())));
    expect(new Set(statuses)).toEqual(new Set([404]));
  });

  test('no way to list photos, and traversal in the id is just a 404', async ({ request }) => {
    const code = await newList(request);
    for (const path of ['/api/photos', '/api/lists/photos', `/api/lists/${code}/photos`, `/api/lists/${code}/items/..%2f..%2fphoto`, `/api/lists/${code}/items/1%2f..%2fphoto`]) {
      const res = await request.get(path);
      expect(res.status(), path).toBeGreaterThanOrEqual(400);
      expect(res.status(), path).toBeLessThan(500);
    }
  });

  test('a photo goes away with its item, with clear-checked, and the id is not reused', async ({ request }) => {
    const code = await newList(request);
    const a = await newItem(request, code, { name: 'a' });
    const b = await newItem(request, code, { name: 'b' });
    await put(request, code, a.id, makePng());
    await put(request, code, b.id, makePng());
    await request.patch(`/api/lists/${code}/items/${b.id}`, { data: { checked: true } });
    await request.delete(`/api/lists/${code}/checked`);
    await request.delete(`/api/lists/${code}/items/${a.id}`);
    expect((await request.get(url(code, a.id))).status()).toBe(404);
    expect((await request.get(url(code, b.id))).status()).toBe(404);
    const c = await newItem(request, code, { name: 'c' });
    expect(c.photoRev).toBeNull();
  });
});
