# Playwright E2E plan for ShopList

Goal: a small, **exemplary** E2E suite, plus an agent loop that runs it, diagnoses failures and fixes them safely.
Status: phases 1-3 done (see section 8). Snippets below are the original sketches; the real code is in `e2e/`.

## 1. Principles (what "proper" means here)
| Rule | How it shows up |
|---|---|
| Isolated tests | Each test creates its own list via the API. No shared state, no ordering, safe in parallel. |
| Fast setup, real UI under test | Seed through the API, then assert and act through the UI. Only the thing under test goes through the browser. |
| Stable locators | `getByTestId` (already everywhere), `getByRole` for accessibility checks. No CSS or XPath. |
| No sleeps | Only web-first assertions (`expect(locator)...`) which auto-retry. Never `waitForTimeout`. |
| Page objects, light | One `ListPage` class holding locators and actions. Specs read like user stories. |
| Fresh server and DB per run | Playwright `webServer` starts the production build on its own port with a temp DB and `ENABLE_TEST_API=1`. |
| Debuggable failures | Trace on first retry, screenshot and video on failure, HTML and JSON reporters. |

## 2. Layout
```
e2e/
  playwright.config.ts
  fixtures.ts            # custom test with `api` helper and `listPage`
  pages/ListPage.ts      # page object
  specs/
    home.spec.ts         # create / join / recent lists / bad code
    items.spec.ts        # add / check / edit / delete / clear checked / validation
    sharing.spec.ts      # two browser contexts: edits propagate via polling
    smoke.spec.ts        # @smoke: the one happy path, used as the quick gate
  .agents/               # (generated, see section 5)
docs/playwright-plan.md
```
Root scripts to add: `test:e2e`, `test:e2e:ui`, `test:e2e:smoke`, `test:e2e:report`.

## 3. Config sketch
```ts
// e2e/playwright.config.ts
import { defineConfig, devices } from '@playwright/test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 3100;
export default defineConfig({
  testDir: './specs',
  fullyParallel: true,
  retries: process.env.CI ? 2 : 0,
  reporter: [['list'], ['html', { open: 'never' }], ['json', { outputFile: 'test-results/results.json' }]],
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  expect: { timeout: 6000 },            // > 2 x the 3s poll interval
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'npm start',               // builds web, serves API + UI
    cwd: '..',
    url: `http://localhost:${PORT}/api/health`,
    reuseExistingServer: false,
    env: { PORT: String(PORT), DB_PATH: join(tmpdir(), `shoplist-e2e-${Date.now()}.db`), ENABLE_TEST_API: '1' },
  },
});
```

## 4. Examples

### Fixtures and page object
```ts
// e2e/fixtures.ts
import { test as base, expect, type APIRequestContext } from '@playwright/test';
import { ListPage } from './pages/ListPage';

class Api {
  constructor(private r: APIRequestContext) {}
  async createList(name = 'Test list') {
    return (await (await this.r.post('/api/lists', { data: { name } })).json()) as { code: string; name: string };
  }
  async addItem(code: string, item: { name: string; quantity?: number; note?: string }) {
    return (await this.r.post(`/api/lists/${code}/items`, { data: item })).json();
  }
}

export const test = base.extend<{ api: Api; listPage: ListPage }>({
  api: async ({ request }, use) => use(new Api(request)),
  listPage: async ({ page }, use) => use(new ListPage(page)),
});
export { expect };
```
```ts
// e2e/pages/ListPage.ts
import { expect, type Page } from '@playwright/test';

export class ListPage {
  constructor(readonly page: Page) {}
  item = (name: string) => this.page.locator('[data-testid=item]', { hasText: name });

  async goto(code: string) {
    await this.page.goto(`/list/${code}`);
    await expect(this.page.getByTestId('list-code')).toHaveText(code);
  }
  async add(name: string, opts: { quantity?: number; note?: string } = {}) {
    await this.page.getByTestId('add-name').fill(name);
    if (opts.quantity) await this.page.getByTestId('add-quantity').fill(String(opts.quantity));
    if (opts.note) await this.page.getByTestId('add-note').fill(opts.note);
    await this.page.getByTestId('add-submit').click();
  }
  async check(name: string) { await this.item(name).getByTestId('item-check').check(); }
  async rename(from: string, to: string) {
    await this.item(from).getByTestId('item-edit').click();
    await this.page.getByTestId('item-edit-input').fill(to);
    await this.page.getByTestId('item-edit-input').press('Enter');
  }
}
```

### Spec: core behaviour (API-seeded, UI-asserted)
```ts
// e2e/specs/items.spec.ts
import { test, expect } from '../fixtures';

