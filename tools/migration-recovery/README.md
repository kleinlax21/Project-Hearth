# Migration Recovery Workspace — Stage 2A.1B-WP1 (Isolated)

**Purpose:** Isolated, additive generation of candidate migration `0001` under
the approved recovery strategy **Option C** (isolated reconstruction of the
migration history while preserving existing databases and the original Stage 1
baseline). This workspace is **not** wired into the active application:

- The active migration directory `packages/db/migrations/` is untouched.
- The active schema `packages/db/src/schema.ts` is untouched.
- The active config `packages/db/drizzle.config.ts` is untouched.
- No database connection is required or used; `drizzle-kit generate` is
  file-based only. No migrations are executed here.

## Contents

| Path | Role |
|---|---|
| `schema.ts` | Isolated intermediate schema: original Stage 1 baseline + additive Stage 2A fields only |
| `drizzle.config.ts` | Isolated Drizzle Kit config (no `dbCredentials`; generate does not connect) |
| `migrations/0000_mean_spectrum.sql` | Byte-for-byte copy of the preserved Stage 1 baseline SQL |
| `migrations/meta/0000_snapshot.json` | Byte-for-byte copy of the preserved Stage 1 baseline snapshot |
| `migrations/meta/_journal.json` | Baseline-only journal containing only the original `0000_mean_spectrum` entry |

The manually authored `packages/db/migrations/0001_thick_captain_flint.sql` is
deliberately **excluded** from this workspace's generation baseline.

## Intended eventual sequence (not all generated here)

```
0000 — preserved Stage 1 baseline (copied here, unchanged)
0001 — safe additive schema changes (this workspace generates the candidate)
0002 — controlled household ownership backfill (future assignment; use the
       supported `drizzle-kit generate --custom` mechanism — correction recorded
       in PROJECT_STATE.md; the flag exists in installed Drizzle Kit 0.31.11)
0003 — final constraints and integrity enforcement (future assignment)
```

## Generation command

Run from this directory (`tools/migration-recovery/`):

```powershell
node ..\..\node_modules\drizzle-kit\bin.cjs generate --config drizzle.config.ts --name additive_stage2a
```

Installed tooling: drizzle-kit 0.31.11, drizzle-orm 0.45.4 (workspace root
`node_modules`, hoisted). No dependency changes were made.

## Intermediate schema divergences (deliberate)

Relative to the active app schema, the isolated intermediate schema:

1. Keeps `recurring_tasks.frequency` as `varchar(50)` (baseline type). The
   active app schema declares `varchar(20)` — recorded as drift for later
   reconciliation, not corrected here.
2. Keeps baseline legacy columns `recurring_tasks.due_date`,
   `next_due_date`, `supply_requirement_id` (preserved; removal deferred).
3. Declares the baseline self-FK `locations_parent_id_fk` explicitly so
   generation cannot drop it. The active app schema omits it — recorded as
   drift.
4. Declares `task_occurrences.household_id` as **nullable** (transitional
   state pending the 0002 backfill). The active schema declares it NOT NULL.

## Verification performed

- SHA-256 of copied baseline SQL/snapshot matched the originals (see
  PROJECT_STATE.md Stage 2A.1B-WP1 record).
- Generated candidate SQL statically inspected for destructive changes.
- Second generation run confirmed no further differences and no new artifacts.

## Status

Candidate artifacts generated here are **candidates only**. They are not active
application migrations and have not been executed against any database.

---

# Stage 2A.1B-WP2A — Isolated Database Verification (Fresh Install + Repeatability)

**Date:** 2026-12-16 · **Status:** WP2A **verified — results accepted by independent review** (review of `8dc5663`)
Scenarios executed: D (target protection), A (fresh installation), C (repeatability).
Scenarios B (upgrade with existing data) and E remain for authorized assignments.

## Verification tooling

| File | Role |
|---|---|
| `target-guard.mjs` | Fail-closed configuration validation for the authorized isolated target. Validation only — never opens a connection, never prints credentials. |
| `run-verification.mjs` | Verification runner with subcommands: `target-protection` (Scenario D), `preflight`, `migrate` (Scenario A), `assert-fresh`, `repeat` (Scenario C), `inspect`, `all`. |
| `evidence/*.json` | Generated evidence snapshots (regenerable; intentionally not committed). |

## Authorized target

Exclusively `hearth-migration-test` — 127.0.0.1:5434 (host), database
`hearth_migration_test`, user `hearth`, PostgreSQL 16, anonymous Docker volume
storage (isolated from dev/test containers). The runner fails closed unless
`HEARTH_MIGRATION_TEST_URL` passes `target-guard.mjs` validation: loopback-only
host (exactly 127.0.0.1), port 5434, exact database and user, non-empty
password, and no query parameters (override params are rejected). Ports 5432 /
5433, incorrect database names, missing configuration, non-loopback destinations
and override parameters are all rejected by configuration validation without any
connection attempt.

## Reproducible execution

Start the disposable container (already running; healthy):

```powershell
docker compose -f docker-compose.migration-test.yml up -d --wait
```

Supply the target via environment variable (credentials are never logged):

```powershell
$env:HEARTH_MIGRATION_TEST_URL = 'postgresql://hearth:<password>@127.0.0.1:5434/hearth_migration_test'
```

Run the scenarios (D before A/C, per assignment):

```powershell
node tools\migration-recovery\run-verification.mjs target-protection   # Scenario D
node tools\migration-recovery\run-verification.mjs migrate              # Scenario A (fails closed unless DB empty)
node tools\migration-recovery\run-verification.mjs repeat               # Scenario C
node tools\migration-recovery\run-verification.mjs inspect              # read-only catalog dump
```

The migration mechanism is the installed Drizzle ORM runtime migrator
(`drizzle-orm/node-postgres/migrator`, drizzle-orm 0.45.4) reading
`tools/migration-recovery/migrations/` and its journal; Drizzle records history
in `drizzle.__drizzle_migrations` (hash + created_at). No psql application was
used as a substitute.

## WP2A results (2026-12-16)

- **Scenario D — PASS (14/14):** 13 rejection cases (ports 5432/5433, wrong
  database names, missing/empty config, non-loopback hosts, override params,
  garbage input, wrong user, missing password) plus positive control.
- **Scenario A — PASS (24/24):** exactly 9 application tables; exactly 2
  history entries in correct order with sha256 hashes matching the SQL files
  (0000 hash matches the WP1 record); 16 foreign keys (14 baseline intact +
  2 candidate SET NULL); 14 explicit indexes (13 baseline + 1 candidate);
  candidate columns with expected types/defaults/nullability;
  `task_occurrences.household_id` nullable with no default; `frequency`
  remains varchar(50); legacy columns preserved; `locations_parent_id_fk`
  present.
- **Scenario C — PASS (8/8):** second `migrate()` run applied nothing; history
  remained exactly 2 rows; table/column/constraint/index metadata identical
  before and after.

Execution note (transparency): the first Scenario A runner attempt applied both
migrations successfully but its post-migration verification query contained an
invalid table alias (`c.confdeltype`), so the assertion step aborted after a
successful migration. One targeted fix corrected the alias; the assertions were
then re-run read-only via the `assert-fresh` subcommand against the resulting
state. The database was confirmed empty before this assignment and was not
reset at any point.

A second runner-level correction was applied in the same session: the identity
check originally asserted `inet_server_port() = 5434`, but that function
reports the server-side listen port *inside* the container (5432); the check
now asserts the container-internal port, with the host mapping
127.0.0.1:5434→5432 verified separately via `docker inspect`.

## Stage 2A.1B-WP2A-R1 — fail-closed control-flow correction

Independent review identified a control-flow defect: failed assertions did not
necessarily prevent subsequent database mutations. Corrected in
`run-verification.mjs`:

