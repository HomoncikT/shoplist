import { test, expect, type APIRequestContext } from '@playwright/test';
import { MAX_ITEMS_PER_LIST, type CreatedList, type Item, type ShoppingList } from '@shoplist/contract';

/** Black-box security checks against the real server. Every test makes its own lists. */
const newList = async (request: APIRequestContext, name = 'Sec') =>
  (await (await request.post('/api/lists', { data: { name } })).json()) as CreatedList;
const addItem = async (request: APIRequestContext, code: string, name: string) =>
  (await (await request.post(`/api/lists/${code}/items`, { data: { name } })).json()) as Item;
const getList = async (request: APIRequestContext, code: string) =>
  (await (await request.get(`/api/lists/${code}`)).json()) as ShoppingList;

const LEAKS = /node_modules|SQLITE|better-sqlite3|\bat .+\.(ts|js):\d+|\/Users\/|stack/i;

test.describe('security headers', () => {
  for (const [label, path] of [
    ['API', '/api/health'],
    ['app shell', '/'],
    ['SPA deep link', '/list/ABC234'],
    ['JSON 404', '/api/nope'],
  ] as const) {
    test(`${label} carries nosniff, no-framing, referrer and CSP`, async ({ request }) => {
      const h = (await request.get(path)).headers();
      expect(h['x-content-type-options']).toBe('nosniff');
      expect(h['x-frame-options']).toBe('DENY');
      expect(h['referrer-policy']).toBe('no-referrer');
      expect(h['content-security-policy']).toContain("frame-ancestors 'none'");
      expect(h['content-security-policy']).toContain("script-src 'self'");
      expect(h['x-powered-by']).toBeUndefined();
    });
  }

  test('built JS and CSS assets are served with the right type and nosniff', async ({ request }) => {
    const html = await (await request.get('/')).text();
    const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
    expect(assets.length, 'index.html references built assets').toBeGreaterThanOrEqual(2);
    for (const a of assets) {
      const res = await request.get(a);
      expect(res.status(), a).toBe(200);
      expect(res.headers()['x-content-type-options'], a).toBe('nosniff');
      expect(res.headers()['content-type'], a).toMatch(a.endsWith('.js') ? /javascript/ : /text\/css/);
    }
  });

  test('API responses are never cacheable (list contents are private to code holders)', async ({ request }) => {
    const { code } = await newList(request);
    const responses = [
      await request.get(`/api/lists/${code}`),
      await request.post(`/api/lists/${code}/items`, { data: { name: 'x' } }),
      await request.get('/api/lists/NOPE22'),
    ];
    for (const r of responses) expect(r.headers()['cache-control']).toBe('no-store');
  });

  test('no CORS: other origins get no Access-Control-Allow-Origin and preflights are refused', async ({ request }) => {
    const { code } = await newList(request);
    const get = await request.get(`/api/lists/${code}`, { headers: { origin: 'https://evil.example' } });
    expect(get.headers()['access-control-allow-origin']).toBeUndefined();
    const pre = await request.fetch('/api/lists', {
      method: 'OPTIONS',
      headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' },
    });
    expect(pre.status()).toBeGreaterThanOrEqual(400);
    expect(pre.headers()['access-control-allow-origin']).toBeUndefined();
  });
});

test.describe('file exposure and injection', () => {
  const SECRETS = /"name":\s*"shoplist"|better-sqlite3|SQLite format 3|buildApp|dependencies/;
  for (const path of [
    '/..%2f..%2fpackage.json',
    '/%2e%2e/%2e%2e/package.json',
    '/%2e%2e%2f%2e%2e%2fserver/src/app.ts',
    '/assets/..%2f..%2f..%2fpackage.json',
    '/.env',
    '/data/shoplist.db',
    '/server/src/app.ts',
    '/web/src/main.tsx',
    '/node_modules/fastify/package.json',
    '/api/..%2f..%2fpackage.json',
    '/%00',
  ]) {
    test(`does not serve repository or data files: ${path}`, async ({ request }) => {
      const res = await request.get(path, { maxRedirects: 0 });
      const body = await res.text();
      expect(res.status(), 'never a server error').toBeLessThan(500);
      expect(body).not.toMatch(SECRETS);
      // The only 200 allowed is the SPA shell, never file content.
      if (res.status() === 200) expect(body).toContain('<div id="root">');
    });
  }

  test('SQL-injection style list codes are just unknown codes, and the data is intact afterwards', async ({ request }) => {
    const { code } = await newList(request);
    await addItem(request, code, 'survivor');
    for (const evil of [`' OR '1'='1`, `x'; DROP TABLE lists;--`, `" OR 1=1 --`, '%27%20OR%201%3D1', '%00', 'a'.repeat(300)]) {
      const res = await request.get(`/api/lists/${evil}`);
      expect([404, 400], evil).toContain(res.status());
      expect(await res.text()).not.toMatch(LEAKS);
    }
    expect((await getList(request, code)).items.map((i) => i.name)).toEqual(['survivor']);
  });

  test('SQL metacharacters in item text are stored and returned verbatim (parameterised queries)', async ({ request }) => {
    const { code } = await newList(request);
    const nasty = `Robert'); DROP TABLE items;-- "quoted" \\ %s`;
    await addItem(request, code, nasty);
    await addItem(request, code, 'after');
    expect((await getList(request, code)).items.map((i) => i.name)).toEqual([nasty, 'after']);
  });

  test('error responses never leak internals (stack traces, paths, SQL, library names)', async ({ request }) => {
    const { code } = await newList(request);
    const responses = [
      await request.post('/api/lists', { headers: { 'content-type': 'application/json' }, data: '{bad json' }),
      await request.post(`/api/lists/${code}/items`, { data: { name: 123 } }),
      await request.patch(`/api/lists/${code}/items/zzz`, { data: { checked: true } }),
      await request.get('/api/lists/%ZZ'),
      await request.delete(`/api/lists/${code}/items/99999999999999999999`),
    ];
    for (const r of responses) {
      expect(r.status()).toBeLessThan(500);
      expect(await r.text()).not.toMatch(LEAKS);
    }
  });
});

