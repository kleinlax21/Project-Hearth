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

**Remaining R2 items (not addressed here):** credential protection hardening,
evidence file detail, journal timestamp precision, catalog metadata coverage.
The live upgrade run remains **WP2B-2**, pending separate authorization;
mock-only verification cannot substitute for real PostgreSQL 16 execution.