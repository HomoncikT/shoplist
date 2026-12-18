import { randomInt } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import {
  createItemBody,
  createListBody,
  createdListSchema,
  errorSchema,
  listSchema,
  itemSchema,
  MAX_BODY_BYTES,
  MAX_ITEMS_PER_LIST,
  patchItemBody,
  removedSchema,
} from '@shoplist/contract';
import { openDb } from './db.js';

export interface AppOptions {
  /** SQLite file path, or ':memory:' */
  dbPath: string;
  /** Directory with the built web app (optional) */
  webDir?: string;
  /** Enables POST /api/test/reset (for automated tests only) */
  testApi?: boolean;
  /** Request throttling. ON by default; pass `false` only in tests that need to hammer the server. */
  rateLimit?: RateLimitOptions | false;
  /** Trust X-Forwarded-For (set ONLY behind a reverse proxy you control, else clients can spoof their IP). */
  trustProxy?: boolean;
  /** Override MAX_ITEMS_PER_LIST (tests). */
  maxItemsPerList?: number;
}

export interface RateLimitOptions {
  /** Max requests per client IP per window (all routes). */
  max: number;
  windowMs: number;
  /** Max failed list/item lookups per client IP per window before ALL code-based lookups are refused. */
  maxMisses: number;
}

/** Generous for real use (a tab polling every 3s makes 20 req/min) but stops scripted code-guessing. */
export const DEFAULT_RATE_LIMIT: RateLimitOptions = { max: 300, windowMs: 60_000, maxMisses: 20 };

/**
 * Counts failed code/id lookups per client. Once a client exceeds `max` misses in a window, every
 * further code-based lookup is refused, hits included: refusing only misses would let a guesser
 * keep probing and simply learn which guess stops returning 429.
 */
function createMissLimiter(max: number, windowMs: number) {
  const entries = new Map<string, { count: number; resetAt: number }>();
  const live = (key: string, now: number) => {
    const e = entries.get(key);
    return e && e.resetAt > now ? e : undefined;
  };
  return {
    /** Seconds the client must wait, or 0 if it may proceed. */
    blockedFor(key: string, now = Date.now()): number {
      const e = live(key, now);
      return e && e.count > max ? Math.ceil((e.resetAt - now) / 1000) : 0;
    },
    recordMiss(key: string, now = Date.now()): void {
      if (entries.size > 10_000) for (const [k, v] of entries) if (v.resetAt <= now) entries.delete(k);
      const e = live(key, now) ?? { count: 0, resetAt: now + windowMs };
      e.count++;
      entries.set(key, e);
    },
  };
}

// No 0/O/1/I so codes are easy to read out loud.
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 6;

interface ItemRow {
  id: number;
  name: string;
  quantity: number;
  note: string;
  checked: number;
}

const toItem = (r: ItemRow) => ({
  id: r.id,
  name: r.name,
  quantity: r.quantity,
  note: r.note,
  checked: r.checked === 1,
});