- **Mandatory safety preconditions** (database identity: name, user, server
  port, PostgreSQL major version; empty-database guard; migration-history
  guard including hashes and ordering) now throw
  `MandatoryPreconditionError` and immediately prevent migration execution.
- **Post-execution verification assertions** still collect failures for
  reporting and drive a non-zero exit.
- Identity and precondition verification run on the **same pool** that
  executes the migration; `withPool` releases the pool on failure paths.
- The combined `all` command stops after any failed scenario.

Regression tests (mocked connections and migration execution only — no live
database, no Docker changes, no real migrations):

```powershell
node --test tools/migration-recovery/tests/
```

15/15 tests pass, covering incorrect identity (name/user/port/version),
existing tables/history blocking fresh installation, missing/incorrect/
misordered repeatability history, combined-execution stop-after-failure, and
successful valid preconditions allowing migration execution exactly once.

> **Correction (R2/R3, current status):** the bullet above describing
> identity/precondition verification on the "same pool" was accurate for R1
> only. R2 superseded the shared-pool arrangement: mutating scenarios now pin
> identity checks, mandatory preconditions, migration execution and catalog
> inspection to ONE dedicated physical client (`withClient` → `pool.connect()`),
> released in `finally` with the pool ended after release on all paths. The
> current regression suite is **45/45 PASS** (37 + 8 dispatch tests), not 15.

## Stage 2A.1B-WP2A-R2 — Dedicated physical client checkout (accepted)

Independent review of `8dc5663` executed the then-current 23 regression tests
(all passed) and **accepted** the R2 dedicated physical-client checkout and
explicit-false handling, as well as the previously accepted WP2A migration
results (Scenarios D/A/C). Read-only subcommands (`preflight`,
`assert-fresh`, `inspect`) still use `withPool` (pool-level dispatch); client
pinning for those remains a possible follow-up and was out of R3 scope.

## Stage 2A.1B-WP2A-R3 — CLI exit status + falsy rejection handling

Independent review identified two newly reproduced defects, corrected here:

- **R3-01 — standalone success reported failure.** Standalone dispatch assigned
  the scenario return value (`undefined` on success) to `ok`, so successful
  `migrate`/`repeat` runs printed RESULT: FAIL and exited 1. Dispatch is now
  extracted to exported `executeCommand(command)` (the real entry point uses
  its returned exit status: 0 success / 1 failure / 2 invalid command) with a
  single explicit success contract via exported `isFailure()` — only an explicit
  `false` return is a failure; `undefined`/`true` succeed. Non-zero behavior is
  preserved for explicit false, failed recorded checks, throws/rejects,
  mandatory precondition failures and invalid commands.
- **R3-02 — falsy thrown/rejected values did not stop combined execution.**
  `runCombined` tested the caught value's truthiness, so rejecting/throwing
  `null`, `undefined`, `false`, `0` or `''` was treated as success. Exception
  occurrence is now tracked with a sentinel boolean independent of the value;
  any thrown/rejected value stops combined execution immediately.

**Testability seams:** `configureSeams()`/`resetSeams()` inject the pool factory
and evidence directory (defaults are production behaviour). The new focused
suite `tests/cli-dispatch.test.mjs` exercises the REAL `executeCommand`
dispatch, result handling, connection management and scenario implementations,
including real installed Drizzle `migrate()` (drizzle-orm 0.45.4) executing
against a stateful mocked client; exact `db.$client` identity is asserted for
both scenarios A and C, and evidence writes are suppressed in tests.

**Regression command and result (mock-only):**

```powershell
node --test tools/migration-recovery/tests/
```

45/45 tests pass (exit 0): the 23 R1/R2 tests (all preserved), 14 added in
`run-verification.test.mjs` (parameterized falsy thrown/rejected stop, exact
`$client` identity for A and C, release/shutdown ordering after a migration
exception, pool shutdown on failed checkout) and 8 added in
`cli-dispatch.test.mjs` (standalone migrate/repeat success → PASS + exit 0,
explicit-false contract, failed-checks failure, throw/reject failures, invalid
command → 2, preflight fail-closed, combined `all` end-to-end).

**Limitations:** mock-only assignment — no live database, no Docker commands,
no real migrations, no evidence writes. R3 is not independently approved. WP2B
remains pending separate authorization.

---

# Stage 2A.1B-WP2B-1 — Isolated EXISTING-HOUSEHOLD Upgrade Verification (prepared, mock-only)

**Date:** 2026-12-17 · **Status:** workflow PREPARED — mock-only regression
verification complete (73/73 tests pass). **No live database was contacted and
no Docker command was run in this assignment.** The live upgrade run against
the isolated 5435 target is **WP2B-2**, pending separate authorization.

## Upgrade tooling

| File | Role |
|---|---|
| `upgrade-target-guard.mjs` | Fail-closed configuration validation for the authorized UPGRADE target (exactly `127.0.0.1:5435`, database `hearth_migration_upgrade_test`, user `hearth_upgrade_test`, non-empty password, no query params/fragments). Validation only — never connects, never prints credentials. Rejects every dev/test/WP2A target; the WP2A guard independently rejects 5435, so neither runner can consume the other's target. |
| `fixtures.mjs` | Deterministic two-household synthetic fixtures (stable UUIDs, explicit baseline column lists, FK-safe insertion order) + pure `checkFixtureIntegrity()`. |
| `run-upgrade-verification.mjs` | Upgrade runner. Subcommands: `target-protection` (config-validation rejection matrix, no connections), `preflight` (read-only identity + empty-database check), `all` (full workflow). |
| `safe-report.mjs` | Shared credential redaction for both runners (`describeThrown`, `registerPasswordFromUrl`, ...). |
| `../docker-compose.migration-upgrade-test.yml` | Disposable `postgres:16-alpine` target: explicit project name, loopback-only `127.0.0.1:5435:5432`, credentials exclusively via `HEARTH_MIGRATION_UPGRADE_TEST_PASSWORD` (no fallback). NOT started in this assignment. |

## Upgrade workflow executed by `all`

1. Fail-closed target validation (`HEARTH_MIGRATION_UPGRADE_TEST_URL` only; no fallback to `DATABASE_URL`/dev/test/WP2A config).
2. Mandatory identity + empty-database preconditions on ONE dedicated physical client — a previously populated upgrade target is REFUSED, never reset.
3. Approved SHA-256 artifact verification (`0000` = `7191e76b…5a37`, `0001` = `49f21b66…a38`).
4. Fixture-integrity validation (pure) before any mutation.
5. Baseline-only phase: isolated temp directory with a byte-identical `0000` copy and a derived single-entry journal, applied via the installed Drizzle migrator; mandatory history precondition (exactly 1 correct record) and candidate-absent proof.
6. Transactional fixture insertion + exact count verification.
7. Capture of ALL original application rows (original columns, `ORDER BY id`).
8. Upgrade phase: candidate `0001` via the installed Drizzle migrator (0000 skipped by hash).
9. Verification: exact row preservation; additive `0001` defaults on existing rows; `task_occurrences.household_id` stays NULL with ownership derivable via `task_id → recurring_tasks.household_id`; catalog shape 9 tables / 71 columns / 16 FKs / 23 indexes / 2 history entries.
10. Repeatability: second full-directory `migrate()` run; data, schema and history must be unchanged.

Dedicated client released in `finally`; pool ended after release on all paths.
Injectable seams (`configureSeams`/`resetSeams`) mirror the WP2A runner.

## Reproducible execution (for the authorized WP2B-2 live run)

```powershell
# 1. Start the disposable upgrade target (credentials via env; no fallback):
$env:HEARTH_MIGRATION_UPGRADE_TEST_PASSWORD = '<chosen password>'
docker compose -f docker-compose.migration-upgrade-test.yml up -d --wait

# 2. Supply the target (never logged):
$env:HEARTH_MIGRATION_UPGRADE_TEST_URL = 'postgresql://hearth_upgrade_test:<password>@127.0.0.1:5435/hearth_migration_upgrade_test'

# 3. Run:
node tools\migration-recovery\run-upgrade-verification.mjs target-protection
node tools\migration-recovery\run-upgrade-verification.mjs preflight
node tools\migration-recovery\run-upgrade-verification.mjs all
```