test.describe('items', () => {
  test('adds an item with quantity and note', async ({ api, listPage }) => {
    const { code } = await api.createList();
    await listPage.goto(code);
    await listPage.add('Milk', { quantity: 3, note: 'lactose-free' });
    const milk = listPage.item('Milk');
    await expect(milk.getByTestId('item-quantity')).toHaveText('×3');
    await expect(milk.getByTestId('item-note')).toHaveText('lactose-free');
  });

  test('checking moves an item to the basket and updates progress', async ({ api, listPage, page }) => {
    const { code } = await api.createList();
    await api.addItem(code, { name: 'Bread' });
    await listPage.goto(code);
    await listPage.check('Bread');
    await expect(page.getByTestId('done-items')).toContainText('Bread');
    await expect(page.getByTestId('progress-text')).toHaveText('1 of 1 in basket');
  });

  test('clear checked removes only bought items', async ({ api, listPage, page }) => {
    const { code } = await api.createList();
    await api.addItem(code, { name: 'Milk' });
    await api.addItem(code, { name: 'Eggs' });
    await listPage.goto(code);
    await listPage.check('Milk');
    await page.getByTestId('clear-checked').click();
    await expect(listPage.item('Milk')).toHaveCount(0);
    await expect(listPage.item('Eggs')).toBeVisible();
  });

  test('blank names are not added', async ({ api, listPage, page }) => {
    const { code } = await api.createList();
    await listPage.goto(code);
    await listPage.add('   ');
    await expect(page.getByTestId('item')).toHaveCount(0);
  });
});
```

### Spec: the headline feature, sharing across two users
```ts
// e2e/specs/sharing.spec.ts
import { test, expect } from '../fixtures';
import { ListPage } from '../pages/ListPage';

test('a second person joins by code and sees edits within one poll cycle', async ({ browser, api }) => {
  const { code } = await api.createList('Party');
  const alice = await (await browser.newContext()).newPage();
  const bob = await (await browser.newContext()).newPage();
  const a = new ListPage(alice), b = new ListPage(bob);

  await alice.goto('/');            // Bob joins through the real "Join with a code" form
  await bob.goto('/');
  await bob.getByTestId('join-code').fill(code.toLowerCase());   // codes are case-insensitive
  await bob.getByTestId('join-list').click();
  await expect(bob.getByTestId('list-name')).toHaveText('Party');

  await a.goto(code);
  await a.add('Chips');
  await expect(b.item('Chips')).toBeVisible();     // auto-retries past the 3s poll
  await b.check('Chips');
  await expect(a.item('Chips').getByTestId('item-check')).toBeChecked();
});

test('unknown code shows a friendly error', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('join-code').fill('ZZZZZZ');
  await page.getByTestId('join-list').click();
  await expect(page.getByTestId('home-error')).toHaveText('No list with that code');
});
```

### Test catalogue (v1, about 20 tests)
| Area | Cases |
|---|---|
| Home | create (default and custom name), join (valid, lowercase, unknown), recent lists appear and reopen |
| Items | add, qty and note, blank rejected, rename (Enter saves, Escape cancels), check and uncheck, delete, clear checked, empty state |
| Sharing | two contexts see each other's add, check and delete; direct link `/list/CODE` loads; unknown list URL shows not-found |
| Resilience | server returns 400 and the error banner shows (via `page.route`), reload keeps state |
| A11y (cheap) | checkbox reachable by role and label, add form usable by keyboard only |

## 5. Agent automation: run, check, fix

Two layers, use both:

**A. Playwright's built-in Test Agents** (planner, generator, healer; added in v1.56, see [release notes](https://playwright.dev/docs/release-notes)).
Setup: `npx playwright init-agents --loop=claude` writes agent definitions into `.claude/agents/` and an MCP config for a live browser ([example write-up](https://github.com/youvegotnigel/playwright-agents)).
Re-run it after upgrading Playwright, since it overwrites the generated files.
| Agent | Job in our flow |
|---|---|
| planner | Explores the running app, writes a Markdown test plan into `specs/` plan files. Used once to compare against our catalogue and find gaps. |
| generator | Turns an approved plan item into a `.spec.ts` that follows our fixtures and page object. |
| healer | Runs a failing test, inspects with trace and snapshots, patches the test. |

**B. Our own run, check, fix loop** (thin wrapper, project-specific guardrails):
```
npm run test:e2e  ->  results.json  ->  classify each failure
    TEST BUG   (locator or timing)  -> healer patches e2e/ only -> rerun that test
    APP BUG    (behaviour wrong)    -> do NOT patch the test; report with trace + repro; leave the test failing
    FLAKY      (passes on rerun x3) -> fix the wait condition; never add sleeps or retries as a fix
