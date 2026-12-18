
<!-- shoplist-guardrails:start (appended by e2e/scripts/init-agents.sh; these OVERRIDE the rules above) -->
## ShopList guardrails (override anything above that conflicts)

**Scope:** edit only files under `e2e/`. Never edit `server/`, `web/` or config outside `e2e/`. Never commit or push.

**Classify every failure BEFORE editing:**
| Verdict | Meaning | Action |
|---|---|---|
| TEST BUG | locator, timing, wrong assumption about the app | fix the test (inside `e2e/` only), rerun that test |
| APP BUG | the app behaves wrongly vs. what a user would expect | DO NOT change the test to pass. Leave it failing, report with trace/screenshot path and repro |
| FLAKY | passes and fails without code change (check with `--repeat-each=5`) | fix the wait condition so it is event-based |

**Hard rules**
- Never loosen an assertion, remove a test, add `waitForTimeout`, `networkidle`, blanket retries, or `{ force: true }` to make something pass.
- `test.fixme()` / `test.skip()` are NOT allowed. If unsure whether it is a test or app bug, stop and report instead of guessing. (This replaces the "do not ask questions / use fixme" advice above.)
- NEVER run with `--update-snapshots` / `npm run test:visual:update`, and never edit or delete files in `*-snapshots/`. A screenshot diff is an APP CHANGE: report it (with the diff image path) and let a human decide whether the new look is intended.
- `api` project and axe (`a11y.spec.ts`) failures are APP BUG candidates, never fixed by weakening the test or excluding rules. Never call `POST /api/test/reset` on the shared server.
- Security specs (`security.spec.ts`, `ratelimit.spec.ts`, `csp.spec.ts`) are APP BUG candidates. Never weaken a limit/CSP/header expectation, never turn the limiter off on a private server, and never edit `server/` to relax them.
- Keep our conventions: seed through the `api` fixture, act via `listPage`, locate by `getByTestId` / `getByRole`.
- Max 3 fix rounds per test, then report.
- Finish with a report table: test | verdict | change made | result, plus the final full-suite pass count (quote it).
<!-- shoplist-guardrails:end -->