The host mapping `127.0.0.1:5435 → container 5432` is verified via
`docker inspect` during the live run; `inet_server_port()` reports the
container-internal listen port (5432), and the identity check asserts that.

## Regression results (mock-only, this assignment)

```powershell
node --test tools/migration-recovery/tests/
```

**73/73 PASS, exit 0** — the 45 pre-existing WP2A tests are preserved
unchanged, and 28 new tests in `tests/upgrade-verification.test.mjs` cover the
guard rejection matrix, approved-hash verification, baseline directory
preparation, fixture integrity, the pure verification functions, the core
upgrade orchestration with the REAL installed Drizzle migrator against a
stateful mocked client (precondition ordering, rollback on fixture failure,
never migrating when preconditions fail), connection lifecycle
(release/pool-end on success, failure and failed checkout; fail-closed before
pool creation) and the real CLI dispatch exit codes. Evidence writes are
suppressed in tests; no evidence file is created or modified.

**Limitations:** mock-only — real PostgreSQL upgrade execution, the 5432
container-internal identity check against a live target, the docker-inspect
port mapping verification and real evidence generation remain for the
authorized WP2B-2 assignment. WP2B-1 is not independently approved.

## Stage 2A.1B-WP2B-1-R1 — Fixture UUID validation + complete fail-closed verification

Independent review of the prepared WP2B-1 workflow identified five defects
(R1-01…R1-05), corrected in this session (mock-only; no live database, no
Docker commands):

- **R1-01 — malformed fixture UUIDs.** Nine `stock_movements` IDs and five
  `task_occurrences.operation_id` values had 14-character final UUID groups
  (invalid 8-4-4-4-12 shape). `fixtures.mjs` now exports `UUID_PATTERN`,
  `isValidUuid()`, `UUID_COLUMNS` and `NULLABLE_UUID_COLUMNS`; all UUID values
  are canonicalised, `operation_id` is rewired through a new `OCC_OP` map, and
  `checkFixtureIntegrity()` enforces canonical UUID formatting on every UUID
  field, unique IDs, and `source_task_occurrence_id` same-household
  consistency. Malformed fixtures now fail **before the first migrator
  invocation** (regression-tested: invocation count 0, no fixture insertion).
- **R1-02 — verification failures did not stop the workflow.** Any failed
  recorded check now throws `VerificationGateError` **before** the
  repeatability migration invocation; baseline history is revalidated through
  the mandatory `baselineHistoryChecks` immediately before candidate `0001` is
  applied. Regression tests assert the actual migrator invocation counts for
  tampered history, changed original data, wrong thresholds, wrong history and
  failed ownership derivation (repeatability never invoked; count 2).
- **R1-03 — incomplete repeatability comparison.** The before/after capture
  covered only the 63 original baseline columns. `captureAllRows` now captures
  **all 71 application columns** (63 baseline + 8 additive from `0001`) on
  both sides of the repeatability invocation, `ORDER BY id`. Parameterised
  mutation tests prove detection of changed interval, supply quantity, supply
  product/location, occurrence `household_id`, legacy field and history during
  the third invocation (exit 1 in every case), including the independently
  reproduced threshold 0→9 reproduction.
- **R1-04 — ownership derivation not reversal-safe / household scoping not
  exercised.** `OWNERSHIP_DERIVATION_SQL` now uses an explicit `LEFT JOIN`;
  expectations for the ownership checks are derived **only** from `FIXTURES`
  (never from queried rows), so a premature backfill or a reversed derivation
  cannot self-verify. Fixtures now include overlapping location names across
  households (`LOC.B_SHED` renamed `'Shed'` → `'Garage'`; row count preserved
  at 39) so household scoping is exercised without vehicle-specific
  application entities.
- **R1-05 — lenient additive-default verification.** `checkRecurringTaskAdditiveDefaults`
  and `checkStockBalanceThresholds` now use strict integer equality (exactly
  the number or its canonical string — no `Number()` coercion), enforce
  coverage of the expected ID sets (`EXPECTED_TASK_IDS`,
  `EXPECTED_BALANCE_IDS`, `EXPECTED_OCCURRENCE_IDS`,
  `EXPECTED_OCCURRENCE_OWNERSHIP`), and reject null/missing/empty/wrong-type
  additive values and missing result rows (negative tests added).

**Regression command and result (mock-only):**

```powershell
node --test tools/migration-recovery/tests/
```

**96/96 PASS, exit 0** — the 73 previously recorded tests are preserved
(updated only where a signature changed), plus 23 new R1 tests: fixture UUID
validity (canonical shape, malformed PK/FK/operation-ID detection,
first-invocation block), mandatory-stop boundary (actual migrator invocation
counts/ordering for five failure classes), complete repeatability (71-column
capture, seven parameterised third-invocation mutations, threshold 0→9
reproduction), and additive-default negative cases.

**Remaining R2 items after R1:** credential protection hardening and evidence
file detail (assigned to R2B); application-record timestamp precision
(corrected by R2A-02 below — the earlier "journal timestamp precision" phrasing
was inaccurate; the issue concerns PostgreSQL application-record timestamps
during verification, not the Drizzle journal) and catalog metadata coverage
(corrected by R2A-03 below). The live upgrade run remains **WP2B-2**, pending
separate authorization; mock-only verification cannot substitute for real
PostgreSQL 16 execution.

## Stage 2A.1B-WP2B-1-R2A — Household fixture consistency, timestamp precision and catalog metadata verification

Independent review APPROVED WP2B-1-R1 (`9c187b9`) and assigned three additional
findings, corrected here (mock-only; no live database, no Docker commands):

- **R2A-01 — household fixture consistency.** `checkFixtureIntegrity()`
  accepted a stock movement whose `household_id` belonged to Household B while
  its product/location belonged to Household A, and accepted a Household A
  shopping line referencing a Household B product (baseline reproduction: the
  cross-household shopping product produced ZERO failed checks). Added checks:
  movement product/location belong to the movement household (NULL locations
  remain permitted where 0000 allows); balance product and location belong to
  the same household; populated shopping-line `product_id` belongs to the
  line's household. Existing location-parent, receipt and occurrence-ownership
  checks are preserved; malformed references produce failed checks, never
  exceptions. **Seam fix:** `insertFixtures` read the module-level `FIXTURES`
  while integrity validated `seams.fixtures`; insertion now reads the same
  seam dataset, so an injected override can never diverge between validation
  and insertion. Production dataset unchanged at 39 records.
- **R2A-02 — lossless PostgreSQL timestamp comparison.** The installed pg
  driver's OID 1114 parser converts timestamp WITHOUT time zone values to
  JavaScript `Date` (millisecond precision): baseline reproduction confirmed
  `2026-01-01 12:00:00.123001` and `.123999` collapse to one identical Date.
  Capture queries (`captureOriginalRows`, `captureAllRows`) now format every
  timestamp column server-side via `to_char(col, 'YYYY-MM-DD HH24:MI:SS.US')`
  (new `TIMESTAMP_COLUMNS` map; `captureColumnExpressions`). Exactly six
  fractional decimals, no timezone conversion, SQL NULL preserved, missing
  fields still distinguished from NULL, identical representation on both sides
  of every comparison, no global type-parser change, no schema/runtime change,
  no new dependency. Regression tests prove `.123001` vs `.123999` remain
  distinct through the production capture path and that microsecond-only
  changes during legacy preservation and repeatability are detected (gate stop
  / exit 1). The mock emulates the production `to_char` behaviour; live
  PostgreSQL confirmation is a WP2B-2 item.
