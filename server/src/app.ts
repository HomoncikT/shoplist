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
  MAX_PCS,
  MAX_PHOTOS_PER_LIST,
  MAX_PHOTO_BYTES,
  PHOTO_TYPES,
  type Unit,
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
  /** Override MAX_PHOTOS_PER_LIST (tests). */
  maxPhotosPerList?: number;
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
export function createMissLimiter(max: number, windowMs: number) {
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
    /** Number of clients currently tracked (bounded: expired entries are swept above 10 000). */
    get size() {
      return entries.size;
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
  unit: Unit;
  note: string;
  checked: number;
  photo_rev: number | null;
}

const toItem = (r: ItemRow) => ({
  id: r.id,
  name: r.name,
  quantity: r.quantity,
  unit: r.unit,
  note: r.note,
  checked: r.checked === 1,
  photoRev: r.photo_rev,
});

const ITEM_SELECT =
  'SELECT i.id, i.name, i.quantity, i.unit, i.note, i.checked, p.rev AS photo_rev FROM items i LEFT JOIN item_photos p ON p.item_id = i.id';

/** Rules the JSON schema cannot express: pieces are whole numbers (max MAX_PCS), others take up to 3 decimals. */
export function quantityProblem(quantity: number, unit: Unit): string | null {
  if (unit === 'pcs') {
    if (!Number.isInteger(quantity)) return 'Quantity must be a whole number for pcs';
    if (quantity < 1 || quantity > MAX_PCS) return `Quantity for pcs must be between 1 and ${MAX_PCS}`;
    return null;
  }
  if (Math.round(quantity * 1000) / 1000 !== quantity) return 'Quantity can have at most 3 decimals';
  return null;
}

/** The first bytes of the upload must really be the image type it claims (no HTML/SVG in disguise). */
export function sniffImage(buf: Buffer): (typeof PHOTO_TYPES)[number] | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length >= 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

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
  const maxPhotos = opts.maxPhotosPerList ?? MAX_PHOTOS_PER_LIST;
  // Photo uploads are raw image bytes (not JSON, no base64 inflation). Only these three types parse.
  app.addContentTypeParser([...PHOTO_TYPES], { parseAs: 'buffer', bodyLimit: MAX_PHOTO_BYTES }, (_req, body, done) => done(null, body));
  let lastRev = 0;
  const nextRev = () => (lastRev = Math.max(Date.now(), lastRev + 1)); // unique and increasing: it is the image cache key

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
    if (req.url.startsWith('/api/') && !reply.hasHeader('cache-control')) reply.header('cache-control', 'no-store');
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
  const itemsOf = db.prepare(`${ITEM_SELECT} WHERE i.list_code = ? ORDER BY i.id`);
  const itemById = db.prepare(`${ITEM_SELECT} WHERE i.id = ?`);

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

  app.post<{ Params: { code: string }; Body: { name: string; quantity?: number; unit?: Unit; note?: string } }>(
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
      const unit = req.body.unit ?? 'pcs';
      const quantity = req.body.quantity ?? 1;
      const problem = quantityProblem(quantity, unit);
      if (problem) return reply.code(400).send({ error: problem });
      const info = db
        .prepare(
          'INSERT INTO items (list_code, name, quantity, unit, note, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run(code, name, quantity, unit, (req.body.note ?? '').trim(), Date.now());
      return reply.code(201).send(toItem(itemById.get(info.lastInsertRowid) as ItemRow));
    },
  );

  app.patch<{
    Params: { code: string; id: string };
    Body: { name?: string; quantity?: number; unit?: Unit; note?: string; checked?: boolean };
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
      const found = itemById.get(id) as ItemRow | undefined;
      const existing = found && (db.prepare('SELECT 1 FROM items WHERE id = ? AND list_code = ?').get(id, code) ? found : undefined);
      if (!existing) return notFound(req, reply, 'Item not found');

      const b = req.body ?? {};
      const name = b.name === undefined ? existing.name : b.name.trim();
      if (!name) return reply.code(400).send({ error: 'Name is required' });
      const unit = b.unit ?? existing.unit;
      const quantity = b.quantity ?? existing.quantity;
      const problem = quantityProblem(quantity, unit);
      if (problem) return reply.code(400).send({ error: problem });
      db.prepare('UPDATE items SET name = ?, quantity = ?, unit = ?, note = ?, checked = ? WHERE id = ?').run(
        name,
        quantity,
        unit,
        b.note === undefined ? existing.note : b.note.trim(),
        b.checked === undefined ? existing.checked : b.checked ? 1 : 0,
        id,
      );
      return toItem(itemById.get(id) as ItemRow);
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

  // ---- photos: one per item, raw bytes in, raw bytes out ------------------------------------
  const itemInList = db.prepare('SELECT 1 FROM items WHERE id = ? AND list_code = ?');
  type PhotoParams = { Params: { code: string; id: string } };

  app.put<PhotoParams>(
    '/api/lists/:code/items/:id/photo',
    { bodyLimit: MAX_PHOTO_BYTES, schema: { response: { 200: itemSchema, 400: errorSchema, 404: errorSchema, 415: errorSchema, 422: errorSchema } } },
    async (req, reply) => {
      const code = normalize(req.params.code);
      const id = Number(req.params.id);
      if (!itemInList.get(id, code)) return notFound(req, reply, 'Item not found');
      const body = req.body;
      if (!Buffer.isBuffer(body)) return reply.code(415).send({ error: 'Send the image as image/jpeg, image/png or image/webp' });
      if (body.length === 0) return reply.code(400).send({ error: 'Empty image' });
      const real = sniffImage(body);
      if (!real || real !== req.headers['content-type']?.split(';')[0].trim()) {
        return reply.code(415).send({ error: 'File content does not match a supported image type (jpeg, png, webp)' });
      }
      const has = db.prepare('SELECT 1 FROM item_photos WHERE item_id = ?').get(id);
      if (!has) {
        const n = (db.prepare('SELECT COUNT(*) AS n FROM item_photos WHERE list_code = ?').get(code) as { n: number }).n;
        if (n >= maxPhotos) return reply.code(422).send({ error: `List already has the maximum of ${maxPhotos} photos` });
      }
      db.prepare(
        'INSERT INTO item_photos (item_id, list_code, mime, data, rev) VALUES (?, ?, ?, ?, ?) ON CONFLICT(item_id) DO UPDATE SET mime = excluded.mime, data = excluded.data, rev = excluded.rev',
      ).run(id, code, real, body, nextRev());
      return toItem(itemById.get(id) as ItemRow);
    },
  );

  app.get<PhotoParams>('/api/lists/:code/items/:id/photo', async (req, reply) => {
    const code = normalize(req.params.code);
    const row = db
      .prepare('SELECT p.mime, p.data FROM item_photos p JOIN items i ON i.id = p.item_id WHERE p.item_id = ? AND i.list_code = ?')
      .get(Number(req.params.id), code) as { mime: string; data: Buffer } | undefined;
    if (!row) return notFound(req, reply, 'Photo not found');
    return reply
      .header('content-type', row.mime)
      // The URL carries ?v=<photoRev>, so a changed photo is a new URL and may be cached hard.
      // `private`: it is behind the list code, so shared caches must not keep it.
      .header('cache-control', 'private, max-age=31536000, immutable')
      // If someone opens the image URL directly, nothing in it may run or load anything.
      .header('content-security-policy', "default-src 'none'; sandbox")
      .send(row.data);
  });

  app.delete<PhotoParams>(
    '/api/lists/:code/items/:id/photo',
    { schema: { response: { 200: itemSchema, 404: errorSchema } } },
    async (req, reply) => {
      const code = normalize(req.params.code);
      const id = Number(req.params.id);
      if (!itemInList.get(id, code)) return notFound(req, reply, 'Item not found');
      db.prepare('DELETE FROM item_photos WHERE item_id = ?').run(id);
      return toItem(itemById.get(id) as ItemRow);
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
