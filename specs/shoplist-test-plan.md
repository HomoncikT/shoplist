# ShopList test plan (gap review)

Format follows Playwright's planner output. Seed: `e2e/specs/seed.spec.ts`.
Reviewed by hand against the app's features because the planner agent needs a Claude Code restart to load.
Re-run the planner in a fresh session to cross-check (see docs/playwright-plan.md, section 5).

## Coverage map
| Feature | Covered by | Status |
|---|---|---|
| Create list (default / custom name) | home.spec | covered |
| Join by code (valid, lowercase, spaces, unknown, empty) | home.spec | covered |
| Recent lists (show, reopen) | home.spec | covered; ordering not covered (gap G7) |
| Add item (qty, note, defaults, blank, limits, form reset) | items.spec | covered |
| Check / uncheck, progress, counts | items.spec, smoke | covered |
| Rename: Enter, Escape | items.spec | covered |
| Delete, clear checked, empty state, reload persistence | items.spec | covered |
| Two-user sync add / check / delete | sharing.spec | covered |
| Deep link, case-insensitive link, not-found, copy link | sharing.spec | covered |
| Server error banner, recovery, poll failure, keyboard, roles | resilience.spec | covered |

## Gaps (added in `e2e/specs/edge-cases.spec.ts`)
| ID | Scenario | Test |
|---|---|---|
| G1 | Names are trimmed on add | item names are trimmed |
| G2 | Duplicate names allowed | duplicate names are allowed |
| G3 | Add order preserved | items keep the order they were added in |
| G4 | Unicode / emoji round-trip | unicode and emoji names round-trip |
| G5 | HTML/script injection rendered as text (XSS) | HTML in a name is shown as text |
| G6 | Rename: empty reverts, blur saves, works on checked items, syncs to other user | renaming (4 tests) |
| G8 | Stale view: deleting an already-deleted item | ends with it gone |

## Known gaps, deferred
| ID | Scenario | Why deferred |
|---|---|---|
| G7 | Recent lists ordering (most recent first, max 10) | cheap, but wants a localStorage seeding helper; do with Phase 5 |
| G9 | Mobile viewport layout | Phase 5 (extra project) |
| G10 | Dark mode / visual snapshots | Phase 5 (visual regression) |
| G11 | Name length 100 / note length 200 limits | `fill()` bypasses `maxlength`; needs `pressSequentially` (slow); API-level covered by vitest |
| G12 | Concurrent edits to the same item (last write wins) | needs a product decision on expected behaviour |

## Observations for the owner (not tests)
- (From reading the code, not asserted by a test.) Deleting an item that another person already deleted should show a red "Item not found" banner. Idempotent delete (treat 404 as success) would be friendlier.

## Open flake watch
| Test | Seen | Evidence | Status |
|---|---|---|---|
| edge cases > duplicate names are allowed (webkit) | 1 failure in ~1,100 runs (second "Milk" never appeared, form was empty, no error banner, 7s timeout) | not reproduced in 60 isolated runs or 328 runs at 10 workers; no trace was captured | UNEXPLAINED. Could be a lost submit in the app or a test race. Config now keeps traces on failure; if it recurs, inspect the trace before changing anything |
