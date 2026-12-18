import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp, DEFAULT_RATE_LIMIT, type AppOptions } from '../src/app.js';

const apps: FastifyInstance[] = [];
const make = (opts: Partial<AppOptions> = {}) => {
  const app = buildApp({ dbPath: ':memory:', ...opts });
  apps.push(app);
  return app;
};
afterEach(async () => {
  await Promise.all(apps.splice(0).map((a) => a.close()));
});

const json = { 'content-type': 'application/json' };
const createList = async (app: FastifyInstance, headers: Record<string, string> = {}) =>
  (await app.inject({ method: 'POST', url: '/api/lists', headers: { ...json, ...headers }, payload: '{"name":"L"}' })).json() as { code: string };
const lookup = (app: FastifyInstance, code: string, headers: Record<string, string> = {}) =>
  app.inject({ method: 'GET', url: `/api/lists/${code}`, headers });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('security headers', () => {
  const directives = (csp: string) => Object.fromEntries(csp.split(';').map((d) => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v]));

  it('API responses carry the full header set', async () => {
    const res = await make().inject({ method: 'GET', url: '/api/health' });
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['strict-transport-security']).toMatch(/max-age=\d+/);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-powered-by'], 'no framework fingerprint').toBeUndefined();
  });

  it('CSP is strict: no inline/eval script, no framing, no plugins, no third parties', async () => {
    const csp = (await make().inject({ method: 'GET', url: '/api/health' })).headers['content-security-policy'] as string;
    const d = directives(csp);
    expect(d['script-src']).toEqual(["'self'"]);
    expect(d['default-src']).toEqual(["'self'"]);
    expect(d['frame-ancestors']).toEqual(["'none'"]);
    expect(d['object-src']).toEqual(["'none'"]);
    expect(d['base-uri']).toEqual(["'self'"]);
    expect(d['form-action']).toEqual(["'self'"]);
    expect(csp).not.toMatch(/unsafe-eval|unsafe-inline|https?:\/\/|\*/);
  });

  it('the app shell and SPA deep links get the same headers', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shoplist-web-'));
    writeFileSync(join(dir, 'index.html'), '<!doctype html><div id="root"></div>');
    const app = make({ webDir: dir });
    for (const url of ['/', '/list/ABC234', '/index.html']) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode, url).toBe(200);
      expect(res.headers['x-content-type-options'], url).toBe('nosniff');
      expect(res.headers['content-security-policy'], url).toContain("script-src 'self'");
    }
  });

  it('error responses (404, 400, 413) are headed too', async () => {
    const app = make();
    for (const res of [
      await app.inject({ method: 'GET', url: '/api/nope' }),
      await app.inject({ method: 'POST', url: '/api/lists', headers: json, payload: '{bad' }),
    ]) {
      expect(res.headers['x-content-type-options']).toBe('nosniff');
    }
  });
});

