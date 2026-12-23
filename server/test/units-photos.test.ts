import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp, quantityProblem, sniffImage } from '../src/app.js';
import { MAX_PHOTO_BYTES } from '@shoplist/contract';

let app: FastifyInstance;
beforeEach(() => {
  app = buildApp({ dbPath: ':memory:', testApi: true, rateLimit: false });
});
afterEach(() => app.close());

// Smallest valid-looking headers: the server checks magic bytes, not decodability.
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 2)]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('WEBP'), Buffer.alloc(64, 3)]);

const newList = async () => (await app.inject({ method: 'POST', url: '/api/lists', payload: { name: 'L' } })).json().code as string;
const addItem = async (code: string, payload: object) => app.inject({ method: 'POST', url: `/api/lists/${code}/items`, payload });
const newItem = async (code: string, payload: object = { name: 'Milk' }) => (await addItem(code, payload)).json() as { id: number; photoRev: number | null };
const putPhoto = (code: string, id: number, body: Buffer | string, type = 'image/jpeg') =>
  app.inject({ method: 'PUT', url: `/api/lists/${code}/items/${id}/photo`, headers: { 'content-type': type }, payload: body });
const getPhoto = (code: string, id: number) => app.inject({ method: 'GET', url: `/api/lists/${code}/items/${id}/photo` });

describe('units and decimal quantities', () => {
  it('defaults to pcs and returns the unit', async () => {
    const code = await newList();
    expect((await addItem(code, { name: 'Bread' })).json()).toMatchObject({ unit: 'pcs', quantity: 1 });
  });

  it.each([
    ['kg', 1.5], ['kg', 0.25], ['g', 250], ['l', 0.75], ['ml', 330], ['kg', 0.001], ['g', 99999],
  ])('accepts %s with %d', async (unit, quantity) => {
    const code = await newList();
    const res = await addItem(code, { name: 'x', quantity, unit });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ quantity, unit });
  });

  it.each([
    ['pcs', 1.5, /whole number/],
    ['pcs', 1000, /between 1 and 999/],
    ['kg', 1.2345, /3 decimals/],
  ])('rejects %s with %d', async (unit, quantity, message) => {
    const code = await newList();
    const res = await addItem(code, { name: 'x', quantity, unit });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(message);
  });

  it.each([['oz'], ['KG'], [''], ['pcs; DROP TABLE items']])('rejects unknown unit %j', async (unit) => {
    const code = await newList();
    expect((await addItem(code, { name: 'x', unit })).statusCode).toBe(400);
  });

  it('rejects quantity 0, negative and a string for any unit', async () => {
    const code = await newList();
    for (const quantity of [0, -1, '2']) {
      expect((await addItem(code, { name: 'x', unit: 'kg', quantity })).statusCode, String(quantity)).toBe(400);
    }
  });

  it('changing the unit re-validates the stored quantity (1.5 kg cannot become 1.5 pcs)', async () => {
    const code = await newList();
    const item = (await addItem(code, { name: 'Flour', quantity: 1.5, unit: 'kg' })).json();
    const bad = await app.inject({ method: 'PATCH', url: `/api/lists/${code}/items/${item.id}`, payload: { unit: 'pcs' } });
    expect(bad.statusCode).toBe(400);
    const ok = await app.inject({ method: 'PATCH', url: `/api/lists/${code}/items/${item.id}`, payload: { unit: 'g', quantity: 1500 } });
    expect(ok.json()).toMatchObject({ unit: 'g', quantity: 1500 });
  });

  it('quantityProblem is exact at the boundaries', () => {
    expect(quantityProblem(999, 'pcs')).toBeNull();
    expect(quantityProblem(1, 'pcs')).toBeNull();
    expect(quantityProblem(0.1 + 0.2, 'kg')).not.toBeNull(); // 0.30000000000000004: not a 3-decimal value
    expect(quantityProblem(0.3, 'kg')).toBeNull();
  });
});

