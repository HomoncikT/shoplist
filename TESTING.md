# Testing ShopList (a testing showcase)

A deliberately small app (shareable shopping list) with a deliberately complete test strategy.
Every layer below exists because it catches something the others cannot; the last section lists real bugs each one found in *this* repo.

## The layers

| Layer | Tool | Count | Runs | What it proves |
|---|---|---|---|---|
| **Contract** | JSON Schema in `contract/` | n/a (compile-time) | typecheck | Server, web client and tests share ONE definition of the API. Drift = compile error. |
| **Unit / API (in-process)** | vitest + Fastify `inject` | 20 | ~1 s | Business rules: validation, trimming, isolation between lists, clear-checked. |
| **Units + photos (browser)** | Playwright, Chromium + WebKit | 23 x 2 | ~15 s | Decimal quantities per unit, form rules follow the unit, photo attach/shrink/thumbnail/viewer/replace/remove (also via the real camera button and on items in the basket), error paths, another viewer sees photos via polling. |
| **Units + photos (in-process)** | vitest | 40 | ~2 s | Metric units and decimal rules (pcs whole, others 3 decimals), re-validation on unit change, photo upload by magic bytes (HTML/SVG/GIF/mislabelled rejected), 1 MiB and 50-per-list limits, cache key (`photoRev`), cascade delete, isolation between lists. |
| **Security (in-process)** | vitest | 23 | ~2 s | Headers + strict CSP on every response kind, global and failed-lookup rate limits (incl. spoofed `X-Forwarded-For`), 413 body limit, 500-item cap, prototype-pollution and CSRF-style payloads. |
| **Edge cases from the coverage audit (in-process)** | vitest | 5 | ~1 s | Upgrading a database created before units existed (old rows read as `pcs`, new features work on the file), re-opening is a no-op, empty PATCH bodies, and the wrong-code limiter's memory stays bounded (expired clients swept above 10 000, live blocks kept). |
| **Dependency audit gate** | `npm run audit:deps` + vitest | 13 | ~3 s | Fails on unaccepted high/critical advisories; allow-list entries must carry a reason and expire (max 90 days); stale entries fail too. |
| **API contract (real HTTP)** | Playwright `request` + Ajv | 52 | ~3 s | Every endpoint and status code returns bodies that match the schemas; strict validation; hostile input never 5xx / leaks stack traces. |
| **Concurrency** | Playwright `request`, `Promise.all` | 5 | ~2 s | 100 parallel adds, racing check/delete/clear: nothing lost, ids unique. |
| **Persistence + test endpoint** | own server process, `SIGKILL` | 3 + 2 | ~6 s | Data survives clean stop AND crash (the old process is proven gone first); ids never reused after restart; the wipe-everything test endpoint is off by default. |
| **E2E functional** | Playwright, Chromium + WebKit | 45 x 2 (+1 agent seed) | ~30 s | Real user flows, two-user sharing via polling, error handling (incl. server errors that are not JSON), corrupt saved data, keyboard use, edge cases. |
| **Accessibility** | axe-core (WCAG 2.2 AA) | 20 x 2 | ~10 s | Every key UI state, light + dark. |
| **Theme / contrast** | Playwright + WCAG maths | 12 x 2 | ~8 s | OS light/dark mode; text contrast numbers; gradient buttons and title measured at BOTH gradient stops (axe cannot do this). |
| **Mobile** | Pixel 7, iPhone 14 | 6 x 2 | ~10 s | Touch flow, no sideways scroll, long content, 24px targets. |
| **Visual regression** | `toHaveScreenshot`, budget 100 px | 7 | ~5 s | Pixel baselines (light/dark/empty). Updated only by a human. |
| **Security (real HTTP)** | Playwright `request`, private servers | 29 + 7 | ~12 s | Headers on shell/API/assets/404s, no CORS, no file exposure (traversal), injection-shaped input, no internals in errors, cross-list isolation (IDOR matrix, no enumeration), 413 / 422 caps, and rate limiting (429 + Retry-After, a VALID code is refused after too many misses, recovery). |
| **Security (browser)** | Playwright, Chromium + WebKit | 5 x 2 | ~6 s | App works under the strict CSP with zero violations / console errors; injected inline script and `onerror` are blocked; markup in items renders as text; app cannot be framed. |
| **Agent loop** | `/e2e-fix` skill + Playwright agents | n/a | on demand | Runs the suite, classifies failures (test bug / app bug / flaky), fixes only test bugs. |

