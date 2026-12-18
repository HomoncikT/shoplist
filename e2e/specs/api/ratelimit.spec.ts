import { test, expect } from '@playwright/test';
import { rmSync } from 'node:fs';
import { errorSchema } from '@shoplist/contract';
import Ajv from 'ajv';
import { startServer, type RunningServer } from '../../support/server';

/**
 * Rate limiting is tested on PRIVATE servers: the shared test server runs with RATE_LIMIT=off
 * (parallel tests would trip it), and one test here exhausts a budget on purpose.
 */
const cleanup = (s: RunningServer) => {
  for (const suffix of ['', '-wal', '-shm']) rmSync(s.dbPath + suffix, { force: true });
};
const json = { 'content-type': 'application/json' };
const validate429 = new Ajv({ strict: false }).compile(errorSchema);

async function withServer(env: Record<string, string>, fn: (url: string) => Promise<void>) {
  const server = await startServer({ env });
  try {
    await fn(server.url);
  } finally {
    await server.stop();
    cleanup(server);
  }
}

test('the production defaults have the limiter ON, with headroom for normal use', async () => {
  await withServer({}, async (url) => {
    const res = await fetch(`${url}/api/health`);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-ratelimit-limit')).toBe('300');
    expect(Number(res.headers.get('x-ratelimit-remaining'))).toBeLessThan(300);
  });
});

test('after the budget is spent the server answers 429 with Retry-After and a contract-shaped body', async () => {
  await withServer({ RATE_LIMIT_MAX: '5', RATE_LIMIT_WINDOW_MS: '60000' }, async (url) => {
    // startServer's readiness polling already spent part of the budget, so don't count exact requests:
    // the limiter must trip within max+1 requests, and never before the first one.
    const statuses: number[] = [];
    let res = await fetch(`${url}/api/health`);
    statuses.push(res.status);
    while (res.status !== 429 && statuses.length < 6) {
      res = await fetch(`${url}/api/health`);
      statuses.push(res.status);
    }
    expect(statuses.at(-1), `statuses: ${statuses}`).toBe(429);
    expect(statuses.slice(0, -1).every((s) => s === 200)).toBe(true);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(res.headers.get('x-ratelimit-remaining')).toBe('0');
    expect(res.headers.get('x-content-type-options'), 'security headers survive the 429').toBe('nosniff');
    const body = await res.json();
    expect(validate429(body), JSON.stringify(validate429.errors)).toBe(true);
  });
});

test('the budget refills when the window passes', async () => {
  await withServer({ RATE_LIMIT_MAX: '3', RATE_LIMIT_WINDOW_MS: '1000' }, async (url) => {
    for (let i = 0; i < 3; i++) await fetch(`${url}/api/health`);
    expect((await fetch(`${url}/api/health`)).status).toBe(429);
    await expect.poll(async () => (await fetch(`${url}/api/health`)).status, { timeout: 5000 }).toBe(200);
  });
});

test('guessing codes: after too many misses even a VALID code is refused (a correct guess must not leak)', async () => {
  await withServer({ RATE_LIMIT_MAX_MISSES: '3', RATE_LIMIT_WINDOW_MS: '60000' }, async (url) => {
    const { code } = await (await fetch(`${url}/api/lists`, { method: 'POST', headers: json, body: '{"name":"Target"}' })).json();
    expect((await fetch(`${url}/api/lists/${code}`)).status, 'hits are free').toBe(200);
    for (let i = 0; i < 4; i++) await fetch(`${url}/api/lists/ZZZZ${i}2`);
    const blocked = await fetch(`${url}/api/lists/${code}`);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(JSON.stringify(await blocked.json())).not.toContain('Target');
    expect((await fetch(`${url}/api/health`)).status, 'non-lookup routes are unaffected').toBe(200);
  });
});

test('the miss block lifts when the window passes', async () => {
  await withServer({ RATE_LIMIT_MAX_MISSES: '2', RATE_LIMIT_WINDOW_MS: '1000' }, async (url) => {
    for (let i = 0; i < 3; i++) await fetch(`${url}/api/lists/NOPE${i}2`);
    expect((await fetch(`${url}/api/lists/NOPE992`)).status).toBe(429);
    await expect.poll(async () => (await fetch(`${url}/api/lists/NOPE992`)).status, { timeout: 5000 }).toBe(404);
  });
});

test('a spoofed X-Forwarded-For does not reset the budget (proxy headers are ignored by default)', async () => {
  await withServer({ RATE_LIMIT_MAX: '3' }, async (url) => {
    for (let i = 0; i < 3; i++) await fetch(`${url}/api/health`, { headers: { 'x-forwarded-for': `10.0.0.${i}` } });
    expect((await fetch(`${url}/api/health`, { headers: { 'x-forwarded-for': '203.0.113.9' } })).status).toBe(429);
  });
});

test('RATE_LIMIT=off really disables it (only meant for the shared test server)', async () => {
  await withServer({ RATE_LIMIT: 'off', RATE_LIMIT_MAX: '2' }, async (url) => {
    for (let i = 0; i < 10; i++) expect((await fetch(`${url}/api/health`)).status).toBe(200);
  });
});