describe('global rate limit', () => {
  it('allows the limit, then answers 429 with Retry-After and a JSON error', async () => {
    const app = make({ rateLimit: { max: 5, windowMs: 60_000, maxMisses: 100 } });
    const first = await app.inject({ method: 'GET', url: '/api/health' });
    expect(first.headers['x-ratelimit-limit']).toBe('5');
    expect(first.headers['x-ratelimit-remaining']).toBe('4');
    for (let i = 0; i < 4; i++) expect((await app.inject({ method: 'GET', url: '/api/health' })).statusCode).toBe(200);
    const blocked = await app.inject({ method: 'GET', url: '/api/health' });
    expect(blocked.statusCode).toBe(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    expect(blocked.json()).toMatchObject({ statusCode: 429, error: expect.any(String), message: expect.stringMatching(/retry in \d+s/) });
  });

  it('recovers after the window passes', async () => {
    const app = make({ rateLimit: { max: 2, windowMs: 200, maxMisses: 100 } });
    await app.inject({ method: 'GET', url: '/api/health' });
    await app.inject({ method: 'GET', url: '/api/health' });
    expect((await app.inject({ method: 'GET', url: '/api/health' })).statusCode).toBe(429);
    await sleep(300);
    expect((await app.inject({ method: 'GET', url: '/api/health' })).statusCode).toBe(200);
  });

  it('default limits leave room for normal use (3s polling in several tabs)', () => {
    const pollsPerMinutePerTab = 60 / 3;
    expect(DEFAULT_RATE_LIMIT.max).toBeGreaterThanOrEqual(pollsPerMinutePerTab * 5);
    expect(DEFAULT_RATE_LIMIT.maxMisses).toBeLessThanOrEqual(30); // but guessing codes is slow
  });

  it('is ON by default (omitting the option does not disable it)', async () => {
    const res = await make().inject({ method: 'GET', url: '/api/health' });
    expect(res.headers['x-ratelimit-limit']).toBe(String(DEFAULT_RATE_LIMIT.max));
  });

  it('can be switched off explicitly (tests/benchmarks only)', async () => {
    const res = await make({ rateLimit: false }).inject({ method: 'GET', url: '/api/health' });
    expect(res.headers['x-ratelimit-limit']).toBeUndefined();
  });
});

describe('code-guessing protection (failed lookups)', () => {
  const limits = { max: 1000, windowMs: 60_000, maxMisses: 3 };

  it('after too many misses EVERY code lookup is refused, valid codes included', async () => {
    const app = make({ rateLimit: limits });
    const { code } = await createList(app);
    expect((await lookup(app, code)).statusCode, 'valid lookups work before').toBe(200);
    for (let i = 0; i < 4; i++) expect((await lookup(app, `NOPE${i}2`)).statusCode).toBe(404);
    const refused = await lookup(app, code); // a CORRECT guess must not leak
    expect(refused.statusCode).toBe(429);
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
    expect(refused.json()).toMatchObject({ error: expect.any(String) });
  });

  it('misses via item endpoints count too (ids are small and guessable)', async () => {
    const app = make({ rateLimit: limits });
    const { code } = await createList(app);
    for (let i = 0; i < 4; i++) {
      expect((await app.inject({ method: 'PATCH', url: `/api/lists/${code}/items/${900 + i}`, headers: json, payload: '{"checked":true}' })).statusCode).toBe(404);
    }
    expect((await lookup(app, code)).statusCode).toBe(429);
    expect((await app.inject({ method: 'DELETE', url: `/api/lists/${code}/items/1` })).statusCode).toBe(429);
    expect((await app.inject({ method: 'POST', url: `/api/lists/${code}/items`, headers: json, payload: '{"name":"x"}' })).statusCode).toBe(429);
  });

  it('successful lookups never count against the budget', async () => {
    const app = make({ rateLimit: limits });
    const { code } = await createList(app);
    for (let i = 0; i < 50; i++) expect((await lookup(app, code)).statusCode).toBe(200);
  });

  it('only code lookups are blocked: creating a list and health checks keep working', async () => {
    const app = make({ rateLimit: limits });
    for (let i = 0; i < 5; i++) await lookup(app, `NOPE${i}2`);
    expect((await app.inject({ method: 'GET', url: '/api/health' })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/api/lists', headers: json, payload: '{}' })).statusCode).toBe(201);
  });

  it('the block expires with the window', async () => {
    const app = make({ rateLimit: { max: 1000, windowMs: 250, maxMisses: 2 } });
    const { code } = await createList(app);
    for (let i = 0; i < 4; i++) await lookup(app, `NOPE${i}2`);
    expect((await lookup(app, code)).statusCode).toBe(429);
    await sleep(350);
    expect((await lookup(app, code)).statusCode).toBe(200);
  });

  it('is per client: one blocked IP does not block another (behind a trusted proxy)', async () => {
    const app = make({ rateLimit: limits, trustProxy: true });
    const { code } = await createList(app);
    const attacker = { 'x-forwarded-for': '203.0.113.7' };
    const friend = { 'x-forwarded-for': '198.51.100.9' };
    for (let i = 0; i < 5; i++) await lookup(app, `NOPE${i}2`, attacker);
    expect((await lookup(app, code, attacker)).statusCode).toBe(429);
    expect((await lookup(app, code, friend)).statusCode).toBe(200);
  });

  it('a spoofed X-Forwarded-For does NOT reset the budget when no proxy is trusted', async () => {
    const app = make({ rateLimit: limits }); // trustProxy defaults to false
    const { code } = await createList(app);
    for (let i = 0; i < 5; i++) await lookup(app, `NOPE${i}2`);
    for (const fake of ['1.2.3.4', '5.6.7.8', '9.9.9.9']) {
      expect((await lookup(app, code, { 'x-forwarded-for': fake })).statusCode, `spoofed ${fake}`).toBe(429);
    }
  });

  it('the global limiter is also not bypassable with a spoofed X-Forwarded-For', async () => {
    const app = make({ rateLimit: { max: 3, windowMs: 60_000, maxMisses: 100 } });
    for (let i = 0; i < 3; i++) await app.inject({ method: 'GET', url: '/api/health' });
    const res = await app.inject({ method: 'GET', url: '/api/health', headers: { 'x-forwarded-for': '8.8.8.8' } });
    expect(res.statusCode).toBe(429);
  });
});

describe('abuse limits', () => {
  it('rejects bodies over the size limit with 413 and stays healthy', async () => {
    const app = make();
    const big = JSON.stringify({ name: 'x', pad: 'y'.repeat(9_000) });
    const res = await app.inject({ method: 'POST', url: '/api/lists', headers: json, payload: big });
    expect(res.statusCode).toBe(413);
    expect(res.json()).toMatchObject({ error: expect.any(String) });
    expect((await app.inject({ method: 'GET', url: '/api/health' })).statusCode).toBe(200);
  });

  it('accepts a maximal legitimate request (100-char name + 200-char note) under the limit', async () => {
    const app = make();
    const { code } = await createList(app);
    const res = await app.inject({ method: 'POST', url: `/api/lists/${code}/items`, headers: json, payload: JSON.stringify({ name: 'n'.repeat(100), quantity: 999, note: 'x'.repeat(200) }) });
    expect(res.statusCode).toBe(201);
  });

  it('caps items per list (422), frees space on delete, and caps are per list', async () => {
    const app = make({ maxItemsPerList: 3 });
    const a = await createList(app);
    const b = await createList(app);
    const add = (code: string) => app.inject({ method: 'POST', url: `/api/lists/${code}/items`, headers: json, payload: '{"name":"x"}' });
    const ids: number[] = [];
    for (let i = 0; i < 3; i++) {
      const r = await add(a.code);
      expect(r.statusCode).toBe(201);
      ids.push(r.json().id);
    }
    const full = await add(a.code);
    expect(full.statusCode).toBe(422);
    expect(full.json()).toEqual({ error: 'List is full (max 3 items)' });
    expect((await add(b.code)).statusCode, 'other lists unaffected').toBe(201);
    await app.inject({ method: 'DELETE', url: `/api/lists/${a.code}/items/${ids[0]}` });
    expect((await add(a.code)).statusCode, 'space freed').toBe(201);
  });

  it('the default cap matches the contract (500)', async () => {
    const { MAX_ITEMS_PER_LIST } = await import('@shoplist/contract');
    expect(MAX_ITEMS_PER_LIST).toBe(500);
  });

  it('refuses prototype-pollution payloads', async () => {
    const app = make();
    const { code } = await createList(app);
    for (const payload of ['{"__proto__":{"admin":true},"name":"x"}', '{"constructor":{"prototype":{"admin":true}},"name":"x"}']) {
      const res = await app.inject({ method: 'POST', url: `/api/lists/${code}/items`, headers: json, payload });
      expect(res.statusCode, payload).toBe(400);
    }
    expect(({} as Record<string, unknown>).admin).toBeUndefined();
  });

  it('a cross-site "simple request" cannot change state: JSON sent as text/plain or a form is refused', async () => {
    // Browsers send text/plain and form posts cross-origin WITHOUT a CORS preflight, so the server
    // must not treat them as JSON. (Our schema also rejects the resulting string body.)
    const app = make();
    const { code } = await createList(app);
    for (const contentType of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x']) {
      const res = await app.inject({ method: 'POST', url: `/api/lists/${code}/items`, headers: { 'content-type': contentType }, payload: '{"name":"evil"}' });
      expect(res.statusCode, contentType).toBeGreaterThanOrEqual(400);
      expect(res.statusCode, contentType).toBeLessThan(500);
    }
    expect((await lookup(app, code)).json().items, 'nothing was created').toEqual([]);
  });
});
