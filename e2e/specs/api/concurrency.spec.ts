import { test, expect, type APIRequestContext } from '@playwright/test';
import type { CreatedList, Item, ShoppingList } from '@shoplist/contract';

/**
 * Many clients hitting one list at once. These guard against lost writes, duplicate ids and 5xx
 * under parallel load (the sync model is last-write-wins on single fields, but nothing may be lost).
 */
const create = async (request: APIRequestContext, name = 'Soak') =>
  (await (await request.post('/api/lists', { data: { name } })).json()) as CreatedList;
const getList = async (request: APIRequestContext, code: string) =>
  (await (await request.get(`/api/lists/${code}`)).json()) as ShoppingList;

test('100 parallel adds: none lost, ids unique and increasing', async ({ request }) => {
  const { code } = await create(request);
  const responses = await Promise.all(
    Array.from({ length: 100 }, (_, i) => request.post(`/api/lists/${code}/items`, { data: { name: `item ${i}`, quantity: (i % 9) + 1 } })),
  );
  expect(responses.map((r) => r.status()).every((s) => s === 201)).toBe(true);

  const list = await getList(request, code);
  expect(list.items).toHaveLength(100);
  expect(new Set(list.items.map((i) => i.id)).size).toBe(100);
  expect(list.items.map((i) => i.id)).toEqual([...list.items.map((i) => i.id)].sort((a, b) => a - b));
  expect(new Set(list.items.map((i) => i.name)).size, 'every submitted name stored exactly once').toBe(100);
});

test('parallel check + delete + add: final state is exactly what was requested', async ({ request }) => {
  const { code } = await create(request);
  const items: Item[] = await Promise.all(
    Array.from({ length: 40 }, (_, i) => request.post(`/api/lists/${code}/items`, { data: { name: `n${i}` } }).then((r) => r.json())),
  );
  const toCheck = items.filter((_, i) => i % 4 === 0); // 10
  const toDelete = items.filter((_, i) => i % 4 === 1); // 10
  const results = await Promise.all([
    ...toCheck.map((i) => request.patch(`/api/lists/${code}/items/${i.id}`, { data: { checked: true } })),
    ...toDelete.map((i) => request.delete(`/api/lists/${code}/items/${i.id}`)),
    ...Array.from({ length: 10 }, (_, i) => request.post(`/api/lists/${code}/items`, { data: { name: `late${i}` } })),
  ]);
  expect(results.map((r) => r.status()).filter((s) => s >= 400), 'no request may fail').toEqual([]);

  const list = await getList(request, code);
  expect(list.items).toHaveLength(40 - 10 + 10);
  expect(list.items.filter((i) => i.checked).map((i) => i.id).sort()).toEqual(toCheck.map((i) => i.id).sort());
  expect(list.items.some((i) => toDelete.some((d) => d.id === i.id))).toBe(false);
});

test('clear-checked racing with adds never deletes unchecked items', async ({ request }) => {
  const { code } = await create(request);
  const seed: Item[] = await Promise.all(
    Array.from({ length: 20 }, (_, i) => request.post(`/api/lists/${code}/items`, { data: { name: `s${i}` } }).then((r) => r.json())),
  );
  await Promise.all(seed.slice(0, 10).map((i) => request.patch(`/api/lists/${code}/items/${i.id}`, { data: { checked: true } })));

  const results = await Promise.all([
    request.delete(`/api/lists/${code}/checked`),
    request.delete(`/api/lists/${code}/checked`),
    ...Array.from({ length: 15 }, (_, i) => request.post(`/api/lists/${code}/items`, { data: { name: `new${i}` } })),
  ]);
  expect(results.every((r) => r.status() < 400)).toBe(true);

  const list = await getList(request, code);
  expect(list.items.some((i) => i.checked)).toBe(false);
  expect(list.items).toHaveLength(10 + 15); // 10 unchecked seeds + 15 new
});

test('many lists created at once get distinct codes and stay isolated', async ({ request }) => {
  const lists = await Promise.all(Array.from({ length: 30 }, (_, i) => create(request, `L${i}`)));
  expect(new Set(lists.map((l) => l.code)).size).toBe(30);
  await Promise.all(lists.map((l, i) => request.post(`/api/lists/${l.code}/items`, { data: { name: `only-${i}` } })));
  for (const [i, l] of lists.entries()) {
    expect((await getList(request, l.code)).items.map((x) => x.name)).toEqual([`only-${i}`]);
  }
});

test('hammering one item with conflicting patches keeps it valid', async ({ request }) => {
  const { code } = await create(request);
  const item: Item = await (await request.post(`/api/lists/${code}/items`, { data: { name: 'Contested' } })).json();
  const rs = await Promise.all(
    Array.from({ length: 50 }, (_, i) =>
      request.patch(`/api/lists/${code}/items/${item.id}`, { data: i % 2 ? { checked: true, quantity: i + 1 } : { checked: false, note: `n${i}` } }),
    ),
  );
  expect(rs.every((r) => r.status() === 200)).toBe(true);
  const final = (await getList(request, code)).items;
  expect(final).toHaveLength(1);
  expect(final[0].name).toBe('Contested');
  expect(final[0].quantity).toBeGreaterThanOrEqual(1);
});