export function buildApp(opts: AppOptions): FastifyInstance {
  const db = openDb(opts.dbPath);
  // Strict validation: the contract is the spec. Fastify's defaults would silently coerce
  // types ("2" -> 2, 123 -> "123") and strip unknown properties instead of rejecting them.
  const app = Fastify({
    logger: false,
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false } },
    // Real requests are a few hundred bytes. Fastify's 1 MiB default is an invitation to abuse.
    bodyLimit: MAX_BODY_BYTES,
    trustProxy: opts.trustProxy ?? false,
  });
  const maxItems = opts.maxItemsPerList ?? MAX_ITEMS_PER_LIST;

  // Security headers. The CSP is strict (no inline script/style, no third parties, no framing) and
  // the app is tested to work under it. No upgrade-insecure-requests: it would break plain-http dev.
  app.register(helmet, {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        'default-src': ["'self'"],
        'script-src': ["'self'"],
        'style-src': ["'self'"],
        'img-src': ["'self'", 'data:'],
        'connect-src': ["'self'"],
        'object-src': ["'none'"],
        'base-uri': ["'self'"],
        'form-action': ["'self'"],
        'frame-ancestors': ["'none'"],
      },
    },
    frameguard: { action: 'deny' },
  });
  // List contents are private to whoever holds the code: never let browsers or proxies cache them.
  app.addHook('onSend', async (req, reply) => {
    if (req.url.startsWith('/api/')) reply.header('cache-control', 'no-store');
  });

  const rl = opts.rateLimit === undefined ? DEFAULT_RATE_LIMIT : opts.rateLimit;
  const misses = rl ? createMissLimiter(rl.maxMisses, rl.windowMs) : null;
  if (rl) {
    // global:false + createRateLimit(): the plugin's own global mode attaches via onRoute and only
    // wraps routes registered AFTER it loads, which silently skipped every route here.
    app.register(rateLimit, { global: false, max: rl.max, timeWindow: rl.windowMs });
    let check: ReturnType<typeof app.createRateLimit>;
    app.addHook('onReady', async () => {
      check = app.createRateLimit();
    });
    app.addHook('onRequest', async (req, reply) => {
      const limit = await check(req);
      if (limit.isAllowed) return; // 'allowed' here means allow-listed (exempt); counted requests have isAllowed:false
      reply.header('x-ratelimit-limit', limit.max).header('x-ratelimit-remaining', limit.remaining);
      if (limit.isExceeded) {
        return reply
          .code(429)
          .header('retry-after', String(limit.ttlInSeconds))
          .send({ statusCode: 429, error: 'Too many requests', message: `Rate limit exceeded, retry in ${limit.ttlInSeconds}s` });
      }
    });
    app.addHook('preHandler', async (req, reply) => {
      if (!req.params || typeof req.params !== 'object' || !('code' in req.params)) return;
      const wait = misses!.blockedFor(req.ip);
      if (wait) {
        return reply.code(429).header('retry-after', String(wait)).send({ error: 'Too many failed lookups, slow down' });
      }
    });
  }
  /** 404 for an unknown list/item, counted against the caller's miss budget. */
  const notFound = (req: FastifyRequest, reply: FastifyReply, message: string) => {
    misses?.recordMiss(req.ip);
    return reply.code(404).send({ error: message });
  };
  app.addHook('onClose', async () => {
    db.close();
  });

  const listExists = db.prepare('SELECT code, name FROM lists WHERE code = ?');
  const itemsOf = db.prepare(
    'SELECT id, name, quantity, note, checked FROM items WHERE list_code = ? ORDER BY id',
  );

  const generateCode = (): string => {
    for (;;) {
      let code = '';
      for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
      if (!listExists.get(code)) return code;
    }
  };

  const normalize = (code: string) => code.trim().toUpperCase();

  app.get('/api/health', async () => ({ ok: true }));

  app.post<{ Body: { name?: string } }>(
    '/api/lists',
    { schema: { body: createListBody, response: { 201: createdListSchema, 400: errorSchema } } },
    async (req, reply) => {
      const name = (req.body?.name ?? '').trim() || 'Shopping list';
      const code = generateCode();
      db.prepare('INSERT INTO lists (code, name, created_at) VALUES (?, ?, ?)').run(
        code,
        name,
        Date.now(),
      );
      return reply.code(201).send({ code, name });
    },
  );

  app.get<{ Params: { code: string } }>(
    '/api/lists/:code',
    { schema: { response: { 200: listSchema, 404: errorSchema } } },
    async (req, reply) => {
    const code = normalize(req.params.code);
    const list = listExists.get(code) as { code: string; name: string } | undefined;
    if (!list) return notFound(req, reply, 'List not found');
    const items = (itemsOf.all(code) as ItemRow[]).map(toItem);
    return { code: list.code, name: list.name, items };
    },
  );

  app.post<{ Params: { code: string }; Body: { name: string; quantity?: number; note?: string } }>(
    '/api/lists/:code/items',
    {
      schema: {
        body: createItemBody,
        response: { 201: itemSchema, 400: errorSchema, 404: errorSchema },
      },
    },
    async (req, reply) => {
      const code = normalize(req.params.code);
      if (!listExists.get(code)) return notFound(req, reply, 'List not found');
      const count = (db.prepare('SELECT COUNT(*) AS n FROM items WHERE list_code = ?').get(code) as { n: number }).n;
      if (count >= maxItems) return reply.code(422).send({ error: `List is full (max ${maxItems} items)` });
      const name = req.body.name.trim();
      if (!name) return reply.code(400).send({ error: 'Name is required' });
      const info = db
        .prepare(
          'INSERT INTO items (list_code, name, quantity, note, created_at) VALUES (?, ?, ?, ?, ?)',
        )
        .run(code, name, req.body.quantity ?? 1, (req.body.note ?? '').trim(), Date.now());
      const row = db
        .prepare('SELECT id, name, quantity, note, checked FROM items WHERE id = ?')
        .get(info.lastInsertRowid) as ItemRow;
      return reply.code(201).send(toItem(row));
    },
  );

  app.patch<{
    Params: { code: string; id: string };
    Body: { name?: string; quantity?: number; note?: string; checked?: boolean };
  }>(
    '/api/lists/:code/items/:id',
    {
      schema: {
        body: patchItemBody,
        response: { 200: itemSchema, 400: errorSchema, 404: errorSchema },
      },
    },
    async (req, reply) => {
      const code = normalize(req.params.code);
      const id = Number(req.params.id);
      const existing = db
        .prepare('SELECT id, name, quantity, note, checked FROM items WHERE id = ? AND list_code = ?')
        .get(id, code) as ItemRow | undefined;
      if (!existing) return notFound(req, reply, 'Item not found');

      const b = req.body ?? {};
      const name = b.name === undefined ? existing.name : b.name.trim();
      if (!name) return reply.code(400).send({ error: 'Name is required' });
      db.prepare('UPDATE items SET name = ?, quantity = ?, note = ?, checked = ? WHERE id = ?').run(
        name,
        b.quantity ?? existing.quantity,
        b.note === undefined ? existing.note : b.note.trim(),
        b.checked === undefined ? existing.checked : b.checked ? 1 : 0,
        id,
      );
      const row = db
        .prepare('SELECT id, name, quantity, note, checked FROM items WHERE id = ?')
        .get(id) as ItemRow;
      return toItem(row);
    },
  );

  app.delete<{ Params: { code: string; id: string } }>(
    '/api/lists/:code/items/:id',
    { schema: { response: { 404: errorSchema } } },
    async (req, reply) => {
      const info = db
        .prepare('DELETE FROM items WHERE id = ? AND list_code = ?')
        .run(Number(req.params.id), normalize(req.params.code));
      if (info.changes === 0) return notFound(req, reply, 'Item not found');
      return reply.code(204).send();
    },
  );

  // Remove every checked item in a list.
  app.delete<{ Params: { code: string } }>(
    '/api/lists/:code/checked',
    { schema: { response: { 200: removedSchema, 404: errorSchema } } },
    async (req, reply) => {
      const code = normalize(req.params.code);
      if (!listExists.get(code)) return notFound(req, reply, 'List not found');
      const info = db.prepare('DELETE FROM items WHERE list_code = ? AND checked = 1').run(code);
      return { removed: info.changes };
    },
  );

  if (opts.testApi) {
    app.post('/api/test/reset', async () => {
      db.exec('DELETE FROM items; DELETE FROM lists;');
      return { ok: true };
    });
  }

  if (opts.webDir && existsSync(opts.webDir)) {
    app.register(fastifyStatic, { root: opts.webDir });
    // SPA fallback: /list/ABC123 etc. serve index.html
    app.setNotFoundHandler((req, reply) => {
      if (req.method === 'GET' && !req.url.startsWith('/api/')) {
        return reply.sendFile('index.html');
      }
      return reply.code(404).send({ error: 'Not found' });
    });
  }

  return app;
}

export const defaultWebDir = (importDir: string) => join(importDir, '..', '..', 'web', 'dist');
