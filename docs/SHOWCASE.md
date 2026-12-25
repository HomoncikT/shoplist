# ShopList: how it works (showcase walkthrough)

A shareable shopping list. Make a list, share a 6-character code, everyone with the code edits the same list; changes appear for others within ~3 seconds. It is also a worked example of a full, layered test strategy with an AI agent that runs and repairs the E2E suite.

## 1. The app in 60 seconds

| Piece | Tech | Notes |
|---|---|---|
| Front end | React 19 + Vite | Home (create / join / recent), list page (add, check, rename, delete, clear checked, progress bar, copy link). Polls every 3 s. Light + dark mode follows the OS. |
| Back end | Node 20 + Fastify 5 + SQLite (better-sqlite3, WAL) | One file DB, single process; cheap to run anywhere. |
| Contract | `contract/` JSON Schemas | ONE definition of the API, used by the server (validation + responses), web (types) and tests (Ajv). |
| Sharing | Short code | The code is the credential. No accounts. |

Run it: `npm install && npm run dev` then open http://localhost:5173 (API on :3001).

### Live demo script (3 minutes)
1. Home page: create a list "Weekend BBQ". Note the share code.
2. Add items with quantity, a unit (e.g. 1.5 kg) and a note; attach a photo of the exact product (camera or gallery on a phone); tick one (it moves to "In basket", progress bar moves); rename one; delete one.
3. Open the same URL in a second browser window (or a phone on the same network): add an item in one window, watch it appear in the other within ~3 s.
4. Switch the OS to dark mode: the theme follows.
5. Try a wrong code on the home page: friendly "No list with that code". Hammer wrong codes: you get rate-limited (429).

## 2. Test layers (verified 2026-12-18)

| Layer | What it proves | Count |
|---|---|---|
| vitest, in-process | business rules, units/photos, security headers/limits, audit-gate policy, database upgrade | 101 |
| API contract (real HTTP) | every endpoint/status matches the schemas; hostile input never 5xx | 52 |
| Concurrency, persistence | 100 parallel adds; data survives clean stop AND `SIGKILL` | 5 + 3 + 2 |
| Security (HTTP + browser) | headers, strict CSP, no file exposure, cross-list isolation, caps, rate limits | 29 + 7 + 5 x 2 |
| Units + photos (HTTP + browser) | decimals per unit, upload safety (magic bytes, size, per-list cap), photo isolation, thumbnail/viewer flows, crash persistence | 34 + 23 x 2 |
| E2E functional | real user flows incl. two-user sharing, in Chromium + WebKit | in 74 per browser |
| Accessibility | axe WCAG 2.2 AA on every UI state, light + dark | in 74 per browser |
| Theme / contrast | text and gradient contrast measured from rendered colours | in 74 per browser |
| Mobile | Pixel 7 + iPhone 14 touch flow, no sideways scroll | 6 x 2 |
| Visual regression | pixel baselines, 100 px budget, human-approved updates only | 7 |

**Total (2026-12-25): 101 vitest + 363 Playwright, all green locally. Coverage (`npm run coverage`): 99.4% of server lines, 99.3% of web lines; see TESTING.md, "Coverage".**

Diagrams of the structure: [TEST-MAP.md](TEST-MAP.md).

Run it: `npm run test:all` (everything), `npm test` (fast), `npm run test:security`, `npm run test:a11y`, `npm run audit:deps`.

## 3. Principles you can point at in the code
- Each test makes its own list through the API, then asserts through the UI: no shared state, safe to run in parallel.
- No sleeps: every wait is an event or a web-first assertion.
- Known debt is pinned by characterization tests, not hidden by `test.fail()`.
- Tests are proven able to fail: mutation checks (e.g. remove helmet, disable the limiter, remove the item cap) each turn specific tests red; the app is restored and fingerprint-verified afterwards.

## 4. Security in one table
| Control | Where | Tested by |
|---|---|---|
| Strict CSP (no inline script/style), nosniff, no framing, no-referrer | helmet in `server/src/app.ts` | headers spec + real-browser CSP spec (injected script blocked) |
| `Cache-Control: no-store` on `/api/*` | onSend hook | security.spec |
| Global rate limit + stricter limit on failed code lookups (a valid code is refused after too many misses) | `@fastify/rate-limit` + miss limiter | ratelimit.spec on private servers |
| 8 KiB body limit (413), 500 items per list (422) | Fastify `bodyLimit`, route check | security.spec |
| Cross-list isolation (item id from list A is useless with list B's code), no enumeration endpoints | SQL scoped by list | security.spec IDOR matrix |
| Dependency audit gate with expiring allow-list | `security/audit-gate.ts` | 13 vitest tests, `npm run audit:deps` |

Honest limit: no authentication by design. The code is about 30 bits; rate limiting makes online guessing impractical, but it is not a substitute for login if the data becomes sensitive.

## 5. The agent loop
`/e2e-fix` (skill) runs the suite, summarises failures, classifies each as TEST BUG / APP BUG / FLAKY, fixes only test bugs inside `e2e/`, reports app bugs without masking them, never updates snapshots, and proves app code is untouched (fingerprint). Playwright's planner / generator / healer agents are installed with ShopList guardrails (`bash e2e/scripts/init-agents.sh`). A blind trial with two seeded breaks: it fixed the test bug and reported the app bug.

## 6. Bugs the suite found in this repo (highlights)
- Server silently coerced `"2"` to `2` and stripped unknown fields, contradicting the contract (API contract tests).
- Add form silently dropped a submit under load: stale React state at submit (rapid-fire test + trace analysis; fixed with an uncontrolled form, 240/240 under load).
- Long unbroken note scrolled the page sideways (mobile spec).
- Several contrast failures, including gradient buttons that axe cannot see (gradient-stop measurement).
- Visual suite itself was too lenient (a recoloured button label passed): caught by mutating the app.
- The rate limiter was silently not applied (plugin hook timing): caught by its unit test.
Full list of 14: `TESTING.md`.

## 7. Known gaps
CI runs every test project, with separate macOS and Linux visual baselines; no load/soak or DAST scanning; HTTPS/HSTS expected from a reverse proxy.
