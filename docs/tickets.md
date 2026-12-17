# Hearth — Ticket Backlog

Prioritized backlog organized by stage.

## Stage 1: Foundation and First Executable Proof

- [x] **T001** — Workspace scaffold and monorepo setup
- [x] **T002** — Docker Compose with dev/test PostgreSQL
- [x] **T003** — Drizzle schema and migration (core tables)
- [x] **T004** — Fastify API with health endpoint
- [x] **T005** — Mobile-first PWA with design system
- [x] **T006** — Database-backed inventory page
- [x] **T007** — Automated round-trip test
- [x] **T008** — Seed data and verification script

## Stage 2: First Useful Household Workflow

- [x] **2A.0** — Recovery and checkpoint (preserve existing Stage 2A work)
- [x] **2A.1A** — Database connection and test isolation — **COMPLETE**
  - Centralized `dbConfig.ts` with environment-aware URL selection
  - `NODE_ENV=test` enforcement with parsed database name validation
  - Configuration tests: 16 test cases covering all environments
- [x] **2A.1A-R1** — Independent review corrections — **COMPLETE**
  - Eliminated module-level configuration cache (prevents env-switching defects)
  - Replaced regex URL parsing with proper `URL` constructor validation
  - Comprehensive test URL validation: protocol, hostname, port, database name, override params
  - Added `verifyDatabaseTarget()` for pre-mutation safety checks
  - Added 18 regression tests for validation cases
  - Updated drizzle.config.ts and seed.ts to use centralized validation
  - Fixed dbConfig.test.ts test inputs for new validation behavior