- **R2A-03 — candidate catalog metadata.** New
  `checkCandidateCatalogMetadata()` enforces the exact 71-column (table,
  column) identity set (missing AND unexpected columns detected even when the
  total count is unchanged); the eight additive 0001 column definitions
  (type/length/default/nullability — confirmed against the preserved 0001 SQL
  and the WP2A Scenario A evidence, inspected read-only); preserved legacy
  shape (`frequency` varchar(50) NOT NULL, legacy `due_date`/`next_due_date`/
  `supply_requirement_id`); absence of a premature `task_occurrences ->
  households` foreign key (0002/0003 not implemented); and index-to-table
  associations (an index name on the wrong table fails). Failed catalog checks
  feed the R1-02 gate and stop execution before the repeatability migration
  (regression-tested: migrator invocation count 2).

**Regression command and result (mock-only):**

```powershell
node --test tools/migration-recovery/tests/
```

**113/113 PASS, exit 0** — the 96 previously recorded tests are preserved,
plus 17 new R2A tests: household consistency (cross-household movement
product/location, cross-household shopping product, cross-household balance,
cross-household location parent, cross-household receipt, permitted NULLs
accepted, first-invocation block, insertion/validation seam consistency),
timestamp precision (to_char capture shape, microsecond-distinct values remain
distinct through the production path, zero-fraction/identical-microsecond/NULL/
missing cases, microsecond-only change detection during legacy preservation
and repeatability), and catalog metadata (happy shape, wrong type/length/
default/nullability, missing+unexpected column with unchanged count, premature
occurrence `household_id` default/NOT NULL, shortened legacy frequency, wrong/
missing index association, missing FK, gate stop before repeatability).

**Limitations:** mock-only — real PostgreSQL 16 execution (including actual
`to_char` behaviour), the container-internal identity check, the docker-inspect
port mapping and real evidence generation remain for WP2B-2. R2A is not
independently approved. R2B (credential protection hardening, evidence file
detail) remains an explicitly assigned future work package.
## Stage 2A.1B-WP2B-1-R2B — Credential protection and run-scoped upgrade evidence

Independent review APPROVED WP2B-1-R2A (`5d7b285`) and assigned three
additional findings, corrected here (mock-only; no live database, no Docker
commands):

- **R2B-01 — timestamp identity coverage.** `TIMESTAMP_COLUMNS` omitted
  `recurring_tasks.start_date`, so that column was compared as a raw driver
  `Date` (millisecond precision) while all other timestamp columns were
  compared losslessly via `to_char`. The map now covers all 17 timestamp
  columns across the nine fixture tables. `tests/r2b-hardening.test.mjs`
  derives the expected map from the fixture table definitions, so a future
  column addition cannot silently omit its timestamp columns.
- **R2B-02 — PostgreSQL credential handling.** Empirically confirmed root
  cause: WHATWG `URL.password` returns the **encoded** form of the password
  while the installed `pg-connection-string` (pg 8.23.1, Node v26.15.0)
  **decodes exactly once**. `registerPasswordFromUrl` therefore registers
  both the encoded and the decoded-once variants, so redaction covers either
  form appearing in an error message. `upgradeConnectionProperties` decodes
  the credential exactly once and fails closed with
  `UpgradeTargetValidationError('MALFORMED_CREDENTIAL_ENCODING')` on
  malformed percent-encoding. The `target-protection` positive control
  registers the credential variants before any reporting path exists.
- **R2B-03 — durable run-scoped evidence.** New `wp2b-evidence.mjs`:
  unique run IDs, `wx`-exclusive directory creation, atomic tmp+rename
  persistence, RUNNING→PASS/FAIL lifecycle, per-stage planning, and redaction
  applied on EVERY serialization. The upgrade runner records observed data
  only (run identity, migration history, fixture counts, legacy preservation,
  additive column values, ownership derivation, catalog metadata,
  repeatability): unreached phases are never fabricated, and an interrupted
  run remains status=RUNNING — never PASS. Evidence lives in the dedicated
  `tools/migration-recovery/evidence-wp2b/<runId>/evidence.json` root,
  separate from the preserved WP2A `evidence/` directory. Tests never create
  it; the legacy `evidenceDir: null` suppression contract is preserved. The
  run is created BEFORE any live mutation; PASS is finalized only on full
  success; a failure records a sanitized FAIL and rethrows the primary error.

Regression coverage: 27 new tests in `tests/r2b-hardening.test.mjs` (R2B-01
timestamp derivation; C1–C13 credentials; E1–E13 evidence lifecycle), full
suite 140/140 PASS, exit 0.

### Live upgrade run procedure (DOCUMENTATION ONLY — WP2B-2, not executed)

The following procedure is documented for the authorized WP2B-2 live run; it
was NOT executed in this assignment (mock-only scope). It is not an
authorization to run — WP2B-2 requires separate explicit authorization.

1. **Credential preparation (secure).** Future live execution requires BOTH
   a dedicated credential environment configuration AND the corresponding
   properly constructed upgrade URL:
   - `HEARTH_MIGRATION_UPGRADE_TEST_PASSWORD` — a strong, single-use password
     for the disposable 5435 target only. The compose file has no fallback
     (`:?` fail-fast). It must never be committed, logged, or pasted into
     reports.
   - `HEARTH_MIGRATION_UPGRADE_TEST_URL` —
     `postgresql://hearth_upgrade_test:<password>@127.0.0.1:5435/hearth_migration_upgrade_test`,
     constructed to match the credential above exactly.
   Credentials must never be exposed through terminal command output or
   reports: do not echo environment variables, and rely on the runner's
   redaction (both encoded and decoded-once credential forms are registered)
   rather than manual masking.
2. **Start the isolated target; verify identity with FILTERED inspection.**
   `docker compose -f docker-compose.migration-upgrade-test.yml up -d` —
   explicit project name `hearth-migration-upgrade-test`, postgres:16-alpine,
   loopback-only `127.0.0.1:5435:5432`. Verify BEFORE any run that the
   published port is exactly 5435 on 127.0.0.1 and the container belongs to
   the `hearth-migration-upgrade-test` project, using commands that never
   dump the container's complete credential-bearing environment (it contains
   `POSTGRES_PASSWORD`):
   - `docker compose -f docker-compose.migration-upgrade-test.yml ps`
   - `docker compose -f docker-compose.migration-upgrade-test.yml port migration-upgrade-test 5432`
   - Filtered identity check, e.g.
     `docker inspect --format '{{.Name}} {{.State.Status}} {{range $p, $conf := .NetworkSettings.Ports}}{{$p}} -> {{(index $conf 0).HostIp}}:{{(index $conf 0).HostPort}}{{end}}' <container>`
     Never run bare `docker inspect <container>` without a format template —
     it dumps `Config.Env`, including the database password.
   Never point the runner at any other port, database, or host; the upgrade
   guard rejects WP2A/dev/test targets (5434/5432/5433) fail-closed.
3. **Run the verification in the documented order.**
   1. `node tools/migration-recovery/run-upgrade-verification.mjs target-protection`
      — configuration-validation only (console reporting, NO filesystem
      mutation; R2B-R1-04). Expected: exit 0, `Checks: 19 passed, 0 failed.`
   2. `node tools/migration-recovery/run-upgrade-verification.mjs preflight`
      — identity + empty-database checks against the isolated target.
   3. `node tools/migration-recovery/run-upgrade-verification.mjs all`
      — full workflow. Expected: exit 0 and run-scoped evidence finalized
      PASS under `tools/migration-recovery/evidence-wp2b/<runId>/`.
4. **Stop conditions.** Any failed mandatory check stops the workflow before
   the repeatability migration (VerificationGateError); a non-zero CLI exit
   finalizes sanitized FAIL evidence that preserves the failed checks
   (R2B-R1-01). On any unexpected failure, STOP — do not retry against a
   mutated target, and never convert an incomplete run into PASS.
