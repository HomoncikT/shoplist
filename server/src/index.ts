import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp, defaultWebDir, DEFAULT_RATE_LIMIT } from './app.js';

const here = dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT ?? 3001);
const dbPath = process.env.DB_PATH ?? resolve(here, '..', '..', 'data', 'shoplist.db');
if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });

const app = buildApp({
  dbPath,
  webDir: process.env.WEB_DIR ?? defaultWebDir(here),
  testApi: process.env.ENABLE_TEST_API === '1',
  rateLimit:
    process.env.RATE_LIMIT === 'off'
      ? false
      : {
          max: Number(process.env.RATE_LIMIT_MAX ?? DEFAULT_RATE_LIMIT.max),
          windowMs: Number(process.env.RATE_LIMIT_WINDOW_MS ?? DEFAULT_RATE_LIMIT.windowMs),
          maxMisses: Number(process.env.RATE_LIMIT_MAX_MISSES ?? DEFAULT_RATE_LIMIT.maxMisses),
        },
  // Only behind a reverse proxy you control (nginx, Fly, Railway...), otherwise IPs can be spoofed.
  trustProxy: process.env.TRUST_PROXY === '1',
});

app.listen({ port, host: process.env.HOST ?? '127.0.0.1' }).then(() => {
  console.log(`ShopList API on http://localhost:${port}  (db: ${dbPath})`);
});
