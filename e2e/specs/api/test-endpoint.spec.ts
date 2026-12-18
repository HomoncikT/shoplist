import { test, expect } from '@playwright/test';
import { rmSync } from 'node:fs';
import { startServer, type RunningServer } from '../../support/server';

/**
 * POST /api/test/reset wipes EVERYTHING, so it must never be called against the shared server that
 * parallel tests use (an earlier version did, and randomly deleted other tests' lists). Each test
 * here boots its own private server instead.
 */
const cleanup = (s: RunningServer) => {
  for (const suffix of ['', '-wal', '-shm']) rmSync(s.dbPath + suffix, { force: true });
};
const json = { 'content-type': 'application/json' };

test('the reset endpoint does NOT exist unless explicitly enabled (production default)', async () => {
  const server = await startServer();
  try {
    const res = await fetch(`${server.url}/api/test/reset`, { method: 'POST', headers: json, body: '{}' });
    expect(res.status).toBe(404);
  } finally {
    await server.stop();
    cleanup(server);
  }
});

test('when enabled, reset wipes all lists and items', async () => {
  const server = await startServer({ testApi: true });
  try {
    const { code } = await (await fetch(`${server.url}/api/lists`, { method: 'POST', headers: json, body: '{"name":"Doomed"}' })).json();
    await fetch(`${server.url}/api/lists/${code}/items`, { method: 'POST', headers: json, body: '{"name":"x"}' });
    expect((await fetch(`${server.url}/api/test/reset`, { method: 'POST', headers: json, body: '{}' })).status).toBe(200);
    expect((await fetch(`${server.url}/api/lists/${code}`)).status).toBe(404);
  } finally {
    await server.stop();
    cleanup(server);
  }
});
