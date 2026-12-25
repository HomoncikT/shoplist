import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp, createMissLimiter } from '../src/app.js';

/** Paths the coverage audit found no test for (see TESTING.md, "Coverage"). */

const apps: FastifyInstance[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((a) => a.close()));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('upgrading a database created before units existed', () => {
  it('adds the unit column, keeps every existing item, and reads them as pcs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shoplist-migrate-'));
    dirs.push(dir);
    const dbPath = join(dir, 'old.db');
    // The schema as it was before units and photos (quantity was a whole number, no unit column).
    const old = new Database(dbPath);
    old.exec(`
      CREATE TABLE lists (code TEXT PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        list_code TEXT NOT NULL REFERENCES lists(code) ON DELETE CASCADE,
        name TEXT NOT NULL,
        quantity INTEGER NOT NULL DEFAULT 1,
        note TEXT NOT NULL DEFAULT '',
        checked INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );
      INSERT INTO lists VALUES ('OLDLST', 'From last year', 1);
      INSERT INTO items (list_code, name, quantity, note, checked, created_at) VALUES ('OLDLST', 'Milk', 2, 'bio', 1, 1);
    `);
    old.close();

    const app = buildApp({ dbPath, rateLimit: false });
    apps.push(app);
    const res = await app.inject({ method: 'GET', url: '/api/lists/OLDLST' });
    expect(res.statusCode).toBe(200);
    expect(res.json().items).toEqual([{ id: 1, name: 'Milk', quantity: 2, unit: 'pcs', note: 'bio', checked: true, photoRev: null }]);

    // New features work on the upgraded file.
    const added = await app.inject({ method: 'POST', url: '/api/lists/OLDLST/items', payload: { name: 'Flour', quantity: 1.5, unit: 'kg' } });
    expect(added.statusCode).toBe(201);
    expect(added.json()).toMatchObject({ quantity: 1.5, unit: 'kg' });
  });

  it('opening an already upgraded database again changes nothing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shoplist-migrate-'));
    dirs.push(dir);
    const dbPath = join(dir, 'new.db');
    const first = buildApp({ dbPath, rateLimit: false });
    const { code } = (await first.inject({ method: 'POST', url: '/api/lists', payload: {} })).json();
    await first.inject({ method: 'POST', url: `/api/lists/${code}/items`, payload: { name: 'Rice', quantity: 500, unit: 'g' } });
    await first.close();

    const second = buildApp({ dbPath, rateLimit: false });
    apps.push(second);
    expect((await second.inject({ method: 'GET', url: `/api/lists/${code}` })).json().items).toMatchObject([{ name: 'Rice', quantity: 500, unit: 'g' }]);
  });
});

describe('editing an item with an empty request', () => {
  it('a PATCH without a body is rejected with 400 and the item is left exactly as it was', async () => {
    const app = buildApp({ dbPath: ':memory:', rateLimit: false });
    apps.push(app);
    const { code } = (await app.inject({ method: 'POST', url: '/api/lists', payload: {} })).json();
    const item = (await app.inject({ method: 'POST', url: `/api/lists/${code}/items`, payload: { name: 'Tea', quantity: 2, note: 'green' } })).json();
    const res = await app.inject({ method: 'PATCH', url: `/api/lists/${code}/items/${item.id}` });
    expect(res.statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: `/api/lists/${code}` })).json().items).toEqual([item]);
  });

  it('an empty JSON object is a no-op: 200 and the item unchanged', async () => {
    const app = buildApp({ dbPath: ':memory:', rateLimit: false });
    apps.push(app);
    const { code } = (await app.inject({ method: 'POST', url: '/api/lists', payload: {} })).json();
    const item = (await app.inject({ method: 'POST', url: `/api/lists/${code}/items`, payload: { name: 'Tea', quantity: 2, note: 'green' } })).json();
    const res = await app.inject({ method: 'PATCH', url: `/api/lists/${code}/items/${item.id}`, payload: {} });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(item);
  });
});

describe('the wrong-code limiter keeps its memory bounded', () => {
  it('sweeps expired clients once it tracks more than 10 000, and keeps the live ones', () => {
    const limiter = createMissLimiter(20, 1_000);
    for (let i = 0; i <= 10_000; i++) limiter.recordMiss(`10.0.${i >> 8}.${i & 255}`, 0);
    expect(limiter.size).toBe(10_001);

    limiter.recordMiss('live-client', 500); // a sweep runs, but nothing has expired yet
    expect(limiter.size).toBe(10_002);

    for (let i = 0; i < 21; i++) limiter.recordMiss('live-client', 500); // now blocked until t=1500
    limiter.recordMiss('late-client', 1_200); // the first 10 001 expired at t=1000 and are swept
    expect(limiter.size).toBe(2);
    expect(limiter.blockedFor('live-client', 1_200)).toBeGreaterThan(0); // a live block survives the sweep
  });
});