test.describe('isolation between lists (knowing one code gives access to nothing else)', () => {
  test('item ids from list A are useless with list B\'s code (PATCH, DELETE), and nothing changes', async ({ request }) => {
    const a = await newList(request, 'A');
    const b = await newList(request, 'B');
    const secret = await addItem(request, a.code, 'A-only secret');
    await addItem(request, b.code, 'B item');

    const patch = await request.patch(`/api/lists/${b.code}/items/${secret.id}`, { data: { name: 'hijacked', checked: true } });
    const del = await request.delete(`/api/lists/${b.code}/items/${secret.id}`);
    expect([patch.status(), del.status()]).toEqual([404, 404]);

    expect((await getList(request, a.code)).items).toEqual([secret]);
    expect((await getList(request, b.code)).items.map((i) => i.name)).toEqual(['B item']);
  });

  test('clear-checked on B cannot touch A', async ({ request }) => {
    const a = await newList(request, 'A');
    const b = await newList(request, 'B');
    const item = await addItem(request, a.code, 'checked in A');
    await request.patch(`/api/lists/${a.code}/items/${item.id}`, { data: { checked: true } });
    const res = await (await request.delete(`/api/lists/${b.code}/checked`)).json();
    expect(res).toEqual({ removed: 0 });
    expect((await getList(request, a.code)).items).toHaveLength(1);
  });

  test('sweeping every plausible item id with the wrong code reaches nothing', async ({ request }) => {
    const victim = await newList(request, 'Victim');
    const items = await Promise.all(['a', 'b', 'c'].map((n) => addItem(request, victim.code, n)));
    const attacker = await newList(request, 'Attacker');
    const maxId = Math.max(...items.map((i) => i.id));
    const statuses = await Promise.all(
      Array.from({ length: 40 }, (_, k) => request.patch(`/api/lists/${attacker.code}/items/${maxId - 20 + k}`, { data: { checked: true } }).then((r) => r.status())),
    );
    expect(new Set(statuses)).toEqual(new Set([404]));
    expect((await getList(request, victim.code)).items.every((i) => !i.checked)).toBe(true);
  });

  test('there is no way to list, search or enumerate lists or items', async ({ request }) => {
    await newList(request);
    for (const path of ['/api/lists', '/api/lists/', '/api/lists/*', '/api/lists/all', '/api/items', '/api/items/1', '/api/search?q=a', '/api/admin', '/api/test/lists']) {
      const res = await request.get(path);
      expect(res.status(), path).toBe(404);
      expect(res.headers()['content-type']).toMatch(/json/);
      expect(await res.json()).not.toBeInstanceOf(Array);
    }
  });

  test('a list response only ever contains its own code and items', async ({ request }) => {
    const a = await newList(request, 'A');
    const b = await newList(request, 'B');
    await addItem(request, a.code, 'alpha');
    await addItem(request, b.code, 'beta');
    const text = JSON.stringify(await getList(request, a.code));
    expect(text).not.toContain('beta');
    expect(text).not.toContain(b.code);
  });
});

test.describe('abuse limits over real HTTP', () => {
  test('oversized request bodies get 413 and the server stays healthy', async ({ request }) => {
    const res = await request.post('/api/lists', { headers: { 'content-type': 'application/json' }, data: JSON.stringify({ name: 'x', pad: 'y'.repeat(20_000) }) });
    expect(res.status()).toBe(413);
    expect(await res.json()).toMatchObject({ error: expect.any(String) });
    expect((await request.get('/api/health')).status()).toBe(200);
  });

  test(`a list holds at most ${MAX_ITEMS_PER_LIST} items (422 beyond), and deleting frees space`, async ({ request }) => {
    test.setTimeout(90_000); // creates 500 items over HTTP: ~11 s alone, slower when the whole suite shares the machine
    const { code } = await newList(request);
    for (let batch = 0; batch < MAX_ITEMS_PER_LIST / 100; batch++) {
      const rs = await Promise.all(Array.from({ length: 100 }, (_, i) => request.post(`/api/lists/${code}/items`, { data: { name: `i${batch * 100 + i}` } })));
      expect(rs.every((r) => r.status() === 201)).toBe(true);
    }
    const over = await request.post(`/api/lists/${code}/items`, { data: { name: 'one too many' } });
    expect(over.status()).toBe(422);
    expect(await over.json()).toEqual({ error: `List is full (max ${MAX_ITEMS_PER_LIST} items)` });

    const list = await getList(request, code);
    expect(list.items).toHaveLength(MAX_ITEMS_PER_LIST);
    expect(JSON.stringify(list).length, 'a full list is a bounded response').toBeLessThan(100_000);

    await request.delete(`/api/lists/${code}/items/${list.items[0].id}`);
    expect((await request.post(`/api/lists/${code}/items`, { data: { name: 'fits again' } })).status()).toBe(201);
  });

  test('cross-site simple requests (text/plain, form posts) cannot create or change anything', async ({ request }) => {
    const { code } = await newList(request);
    for (const contentType of ['text/plain', 'application/x-www-form-urlencoded']) {
      const res = await request.post(`/api/lists/${code}/items`, { headers: { 'content-type': contentType }, data: '{"name":"evil"}' });
      expect(res.status(), contentType).toBeGreaterThanOrEqual(400);
    }
    expect((await getList(request, code)).items).toEqual([]);
  });
});