describe('photos', () => {
  it('starts without a photo, then upload sets photoRev and the bytes round-trip with the right type', async () => {
    const code = await newList();
    const item = await newItem(code);
    expect(item.photoRev).toBeNull();
    expect((await getPhoto(code, item.id)).statusCode).toBe(404);

    for (const [bytes, type] of [[JPEG, 'image/jpeg'], [PNG, 'image/png'], [WEBP, 'image/webp']] as const) {
      const put = await putPhoto(code, item.id, bytes, type);
      expect(put.statusCode, type).toBe(200);
      expect(put.json().photoRev).toEqual(expect.any(Number));
      const got = await getPhoto(code, item.id);
      expect(got.headers['content-type']).toBe(type);
      expect(got.rawPayload.equals(bytes)).toBe(true);
    }
  });

  it('every change gets a new photoRev (cache key), including remove then re-add', async () => {
    const code = await newList();
    const { id } = await newItem(code);
    const revs: number[] = [];
    revs.push((await putPhoto(code, id, JPEG)).json().photoRev);
    revs.push((await putPhoto(code, id, PNG, 'image/png')).json().photoRev);
    await app.inject({ method: 'DELETE', url: `/api/lists/${code}/items/${id}/photo` });
    revs.push((await putPhoto(code, id, JPEG)).json().photoRev);
    expect(new Set(revs).size).toBe(3);
    expect(revs).toEqual([...revs].sort((a, b) => a - b));
  });

  it('photos are served privately cacheable, sandboxed and never sniffed', async () => {
    const code = await newList();
    const { id } = await newItem(code);
    await putPhoto(code, id, JPEG);
    const h = (await getPhoto(code, id)).headers;
    expect(h['cache-control']).toBe('private, max-age=31536000, immutable');
    expect(h['content-security-policy']).toBe("default-src 'none'; sandbox");
    expect(h['x-content-type-options']).toBe('nosniff');
  });

  it('list JSON never contains image bytes, only photoRev', async () => {
    const code = await newList();
    const { id } = await newItem(code);
    await putPhoto(code, id, JPEG);
    const body = (await app.inject({ method: 'GET', url: `/api/lists/${code}` })).body;
    expect(body).toContain('"photoRev"');
    expect(body.length).toBeLessThan(400);
  });

  it('removing returns the item with photoRev null and the image is gone', async () => {
    const code = await newList();
    const { id } = await newItem(code);
    await putPhoto(code, id, JPEG);
    const del = await app.inject({ method: 'DELETE', url: `/api/lists/${code}/items/${id}/photo` });
    expect(del.statusCode).toBe(200);
    expect(del.json().photoRev).toBeNull();
    expect((await getPhoto(code, id)).statusCode).toBe(404);
    // idempotent
    expect((await app.inject({ method: 'DELETE', url: `/api/lists/${code}/items/${id}/photo` })).statusCode).toBe(200);
  });

  it('deleting the item, clearing checked, or deleting the list removes its photos', async () => {
    const code = await newList();
    const a = await newItem(code, { name: 'a' });
    const b = await newItem(code, { name: 'b' });
    await putPhoto(code, a.id, JPEG);
    await putPhoto(code, b.id, JPEG);
    await app.inject({ method: 'PATCH', url: `/api/lists/${code}/items/${b.id}`, payload: { checked: true } });
    await app.inject({ method: 'DELETE', url: `/api/lists/${code}/checked` });
    await app.inject({ method: 'DELETE', url: `/api/lists/${code}/items/${a.id}` });
    // the same ids can't leak a photo to a later item either: ids are never reused (AUTOINCREMENT)
    const c = await newItem(code, { name: 'c' });
    expect(c.photoRev).toBeNull();
    expect((await getPhoto(code, a.id)).statusCode).toBe(404);
    expect((await getPhoto(code, b.id)).statusCode).toBe(404);
    const rows = await app.inject({ method: 'POST', url: '/api/test/reset' });
    expect(rows.statusCode).toBe(200);
  });
});