5. **No reset; no routine teardown.** Existing populated upgrade targets are
   REFUSED, never reset. There is no automatic volume deletion or teardown in
   this procedure: never run `docker compose ... down -v` as part of a
   successful verification. Any destructive removal of a database, container,
   or volume requires separate explicit product-owner approval.
6. **Evidence preservation.** Live-run evidence
   (`evidence-wp2b/<runId>/`) and the preserved WP2A `evidence/` directory
   are never deleted, edited, or overwritten; they remain preserved for
   independent review. Run directories are created exclusively and are never
   replaced by later runs.

## Stage 2A.1B-WP2B-1-R2B-R1 — Independent review corrections (mock-only)

Codex independently reviewed `04ff958` and partially accepted WP2B-1-R2B
(the core evidence architecture, timestamp coverage and the encoded-password
correction were accepted). The following independently reproduced defects
were corrected here (mock-only: no live database, no Docker commands, no
production evidence generation):

- **R2B-R1-01 — incorrect successful evidence.** `scenarioUpgradeAll()`
  finalized PASS unconditionally before evaluating failed checks, so a failed
  repeatability comparison could still save a PASS record while the CLI exited
  non-zero. There is now ONE consistent success/failure decision: a saved PASS
  requires completion of all mandatory phases, zero failed recorded checks and
  successful persistence of the complete evidence. `finalizePass` carries a
  defensive fail-closed invariant (it refuses to persist PASS when supplied
  checks contain failures or planned stages remain unreached); `finalizeFail`
  now preserves the collected verification checks (failed labels and sanitized
  details), and a failed repeatability comparison records the repeatability
  stage as the failure location. Migration execution is never retried.
- **R2B-R1-02 — safe structured serialization.** `serializePayload()` applied
  redaction to the already-`JSON.stringify`'d document: JSON escaping let
  quotation-mark/backslash credentials survive parsing, and unrestricted
  replacement corrupted numeric JSON tokens (a single-character numeric secret
  produced unparseable evidence). Redaction now happens at the recorded-VALUE
  boundary (string values only), before serialization: numeric/boolean/null
  types, object keys, structural fields (runId, status, timestamps) and
  expected data are preserved exactly, while registered secrets can never
  survive into recorded string data.
- **R2B-R1-03 — regression invariant after live evidence.** The suite no
  longer requires the ABSENCE of the production `evidence-wp2b/` root (that
  assertion would fail after the first authorized live run). The invariant is
  now non-modification: before/after recursive snapshots (including nested run
  directories) of the production evidence locations, valid whether the root is
  absent or already legitimately populated. The snapshot helper itself is
  tested against an isolated temporary directory containing synthetic
  pre-existing evidence.
- **R2B-R1-04 — target protection.** The `target-protection` command no
  longer writes the fixed legacy file `evidence/wp2b-target-protection.json`
  (which a future execution would overwrite); it is configuration-validation
  only with console reporting and zero filesystem mutation. The 19-check
  rejection/positive-control matrix is unchanged.

Regression coverage: 11 new tests in `tests/r2b-hardening.test.mjs`
(T1–T5 successful-evidence decisions; S1–S4 serialization boundary; snapshot
non-modification; target-protection preservation), full suite 151/151 PASS,
exit 0.
## Stage 2A.1B-WP2B-2 — LIVE isolated PostgreSQL upgrade verification (executed)

**Date:** 2026-12-17 · **Branch:** `stage-2a-maintenance-inventory` · **Base HEAD:** `251ccc2`
**Status:** live workflow executed successfully against the single authorized
isolated target; evidence preserved for Codex independent review. WP2B-2 is NOT
independently approved; this record documents self-verification only.

### Documentation correction (observation B)

The Compose port command in the live-run procedure above previously used the
incorrect service name `postgres`; the actual service name is
`migration-upgrade-test` (corrected above and in the executed run).

### Authorized target and isolation (verified before any mutation)

- Compose project `hearth-migration-upgrade-test`, service
  `migration-upgrade-test`, container `hearth-migration-upgrade-test`
  (id `11a2cb3fbc276727bde5c77513dff1d4e6e3e491646006c6e9145917a54aa238`),
  image `postgres:16-alpine` (`sha256:32d89e53fae4fdd…`), PostgreSQL 16.16.
- Host mapping exactly `127.0.0.1:5435 -> 5432/tcp`; no additional public
  bindings; filtered inspection only (never dumped `Config.Env`).
- Fresh dedicated anonymous volume `fc6ad06e266e…` (created
  2026-12-17T16:56:03Z) and dedicated network
  `hearth-migration-upgrade-test_default`; no protected target
  (5432/5433/5434) was contacted, modified, stopped or removed.
- Pre-mutation preconditions: migration SHA-256 hashes matched the approved
  values (`0000` = `7191e76b…e55a37`, `0001` = `49f21b66…a38`); isolated
  journal contained exactly two strictly-increasing entries; 151/151 mock
  regression tests; target protection 19/19 (exit 0, zero filesystem
  mutation); port 5435 free; no pre-existing project/container/volume/network.

### Credential handling

- Fresh cryptographically random 32-byte secret (64 hexadecimal characters),
  generated in-process; `HEARTH_MIGRATION_UPGRADE_TEST_PASSWORD` and
  `HEARTH_MIGRATION_UPGRADE_TEST_URL` set in the same controlled execution
  environment; credential never printed, committed, or written to disk.
- Operational note (deviation): each terminal invocation is a separate process,
  so process-local environment variables did not persist between invocations.
  For subsequent steps the credential was re-derived in-process by a filtered
  extraction of the container's `POSTGRES_PASSWORD` (value never displayed).
  The disposable credential exists only inside the container environment.
- Deferred technical debt (observation A): single-character passwords can
  redact ordinary matching characters in recorded string values, including
  migration hashes. This live run used a 64-hex-character password; the
  persisted hashes were independently verified against the approved source
  artifacts. Redaction redesign is out of scope for WP2B-2.

### Executed commands (credentials omitted)

```powershell
node --test tools/migration-recovery/tests/                      # 151/151 PASS (pre-run)
node tools/migration-recovery/run-upgrade-verification.mjs target-protection   # 19/19, exit 0
docker compose -p hearth-migration-upgrade-test -f docker-compose.migration-upgrade-test.yml up -d --wait migration-upgrade-test
node tools/migration-recovery/run-upgrade-verification.mjs preflight           # 5/5, exit 0
node tools/migration-recovery/run-upgrade-verification.mjs all                 # 134 passed, 0 failed, PASS, exit 0 (executed ONCE)
node --test tools/migration-recovery/tests/                      # 151/151 PASS (post-run; evidence hashes unchanged)
```

### Observed live results

- Identity: database `hearth_migration_upgrade_test`, user
  `hearth_upgrade_test`, container-internal server port 5432, PostgreSQL
  16.16; database was empty before the run (populated targets are refused).
- Fixture counts (39 total): households 2, locations 6, products 5,
  stock_movements 9, stock_balances 5, recurring_tasks 3, task_occurrences 5,
  shopping_lines 3, purchase_receipts 1.
- Migration history: baseline phase exactly 1 entry (0000); upgraded 2 entries
  (0000, 0001); repeatability identical. Recorded hashes equal the approved
  SHA-256 values; independently re-verified via read-only in-container psql
  (`inet_server_port()` correctly returns NULL over a Unix socket; the TCP
  5435→5432 mapping was verified via filtered docker inspect and the runner).
- Legacy preservation: before/after identical across all nine tables (also
  independently confirmed from the persisted evidence JSON).
