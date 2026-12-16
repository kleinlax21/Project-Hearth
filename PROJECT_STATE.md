# Project State — Hearth

## Current Status

- **Branch:** `stage-2a-maintenance-inventory`
- **Most recent verified commit:** `c4d6fd7` — wip(stage2a): preserve maintenance and dashboard implementation
- **Previous baseline (Stage 1):** `77c8528` — docs: mark Stage 1 complete with verified results
- **Current ticket:** Stage 2A.1A — Database connection and test isolation
- **Last updated:** 2026-12-16

## Work Log

| Date | Ticket | Status | Notes |
|---|---|---|---|
| 2026-12-16 | Stage 0 | Verified | Read-only preflight complete |
| 2026-12-16 | T001-T008 | Verified | Stage 1 complete — all gates passed |
| 2026-12-16 | Stage 2A.0 | **Complete** | Recovery and checkpoint — two commits preserved |
| 2026-12-16 | Stage 2A.1A | **Complete** | Database isolation and config tests — this assignment |\n| 2026-12-16 | Stage 2A.1A-R1 | **Complete** | Independent review corrections: eliminated config cache, added comprehensive URL validation, added 18 regression tests |

## Policy Updates

| Date | Update | Details |
|---|---|---|
| 2026-12-16 | Standing escalation policy | Added "Debugging and independent review" section to AGENTS.md; added "Session Start Protocol" to .clinerules/hearth.md; updated Hearth-Master-Directive.md to reference AGENTS.md policy |
| 2026-12-16 | Context management policy | Added persistent context management policy to AGENTS.md (see below) |

## Stage 2A Implementation Inventory

### Committed Checkpoint: `c4d6fd7`

**16 files changed, 1053 insertions, 112 deletions**

### Database Layer

| File | Changes | Purpose |
|---|---|---|
| `packages/db/src/schema.ts` | Added `threshold` to stockBalances; added `recurringTasks` table with intervalDays, startMode, startDate, supplyProductId, supplyLocationId, supplyQuantity; added `taskOccurrences` table with household_id FK | Schema for maintenance tasks and stock thresholds |
| `packages/db/src/seed.ts` | Changed filter category from 'HVAC' to 'Home Maintenance'; added two seeded recurring tasks (filter + vacuum) | Seed data for Stage 2A workflows |
| `packages/db/migrations/0001_thick_captain_flint.sql` | New migration: threshold column, recurring task fields, task_occurrences household_id, FKs, indexes | Migration for Stage 2A schema changes |
| `packages/db/migrations/meta/_journal.json` | Updated migration journal | Metadata sync |

### API Layer

| File | Changes | Purpose |
|---|---|---|
| `apps/api/src/routes.ts` | Added `completeOccurrence` (transactional: complete + deduct stock + create next occurrence); `createTask`; `tasks` list; `today` overview with metrics; household selection via `getActiveHousehold` | Core Stage 2A business logic |
| `apps/api/src/routes.stage2a.test.ts` | New file (92 lines): 5 tests — task list, today metrics, completion with stock deduction, idempotency, vacuum no-stock deduction, task creation | Stage 2A automated tests |
| `apps/api/src/routes.test.ts` | Updated category assertion from 'HVAC' to 'Home Maintenance' | Sync with seed data change |

### Shared Layer

| File | Changes | Purpose |
|---|---|---|
| `packages/shared/src/schemas.ts` | Added `threshold` field to StockBalanceSchema | Runtime validation alignment |
| `packages/shared/src/types.ts` | Updated types to match schema changes | Type alignment |

### Frontend Layer

| File | Changes | Purpose |
|---|---|---|
| `apps/web/src/App.tsx` | Added useParams, TodayPage import, Today route, dark theme toggle, maintenance status badge | Navigation + dark theme support |
| `apps/web/src/pages/TodayPage.tsx` | New page (155 lines): today's tasks, overdue, inventory health, maintenance health | Stage 2A touch workflow |
| `apps/web/src/pages/InventoryPage.tsx` | Added threshold display, low-stock indicator, category filter | Enhanced inventory view |
| `apps/web/src/app.css` | Added dark theme variables, maintenance/low-stock styles, threshold display | Dark theme + visual indicators |
| `apps/web/src/index.css` | Minor CSS updates | Base style adjustments |
| `apps/web/index.html` | Added `color-scheme: dark` | Dark mode support |
| `apps/web/vite.config.ts` | Minor config update | Build alignment |

### Completed Functionality

1. **Recurring task model** — Schema, migration, seed data, API CRUD
2. **Task completion with stock deduction** — Transactional: complete occurrence → deduct stock → create next occurrence
3. **Vacuuming without supply** — Tasks without supplyProductId produce no stock movement
4. **Idempotency** — operation_id uniqueness on stock_movements prevents duplicate deductions
5. **Today overview API** — Returns todayDue, overdue, inventoryHealth%, maintenanceHealth%
6. **Today page** — Mobile UI showing today's tasks, overdue items, health metrics
7. **Inventory enhancements** — Threshold display, low-stock indicator, category filter
8. **Dark theme** — Full dark mode support with warm neutral + sage accent palette
9. **Task creation API** — POST /api/tasks for ad-hoc maintenance tasks

