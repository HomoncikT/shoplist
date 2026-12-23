import { test, expect, type APIRequestContext, type APIResponse } from '@playwright/test';
import Ajv, { type ValidateFunction } from 'ajv';
import * as contract from '@shoplist/contract';

/**
 * API contract tests: real HTTP against the real server, every body validated against the
 * shared schemas in @shoplist/contract. If server and contract drift, these fail.
 */
const ajv = new Ajv({ allErrors: true, strict: true });
const v = {
  item: ajv.compile(contract.itemSchema),
  list: ajv.compile(contract.listSchema),
  created: ajv.compile(contract.createdListSchema),
  removed: ajv.compile(contract.removedSchema),
  error: ajv.compile(contract.errorSchema),
};

async function expectJson<T = any>(res: APIResponse, status: number, validate: ValidateFunction): Promise<T> {
  const text = await res.text();
  expect(res.status(), `status (body: ${text})`).toBe(status);
  expect(res.headers()['content-type'], 'content-type').toMatch(/^application\/json/);
  const body = JSON.parse(text);
  expect(validate(body), `schema errors: ${JSON.stringify(validate.errors)}\nbody: ${text}`).toBe(true);
  return body;
}

const newList = async (request: APIRequestContext, name?: string) =>
  expectJson<contract.CreatedList>(await request.post('/api/lists', { data: { name } }), 201, v.created);

const newItem = async (request: APIRequestContext, code: string, data: object) =>
  expectJson<contract.Item>(await request.post(`/api/lists/${code}/items`, { data }), 201, v.item);

test.describe('health', () => {
  test('GET /api/health', async ({ request }) => {
    const res = await request.get('/api/health');
    expect(res.status()).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });
});

test.describe('POST /api/lists', () => {
  test('201 with the documented shape; default name', async ({ request }) => {
    const body = await expectJson<contract.CreatedList>(await request.post('/api/lists', { data: {} }), 201, v.created);
    expect(body.name).toBe('Shopping list');
  });

  test('400 + error schema when the body is missing entirely (`{}` is the minimum)', async ({ request }) => {
    await expectJson(await request.post('/api/lists'), 400, v.error);
  });

  test('name is trimmed', async ({ request }) => {
    expect((await newList(request, '  Party  ')).name).toBe('Party');
  });

  test('codes are unique across lists', async ({ request }) => {
    const codes = new Set((await Promise.all(Array.from({ length: 25 }, () => newList(request)))).map((l) => l.code));
    expect(codes.size).toBe(25);
  });

  for (const [label, data] of [
    ['name longer than 100', { name: 'x'.repeat(101) }],
    ['name is not a string', { name: 123 }],
  ] as const) {
    test(`400 + error schema: ${label}`, async ({ request }) => {
      await expectJson(await request.post('/api/lists', { data }), 400, v.error);
    });
  }

  test('400 + error schema: malformed JSON', async ({ request }) => {
    const res = await request.post('/api/lists', { headers: { 'content-type': 'application/json' }, data: '{not json' });
    await expectJson(res, 400, v.error);
  });
});

test.describe('GET /api/lists/:code', () => {
  test('200 with items in insertion order', async ({ request }) => {
    const { code } = await newList(request, 'Weekly');
    await newItem(request, code, { name: 'A' });
    await newItem(request, code, { name: 'B' });
    const body = await expectJson<contract.ShoppingList>(await request.get(`/api/lists/${code}`), 200, v.list);
    expect(body.items.map((i) => i.name)).toEqual(['A', 'B']);
  });

  test('code is case-insensitive and the canonical code is returned', async ({ request }) => {
    const { code } = await newList(request);
    const body = await expectJson<contract.ShoppingList>(await request.get(`/api/lists/${code.toLowerCase()}`), 200, v.list);
    expect(body.code).toBe(code);
  });

  for (const code of ['NOPE22', 'x', '%20', 'a'.repeat(200)]) {
    test(`404 + error schema for unknown code "${code.slice(0, 12)}"`, async ({ request }) => {
      await expectJson(await request.get(`/api/lists/${code}`), 404, v.error);
    });
  }
});