- [ ] **2A.1B** — Migration journal integrity (recovery strategy: Option C)
  - [x] **2A.1B-WP1** (2026-12-16) — Isolated additive candidate generation — **COMPLETE, CANDIDATE ONLY**
    - Isolated workspace `tools/migration-recovery/` with its own config, intermediate schema, baseline-only journal
    - Copied baseline 0000 SQL/snapshot verified byte-identical via SHA-256
    - Candidate `0001_additive_stage2a.sql` + `0001_snapshot.json` generated with installed Drizzle Kit 0.31.11
    - Second generation run: no schema changes, no new artifacts (idempotent)
    - **No database execution performed** — this is a generation/static-inspection result only
    - Pending independent review before WP2 (disposable-database execution, scenarios A–E)
  - [x] **2A.1B-WP2A** (2026-12-16) — Isolated database verification — **VERIFIED — RESULTS ACCEPTED BY INDEPENDENT REVIEW**
    - Scenario D (target protection): PASS 14/14 — config-validation rejections for ports 5432/5433, wrong DB names, missing config, non-loopback hosts, override params; no connections attempted
    - Scenario A (fresh installation): PASS 24/24 — 9 tables, 2 history entries with correct order/hashes, 16 FKs, 14 explicit indexes, candidate columns verified against PostgreSQL catalog
    - Scenario C (repeatability): PASS 8/8 — second migrate() run applied nothing; history and schema metadata unchanged
    - Executed exclusively against authorized disposable target `hearth-migration-test` (127.0.0.1:5434); tooling in `tools/migration-recovery/` (target-guard.mjs, run-verification.mjs)
  - [x] **2A.1B-WP2A-R1** (2026-12-16) — Verification runner fail-closed correction — **COMPLETE — ACCEPTED VIA INDEPENDENT REVIEW OF 8dc5663**
    - Mandatory safety preconditions (identity, empty database, migration history with hashes/order) now throw and prevent migration execution; post-execution assertions remain collected
    - Identity + precondition verification on the same pool as migration execution; combined `all` stops after any failed scenario; pools released on failure
    - 15 mocked regression tests (node:test) — 15/15 PASS; no database contacted, no Docker containers touched, no real migrations executed
  - [x] **2A.1B-WP2A-R2** (2026-12-16) — Physical connection consistency + combined failure handling — **COMPLETE — ACCEPTED BY INDEPENDENT REVIEW**
    - Mutating scenarios A/C now use explicit dedicated `PoolClient` checkout (`pool.connect()`): identity, preconditions, migration (`drizzle(client)`) and catalog inspection share one physical connection; client released in `finally`, pool ended after release on all paths
    - `runCombined` stops on throw, explicit false return/resolve, or failed checks; undefined returns remain success-compatible
    - 23 mocked regression tests (node:test) — 23/23 PASS; no live database, no Docker commands, no real migrations
  - [x] **2A.1B-WP2A-R3** (2026-12-16) — CLI exit-status correction + falsy rejection handling — **COMPLETE, PENDING INDEPENDENT REVIEW**
    - Independently reproduced defects corrected: **R3-01** standalone `migrate`/`repeat` assigned `ok = await scenarioA()` (scenarios return undefined on success) so successful commands reported RESULT: FAIL / exit 1; **R3-02** `runCombined` tested the caught value's truthiness, so falsy thrown/rejected values (null, undefined, false, 0, '') were treated as success and later steps ran
    - Dispatch extracted to exported `executeCommand()` (the real `main()` entry point uses its returned exit status: 0 success / 1 failure / 2 invalid command); single success contract via exported `isFailure()` (only explicit false fails; undefined/true succeed), used by both standalone dispatch and `runCombined`
    - `runCombined` now tracks exception occurrence independently of the thrown value (sentinel boolean); any thrown/rejected value stops combined execution
    - Injectable seams (`configureSeams`/`resetSeams`: pool factory, evidence directory) let mocked tests exercise the REAL dispatch, result handling, connection management and scenario implementations — including real installed Drizzle `migrate()` against a mocked client; exact `db.$client` identity proven for scenarios A and C; evidence writes suppressed in tests
    - 45 mocked regression tests (node:test) — 45/45 PASS, exit 0; mock-only assignment: no live database, no Docker commands, no real migrations, no evidence writes
    - WP2A migration results and the R2 dedicated-client/explicit-false corrections are independently accepted; R3 itself is not independently approved
  - [x] **2A.1B-WP2B-1** (2026-12-17) — Isolated existing-household UPGRADE verification workflow prepared (mock-only) — **COMPLETE, PENDING INDEPENDENT REVIEW**
    - New tooling in `tools/migration-recovery/`: `upgrade-target-guard.mjs` (fail-closed port-5435 guard: loopback-only, exact database/user, no override params, never falls back to dev/test/WP2A targets), `fixtures.mjs` (deterministic two-household synthetic fixtures with stable UUIDs, explicit baseline columns, pure integrity checks), `run-upgrade-verification.mjs` (upgrade runner: mandatory preconditions on one dedicated physical client, baseline-only phase via byte-identical 0000 copy + derived single-entry journal, transactional fixture insertion, before/after capture of ALL original rows, upgrade via installed Drizzle migrator, additive-defaults/ownership-derivation/catalog-shape verification, repeatability pass), `safe-report.mjs` (credential redaction shared by both runners)
    - New isolated target definition `docker-compose.migration-upgrade-test.yml` (explicit project name, loopback-only 127.0.0.1:5435, env-var credentials with no fallback); NOT started in this assignment
    - Independent-review finding corrected in `run-verification.mjs`: error reporting now delegates to `safe-report.mjs` redaction (previously a synthetic connection error message exposed its credential-bearing URL)
    - 73 mocked regression tests (node:test) — 73/73 PASS (45 pre-existing preserved + 28 new in `tests/upgrade-verification.test.mjs`); mock-only assignment: no live database, no Docker commands, no real migrations, no evidence writes from tests
    - Live execution of the upgrade workflow against the disposable 5435 target remains **WP2B-2**, pending separate authorization
