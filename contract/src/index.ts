/**
 * ShopList HTTP API contract.
 *
 * ONE definition, four consumers:
 *   - server  : validates request bodies and serialises responses with these schemas
 *   - web     : derives its TypeScript types from them (drift = compile error)
 *   - vitest  : API tests
 *   - e2e/api : contract tests validate real HTTP responses with Ajv against these schemas
 *
 * Change an endpoint here first; everything else follows or fails loudly.
 */
import type { FromSchema } from 'json-schema-to-ts';

// ---- limits (enforced by the server, asserted by tests) ----------------------
export const MAX_ITEMS_PER_LIST = 500;
export const MAX_BODY_BYTES = 8 * 1024;
export const MAX_PHOTOS_PER_LIST = 50;
export const MAX_PHOTO_BYTES = 1024 * 1024;
export const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
/** Metric units. `pcs` is the default and must be a whole number up to 999. */
export const UNITS = ['pcs', 'g', 'kg', 'ml', 'l'] as const;
export const MAX_PCS = 999;
export const MAX_QUANTITY = 99999;

/**
 * Status codes beyond the happy path, for every /api/lists/:code... endpoint:
 *   400 invalid body or params   404 unknown list/item   413 body over MAX_BODY_BYTES
 *   422 list already holds MAX_ITEMS_PER_LIST items (POST items only), or MAX_PHOTOS_PER_LIST photos (PUT photo)
 *   415 photo is not image/jpeg, image/png or image/webp, or its bytes do not match that type
 *   (400 when the quantity is not valid for the unit: pcs must be whole and <= MAX_PCS; others allow 3 decimals)
 *   429 rate limited (Retry-After header says when to retry)
 * All of them carry an errorSchema body.
 */

// ---- building blocks -------------------------------------------------------
const code = { type: 'string', pattern: '^[A-HJ-NP-Z2-9]{6}$' } as const;
const listName = { type: 'string', minLength: 1, maxLength: 100 } as const;
const itemName = { type: 'string', minLength: 1, maxLength: 100 } as const;
/** Whole-number rule for `pcs` and 3-decimal rule for the others are enforced after validation (400). */
const quantity = { type: 'number', minimum: 0.001, maximum: 99999 } as const;
const unit = { type: 'string', enum: UNITS } as const;
const note = { type: 'string', maxLength: 200 } as const;

// ---- responses -------------------------------------------------------------
export const itemSchema = {
  type: 'object',
  required: ['id', 'name', 'quantity', 'unit', 'note', 'checked', 'photoRev'],
  additionalProperties: false,
  properties: {
    id: { type: 'integer', minimum: 1 },
    name: itemName,
    quantity,
    unit,
    note,
    checked: { type: 'boolean' },
    /** null = no photo. Changes every time the photo changes, so it is the cache key for the image URL. */
    photoRev: { type: ['integer', 'null'], minimum: 1 },
  },
} as const;

export const createdListSchema = {
  type: 'object',
  required: ['code', 'name'],
  additionalProperties: false,
  properties: { code, name: listName },
} as const;

export const listSchema = {
  type: 'object',
  required: ['code', 'name', 'items'],
  additionalProperties: false,
  properties: { code, name: listName, items: { type: 'array', items: itemSchema } },
} as const;

export const removedSchema = {
  type: 'object',
  required: ['removed'],
  additionalProperties: false,
  properties: { removed: { type: 'integer', minimum: 0 } },
} as const;

/** Every error body has a human-readable `error`; Fastify validation errors add more fields. */
export const errorSchema = {
  type: 'object',
  required: ['error'],
  properties: {
    error: { type: 'string' },
    message: { type: 'string' },
    statusCode: { type: 'integer' },
    code: { type: 'string' },
  },
} as const;

// ---- request bodies --------------------------------------------------------
/** A JSON object body is required (`{}` is fine; no body at all is a 400). */
export const createListBody = {
  type: 'object',
  properties: { name: { type: 'string', maxLength: 100 } },
} as const;

export const createItemBody = {
  type: 'object',
  required: ['name'],
  additionalProperties: false,
  // name has no minLength: "   " passes the schema and is rejected after trimming (still a 400).
  properties: { name: { type: 'string', maxLength: 100 }, quantity, unit, note },
} as const;

export const patchItemBody = {
  type: 'object',
  additionalProperties: false,
  properties: {
    name: { type: 'string', maxLength: 100 },
    quantity,
    unit,
    note,
    checked: { type: 'boolean' },
  },
} as const;

// ---- types derived from the schemas ----------------------------------------
export type Unit = (typeof UNITS)[number];
export type Item = FromSchema<typeof itemSchema>;
export type CreatedList = FromSchema<typeof createdListSchema>;
export type ShoppingList = FromSchema<typeof listSchema>;
export type Removed = FromSchema<typeof removedSchema>;
export type CreateItemBody = FromSchema<typeof createItemBody>;
export type PatchItemBody = FromSchema<typeof patchItemBody>;

/** Endpoint table: used by contract tests so adding an endpoint without a test is visible. */
export const endpoints = [
  { method: 'GET', path: '/api/health' },
  { method: 'POST', path: '/api/lists' },
  { method: 'GET', path: '/api/lists/:code' },
  { method: 'POST', path: '/api/lists/:code/items' },
  { method: 'PATCH', path: '/api/lists/:code/items/:id' },
  { method: 'DELETE', path: '/api/lists/:code/items/:id' },
  { method: 'DELETE', path: '/api/lists/:code/checked' },
  { method: 'PUT', path: '/api/lists/:code/items/:id/photo' },
  { method: 'GET', path: '/api/lists/:code/items/:id/photo' },
  { method: 'DELETE', path: '/api/lists/:code/items/:id/photo' },
] as const;