test.describe('POST /api/lists/:code/items', () => {
  test('201 with defaults (quantity 1, empty note, unchecked)', async ({ request }) => {
    const { code } = await newList(request);
    const item = await newItem(request, code, { name: ' Milk ' });
    expect(item).toMatchObject({ name: 'Milk', quantity: 1, note: '', checked: false });
  });

  test('accepts boundary values (quantity 1 and 999, 100-char name, 200-char note)', async ({ request }) => {
    const { code } = await newList(request);
    await newItem(request, code, { name: 'n'.repeat(100), quantity: 1, note: 'x'.repeat(200) });
    await newItem(request, code, { name: 'max', quantity: 999 });
  });

  const bad: [string, object][] = [
    ['missing name', {}],
    ['blank name', { name: '   ' }],
    ['empty name', { name: '' }],
    ['name over 100', { name: 'x'.repeat(101) }],
    ['quantity 0', { name: 'x', quantity: 0 }],
    ['quantity 1000', { name: 'x', quantity: 1000 }],
    ['fractional quantity', { name: 'x', quantity: 1.5 }],
    ['quantity as string', { name: 'x', quantity: '2' }],
    ['note over 200', { name: 'x', note: 'x'.repeat(201) }],
    ['unknown property', { name: 'x', admin: true }],
    ['name is not a string', { name: ['x'] }],
  ];
  for (const [label, data] of bad) {
    test(`400 + error schema: ${label}`, async ({ request }) => {
      const { code } = await newList(request);
      await expectJson(await request.post(`/api/lists/${code}/items`, { data }), 400, v.error);
      const list = await expectJson<contract.ShoppingList>(await request.get(`/api/lists/${code}`), 200, v.list);
      expect(list.items, 'a rejected request must not create anything').toHaveLength(0);
    });
  }

  test('404 + error schema for an unknown list', async ({ request }) => {
    await expectJson(await request.post('/api/lists/NOPE22/items', { data: { name: 'x' } }), 404, v.error);
  });
});

test.describe('PATCH /api/lists/:code/items/:id', () => {
  test('partial update keeps untouched fields', async ({ request }) => {
    const { code } = await newList(request);
    const item = await newItem(request, code, { name: 'Milk', quantity: 2, note: 'bio' });
    const res = await request.patch(`/api/lists/${code}/items/${item.id}`, { data: { checked: true, name: ' Oat milk ' } });
    expect(await expectJson(res, 200, v.item)).toEqual({ id: item.id, name: 'Oat milk', quantity: 2, unit: 'pcs', note: 'bio', checked: true, photoRev: null });
  });

  test('empty patch is a no-op that still returns the item', async ({ request }) => {
    const { code } = await newList(request);
    const item = await newItem(request, code, { name: 'Milk' });
    expect(await expectJson(await request.patch(`/api/lists/${code}/items/${item.id}`, { data: {} }), 200, v.item)).toEqual(item);
  });

  test('note can be cleared with an empty string', async ({ request }) => {
    const { code } = await newList(request);
    const item = await newItem(request, code, { name: 'Milk', note: 'bio' });
    const res = await request.patch(`/api/lists/${code}/items/${item.id}`, { data: { note: '' } });
    expect((await expectJson<contract.Item>(res, 200, v.item)).note).toBe('');
  });

  for (const [label, data] of [
    ['blank name', { name: '  ' }],
    ['quantity 0', { quantity: 0 }],
    ['checked as string', { checked: 'yes' }],
    ['unknown property', { id: 99 }],
  ] as const) {
    test(`400 + error schema: ${label}`, async ({ request }) => {
      const { code } = await newList(request);
      const item = await newItem(request, code, { name: 'Milk' });
      await expectJson(await request.patch(`/api/lists/${code}/items/${item.id}`, { data }), 400, v.error);
    });
  }

  test('404 for an item in a different list (no cross-list access)', async ({ request }) => {
    const a = await newList(request);
    const b = await newList(request);
    const item = await newItem(request, a.code, { name: 'Milk' });
    await expectJson(await request.patch(`/api/lists/${b.code}/items/${item.id}`, { data: { checked: true } }), 404, v.error);
    const list = await expectJson<contract.ShoppingList>(await request.get(`/api/lists/${a.code}`), 200, v.list);
    expect(list.items[0].checked).toBe(false);
  });

  test('404 for a non-numeric id', async ({ request }) => {
    const { code } = await newList(request);
    await expectJson(await request.patch(`/api/lists/${code}/items/abc`, { data: { checked: true } }), 404, v.error);
  });
});

