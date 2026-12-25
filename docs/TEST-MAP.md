# How the tests are structured

A visual map of the test suite. GitHub renders the diagrams below. For a styled one-page version, open [`docs/showcase/index.html`](showcase/index.html).

## 1. What each test layer touches

Wider coverage means a slower, less precise test. Narrow layers are fast and pinpoint the fault.

```mermaid
flowchart LR
  subgraph APP[The app]
    direction LR
    UI["Browser UI<br/>React"] --> HTTP["HTTP boundary<br/>/api/*"] --> SRV["Server logic<br/>Fastify"] --> DB[("SQLite file<br/>items + photos")]
  end
  C["contract/<br/>one set of JSON Schemas"] -. types .-> UI
  C -. validates .-> SRV

  T1["vitest, in-process<br/><b>101</b>"] --> SRV
  T2["API specs, real HTTP<br/><b>136</b>"] --> HTTP
  T3["Crash + persistence<br/>kill -9, restart<br/><b>4</b>"] --> HTTP
  T3 -. reads .-> DB
  T4["Browser flows, a11y, mobile<br/>Chromium, WebKit, Pixel 7, iPhone 14<br/><b>104 + 104 + 12</b>"] --> UI
  T5["Browser security (CSP)<br/><b>5 + 5</b>"] --> UI
  T6["Visual regression<br/><b>7</b>"] --> UI
  T7["Dependency audit gate<br/><b>13</b>"] -. checks packages of .-> APP
```

| Layer | Runs against | What it proves | Tests |
|---|---|---|---|
| vitest | server code, in-memory DB | rules: units, decimals, photo checks, limits, headers, database upgrade | 101 |
| API specs | the real server over HTTP | every status code and body matches the schemas; upload safety; isolation between lists | 136 |
| Crash + persistence | its own server, killed with `SIGKILL` | data and photos survive; ids are never reused | 4 |
| Browser flows | Chromium + WebKit (+ phones) | real user journeys, two people sharing, accessibility, contrast | 104 + 104 + 12 |
| Browser security | Chromium + WebKit | strict CSP, no violations, injected script blocked | 5 + 5 |
| Visual regression | Chromium, macOS + Linux baselines | the look has not changed by accident | 7 |
| Dependency audit | `npm audit` | no unaccepted high or critical advisories | 13 |

## 2. How a change is verified

```mermaid
flowchart LR
  A["1. Change the contract<br/>types break where code drifts"] --> B["2. Write tests first<br/>vitest + real-HTTP specs"]
  B --> C["3. Implement<br/>server, then UI"]
  C --> D["4. Browser specs<br/>flows, a11y, mobile, visual"]
  D --> E["5. Prove tests can fail<br/>break the app on purpose"]
  E --> F["6. Push: CI on Linux<br/>typecheck, vitest, audit, Playwright"]
  F --> G["7. Baselines workflow<br/>a human reviews new screenshots"]
  G --> H(["Green on Linux"])
```

Step 5 is what keeps the suite honest. For the photo feature, six deliberate breaks (no content check, photo not scoped to its list, no photo cap, `pcs` accepting fractions, constant cache key, wrong cache header) each turned specific tests red.

## 3. The agent loop

```mermaid
flowchart LR
  R["Run the suite<br/>/e2e-fix"] --> K{"Classify<br/>each failure"}
  K -->|test bug| T["Fix the test<br/>only under e2e/<br/>no loosened asserts, no sleeps"]
  K -->|app bug| P["Report it, leave it failing<br/>trace + repro for a human"]
  K -->|flaky| F["Repeat x5<br/>wait on an event, no blanket retry"]
  T --> V["Rerun, then prove app code<br/>is unchanged by fingerprint"]
  F --> V
  P --> V
```

It never updates screenshots, never skips a test, and stops after three fix rounds.

## 4. Folder map

```
contract/   shared JSON Schemas and limits (single source of truth)
server/     Fastify API + SQLite   test/  vitest (101)
web/        React app
e2e/        Playwright
  specs/              browser specs: flows, a11y, theme, mobile, visual, CSP, units, photos
  specs/api/          no-browser specs: contract, security, rate limits, photos, persistence
  support/            private-server launcher, image generator
security/   dependency audit gate + expiring allow-list
.github/    CI, and the manual workflow that generates Linux visual baselines
```