- Additive defaults on existing rows: `interval_days` 1, `start_mode` 'date',
  `start_date` NULL, `supply_quantity` 1, `threshold` 0, supply product/location
  NULL; all five `task_occurrences.household_id` remain SQL NULL (no backfill);
  ownership derivation resolves both synthetic households via the task join.
- Catalog: 9 tables / 71 columns / 16 foreign keys / 23 indexes; legacy
  `frequency` remains varchar(50); no premature occurrence household FK.
- Repeatability: `dataUnchanged` true, `schemaUnchanged` true, history
  identical before/after the third invocation.
- Evidence integrity: zero `REDACTED` markers; the only 64-hex strings in the
  document are the two approved migration hashes; no credentials; JSON parses.
- Independent psql cross-check: identity, history hashes/timestamps, counts,
  occurrence NULL household_id = 5, orphan occurrences = 0, per-product
  balance/movement reconciliation (4+1=5, 3=3, 2=2, 0=0).

### Evidence and preservation

- Live evidence (preserved, untracked):
  `tools/migration-recovery/evidence-wp2b/2026-12-17T16-57-10-412Z-c15e489bd248/evidence.json`
  (status PASS).
- The four preserved WP2A/`evidence/` files were verified byte-identical
  before and after the post-run test execution.
- Container `hearth-migration-upgrade-test` left running with its database and
  anonymous volume preserved for Codex independent review. No teardown,
  deletion, reset or `down` was performed; destructive removal requires
  separate explicit product-owner approval.
---

# Stage 2A.1B-WP3A — Isolated candidate custom migration 0002: task_occurrences household ownership backfill (prepared, statically verified)

**Date:** 2026-12-17 · **Branch:** `stage-2a-maintenance-inventory` · **Base HEAD:** `7dd8e63`
**Status:** candidate prepared, statically verified, and corrected per Codex independent review finding WP3A-R1-01 (see the WP3A-R1 section below). **No live database was contacted and no Docker command was run.** WP3A-R1 awaits Codex independent re-review; live verification (WP3B) requires separate authorization.

## Purpose

Backfill `task_occurrences.household_id` from the authoritative ownership
relationship `task_occurrences.task_id -> recurring_tasks.id ->
recurring_tasks.household_id`. DATA BACKFILL ONLY: no schema changes, no
constraints (NOT NULL enforcement and the occurrence household foreign key
belong to WP4 and are deliberately not implemented), no active application
files touched.

## Isolated workspace (`wp3/`)

| Path | Role |
|---|---|
| `wp3/drizzle.config.ts` | Isolated Drizzle Kit config (schema `../schema.ts`, out `./migrations`, dialect postgresql, no `dbCredentials`) |
| `wp3/migrations/0000_mean_spectrum.sql`, `0001_additive_stage2a.sql` | Byte-identical copies of the approved WP2 chain |
| `wp3/migrations/meta/0000_snapshot.json`, `0001_snapshot.json` | Byte-identical copies of the approved snapshots |
| `wp3/migrations/meta/_journal.json` | Approved 0000/0001 entries preserved + candidate idx 2 entry |
| `wp3/migrations/0002_backfill_task_occurrence_households.sql` | The candidate custom migration (hand-authored after `--custom` scaffolding) |
| `wp3/migrations/meta/0002_snapshot.json` | Generated snapshot; `tables` deep-equal to 0001 (data-only migration → no structural diff) |
| `tests/wp3-candidate.test.mjs` | 14 focused regression tests (no DB, no Docker) |

## Generation command (reproducible)

Run from `tools/migration-recovery/wp3/`:

```powershell
node ..\..\..\node_modules\drizzle-kit\bin.cjs generate --config drizzle.config.ts --custom --name backfill_task_occurrence_households
```

Installed tooling: drizzle-kit 0.31.11, drizzle-orm 0.45.4 (hoisted root
`node_modules`; no dependency changes). `--custom` produces an empty SQL stub
plus a full snapshot; because the isolated schema is unchanged relative to the
0001 snapshot, the snapshot's `tables` are deep-equal to 0001 (only
`id`/`prevId`/`_meta` differ) — confirming a data-only migration produces no
structural diff. The empty stub was then replaced with the hand-authored SQL
described below.

### Windows / Drizzle Kit path findings (empirical)