test.describe('DELETE endpoints', () => {
  test('DELETE item: 204 with an empty body, then 404', async ({ request }) => {
    const { code } = await newList(request);
    const item = await newItem(request, code, { name: 'Milk' });
    const first = await request.delete(`/api/lists/${code}/items/${item.id}`);
    expect(first.status()).toBe(204);
    expect(await first.text()).toBe('');
    await expectJson(await request.delete(`/api/lists/${code}/items/${item.id}`), 404, v.error);
  });

  test('DELETE item from another list: 404 and the item survives', async ({ request }) => {
    const a = await newList(request);
    const b = await newList(request);
    const item = await newItem(request, a.code, { name: 'Milk' });
    await expectJson(await request.delete(`/api/lists/${b.code}/items/${item.id}`), 404, v.error);
    const list = await expectJson<contract.ShoppingList>(await request.get(`/api/lists/${a.code}`), 200, v.list);
    expect(list.items).toHaveLength(1);
  });

  test('DELETE checked: only checked items go; reports how many', async ({ request }) => {
    const { code } = await newList(request);
    const milk = await newItem(request, code, { name: 'Milk' });
    await newItem(request, code, { name: 'Eggs' });
    await request.patch(`/api/lists/${code}/items/${milk.id}`, { data: { checked: true } });
    const res = await expectJson<contract.Removed>(await request.delete(`/api/lists/${code}/checked`), 200, v.removed);
    expect(res.removed).toBe(1);
    const list = await expectJson<contract.ShoppingList>(await request.get(`/api/lists/${code}`), 200, v.list);
    expect(list.items.map((i) => i.name)).toEqual(['Eggs']);
  });

  test('DELETE checked with nothing checked reports 0', async ({ request }) => {
    const { code } = await newList(request);
    expect((await expectJson<contract.Removed>(await request.delete(`/api/lists/${code}/checked`), 200, v.removed)).removed).toBe(0);
  });

  test('DELETE checked on an unknown list: 404', async ({ request }) => {
    await expectJson(await request.delete('/api/lists/NOPE22/checked'), 404, v.error);
  });
});

test.describe('robustness', () => {
  test('unknown API route: JSON 404, not HTML', async ({ request }) => {
    await expectJson(await request.get('/api/nope'), 404, v.error);
  });

  test('unsupported method on a known path: JSON 404', async ({ request }) => {
    await expectJson(await request.put('/api/lists'), 404, v.error);
  });

  test('SPA fallback: deep links return the app shell', async ({ request }) => {
    const res = await request.get('/list/ABC234');
    expect(res.status()).toBe(200);
    expect(res.headers()['content-type']).toMatch(/text\/html/);
    expect(await res.text()).toContain('<div id="root">');
  });

  // Hostile input must never produce a 5xx, a non-JSON error, or a stack trace, on ANY endpoint.
  for (const e of contract.endpoints) {
    test(`${e.method} ${e.path} survives garbage input`, async ({ request }) => {
      const list = await newList(request);
      const path = e.path.replace(':code', list.code).replace(':id', "0%27%3B--");
      const res = await request.fetch(path, {
        method: e.method,
        headers: { 'content-type': 'application/json' },
        data: e.method === 'GET' || e.method === 'DELETE' ? undefined : '{"name":{"$ne":null},"quantity":"1; DROP TABLE items"}',
      });
      expect(res.status(), await res.text()).toBeLessThan(500);
      const text = await res.text();
      expect(text).not.toMatch(/at .*\.(ts|js):\d+|node_modules|SQLITE/i);
    });
  }
});