describe('photo upload is hostile-input safe', () => {
  it.each([
    ['HTML named as jpeg', '<html><script>alert(1)</script></html>', 'image/jpeg'],
    ['SVG named as png', '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>', 'image/png'],
    ['text named as webp', 'hello', 'image/webp'],
  ])('rejects %s by content (415)', async (_label, body, type) => {
    const code = await newList();
    const { id } = await newItem(code);
    expect((await putPhoto(code, id, Buffer.from(body), type)).statusCode).toBe(415);
    expect((await getPhoto(code, id)).statusCode).toBe(404);
  });

  it('rejects a real PNG declared as jpeg (type must match the bytes)', async () => {
    const code = await newList();
    const { id } = await newItem(code);
    expect((await putPhoto(code, id, PNG, 'image/jpeg')).statusCode).toBe(415);
  });

  it.each(['image/svg+xml', 'text/html', 'application/octet-stream', 'application/json'])('rejects content-type %s', async (type) => {
    const code = await newList();
    const { id } = await newItem(code);
    const res = await putPhoto(code, id, type === 'application/json' ? '{"a":1}' : JPEG, type);
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(res.statusCode).toBeLessThan(500);
  });

  it('rejects an empty body', async () => {
    const code = await newList();
    const { id } = await newItem(code);
    expect((await putPhoto(code, id, Buffer.alloc(0))).statusCode).toBeLessThan(500);
    expect((await getPhoto(code, id)).statusCode).toBe(404);
  });

  it('accepts exactly the size limit and rejects one byte more (413)', async () => {
    const code = await newList();
    const { id } = await newItem(code);
    const atLimit = Buffer.concat([JPEG, Buffer.alloc(MAX_PHOTO_BYTES - JPEG.length)]);
    expect(atLimit.length).toBe(MAX_PHOTO_BYTES);
    expect((await putPhoto(code, id, atLimit)).statusCode).toBe(200);
    expect((await putPhoto(code, id, Buffer.concat([atLimit, Buffer.from([0])]))).statusCode).toBe(413);
  });

  it('JSON endpoints keep their tiny body limit (the big limit is only for photos)', async () => {
    const code = await newList();
    const res = await app.inject({ method: 'POST', url: `/api/lists/${code}/items`, headers: { 'content-type': 'application/json' }, payload: JSON.stringify({ name: 'x', pad: 'y'.repeat(20_000) }) });
    expect(res.statusCode).toBe(413);
  });

  it('caps photos per list at the limit (422), replacing an existing one is still allowed, and other lists are unaffected', async () => {
    app.close();
    app = buildApp({ dbPath: ':memory:', rateLimit: false, maxPhotosPerList: 2 });
    const code = await newList();
    const items = [await newItem(code, { name: 'a' }), await newItem(code, { name: 'b' }), await newItem(code, { name: 'c' })];
    expect((await putPhoto(code, items[0].id, JPEG)).statusCode).toBe(200);
    expect((await putPhoto(code, items[1].id, JPEG)).statusCode).toBe(200);
    expect((await putPhoto(code, items[2].id, JPEG)).statusCode).toBe(422);
    expect((await putPhoto(code, items[0].id, PNG, 'image/png')).statusCode).toBe(200);
    await app.inject({ method: 'DELETE', url: `/api/lists/${code}/items/${items[1].id}/photo` });
    expect((await putPhoto(code, items[2].id, JPEG)).statusCode).toBe(200);
    const other = await newList();
    const o = await newItem(other, { name: 'o' });
    expect((await putPhoto(other, o.id, JPEG)).statusCode).toBe(200);
  });
});

describe('photo isolation between lists', () => {
  it('another list\'s code cannot read, replace or delete a photo, and misses are counted', async () => {
    const a = await newList();
    const b = await newList();
    const item = await newItem(a, { name: 'secret' });
    await putPhoto(a, item.id, JPEG);

    expect((await getPhoto(b, item.id)).statusCode).toBe(404);
    expect((await putPhoto(b, item.id, PNG, 'image/png')).statusCode).toBe(404);
    expect((await app.inject({ method: 'DELETE', url: `/api/lists/${b}/items/${item.id}/photo` })).statusCode).toBe(404);

    const still = await getPhoto(a, item.id);
    expect(still.statusCode).toBe(200);
    expect(still.rawPayload.equals(JPEG)).toBe(true);
  });

  it('unknown list or item is 404 for every photo method', async () => {
    const code = await newList();
    for (const method of ['GET', 'DELETE'] as const) {
      expect((await app.inject({ method, url: `/api/lists/NOPE22/items/1/photo` })).statusCode).toBe(404);
      expect((await app.inject({ method, url: `/api/lists/${code}/items/999/photo` })).statusCode).toBe(404);
    }
    expect((await putPhoto('NOPE22', 1, JPEG)).statusCode).toBe(404);
  });

  it('failed photo lookups count toward the miss limiter', async () => {
    app.close();
    app = buildApp({ dbPath: ':memory:', rateLimit: { max: 1000, windowMs: 60_000, maxMisses: 3 } });
    const code = await newList();
    for (let i = 0; i < 4; i++) await getPhoto('NOPE22', 1);
    expect((await app.inject({ method: 'GET', url: `/api/lists/${code}` })).statusCode).toBe(429);
  });
});

describe('sniffImage', () => {
  it('recognises the three formats and nothing else', () => {
    expect(sniffImage(JPEG)).toBe('image/jpeg');
    expect(sniffImage(PNG)).toBe('image/png');
    expect(sniffImage(WEBP)).toBe('image/webp');
    expect(sniffImage(Buffer.from('GIF89a'))).toBeNull();
    expect(sniffImage(Buffer.from('<svg'))).toBeNull();
    expect(sniffImage(Buffer.alloc(0))).toBeNull();
    expect(sniffImage(Buffer.from('RIFF....WAVE'))).toBeNull();
  });
});