Totals (verified 2026-12-25): 101 vitest (20 + 23 security + 13 audit gate + 40 units/photos + 5 edge cases) + 363 Playwright tests (chromium 104 and webkit 104; 6 + 6 mobile; 7 visual; 136 api = 52 contract + 5 concurrency + 4 persistence + 2 test-endpoint + 29 security + 7 rate-limit + 34 units/photos + 3 other).

## Coverage

`npm run coverage` measures which code the tests actually run (reports in `coverage/`, git-ignored):

| Code | Measured with | Lines | Branches | Functions |
|---|---|---|---|---|
| Server (`server/src`) | 101 vitest tests (`coverage:unit`, entry file excluded) | 99.4% | 94.6% | 97.1% |
| Server (`server/src`) | all 363 Playwright tests, real HTTP (`coverage:e2e`) | 99.4% | 93.8% | 90% |
| Web (`web/src`) | Playwright, Chromium (`coverage:e2e`) | 99.3% | 84.8% | 95.9% |

How the browser-run numbers are collected (`e2e/scripts/coverage.mjs`): every Node process runs with `NODE_V8_COVERAGE` (flushed every second by a preload, because a killed process writes nothing) and c8 maps it back through tsx's source maps; the web app is built with inline source maps (`COVERAGE=1`) and an auto fixture records V8 JS coverage in every Chromium page, mapped back to `web/src` by monocart. WebKit runs the same tests but cannot report coverage.

Coverage says what code RAN, not that it was checked; the mutation checks below are the evidence that the assertions bite. The first audit (2026-12-24, 96 + 353 tests) found 96.4% of web lines and five real gaps, now closed: the database upgrade had never run in a test, the camera button was never clicked (tests set the hidden input directly), items in the basket were never deleted or given a photo, client error paths (server error, non-JSON error page, corrupt saved recent lists) were never shown, and the limiter's memory sweep never ran. Each new test was checked by breaking the code it covers (migration disabled, sweep disabled, sweep deleting live entries, camera button disconnected): all failed as they should.

Still uncovered, on purpose: "picture too large even after shrinking" (`web/src/photo.ts:31`; even the worst case, 1024 x 1024 px of pure random noise, measured 354 KiB in Chromium and 571 KiB in WebKit at quality 0.5, below the 1 MiB limit, so no real picture reaches it), the `?? {}` fallback for a PATCH without a body (`server/src/app.ts`; unreachable, the schema rejects it with 400, which a test now pins), and defensive optional chaining on refs that React always sets.

## Run it

