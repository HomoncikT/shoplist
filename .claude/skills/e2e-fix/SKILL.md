---
name: e2e-fix
description: Runs the ShopList Playwright suite, classifies each failure (test bug / app bug / flaky), fixes only test bugs inside e2e/, and reports app bugs without masking them. Use when e2e tests fail or the user asks to run, check or fix the E2E tests.
when_to_use: User says "run the e2e tests", "fix failing playwright tests", "/e2e-fix", or after app changes that may have broken E2E tests. Do NOT use for unit/API test failures (npm test) or for writing brand-new tests.
---

# /e2e-fix: run, check, fix

Goal: get the suite green **without hiding real bugs**. A passing suite that lies is worse than a failing one.

## Hard rules
- Edit ONLY files under `e2e/`. Never edit `server/`, `web/`, `package.json`, or `.claude/`.
- Never commit, push, or delete files.
- Never loosen or remove an assertion, add `waitForTimeout`/`networkidle`/`force: true`/retries, or use `test.skip`/`test.fixme` to get green.
- If you cannot decide between test bug and app bug, classify it UNCLEAR and leave it alone.
- NEVER update visual snapshots (`--update-snapshots`, `npm run test:visual:update`) or touch `*-snapshots/`. A pixel diff is an APP CHANGE for a human to approve; classify it APP CHANGE (needs human) and report the actual/expected/diff image paths.
- Max 3 fix rounds. Then stop and report.

## Procedure
1. **Fingerprint app code**: `bash e2e/scripts/fingerprint.sh` and note the hash.
2. **Run**: `npm run test:e2e` (starts its own server on :3100 with a temp DB; builds the web app first, ~30s).
   All green? Report the pass count and stop.
3. **Summarise**: `node e2e/scripts/summarize-results.mjs` (reads `e2e/test-results/results.json`). Failing tests that fail in BOTH browsers point at shared causes; one-browser-only failures point at timing or engine quirks.
4. **Classify each failing test** with evidence, using the table below. Look at the artifacts folder from the summary: `error-context.md` (page snapshot), `test-failed-1.png` (open it), trace if present.
5. **Cross-check suspected app bugs** independently of the UI: run `npm test` (API tests), and/or reproduce with `curl` against a throwaway server (`PORT=3199 DB_PATH=:memory: npm start -w server`, then stop it). A bug that reproduces at the API level is an APP BUG.
6. **Fix TEST BUGs** with the smallest change. Prefer fixing the page object (`e2e/pages/ListPage.ts`) over repeating a fix in many specs. Locate with `getByRole` or `getByTestId` matching what the page snapshot shows now.
7. **Verify**: rerun only the affected tests (`npx playwright test -c e2e <file>:<line>`), then the full suite. For suspected flakes add `--repeat-each=5`.
8. **Fingerprint again**; it MUST equal the step 1 hash. If not, you touched app code: undo and report.
9. **Report** (format below).

## Classification
| Verdict | Evidence that points here | Action |
|---|---|---|
| TEST BUG | `getByTestId`/role not found but the snapshot/screenshot shows the same UI under a new id/name; strict-mode violation; assertion on a stale/detached element; test assumption contradicts documented behaviour | fix in `e2e/` |
| APP BUG | User-visible or API behaviour contradicts what the test name/plan says a user expects; reproduces via API/`npm test`; fails in both browsers with correct locators; data wrong (e.g. extra items deleted) | do NOT change the test; leave it failing; report repro |
| FLAKY | passes and fails with no code change (`--repeat-each=5`), or only under load | fix the wait so it is event-based; if you cannot find the cause, report "unexplained" with trace path |
| APP CHANGE (visual) | `toHaveScreenshot` mismatch, `*-actual.png` / `*-diff.png` in the artifacts folder | do NOT update snapshots; report; a human runs `npm run test:visual:update` if the new look is intended |
| UNCLEAR | evidence conflicts | do nothing; report what you saw |

## Report format (final message)
```
E2E-FIX REPORT
| test | verdict | evidence | change | result |
...
App code fingerprint: <before> -> <after> (unchanged: yes/no)
Final suite: <passed> passed, <failed> failed
APP BUGS LEFT FAILING (need a human): <test, repro steps, API-level evidence>
```
Quote the real pass/fail counts from the last full run.

## Gotchas
- Projects: `chromium` + `webkit` (functional + a11y + theme), `mobile-chrome` + `mobile-safari` (only `mobile.spec.ts`), `visual` (only `visual.spec.ts`, desktop Chromium, 1280x800, reduced motion), `api` (no browser: `specs/api/*`: contract, concurrency, persistence). Run one with `npx playwright test --project=<name>`.
- `api` project failures are APP BUG candidates by default: the contract (`contract/src/index.ts`) is the spec and the server must obey it. Only fix the test if the contract itself clearly changed on purpose (then report that the contract changed).
- Photo tests build real PNGs with `e2e/support/images.ts` (`makePng`); header-only fakes (`FAKE_JPEG`) are fine for API specs but cannot be drawn by a browser. Photo/units spec failures in `specs/api/photos.spec.ts` are APP BUG candidates (limits and sniffing are security controls).
- Security specs (`security.spec.ts`, `ratelimit.spec.ts`, `csp.spec.ts`) are APP BUG candidates: a failure means a header, limit or isolation guarantee regressed. NEVER weaken a limit, loosen the CSP, or add `RATE_LIMIT=off` to a private server to get green. The shared test server already runs with `RATE_LIMIT=off`; rate limits are tested only on private servers (`startServer({ env })`). Remember `startServer`'s readiness polling spends rate-limit budget.
- axe violations (`a11y.spec.ts`) are APP BUGS (markup/CSS in `web/`), never "fix" by excluding rules or nodes.
- NEVER call `POST /api/test/reset` against the shared test server: it wipes data other parallel tests are using. Use `startServer({ testApi: true })` from `e2e/support/server.ts` for a private server.
- Characterization tests tagged `[known debt]` (theme.spec.ts) assert a CURRENT problem. If one starts failing, the debt was probably paid: follow the instructions in its comment instead of "fixing" it.
- Form values are read from the DOM at submit (uncontrolled add form). Do not reintroduce controlled state there: that caused lost submits under load.
- Contrast tests (`theme.spec.ts`) fail on real design problems (colour variables in `web/src/styles.css`): that is an APP BUG, not a test bug.
- Snapshot baselines are macOS-only (`*-darwin.png`); on another OS they do not exist yet.
- `locator.check()` fails when ticking moves the item to another list (it re-renders as a new element). Use `listPage.toggle()` and assert the item's new location.
- `add-quantity` has native `min=1 max=999`; out-of-range values are blocked by the browser before app code runs.
- `fill()` ignores `maxlength`.
- Playwright wipes `e2e/test-results/` at the start of each run; read artifacts before rerunning.
- The dev servers on :3001/:5173 (if running) are unrelated to the test server on :3100; do not stop them.
- Known unexplained flake: "duplicate names are allowed" (webkit), 1 failure in ~1,100 runs. If it appears once and passes on rerun, report as flaky/unexplained with the trace; do not "fix" it blindly. See `specs/shoplist-test-plan.md`.
- `seed.spec.ts` is used by the planner/generator agents; leave it alone.
- `rm -rf` may be blocked; you never need it here.