- [x] **2A.1B-WP2B-1-R1** (2026-12-17) — Five independently identified WP2B-1 defects corrected (mock-only) — **COMPLETE, PENDING INDEPENDENT REVIEW**
    - **R1-01** malformed fixture UUIDs (9 movement IDs, 5 occurrence operation IDs with 14-char final groups) canonicalised; `UUID_PATTERN`/`isValidUuid()`/`UUID_COLUMNS`/`NULLABLE_UUID_COLUMNS` exports; integrity checks for canonical UUID formatting, `source_task_occurrence_id` same-household consistency; overlapping location names across households (`LOC.B_SHED` renamed, row count preserved at 39); malformed fixtures fail before the first migrator invocation
    - **R1-02** `VerificationGateError` mandatory stop: any failed recorded check throws before the repeatability migration invocation; baseline history revalidated before candidate 0001; regression tests assert actual migrator invocation counts for five failure classes
    - **R1-03** complete repeatability comparison: `captureAllRows` captures all 71 columns (63 baseline + 8 additive) on both sides; parameterised third-invocation mutation tests (interval, supply quantity/product/location, occurrence `household_id`, legacy field, history) all detect and exit 1, including the threshold 0→9 reproduction
    - **R1-04** ownership derivation reversal-safe: explicit `LEFT JOIN`; expectations derived only from `FIXTURES`, never from queried rows
    - **R1-05** strict additive-default verification: exact integer equality (no `Number()` coercion), coverage enforcement via expected ID sets, negative tests for null/missing/empty/wrong-type values and missing rows
    - 96 mocked regression tests (node:test) — 96/96 PASS, exit 0; mock-only: no live database, no Docker commands, no real migrations, no evidence writes
    - Remaining R2 items: credential protection hardening, evidence file detail, journal timestamp precision, catalog metadata coverage
  - [ ] **2A.1B-WP2B-2** (future assignment) — Live upgrade verification against isolated 5435 target; remaining scenarios
  - Verify migration journal timestamp ordering between 0000 and 0001 (active-journal timestamp fix remains uncommitted in working tree by assignment instruction)
  - Confirm migration can execute sequentially on clean database
- [ ] **2A.1C** — Active household selection
  - Replace `getActiveHousehold()` first-record shortcut with explicit selection
  - Add session/header-based household context
- [ ] **2A.2** — Maintenance scheduling + TS18046 fix
  - Test month-end recurrence edge cases
  - Test leap day recurrence edge cases
  - Verify intervalDays calculation for all frequency modes
  - Fix TS18046: `req.params` is of type 'unknown' at routes.ts:233 (pre-existing)
- [ ] **2A.3** — Inventory deduction and transaction integrity
  - Verify stock deduction amounts match supplyQuantity exactly
  - Implement shopping list workflow (schema, API, UI)
  - Implement purchase receipt workflow
  - Test rollback on insufficient stock
- [ ] **2A.4** — Dashboard and category filtering
  - Complete Today page category filtering
  - Implement stock reconciliation UI flow
  - Verify inventoryHealth and maintenanceHealth calculations
- [ ] **2A.5** — Dark theme and mobile usability
  - Dark theme QA on Galaxy device
  - Verify touch targets meet minimum 44px
  - Verify safe area insets on notched devices
- [ ] **2A.6** — End-to-end verification
  - Complete maintenance workflow: task → complete → deduct → next occurrence
  - Verify idempotent completion under race conditions
  - Verify vacuuming task produces no stock movement
  - Full mobile browser flow test

## Stage 3: Galaxy, Offline Use, and Reminders

- [ ] **T020** — PWA shell and IndexedDB cache layer
- [ ] **T021** — Pending actions queue and replay
- [ ] **T022** — Conflict detection and resolution UI
- [ ] **T023** — Web Push for reminders
- [ ] **T024** — Barcode camera entry
- [ ] **T025** — Private Tailscale HTTPS access
- [ ] **T026** — Backup and restore instructions

## Stage 4: Future Features (Deferred)

- [ ] **T300** — Monthly vacuuming / preventive maintenance
- [ ] **T301** — Warranty and manual tracking
- [ ] **T302** — Receipt OCR
- [ ] **T303** — Voice and typed requests
- [ ] **T304** — Home Assistant integration
- [ ] **T305** — Local speech recognition
- [ ] **T306** — Calendar and birthdays
- [ ] **T307** — Vehicle upkeep
- [ ] **T308** — Workout and nutrition tracking
- [ ] **T309** — Multi-household support