### Partially Implemented / Needs Verification

1. **Shopping list workflow** — Schema and API not yet implemented (planned for 2A.3)
2. **Purchase receipt** — Not implemented (planned for 2A.3)
3. **Stock reconciliation UI** — Insufficient stock error returned from API but no UI flow yet
4. **Month-end / leap day recurrence** — Logic present but not tested

## Independent Review Findings (Pending Investigation)

1. **Database isolation:** FIXED in Stage 2A.1A — centralized `dbConfig.ts` with `NODE_ENV=test` enforcement. Tests no longer fall back to dev DB.

2. **Migration timestamp ordering:** The new migration `0001_thick_captain_flint.sql` timestamp may precede the previous migration timestamp in `_journal.json`, potentially preventing correct upgrade execution. This needs verification against `0000_mean_spectrum.sql`.

3. **Household selection:** `getActiveHousehold()` uses `.limit(1)` which returns the first available household. There is no explicit server-side household selection mechanism (e.g., session token, header-based selection). This is acceptable for single-household dev but will need addressing for multi-household support.

## Known Errors and Failed Approaches

- **drizzle-orm version compatibility:** drizzle-orm 0.45.4 aligned; earlier attempts with 0.41.0 failed on references() FK constraints; 0.38.0 failed on `.neq()` partial index syntax.
- **Node.js v26 ESM resolution (resolved):** The earlier Vite/Vitest dependency failure was caused by an incomplete dependency installation (missing tinyglobby ESM file), not Node.js v26 itself. A clean installation resolved the issue. API tests pass on Node.js v26. Web build works.

## Outstanding Architectural Concerns

1. **Balance derivation:** The `today` endpoint calculates inventoryHealthPct by comparing quantity > threshold, but the architecture directive requires deriving balances from signed movements, not cached columns. The current `stock_balances.quantity` is a cached column that gets updated on movements. This is a known shortcut that should be reconciled.
2. **Household boundary enforcement:** The `getActiveHousehold()` shortcut bypasses proper household scoping. All queries should be explicitly household-filtered via session context.
3. **Migration journal integrity:** The 0001 migration's position in the journal needs verification before deployment to ensure correct sequential execution.
4. **TS18046 pre-existing error (Stage 2A.2):** `apps/api/src/routes.ts:233` — `'req.params' is of type 'unknown'`. This predates the current assignment and is recorded as a separate ticket. Do not expand Stage 2A.1A into maintenance route implementation.

## Recommended Next Actions

1. **2A.1A** — Database isolation and config tests — **COMPLETE**
2. **2A.1A-R1** — Independent review corrections — **COMPLETE**
3. **2A.1B** — Verify migration journal integrity (0001 vs 0000 timestamp ordering)
4. **2A.2** — Add maintenance scheduling tests (month-end, leap day edge cases) + fix TS18046
5. **2A.3** — Implement shopping list and purchase receipt workflows
6. **2A.4** — Complete dashboard category filtering and reconciliation UI
7. **2A.5** — Dark theme QA on mobile devices
8. **2A.6** — End-to-end verification of the complete maintenance workflow

## Blockers

- **Stage 2A.1B:** Migration journal timestamp ordering needs verification before deployment (0001 may precede 0000)
- **Stage 2A.1C:** Active household selection uses arbitrary first record — needs explicit server-side selection
- **Web tests:** No test files yet for the frontend. Could add Vitest tests for InventoryList error/retry behavior.

## Deferred Work

- Stage 3: Galaxy, offline use and reminders
- Stage 4: Future Features (deferred)

## Failed Approaches

- **drizzle-kit migrate/push:** Failed due to version mismatch between installed drizzle-orm and drizzle-kit. Error: "please install required packages: 'drizzle-orm'".
- **Direct references() with drizzle-orm 0.41.0:** Failed with `TypeError: ref2 is not a function` during `extractTablesRelationalConfig`.
- **Downgrading to drizzle-orm 0.38.0:** Failed with `TypeError: t.barcode.neq is not a function` on `.where()` clause for partial index.
- **Removing all FK constraints:** Worked for schema parsing but weakens database integrity. Not acceptable.
- **Chasing @vitest/pretty-format → rollup → fdir → tinyglobby:** Each missing package revealed another. Root cause is Node.js v26 ESM resolution incompatibility with vitest/vite transitive deps.

## Temporary Files (should not be committed)

- `npm_install.log` — npm debug output
- `api_stderr.log` — API stderr (stale)
- `api_stdout.log` — API stdout (stale)
- `api2_stderr.log` — API stderr (stale)
- `api2_stdout.log` — API stdout (stale)