```bash
npm install
npx playwright install chromium webkit     # once
npm run test:all           # vitest + every Playwright project
npm test                   # vitest only (fast)
npm run test:e2e           # everything in Playwright (starts its own server on :3100, temp DB)
npm run test:e2e:smoke     # one happy-path test
npm run test:api           # HTTP only, no browser
npm run test:a11y          # axe audit
npm run coverage           # code coverage: vitest + the whole Playwright suite (reports in coverage/)
npm run test:security      # security specs (API + browser CSP)
npm run audit:deps         # dependency audit gate (exit 1 on unaccepted high/critical)
npm run test:visual        # screenshots
npm run test:visual:update # HUMANS ONLY: accept new look after reviewing the diff
npm run test:e2e:ui        # Playwright UI mode
npm run test:e2e:report    # last HTML report
npm run typecheck          # contract + server + web + e2e
```
Dev app: `npm run dev` (http://localhost:5173). Tests never touch it or `data/shoplist.db`.

## Principles (each one is visible in the code)

1. **Isolation.** Every test makes its own list through the API. No shared state, no ordering, fully parallel. The one global operation (`/api/test/reset`) only runs on a private server (`e2e/specs/api/test-endpoint.spec.ts`).
2. **Seed through the API, assert through the UI.** Fast setup, honest assertions (`e2e/fixtures.ts`).
3. **One page object**, locators + actions only; assertions stay in specs (`e2e/pages/ListPage.ts`).
4. **Stable locators:** `getByTestId` / `getByRole`. No CSS or XPath.
5. **No sleeps.** Web-first assertions retry; the timeout (7 s) is deliberately more than two 3 s poll cycles. Waits are on events (`requestfailed`), never `waitForTimeout`.
6. **Determinism for pixels and audits:** fixed viewport, reduced motion, masked random share code, axe run with reduced motion.
7. **One spec, many consumers.** `contract/src/index.ts` drives the server (validation + serialisation), the web types, and the contract tests.
8. **Failures leave evidence:** traces/videos/screenshots on failure, JSON report for tooling (`npm run test:e2e:summary`).
9. **Known debt is pinned, not hidden:** when a problem is known but not yet fixed, a characterization test asserts the CURRENT state and fails when it is fixed, with instructions in its comment. (None open right now.)
10. **Agents get guardrails:** edit only `e2e/`, never loosen assertions, never update snapshots, report app bugs instead of masking them.

## Agents

| Piece | Where | Notes |
|---|---|---|
| Playwright planner / generator / healer | `.claude/agents/playwright-test-*.md`, `.mcp.json` | Regenerate with `bash e2e/scripts/init-agents.sh` (re-applies our guardrails and seed). Restart Claude Code to load. |
| `/e2e-fix` | `.claude/skills/e2e-fix/SKILL.md` | Run, summarise (`e2e/scripts/summarize-results.mjs`), classify, fix tests only, prove app code untouched (`e2e/scripts/fingerprint.sh`). |
| Proof it works | `docs/playwright-plan.md` | Blind trial with two seeded breaks: fixed the test bug, reported the app bug, app code unchanged. |

## Bugs this suite found in this repo (and which layer found them)

| # | Finding | Found by | Fix |
|---|---|---|---|
| 1 | Server silently coerced `"2"` to `2`, `123` to `"123"` and stripped unknown fields, contradicting the contract | API contract tests | Strict validation (`coerceTypes: false`, `removeAdditional: false`) |
| 2 | Long unbroken note overflowed the card and scrolled the page sideways | Mobile spec | `overflow-wrap: anywhere` on notes |
| 3 | Light-mode note, share-code and quantity-badge text below 4.5:1 | Theme contrast spec | darker `--muted`, new `--accent-ink` |
| 4 | Placeholder text 3.0-3.6:1 (opacity .7) in both themes | axe | removed the opacity |
| 5 | Rename input had no accessible name (critical) | axe | `aria-label` |
| 6 | **Add form silently dropped a submit** under fast input/CPU load (stale React state at submit): 1 in ~3000 adds normally, >=3 in 120 runs under load. Traced to "no POST ever sent". Same signature as an earlier unexplained flake | rapid-fire UI test + load, then trace analysis | Form reads values from the DOM at submit; 240/240 under the same load afterwards |
| 7 | Contract test called the global reset on the shared server and randomly deleted other tests' lists (test bug) | flaky sharing test, trace showed 404 mid-test | private server for that endpoint |
| 8 | `locator.check()` fails when ticking moves the item to another list (test bug) | smoke | `toggle()` + assert new location |
| 9 | Assumed JS clamps quantity; browser validation blocks first (test bug) | items spec | assert the form rejects it |
| 10 | Primary button text 1.6-3.8:1 and the light-mode gradient title's right end 2.17:1; axe is blind to gradients | gradient contrast tests (measure rendered stops) | dark ink on caramel (4.9-9.7:1), deeper title gradient |
| 11 | **Visual tests were too lenient**: a 0.2% ratio (~2000 px) let a recoloured button label pass, and `--update-snapshots` silently did nothing because the change counted as a pass | mutation check of the visual suite itself | absolute budget of 100 px; baselines really updated; mutation now fails |
| 12 | **The global rate limiter silently did nothing**: registered with `global: true`, but the plugin's `onRoute` hook ran before the routes existed in this plugin order | rate-limit unit test (429 expected, 200 received) | `global: false` + explicit `createRateLimit()` check in an `onRequest` hook |
| 13 | High-severity advisory in `@fastify/static` (path traversal / route-guard bypass class) plus moderate dev-tool advisories (vite, vitest) | dependency audit gate | `@fastify/static` 11, `vite` 6.4.6, `vitest` 4.1.12; `npm audit`: 0 vulnerabilities |
| 14 | The shared e2e server rate-limited its own parallel tests once the limiter was on (test infrastructure) | first full run after enabling it | shared server runs `RATE_LIMIT=off`; limiter behaviour is tested on private servers |
| 15 | **Photo viewer did not focus its Close button** (React `autoFocus` runs before `dialog.showModal()`, which then focuses the first button) | focus assertion in the photos spec | focus the button in the effect after `showModal()` |
| 16 | New feature safety: a photo upload is an XSS/DoS surface (HTML or SVG renamed `.jpg`, huge bodies, one list filling the disk) | written as tests first | content sniffing by magic bytes, 1 MiB limit, 50 photos per list, image served with `default-src 'none'; sandbox` + `nosniff` |
| 17 | **The "crash" tests never crashed the server** (test infrastructure): private servers were started through the `tsx` CLI, which runs the real server as a child process. `SIGKILL` killed only the wrapper; the server kept running with the DB open, and every run leaked one process (70 found, some a week old) | coverage run that could not finish because orphaned servers kept writing coverage files | start `node --import tsx` directly; the persistence tests now assert the old server is gone (2 failed against the old code, 0 leaked processes after the fix) |
| 18 | CSP tests flaked under load on WebKit with "The provided value is non-finite" (test bug): the error came from Playwright's own injected hit-target check (`expectHitTarget` -> `elementsFromPoint`), not from the app | coverage run (slower server), reproduced 1 in 60 | `collectAppErrors()` skips exactly that Playwright-internal error; an error thrown by the app still fails both browsers (checked by injecting one) |

### How the security tests were proven able to fail (mutation checks, app restored afterwards)
| Mutation of `server/src/app.ts` | Caught by |
|---|---|
| helmet not registered | 8 Playwright + 4 vitest failures |
| photo magic-byte check removed | 3 + 4 failures |
| photo GET not scoped to the list (IDOR) | 3 + 1 failures |
| photo cap removed / `pcs` accepts fractions / constant `photoRev` / photo cache header removed | 1+1, 2+2, 1+1, 1+1 failures |
| global limiter never trips | 3 + 3 failures |
| failed-lookup block disabled | 2 + 5 failures |
| item cap removed | 1 + 1 failures |
| `no-store` header removed | 1 + 1 failures |

## Known gaps / debt (honest list)

- CI (GitHub Actions, `.github/workflows/ci.yml`) runs typecheck, vitest, the audit gate and ALL Playwright projects. Visual baselines exist for macOS (`*-darwin.png`, local) and Linux (`*-linux.png`, CI). Linux ones come from the manual `visual-baselines.yml` workflow on the same `ubuntu-24.04` image; a human reviews and commits them. If GitHub changes the runner's fonts, regenerate them the same way.
- Deleting an item another person already deleted probably shows an "Item not found" banner (from code reading; the e2e test only asserts the end state).
- Photos live in the SQLite file (max 50 x 1 MiB per list), so the DB can grow; there is no per-database quota, no image re-encoding on the server and no EXIF stripping server-side (the browser re-encodes to JPEG, which drops EXIF, but a direct API client could upload raw files).
- Not covered: load/soak beyond 100 parallel requests, DAST scanning (ZAP), real-device browsers, i18n.
- No authentication by design: the list code IS the credential (about 30 bits). Rate limiting makes online guessing impractical; it is not a substitute for auth if the data ever becomes sensitive.
- HSTS/HTTPS are not tested: TLS is expected to terminate at a proxy (`TRUST_PROXY=1` when behind one).
- `RATE_LIMIT=off` exists only for the shared test server; never set it in a deployment.