loop max 3 rounds -> final report (table: test, verdict, change, result)
```
Implement as a project skill or slash command `/e2e-fix` (using `/loop` only if you want it periodic), driven by `test-results/results.json`.

**Guardrails (these make it safe to run unattended)**
- The agent may edit only `e2e/**`. Anything under `server/` or `web/` is report-only.
- Never delete a test, weaken an assertion, or use `test.skip` or `fixme` without a one-line reason and a report entry.
- Never make an assertion pass by loosening it. If expected behaviour is unclear, ask.
- No commits or pushes. The agent leaves a diff and a report.
- Full suite must pass in the same session before it says "done", and it quotes the pass count.

## 6. Phases
| # | Deliverable | Done when |
|---|---|---|
| 1 | Install `@playwright/test`, Chromium, config, fixtures, `smoke.spec.ts` | `npm run test:e2e:smoke` is green from a clean checkout |
| 2 | Page object and the items, home and sharing specs | about 20 tests green, 3 consecutive runs, 0 flaky |
| 3 | `init-agents`, planner gap review, generate missing cases | planner plan and catalogue reconciled |
| 4 | `/e2e-fix` loop and guardrails; prove it by **seeding 2 deliberate breaks** (one renamed testid, one real app bug) | loop fixes the test bug and reports the app bug without masking it |
| 5 | (later) CI job, mobile viewport project, visual snapshots | optional |

## 7. Decisions to confirm
1. **Registry:** the browser download and `@playwright/test` come from the public npm and Playwright CDN (the project `.npmrc` already allows npm). OK?
2. **Browsers:** Chromium only for v1, or add WebKit (closest to Safari on your Mac)?
3. **Poll speed in tests:** keep 3s and a 6s timeout (zero app change), or add a `VITE_POLL_MS` override so sharing tests run in about 1s?
4. **Where the agent loop lives:** a project skill `/e2e-fix` (recommended), or a plain npm script that calls `claude -p`?

## 8. Progress log
| Phase | State | Notes |
|---|---|---|
| 1 | done | config, fixtures, page object, smoke on chromium + webkit |
| 2 | done | home, items, sharing, resilience specs |
| 3 | done | `e2e/scripts/init-agents.sh` generates `.claude/agents/playwright-test-*.md` + `.mcp.json` (with `-c e2e/playwright.config.ts`), seed spec uses our fixtures, healer gets ShopList guardrails (`e2e/agents/healer-guardrails.md`), gap review in `specs/shoplist-test-plan.md`, 11 gap tests in `edge-cases.spec.ts` |
| 4 | done | `/e2e-fix` skill (`.claude/skills/e2e-fix/SKILL.md`), `e2e/scripts/summarize-results.mjs` (failure table from `results.json`), `e2e/scripts/fingerprint.sh` (proves app code untouched). Proven once with two seeded breaks, see below |

### Phase 4 proof (single trial, 2026-12-16)
Seeded: (1) app renamed testid `add-submit` -> `add-button` (test bug), (2) server `DELETE .../checked` lost its `AND checked = 1` (app bug). Result: 30 failures (15 tests x 2 browsers). A fresh Sonnet subagent with no conversation context, given only the skill file:
| Break | Agent verdict | Outcome (verified independently afterwards) |
|---|---|---|
| testid rename | TEST BUG | fixed in `e2e/pages/ListPage.ts` + 2 lines in `items.spec.ts`; nothing else changed |
| clear-checked deletes everything | APP BUG | test left failing, API-level repro via `npm test`, exact fix suggested but not applied |
Fingerprint of app code identical before/after; final run 80 passed / 2 failed (the app bug). Afterwards everything was reverted and the baseline is 82 e2e + 20 API passing.
Caveats: n=1; the break types were simple; the agent hit no flaky or UNCLEAR cases.

### Usage
`/e2e-fix` in Claude Code (or: "run the e2e tests and fix what is broken"). Manual pieces: `npm run test:e2e`, `npm run test:e2e:summary`, `npm run test:e2e:report`.

### Using the agents (after restarting Claude Code in this folder, approve the `playwright-test` MCP server)
- Planner: "Use playwright-test-planner to explore the app (seed: e2e/specs/seed.spec.ts) and save a plan to specs/".
- Generator: "Use playwright-test-generator for scenario X from specs/<plan>.md".
- Healer: "Use playwright-test-healer to fix failing tests" (guardrails are appended to its prompt).
- After upgrading Playwright: `bash e2e/scripts/init-agents.sh` (regenerates and re-applies our changes).

### Phase 5 (2026-12-17): mobile, theme, visual, recent-lists
| Added | Detail |
|---|---|
| Projects | `mobile-chrome` (Pixel 7), `mobile-safari` (iPhone 14), `visual` (desktop Chromium, fixed viewport, reduced motion). Functional specs stay on `chromium` + `webkit`. |
| `mobile.spec.ts` (5) | touch flow, no sideways scroll, very long name/note, add form inside viewport, 24px touch targets |
| `theme.spec.ts` (4) | follows OS light/dark, WCAG AA text contrast (item name, note, quantity badge, progress text, share code) |
| `visual.spec.ts` (5) | home, list, list-empty in light/dark; share code masked. Update only by a human: `npm run test:visual:update` |
| `home.spec.ts` (+1) | recent lists newest first, capped at 10 (closes G7) |
| Bugs the new tests found (app) | note text contrast 3.99:1 (light), share-code and quantity-badge contrast 3.0:1 (light), long note overflowed the card and scrolled the page sideways |
| Fixes | `--muted` darker, new `--accent-ink` for accent text, `overflow-wrap: anywhere` on `.note` (all in `web/src/styles.css`) |
| Test bug found | recent-lists assertion used a substring that also matched "List 10" |
| NOT done | Linux visual baselines (CI pipeline added 2026-12-18; visual project excluded there) |

#### Known design debt (measured, not tested, needs a design decision)
Primary "Add" / "Create" / "Open" button text (#fffaf2 on the caramel gradient): light 3.84 at the left edge, 2.39 at the right; dark 2.12 / 1.62. Dark-brown text (#2a1d10) would give 4.1-6.6 (light) and 7.4-9.7 (dark) but changes the look.

### Phase 6 (2026-12-17): contract, concurrency, persistence, accessibility
See `TESTING.md` for the overview and the table of bugs found. Summary of additions:
- `contract/` workspace: JSON Schemas + derived TS types, used by server (validation + serialisation), web (types) and tests.
- `api` Playwright project (no browser): contract (52), concurrency (5), persistence (3), test-endpoint (2) specs; `e2e/support/server.ts` boots private servers (SIGTERM/SIGKILL restarts).
- `a11y.spec.ts`: axe WCAG 2.2 AA across 7 UI states x light/dark x 2 browsers.
- `edge-cases.spec.ts` + rapid-fire test, which exposed the add-form lost-submit bug (fixed: uncontrolled form).
- Mutation proof: renaming `Item.note` in the contract broke the web typecheck, 3 vitest tests and the e2e build; reverted, fingerprint identical.

### Phase 7 (2026-12-18): button contrast fixed
RESOLVED: the "Known design debt" above (primary buttons) is fixed: dark ink (#2a1d10) on a caramel gradient (light 4.93-7.43:1, dark 7.43-9.73:1); the gradient title now meets 3:1 at both stops. Guarded by `theme.spec.ts` "gradient contrast" tests that read the rendered gradient stops. While verifying, the visual suite itself was found too lenient (see TESTING.md, finding 11) and its budget tightened to 100 px.

### Phase 8 (2026-12-18): security layer
- Server: `@fastify/helmet` with strict CSP (no inline script/style), `no-store` on `/api/*`, global rate limit + failed-lookup limiter, 8 KiB body limit, 500 items per list, dependency audit gate with expiring allow-list (`security/`).
- Tests: 23 vitest security tests, 13 audit-gate tests, `specs/api/security.spec.ts` (29), `specs/api/ratelimit.spec.ts` (7, private servers), `specs/csp.spec.ts` (4 x 2 browsers).
- Shared e2e server runs `RATE_LIMIT=off`; `startServer({ env, serveWeb })` added for private servers.
- Mutation proofs recorded in `TESTING.md`. Full suite: 255 passed. `npm run test:security` runs the security specs.