- `--schema` with Windows backslashes fails glob resolution ("No schema files
  found"); forward-slash paths work.
- An absolute `--out` outside the project root is path-joined under the
  discovered project root and fails (`ENOENT`); `prepareAndMigratePg` swallows
  the error (exit 0, error only on stderr).
- The regression suite therefore runs its second-generation check with a temp
  directory inside the repo root and a relative `--out ./migrations`.

## Candidate 0002 SQL semantics (5 breakpoint-separated statements, corrected in WP3A-R1-01)

1. `LOCK TABLE "recurring_tasks" IN SHARE MODE` — stabilises the dataset for the duration of the migration transaction; application writers block only for that duration; a deadlock-detector abort is fail-closed (whole transaction rolls back). Migrations should run in a maintenance window.
2. `LOCK TABLE "task_occurrences" IN SHARE ROW EXCLUSIVE MODE` — second, separate lock statement (WP3A-R1-01: PostgreSQL applies ONE lock mode to a whole comma-separated table list, so different modes require separate LOCK statements).
3. Prerequisite DO block — aborts (`RAISE EXCEPTION`) on orphan occurrences, NULL/missing authoritative task households, or conflicting non-null occurrence ownership. Conflicts are never silently corrected.
4. Backfill DO block — records the pre-update populated count via transaction-local `set_config(..., true)`, then updates ONLY rows whose `household_id` IS SQL NULL, deriving the value exclusively from the parent recurring task; records the `GET DIAGNOSTICS` row count.
5. Postcondition DO block — fails closed if the bookkeeping settings are missing; aborts unless no NULL ownership remains, every occurrence agrees with its parent task, no orphan occurrences, no invalid authoritative relationships, and populated count == pre count + updated count.

No BEGIN/COMMIT: the installed Drizzle migrator (`PgDialect.migrate`,
drizzle-orm 0.45.4) executes all pending migration statements plus the
`__drizzle_migrations` history INSERT inside ONE session transaction; any
RAISE EXCEPTION rolls back the entire migration and the history row is written
only after success. Empty datasets pass trivially; already-backfilled datasets
are unaffected (the UPDATE matches no rows); re-execution is normally prevented
by the migrator's history-based skip (`created_at` ordering).
## Artifact hashes (SHA-256)

| Artifact | Hash |
|---|---|
| `wp3/migrations/0002_backfill_task_occurrence_households.sql` (corrected, WP3A-R1-01) | `10df8433367c2d67aa45202e120d76725541c845e154c5aa1135c6f457d73495` |
| Original WP3A candidate SQL — invalid mixed-mode LOCK syntax (historical record only) | `530575fb8309e11fcb112b7cb9ec9c2b93600c4699d03c67860db4692ea32a8e` |
| Approved `0000_mean_spectrum.sql` (unchanged) | `7191e76b2807de15327368f340ea6cb309b4101a207088518f665f8248e55a37` |
| Approved `0001_additive_stage2a.sql` (unchanged) | `49f21b66dd481bbfa826296655b15dd782dcfbc1da06905e28852507c7760a38` |

Journal: candidate entry idx 2, when 1797527721411, breakpoints true; entries 0/1 preserved deep-equal to the approved journal. Snapshot: 0002 `id` `9ee10fc6-8026-48a7-99b4-4bf06756d0bb`, `prevId` `48e264db-7651-4fd3-a2a5-0175a3e15212` (= 0001 snapshot id); `tables` deep-equal to 0001.

## Static verification

```powershell
node --test tools/migration-recovery/tests/
```

**165/165 PASS, exit 0** — 151 pre-existing tests preserved + 14 new
`wp3-candidate.test.mjs` tests: approved-hash integrity, WP2B live-evidence
hash, byte-identical predecessor copies, journal ordering/integrity, the
installed `readMigrationFiles` loading the candidate chain, snapshot chaining
and data-only equality, candidate SQL structure (breakpoints, per-statement lock
validation incl. the WP3A-R1-01 negative control, failure handling, no
schema mutation/DDL/transactions/identifier literals), a second
file-based generation run reporting no schema changes and creating no artifacts,
and the approved WP2 migration directory remaining untouched.

## WP3B live verification plan (NOT executed; requires separate authorization)

1. Authorize a fresh isolated target (new dedicated port/database/user, following the 5435 pattern) with fail-closed guard validation mirroring `upgrade-target-guard.mjs`.
2. Prepare fixtures containing NULL `task_occurrences.household_id` rows plus each prerequisite failure mode. Under the actual Stage 1 schema some failure modes may already be prevented by the preserved constraints: orphan occurrences and missing household relationships by `task_occurrences_task_id_recurring_tasks_id_fk` / `recurring_tasks_household_id_households_id_fk`, and a NULL authoritative task household by `recurring_tasks.household_id NOT NULL`. Where an invalid state cannot exist under the actual schema, verify and document the enforcing constraint (catalog inspection); do NOT weaken, disable or drop constraints to manufacture invalid records. The conflicting non-null occurrence household scenario remains independently testable before WP4 (`task_occurrences.household_id` is nullable and unconstrained until WP4) and must still be covered — each failure mode verified in an isolated run/transaction that rolls back.
3. Execute 0000 → 0001 → 0002 via the installed Drizzle migrator; verify backfill correctness, postcondition gates, history recording (3 entries), repeatability (second run is a no-op), and legacy preservation.
4. Preserve run-scoped evidence; no teardown without separate approval.

## Status

Candidate only (corrected per WP3A-R1-01). Not executed against any database. WP3A-R1 awaits Codex independent re-review. WP3B live verification is a future, separately authorized assignment.

---

# Stage 2A.1B-WP3A-R1 — Correct PostgreSQL locking syntax in candidate 0002

**Date:** 2026-12-17 · **Branch:** `stage-2a-maintenance-inventory` · **Base HEAD:** `d32148e`
**Status:** SQL-only correction applied and statically verified. No live database contacted; no Docker commands; no dependency, journal, snapshot or predecessor changes. WP3A-R1 awaits Codex independent re-review.

## Independent review finding (WP3A-R1-01)

Codex independently reviewed `d32148e` and **partially accepted** WP3A (accepted: isolated workspace architecture, approved predecessor integrity, candidate journal ordering, snapshot predecessor relationship, data-only snapshot structural equality, authoritative household ownership derivation, NULL-only UPDATE semantics, existing ownership conflict protection, transaction architecture). One blocking defect:

- **WP3A-R1-01** — candidate 0002 line 50 contained `LOCK TABLE "recurring_tasks" IN SHARE MODE, "task_occurrences" IN SHARE ROW EXCLUSIVE MODE;`. PostgreSQL allows a comma-separated table list with ONE lock mode applying to that whole list; different lock modes require separate LOCK statements (https://www.postgresql.org/docs/16/sql-lock.html). The regression test had asserted the invalid string, so passing tests did not establish SQL validity.

## Correction

- The invalid combined statement was split into two statements, preserving acquisition order: (1) `LOCK TABLE "recurring_tasks" IN SHARE MODE;` (2) `LOCK TABLE "task_occurrences" IN SHARE ROW EXCLUSIVE MODE;`. The candidate now contains five breakpoint-separated executable statements: two locks, prerequisite DO block, backfill DO block, postcondition DO block. Lock strength, ownership derivation, prerequisite/UPDATE/bookkeeping/postcondition semantics unchanged; no BEGIN/COMMIT; lock acquisition order preserved.
- Candidate 0002 SQL SHA-256: original (invalid syntax, historical) `530575fb8309e11fcb112b7cb9ec9c2b93600c4699d03c67860db4692ea32a8e` → corrected `10df8433367c2d67aa45202e120d76725541c845e154c5aa1135c6f457d73495`. SQL-only change: candidate journal, snapshots, predecessor copies, approved WP2 migrations and active application files untouched. Approved 0000/0001 hashes and the WP2B live-evidence hash re-verified unchanged.
- Regression tests: the assertion requiring the invalid combined syntax was removed; expectations updated to five statements with per-statement lock validation (exact single-table/single-mode form) including a negative control proving the old mixed-mode comma-separated syntax fails validation, plus installed-`readMigrationFiles` statement count/order checks. Static pattern validation is focused, not a general SQL parser; it does not prove the whole file is executable — that remains a WP3B live-verification requirement. Focused suite 14/14; complete suite **165/165 PASS, exit 0** (151 preserved + 14).

## WP3B plan clarification (Stage 1 constraints)

Under the actual Stage 1 schema some prerequisite failure modes may already be prevented: orphan occurrences and missing household relationships by `task_occurrences_task_id_recurring_tasks_id_fk` / `recurring_tasks_household_id_households_id_fk`, and a NULL authoritative task household by `recurring_tasks.household_id NOT NULL`. Where an invalid state cannot exist under the actual schema, WP3B must verify and document the enforcing constraint; it must NOT weaken, disable or drop constraints to manufacture invalid records. The conflicting non-null occurrence household scenario remains independently testable before WP4 (`task_occurrences.household_id` is nullable and unconstrained until WP4) and must still be covered.
---

# Stage 2A.1B-WP3B — LIVE isolated PostgreSQL backfill verification (executed)

**Date:** 2026-12-17 · **Branch:** `stage-2a-maintenance-inventory` · **Base HEAD:** `e225726`
**Status:** live workflow executed successfully against the single authorized isolated 5436 target; evidence preserved for Codex independent review. WP3B is NOT independently approved; this record documents self-verification only.

## Topology

- Compose file `docker-compose.migration-backfill-test.yml` (repo root): explicit project name `hearth-migration-backfill-test`, `postgres:16-alpine`, loopback-only `127.0.0.1:5436:5432`, credentials exclusively via mandatory `HEARTH_MIGRATION_BACKFILL_TEST_PASSWORD` (`:?` fail-fast, no fallback), healthcheck.
- Target identity: database `hearth_migration_backfill_test`, user `hearth_backfill_test`, PostgreSQL 16.16; fresh anonymous volume; dedicated network `hearth-migration-backfill-test_default`. Filtered inspection only — never dumped `Config.Env`.
- Guard `wp3/backfill-target-guard.mjs`: fail-closed — exactly `127.0.0.1:5436`, exact database/user, non-empty password, no query params/fragments; rejects non-loopback hosts and every other port/user/database (cross-guard rejections are regression-tested). Validation only — never connects, never prints credentials.

## Tooling

| File | Role |
|---|---|
| `wp3/backfill-target-guard.mjs` | Fail-closed configuration validation for the 5436 backfill target. |
| `wp3/run-backfill-verification.mjs` | Runner: `target-protection` (26-check rejection matrix, config-validation only, zero filesystem mutation), `preflight` (read-only identity + mandatory empty-database guard), `all` (full workflow: mandatory preconditions on one dedicated physical client, approved-hash + WP2B-evidence verification, predecessor-only 0000+0001 migration via the installed Drizzle migrator, scenarios A–G, concurrency lock exercise, permanent 0002 application, repeatability, run-scoped evidence). |
| `tests/wp3-backfill.test.mjs` | 19 mocked regression tests (guard matrix, statement validation, scenario semantics, concurrency core, evidence lifecycle, dispatch). Complete suite 184/184 PASS. |

## Live results (2026-12-17)

- Pre-run: 184/184 regression tests; target protection 26/26 PASS exit 0; approved hashes matched (`0000` = `7191e76b…e55a37`, `0001` = `49f21b66…0760a38`, `0002` = `10df8433…73495`); WP2B live-evidence hash `edc2d65f…db485c`; port 5436 free; no project/container/volume conflicts.
- `all` executed ONCE: **247 checks passed, 0 failed, RESULT: PASS, exit 0**; all 11 planned stages reached; stderr empty; evidence `evidence-wp3/2026-12-17T19-57-46-314Z-af449649bf32/evidence.json` (PASS).
- Scenarios A–G (rollback-controlled; each restores the complete 71-column baseline and two-entry history): A empty dataset updated=0; B all-unresolved updated=5 (three/two households); C mixed ownership updated=3 / pre_populated=2; D all-correct updated=0 / pre_populated=5; E conflicting ownership → prerequisite block raised SQLSTATE P0001, no silent repair; F rollback after successful update restored the baseline; G read-only catalog documentation of the enforcing Stage 1 constraints (no constraint weakened/disabled/removed).
- Concurrency locks: connection A held the two actual candidate LOCK statements; connection B (independently identity-validated) read successfully while writes to both locked tables were blocked (bounded `lock_timeout`, expected SQLSTATE 55P03); locks released via rollback; baseline unchanged.
- Permanent phase: 0002 applied via the installed Drizzle migrator; history 3 entries (approved hashes); all five occurrences acquired authoritative ownership; column-level before/after diff confined to `task_occurrences.household_id`; catalog structural invariance; repeatability second run applied nothing (data/schema/history identical).

## Post-run behavior (by design)

The target is now populated. The mandatory empty-database precondition therefore REFUSES any subsequent `preflight`/`all` run (post-run observation: identity checks 4/4 pass, empty-database guard fails closed, exit 1). Populated targets are never reset. Re-verification requires a fresh isolated target under separate authorization.

## Preservation

- Container `hearth-migration-backfill-test` left running (healthy) with its database and anonymous volume preserved for Codex independent review. No teardown, deletion, reset or `down` was performed; destructive removal requires separate explicit product-owner approval.
- Evidence preserved under the gitignored `tools/migration-recovery/evidence-wp3/` root; the WP2B `evidence-wp2b/` and WP2A `evidence/` locations were untouched.

---

# Stage 2A.1B-WP4A.1 — Migration recovery checkout reproducibility

**Date:** 2026-12-18 · **Branch:** `stage-2a-maintenance-inventory` · **Base HEAD:** `81b42e5` (WP4A — APPROVED by Codex independent review)

## Defect WP4A.1-01 (checkout line-ending conversion)

The approved recovery workflows verify SHA-256 hashes calculated from the actual bytes of the migration files. The machine configuration `core.autocrlf=true` (system Git config) with no `.gitattributes` policy caused Git's checkout filter to convert the 21 approved migration-recovery artifacts to CRLF on checkout, altering the approved hashes (e.g. `0003_occurrence_integrity.sql` 651 LF bytes → 654 CRLF bytes). The raw committed blobs and the current working-tree files are LF and byte-identical (21/21, verified via binary-safe `git cat-file blob HEAD:` comparison); the defect was in future checkout behaviour. An earlier claim that the committed blobs contain CRLF was incorrect and is corrected here.

## Fix

`tools/migration-recovery/.gitattributes` — six narrowly scoped patterns (`migrations/*.sql`, `migrations/meta/*.json`, and the same two for `wp3/` and `wp4/`) pinning `text eol=lf` for exactly the 21 approved artifacts. Patterns are relative to the file's directory. Scope is deliberately narrow: active application migrations, application source, evidence directories and all other files are NOT covered. No Git configuration change; no renormalization required (committed blobs are already LF).

## Verification (2026-12-18)

- Baseline (reproduced read-only before the fix): 21/21 working-tree files byte-identical to raw committed blobs; 21/21 differ under the checkout filter (`git cat-file --filters`).
- `git check-attr`: 21/21 protected files `text=set` / `eol=lf`; 8/8 representative excluded paths (recovery workspace sources, evidence JSON, active migrations/journal, application source) remain `unspecified`.
- Disposable fixture matrix (fresh clones into empty destinations; process-scoped `git -c core.autocrlf` overrides only): positive fixture WITH the policy → 0/21 mismatches under true/false/input; negative control WITHOUT the policy → 21/21 CRLF conversions and 9 approved-hash mismatches under `autocrlf=true` (original defect reproduced and detected), 0/21 under false/input. Fixtures deleted after verification.
- Binary-safe Buffer comparisons throughout (Node `execFileSync`; no PowerShell text pipelines).
- Regression: `node --test tools/migration-recovery/tests/` — **191/191 PASS, exit 0** (184 preserved + 7 new in `tests/checkout-reproducibility.test.mjs`, which embeds the four complete approved SHA-256 values); `node --test tools/migration-recovery/wp4/integrity.test.mjs` — **5/5 PASS, exit 0**. No database, no Docker, no dependency changes.

---

# Stage 2A.1B-WP4B-1A — Integrity target guard, static candidate verification, migration-prefix staging

**Date:** 2026-12-18 · **Branch:** `stage-2a-maintenance-inventory` · **Base HEAD:** `f910a3a` (WP4A.1 — checkout reproducibility, self-verified)

## Scope (static/mock-only)

Preparation for the future WP4B-2 live occurrence-integrity verification. No database was probed, bound or connected; port 5437 is a PROPOSED future allocation and nothing is reserved or listening because of it.

- `wp4/integrity-target-guard.mjs` — fail-closed validation of the future live target identity (`hearth_integrity_test@127.0.0.1:5437/hearth_migration_integrity_test`, env `HEARTH_MIGRATION_INTEGRITY_TEST_URL`). Validates the RAW input structure before parsed components because Node's WHATWG URL parser erases zero-padded ports (":05437" → "5437"), whitespace, control characters and trailing `?`/`#` delimiters. 14 typed rejection reason codes; error messages never reproduce the supplied input; credentials decode exactly once; no fallback to any other Hearth target configuration.
- `wp4/integrity-candidate.mjs` — `verifyIntegrityCandidate()` checks the approved four-file assembly against independently pinned SHA-256 values (4 SQL + 4 snapshots), exact journal expectations (all four `breakpoints` strict boolean `true`), the snapshot id/prevId chain (root prevId is the zero-UUID STRING) and the actual installed Drizzle reader (`sql.length` 36/11/5/4; `bps === true`; `folderMillis` === journal `when`; `hash` === SHA-256 of SQL bytes). `withStagedMigrationPrefix(1|2|3)` stages byte-identical prefixes in an exclusively owned temporary directory, validates them with the installed reader and guarantees cleanup on every path — including falsy caller rejections (`null`/`false`/`0`/`''`), which are tracked with explicit flags, never truthiness.
- `tests/wp4-integrity-preflight.test.mjs` — 92 focused regression tests (Node built-ins only): protected target ports 5432–5436 rejection, malformed/ambiguous URL rejection, zero-padded port, whitespace/control characters, empty `?`/`#`, percent-encoding edge cases, credential decode-once and no leakage, corrupted variants built exclusively from disposable temp copies, staged-prefix byte preservation, temp cleanup on success and failure, no false PASS.
- `wp4/PREFLIGHT-NOTES.md` — deferred WP4B-1B/WP4B-2 decisions.

## Verification (2026-12-18)

- `node --test tools/migration-recovery/tests/` — **283/283 PASS, exit 0** (191 preserved + 92 new).
- `node --test tools/migration-recovery/wp4/integrity.test.mjs` — **5/5 PASS, exit 0**.
- Approved migration artifacts unchanged (pinned hashes re-verified by the new preservation test). No live database contacted, no Docker commands, no dependency changes.

WP4B-1A is NOT independently approved; this record documents self-verification only. Phase boundaries: WP4B-1B = verification runner, scenario implementation, catalog comparisons, evidence handling and mocked regression tests ONLY; WP4B-2 = separately authorized live PostgreSQL verification. Neither has been started.