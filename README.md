# ShopList

Shareable shopping list. Create a list, share the 6-character code (or link), anyone with it can edit. Changes sync by polling every 3s.

Stack: React + Vite (`web/`), Fastify + SQLite (`server/`).

## Run locally
```bash
npm install
npm run dev        # API :3001, web :5173  -> open http://localhost:5173
```

## Production-style (single process, what you'd deploy)
```bash
npm start          # builds web, serves API + UI on http://localhost:3001
```
Env: `PORT`, `HOST`, `DB_PATH` (default `data/shoplist.db`), `ENABLE_TEST_API=1` (adds `POST /api/test/reset`).

## Tests
```bash
npm test           # API tests (vitest)
npm run typecheck
```
All UI elements carry `data-testid` attributes, ready for Playwright.

## Testing
See [TESTING.md](TESTING.md) for the layered strategy, commands, principles and the list of bugs the suite found.

## Notes
- `.npmrc` points to the public npm registry (internal Nexus needs VPN).
