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
  - [x] **2A.1B-WP2B-1-R1** (2026-12-17) — Five independently identified WP2B-1 defects corrected (mock-only) — **COMPLETE — APPROVED BY CODEX INDEPENDENT REVIEW OF `9c187b9`**
    - **R1-01** malformed fixture UUIDs (9 movement IDs, 5 occurrence operation IDs with 14-char final groups) canonicalised; `UUID_PATTERN`/`isValidUuid()`/`UUID_COLUMNS`/`NULLABLE_UUID_COLUMNS` exports; integrity checks for canonical UUID formatting, `source_task_occurrence_id` same-household consistency; overlapping location names across households (`LOC.B_SHED` renamed, row count preserved at 39); malformed fixtures fail before the first migrator invocation
    - **R1-02** `VerificationGateError` mandatory stop: any failed recorded check throws before the repeatability migration invocation; baseline history revalidated before candidate 0001; regression tests assert actual migrator invocation counts for five failure classes
    - **R1-03** complete repeatability comparison: `captureAllRows` captures all 71 columns (63 baseline + 8 additive) on both sides; parameterised third-invocation mutation tests (interval, supply quantity/product/location, occurrence `household_id`, legacy field, history) all detect and exit 1, including the threshold 0→9 reproduction
    - **R1-04** ownership derivation reversal-safe: explicit `LEFT JOIN`; expectations derived only from `FIXTURES`, never from queried rows
    - **R1-05** strict additive-default verification: exact integer equality (no `Number()` coercion), coverage enforcement via expected ID sets, negative tests for null/missing/empty/wrong-type values and missing rows
    - 96 mocked regression tests (node:test) — 96/96 PASS, exit 0; mock-only: no live database, no Docker commands, no real migrations, no evidence writes
    - Remaining R2 items after R1: credential protection hardening, evidence file detail, application-record timestamp precision (corrected by R2A-02 — the earlier "journal timestamp precision" phrasing was inaccurate; the precision issue concerns PostgreSQL application-record timestamps during verification, not the Drizzle journal), catalog metadata coverage (corrected by R2A-03)
  - [x] **2A.1B-WP2B-1-R2A** (2026-12-17) — Three additional independent-review findings corrected (mock-only) — **COMPLETE, PENDING INDEPENDENT REVIEW**
    - **R2A-01** household fixture consistency: `checkFixtureIntegrity()` now validates that stock movement product/location belong to the movement household, that stock balance product and location belong to the same household, and that a populated shopping-line `product_id` belongs to the line's household (existing location-parent, receipt and occurrence-ownership checks preserved; permitted NULLs still accepted; malformed references produce failed checks, never exceptions). `insertFixtures` now reads the same `seams.fixtures` dataset that integrity validates — the override/validation inconsistency is removed. Production dataset unchanged at 39 records. Baseline reproduction confirmed the pre-correction code accepted cross-household shopping products and balances with zero failed checks.
    - **R2A-02** lossless PostgreSQL timestamp comparison: the installed pg OID 1114 parser collapses microsecond-distinct timestamps to one millisecond-precision Date (baseline reproduced: `.123001` and `.123999` identical). Capture queries now format every timestamp WITHOUT time zone column server-side via `to_char(col, 'YYYY-MM-DD HH24:MI:SS.US')` — six fractional decimals, no timezone conversion, SQL NULL preserved, identical representation on both sides, no global type-parser change, no schema/runtime change, no new dependency. Regression tests prove `.123001` vs `.123999` remain distinct through the production capture path, and that microsecond-only changes during legacy preservation and during repeatability are detected (gate stop / exit 1).
    - **R2A-03** candidate catalog metadata: new `checkCandidateCatalogMetadata()` enforces the exact 71-column (table, column) identity set (missing AND unexpected columns detected with unchanged count), the eight additive 0001 column definitions (type/length/default/nullability, confirmed against the preserved 0001 SQL and the WP2A Scenario A evidence inspected read-only), preserved legacy shape (`frequency` varchar(50) NOT NULL, legacy due_date/next_due_date/supply_requirement_id), absence of a premature `task_occurrences -> households` FK, and index-to-table associations (an index name on the wrong table fails). Failed catalog checks stop execution before the repeatability migration (regression-tested: invocation count 2). 0002/0003 not implemented.
    - 113 mocked regression tests (node:test) — 113/113 PASS, exit 0 (96 preserved + 17 new); mock-only: no live database, no Docker commands, no real migrations, no evidence writes
    - Remaining R2B items: credential protection hardening, evidence file detail; live upgrade verification remains WP2B-2, pending separate authorization
  - [x] **2A.1B-WP2B-1-R2B** (2026-12-17) — Credential protection and run-scoped upgrade evidence (mock-only) — **COMPLETE — PARTIALLY ACCEPTED BY CODEX INDEPENDENT REVIEW OF `04ff958`**
    - **R2B-01** timestamp identity coverage: `TIMESTAMP_COLUMNS.recurring_tasks` omitted `start_date`; the map now covers all 17 timestamp columns across the nine fixture tables, with a regression test deriving the expected map from the fixture definitions
    - **R2B-02** credential handling: empirically confirmed WHATWG `URL.password` returns the ENCODED form while `pg-connection-string` (pg 8.23.1) decodes exactly once — `registerPasswordFromUrl` now registers both variants; `upgradeConnectionProperties` fails closed with `MALFORMED_CREDENTIAL_ENCODING` on malformed percent-encoding; the `target-protection` positive control registers credential variants before any reporting path
    - **R2B-03** durable run-scoped evidence: new `wp2b-evidence.mjs` (unique run IDs, `wx` mkdir, atomic tmp+rename persist, RUNNING→PASS/FAIL, redaction on every serialization); the upgrade runner records observed data only — unreached phases never fabricated, interrupted runs stay RUNNING; evidence root `tools/migration-recovery/evidence-wp2b/<runId>/evidence.json`, separate from preserved WP2A `evidence/`; tests never create it
    - 140 mocked regression tests (node:test) — 140/140 PASS, exit 0 (113 preserved + 27 new in `tests/r2b-hardening.test.mjs`); mock-only: no live database, no Docker commands, no real migrations, no evidence writes
    - Remaining: WP2B-2 live upgrade verification (isolated 5435 target), pending separate authorization; `.gitignore` rule for `evidence-wp2b/` deferred (outside this assignment's permitted scope)
  - [x] **2A.1B-WP2B-1-R2B-R1** (2026-12-17) — Evidence finalization and serialization integrity (mock-only) — **COMPLETE, PENDING INDEPENDENT REVIEW**
    - Codex partially accepted WP2B-1-R2B (`04ff958`): core evidence architecture, timestamp coverage and the encoded-password correction accepted; confirmed 140/140 tests, encoded+decoded credential redaction in both dispatchers, 71 application columns / 39 synthetic records in successful evidence — all preserved
    - **R2B-R1-01** incorrect successful evidence: `scenarioUpgradeAll()` finalized PASS unconditionally — now ONE consistent success/failure decision (saved PASS requires all mandatory phases, zero failed recorded checks, successful persistence); `finalizePass` has a defensive fail-closed invariant (refuses PASS with failed checks or unreached planned stages); `finalizeFail` preserves collected checks; a failed repeatability comparison records the repeatability stage as the failure location; migration execution never retried. Baseline reproduced exit 1 + saved PASS evidence (threshold mutation) and discarded failed checks
    - **R2B-R1-02** unsafe structured serialization: whole-document redaction over the `JSON.stringify`'d text corrupted numeric JSON tokens (single-character numeric secret → unparseable evidence) and JSON escaping let quotation-mark/backslash secrets survive parsing — redaction now happens at the recorded-VALUE boundary (string values only) before serialization; numeric/boolean/null types, keys and structural fields preserved exactly
    - **R2B-R1-03** regression invariant: absence assertion for `evidence-wp2b/` replaced with a non-modification invariant (recursive before/after snapshots including nested run directories, valid whether the root is absent or legitimately populated); the snapshot helper is tested against synthetic pre-existing evidence in an isolated temp directory
    - **R2B-R1-04** target protection: the command is now configuration-validation-only (console reporting, zero filesystem mutation) so the preserved `evidence/wp2b-target-protection.json` can never be overwritten by a future execution; the 19-check rejection/positive-control matrix is unchanged; README live-run procedure corrected (command ordering target-protection → preflight → all, filtered Docker inspection that never dumps `Config.Env`, both credential env settings, populated targets never reset, no routine `down -v` — destructive removal requires separate explicit product-owner approval, live evidence preserved for independent review)
    - 151 mocked regression tests (node:test) — 151/151 PASS, exit 0 (140 preserved + 11 new in `tests/r2b-hardening.test.mjs`); mock-only: no live database, no Docker commands, no real migrations, no production evidence writes
    - Observation recorded for WP2B-2: the installed Drizzle migrator decides pending migrations solely by `created_at` ordering (never compares hashes) — no dependency change made
    - Remaining: WP2B-2 live upgrade verification (isolated 5435 target), pending separate authorization; `.gitignore` rule for `evidence-wp2b/` deferred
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
