# ShopList

[![CI](https://github.com/HomoncikT/shoplist/actions/workflows/ci.yml/badge.svg)](https://github.com/HomoncikT/shoplist/actions/workflows/ci.yml)

Shareable shopping list. Create a list, share the 6-character code (or link), anyone with it can edit. Changes sync by polling every 3s. Items have a metric unit (pcs, g, kg, ml, l; decimals like 1.5 kg) and an optional photo for "this exact product".

Stack: React + Vite (`web/`), Fastify + SQLite (`server/`), shared JSON-Schema contract (`contract/`).

| Home (light) | List (light) | List (dark) |
|---|---|---|
| ![Home](docs/img/home-light.png) | ![List](docs/img/list-light.png) | ![List dark](docs/img/list-dark.png) |

This repo doubles as a **testing showcase**: 101 unit tests + 363 Playwright tests (API contract, security, E2E, accessibility, mobile, visual), about 99% line coverage (`npm run coverage`), and an AI agent loop that runs and repairs the E2E suite. Start with the one-page case study (open `docs/showcase/index.html`) or the diagrams in [docs/TEST-MAP.md](docs/TEST-MAP.md), then **[docs/SHOWCASE.md](docs/SHOWCASE.md)** (walkthrough + demo script) and [TESTING.md](TESTING.md).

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
npx playwright install chromium webkit   # once
npm test                # vitest (fast)
npm run typecheck
npm run test:all        # vitest + every Playwright project
npm run test:security   # security specs
npm run audit:deps      # dependency audit gate
```
Visual baselines are macOS-only (see TESTING.md, known gaps).

## Testing
See [TESTING.md](TESTING.md) for the layered strategy, commands, principles and the list of bugs the suite found.

## Notes
- `.npmrc` points to the public npm registry (internal Nexus needs VPN).
