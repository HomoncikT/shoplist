import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';

let app: FastifyInstance;
beforeEach(() => {
  app = buildApp({ dbPath: ':memory:', testApi: true });
});
afterEach(() => app.close());

const createList = async (name?: string) =>
  (await app.inject({ method: 'POST', url: '/api/lists', payload: { name } })).json() as {
    code: string;
    name: string;
  };

const addItem = (code: string, payload: object) =>
  app.inject({ method: 'POST', url: `/api/lists/${code}/items`, payload });

describe('lists', () => {
  it('creates a list with a 6-char code and default name', async () => {
    const list = await createList();
    expect(list.code).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
    expect(list.name).toBe('Shopping list');
  });

  it('uses the given name, trimmed', async () => {
    expect((await createList('  Party  ')).name).toBe('Party');
  });

  it('gets a list case-insensitively', async () => {
    const { code } = await createList('Weekly');
    const res = await app.inject({ method: 'GET', url: `/api/lists/${code.toLowerCase()}` });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ code, name: 'Weekly', items: [] });
  });

  it('404s for an unknown code', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/lists/NOPE22' });
    expect(res.statusCode).toBe(404);
  });
});

describe('items', () => {
  it('adds an item with defaults', async () => {
    const { code } = await createList();
    const res = await addItem(code, { name: ' Milk ' });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ name: 'Milk', quantity: 1, note: '', checked: false });
  });

  it('adds an item with quantity and note', async () => {
    const { code } = await createList();
    const res = await addItem(code, { name: 'Milk', quantity: 3, note: 'lactose-free' });
    expect(res.json()).toMatchObject({ quantity: 3, note: 'lactose-free' });
  });

  it.each([
    [{ name: '' }],
    [{ name: '   ' }],
    [{}],
    [{ name: 'x', quantity: 0 }],
    [{ name: 'x', quantity: 1000 }],
    [{ name: 'x', quantity: 1.5 }],
  ])('rejects invalid payload %j', async (payload) => {
    const { code } = await createList();
    expect((await addItem(code, payload)).statusCode).toBe(400);
  });

  it('404s when adding to an unknown list', async () => {
    expect((await addItem('NOPE22', { name: 'x' })).statusCode).toBe(404);
  });

  it('checks, edits and keeps untouched fields', async () => {
    const { code } = await createList();
    const item = (await addItem(code, { name: 'Milk', quantity: 2, note: 'bio' })).json();
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/lists/${code}/items/${item.id}`,
      payload: { checked: true, name: 'Oat milk' },
    });
    expect(res.json()).toEqual({ id: item.id, name: 'Oat milk', quantity: 2, unit: 'pcs', note: 'bio', checked: true, photoRev: null });
  });

  it('rejects renaming to empty', async () => {
    const { code } = await createList();
    const item = (await addItem(code, { name: 'Milk' })).json();
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/lists/${code}/items/${item.id}`,
      payload: { name: '  ' },
    });
    expect(res.statusCode).toBe(400);
  });

  it('does not touch items of another list', async () => {
    const a = await createList();
    const b = await createList();
    const item = (await addItem(a.code, { name: 'Milk' })).json();
    const res = await app.inject({
      method: 'DELETE',
      url: `/api/lists/${b.code}/items/${item.id}`,
    });
    expect(res.statusCode).toBe(404);
  });

  it('deletes an item', async () => {
    const { code } = await createList();
    const item = (await addItem(code, { name: 'Milk' })).json();
    expect(
      (await app.inject({ method: 'DELETE', url: `/api/lists/${code}/items/${item.id}` })).statusCode,
    ).toBe(204);
    const list = (await app.inject({ method: 'GET', url: `/api/lists/${code}` })).json();
    expect(list.items).toEqual([]);
  });

  it('clears only checked items', async () => {
    const { code } = await createList();
    const a = (await addItem(code, { name: 'Milk' })).json();
    await addItem(code, { name: 'Bread' });
    await app.inject({ method: 'PATCH', url: `/api/lists/${code}/items/${a.id}`, payload: { checked: true } });
    const res = await app.inject({ method: 'DELETE', url: `/api/lists/${code}/checked` });
    expect(res.json()).toEqual({ removed: 1 });
    const list = (await app.inject({ method: 'GET', url: `/api/lists/${code}` })).json();
    expect(list.items.map((i: { name: string }) => i.name)).toEqual(['Bread']);
  });
});

describe('test api', () => {
  it('reset wipes all data', async () => {
    const { code } = await createList();
    await app.inject({ method: 'POST', url: '/api/test/reset' });
    expect((await app.inject({ method: 'GET', url: `/api/lists/${code}` })).statusCode).toBe(404);
  });

  it('is absent unless enabled', async () => {
    const plain = buildApp({ dbPath: ':memory:' });
    expect((await plain.inject({ method: 'POST', url: '/api/test/reset' })).statusCode).toBe(404);
    await plain.close();
  });
});
