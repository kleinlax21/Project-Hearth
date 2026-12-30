# WP4 — maintenance inventory chain (Stage 2A.1B)

Isolated copy of the WP3B schema (base 1e732e1) plus WP4A occurrence integrity. Not part of the active application; no live database is touched by this package.

## Layout
- schema.ts — copy of the WP3B isolated schema with the WP4A edits applied
- drizzle.config.ts — local config (schema ./schema.ts, out ./migrations, postgresql, no credentials)
- integrity.test.mjs — static regression test (Node built-ins only)
- integrity-target-guard.mjs — WP4B-1A fail-closed target guard for the future WP4B-2 live target (validation-only; no DB client, no env reads, no connection)
- integrity-candidate.mjs — WP4B-1A static candidate verification (`verifyIntegrityCandidate`) + owned-temp migration-prefix staging (`withStagedMigrationPrefix`)
- integrity-catalog.mjs — WP4B-1B expected WP4 catalog shape (composite FKs, explicit indexes, pkey columns, `household_id` nullability) for source-vs-target comparison
- integrity-scenarios.mjs — WP4B-1B occurrence-integrity scenarios A–L, each in an isolated rolled-back transaction; exact SQLSTATE + composite-FK identity classification
- run-integrity-verification.mjs — WP4B-1B verification runner (`target-protection` / `preflight` / `all`; exit 0/1/2)
- PREFLIGHT-NOTES.md — WP4B-1A preflight notes (pinned empirical values; deferred WP4B-1B/WP4B-2 decisions)
- migrations/ — 0000–0002 copied byte-for-byte from wp3, plus generated 0003_occurrence_integrity

## Generate
Run installed drizzle-kit 0.31.11 from this directory:
  drizzle-kit generate --config=drizzle.config.ts --name=occurrence_integrity

## Verify
  node --test integrity.test.mjs
Set WP3_DIR if the wp3 package is not at ../wp3.

## WP4A changes
- recurring_tasks: unique recurring_tasks_id_household_uq (id, household_id). Required so the composite FK below has a unique target. Drizzle Kit 0.31.11 emitted it LAST in the generated 0003 SQL regardless of declaration order - see "Manual reorder" below (defect WP4A-R1-01).
- task_occurrences.household_id NOT NULL (the 0002 backfill completed in WP3B).
- occurrences_household_fk -> households(id) and occurrences_task_household_fk (task_id, household_id) -> recurring_tasks(id, household_id); both explicit no action on delete and update. No cascade is added; existing cascade FKs, legacy columns and indexes are preserved.

## Manual reorder (defect WP4A-R1-01: migration dependency defect)

Drizzle Kit 0.31.11 generated `migrations/0003_occurrence_integrity.sql` with the
required unique constraint LAST:

1. `ALTER TABLE "task_occurrences" ALTER COLUMN "household_id" SET NOT NULL`
2. `occurrences_household_fk` -> `households(id)`
3. `occurrences_task_household_fk` -> `recurring_tasks(id, household_id)`
4. `recurring_tasks_id_household_uq` UNIQUE (`id`, `household_id`)

This is a genuine dependency defect in the generated artifact, not a cosmetic
ordering preference and not merely a test defect: PostgreSQL requires a unique
constraint covering the referenced columns to exist before a foreign key may
reference them, so statement 3 cannot execute before statement 4 creates
`recurring_tasks_id_household_uq`. The generated file was therefore reordered
manually to 4, 1, 2, 3. No statement was added, removed or edited - only the
order changed, and all three `--> statement-breakpoint` separators were retained
(four statements, three markers; the final statement carries none, as generated).

Status of the evidence: this is DERIVED statically from the documented
PostgreSQL foreign-key requirement. The runtime failure was NOT observed - no
database is authorized for WP4A. Runtime confirmation belongs to WP4B.

- Generated SHA-256: `20ee514a948d6591d00c0e4ac4e13e25fbb5f2050b46d6a5be0065efc7d56b16`
- Reordered SHA-256: `1e5d7d8fad4c50b10fe84136b592f7c066a35dc692e1e22fc2dba478d4de3756`

All generated metadata and predecessor files are preserved as generated:
`_journal.json`, the four snapshots and the 0000-0002 SQL are untouched.
Delete-behaviour verification of the new FKs belongs to WP4B and requires
separate authorization.

WP4B is pending separate live authorization. WP5 active drift is deferred.

## WP4B-1A preflight (2026-12-18, static/mock-only)

Preparation for the future WP4B-2 live occurrence-integrity verification. No database was probed, bound or connected; port 5437 is a PROPOSED future allocation.

- `integrity-target-guard.mjs` — fail-closed validation of the future live target identity (`hearth_integrity_test@127.0.0.1:5437/hearth_migration_integrity_test`, env `HEARTH_MIGRATION_INTEGRITY_TEST_URL`). 14 typed rejection reason codes; the raw input structure is validated BEFORE parsed components because the Node WHATWG URL parser erases zero-padded ports, whitespace, control characters and trailing `?`/`#`; credentials decode exactly once; error messages never reproduce the supplied input; no fallback to development/standard-test/WP2A/WP2B/WP3B configuration.
- `integrity-candidate.mjs` — `verifyIntegrityCandidate()` verifies the approved assembly against independently pinned SHA-256 values (4 SQL + 4 snapshots), exact journal expectations (all four `breakpoints` strict boolean `true`), the snapshot id/prevId chain (root prevId is the zero-UUID STRING) and the actual installed Drizzle reader (`sql.length` 36/11/5/4; `bps === true`). `withStagedMigrationPrefix(1|2|3)` stages byte-identical prefixes in an exclusively owned temporary directory with cleanup guaranteed on every path, including falsy caller rejections.
- `../tests/wp4-integrity-preflight.test.mjs` — 92 focused regression tests; recovery suite 283/283, WP4 integrity 5/5, exit 0 both.
- `PREFLIGHT-NOTES.md` — pinned empirical values and deferred WP4B-1B/WP4B-2 decisions.

WP4B-1A is static/mock-only and NOT independently approved.

## WP4B-1B (2026-12-18, mock-only)

Verification runner, scenario implementation, catalog comparisons, evidence handling and mocked regression tests. No database was probed, bound or connected; port 5437 remains a PROPOSED future allocation and nothing is listening because of it.

- `run-integrity-verification.mjs` — subcommands `target-protection` (config-validation rejection matrix, zero connections), `preflight` (read-only identity + empty-database check) and `all`, mirroring the WP2A/WP2B exit-status contract (0 success / 1 failed recorded checks / 2 invalid command). Fail-closed mandatory preconditions (identity, approved-assembly SHA-256, fixture integrity, scenario UUIDs) throw `MandatoryPreconditionError` BEFORE any migration invocation; the scenario stage stops at the first failed scenario/rollback failure; a saved PASS is finalized only after every planned phase completes with zero failed recorded checks. Injectable seams preserve production defaults (real installed Drizzle migrator); no import-time side effects.
- `integrity-scenarios.mjs` — occurrence-integrity scenarios A–L, each executed in an isolated rolled-back transaction so every scenario observes fixture state. `classifyPgError`/`matchExpectedViolation` require the exact SQLSTATE AND composite-FK constraint identity (a bare SQLSTATE is never sufficient); an unexpected outcome is recorded as a FAILURE — observation alone never constitutes success.
- `integrity-catalog.mjs` — expected WP4 catalog shape for source-vs-target comparison of type/nullability/defaults, composite-FK column ordering and referential actions, not mere counts.
- `../tests/wp4-integrity-verification.test.mjs` — 25 mocked regression tests (Node built-ins only) exercising the REAL runner, guards and approved migration SQL through the installed Drizzle migrator against a constraint-emulating mocked client.
- Scenario H precondition corrected during this work package: the deterministic fixture carries exactly TWO occurrences under `TASK.A_FILTER` (`OCC.A_FILTER_DONE`, `OCC.A_FILTER_PENDING`); the precondition had expected three.
- Regression: `node --test tools/migration-recovery/tests/` — 327/327 PASS, exit 0 (302 preserved + 25 new); `node --test tools/migration-recovery/wp4/integrity.test.mjs` — 5/5 PASS, exit 0. Mock-only: NO live verification is claimed; approved migration SQL unchanged.

Phase boundaries: WP4B-1B = this mock-only verification runner (complete, self-verified, NOT independently approved); WP4B-2 = separately authorized live PostgreSQL verification (NOT started).

## WP4B-1B-R1 (2026-12-18, mock-only)

Execution-safety corrections for the WP4B-1B integrity verification runner. No database was probed, bound or connected; port 5437 remains a PROPOSED future allocation; no Docker commands were executed.

- **R1-01 (no implicit live action):** the CLI requires exactly one supported explicit command — absent, empty, unknown commands and extra arguments are rejected with usage and exit 2 BEFORE any config, evidence or pool access; arbitrary input is never echoed. Connected paths (`preflight`, `all`) run the REAL static candidate verification and target validation BEFORE evidence/pool creation; the core gates the real `targetProtectionOk` before any migration; per-run check results are cleared at the command boundary; the runner never claims Docker inspection.
- **R1-02 (stop on first failed scenario):** sentinel-based failure tracking in `executeScenario` (thrown null/undefined/false/0/'' count as failures — never truthiness); the core rejects failed/incomplete scenario results BEFORE any further client use, repeatability or PASS (exactly four migrator invocations on a scenario failure); every rejection-expecting scenario carries a structured expected violation identity; `matchExpectedViolation` is structured-only (no substring matching).
- **R1-03 (resource cleanup):** `withIntegrityClient` never swallows cleanup failures — release()/pool.end() failures are preserved (combined failures throw `AggregateError([primary, ...cleanup])`; combined failures can never yield success); a bounded shutdown window guarantees shutdown cannot wait indefinitely; `insertIntegrityFixtures` preserves a failed ROLLBACK alongside the original error.
- **R1-04 (evidence integrity):** the evidence root is relocated to the approved `tools/migration-recovery/evidence-wp4/` with a matching single root `.gitignore` rule; the saved record explicitly distinguishes MOCK from LIVE; candidate source identity + pinned SHA-256 hashes are recorded; structured observed-vs-expected violation identity (observed values are classified from the ACTUAL operation, never reconstructed from expectations, incl. nested `AggregateError` sanitization); no full row dumps (observed counts only); a failed FAIL finalization is never silently swallowed.
- Regression: `node --test tools/migration-recovery/tests/` — 354/354 PASS, exit 0 (327 preserved + 27 new); `node --test tools/migration-recovery/wp4/integrity.test.mjs` — 5/5 PASS, exit 0. Mock-only: NO live verification is claimed; approved migration SQL unchanged.

Phase boundaries: WP4B-1B-R1 = this bounded execution-safety correction (self-verified, NOT independently approved); WP4B-2 = separately authorized live PostgreSQL verification (NOT started).

## WP4B-1B-R1 follow-up (2026-12-18, mock-only)

- **Explicit scenario outcome contract:** every scenario fn A–L returns an EXPLICIT validated outcome (`successOutcome` A/I/J/K; `rejectionOutcome` with the observed identity classified from the actual operation B–H/L); `executeScenario` rejects missing/undefined/no-op/false/wrong-scenario/incomplete outcomes before any success is recorded; the runner enforces the A–L ordered/complete contract at the stage boundary.
- **Retained observed violation identity:** successful expected rejections retain the observed identity (sqlstate/table/constraint/column) separately from the approved expectation — individual saved sections AND `scenarioSummary`; mismatch preserved via the cause chain; only safe structured fields persisted, never raw messages.
- **Compromised-client discard:** a client whose scenario or fixture ROLLBACK failed is marked compromised and discarded via `release(error)` — never normal `release()`; no further SQL on it; dual failures preserve both diagnostics (`scenarioError` + new `rollbackError`) including falsy operation failures.
- Regression: `node --test tools/migration-recovery/tests/` — 362/362 PASS, exit 0 (354 preserved + 8 new); `node --test tools/migration-recovery/wp4/integrity.test.mjs` — 5/5 PASS, exit 0. Mock-only: NO live verification is claimed; approved migration SQL unchanged.
## WP4B-2-D2 (2026-12-30, offline) — occurrence household cascade correction

Defect WP4B-2-J-01 (2026-12-19 authorized live run, PostgreSQL 16.16): Scenario J's controlled household DELETE was rejected by the parent-side FK `occurrences_household_fk` on `task_occurrences` (284 checks passed, 1 failed, exit 1; SQLSTATE NOT_CAPTURED; trigger timing remains a hypothesis). Codex accepted D1's historical attribution and authorized D2 as the FIRST REVIEWED REPAIR ATTEMPT (0 repairs before it).

The unpublished, isolated WP4 candidate 0003 is corrected IN PLACE — a fresh-target candidate only: no journal change, no 0004, no application to any database, no production migration history rewritten, and the failed version remains preserved through the immutable base commits and the untouched evidence.

- `occurrences_household_fk` (`task_occurrences(household_id)` → `households(id)`): ON DELETE **NO ACTION → CASCADE**; ON UPDATE NO ACTION preserved.
- `occurrences_task_household_fk` (`task_id, household_id` → `recurring_tasks(id, household_id)`): NO ACTION on both delete and update — unchanged.
- All other actions, indexes, types, names, order, validation and nondeferrable behavior unchanged; the four statements remain in the corrected order 4, 1, 2, 3 with three breakpoint markers; `_journal.json` unchanged.

Two candidates now exist in the record — they must not be conflated:

| Candidate | 0003 SQL SHA-256 | 0003 snapshot SHA-256 | Where described |
|---|---|---|---|
| Former (base `4118493b`, committed `7865c5c5`) | `1e5d7d8f…de3756` (651 bytes) | `47255424…b715f` (28146 bytes) | the preserved live evidence `evidence-wp4/` |
| D2 (this work package) | `7cc718b4…e7f82b` (649 bytes) | `08a45b5f…24c915` (28144 bytes) | the D2 commit |

`_journal.json` remains `783b0d08…c5e2` for both. Pins updated: `integrity-candidate.mjs` (0003 SQL + snapshot) and `tests/checkout-reproducibility.test.mjs` (0003 SQL literal).

Offline regression coverage (new vs retained): NEW — static exactly-one-cascade assertion in `integrity.test.mjs` (replacing the blanket no-cascade assertion, equally strict), isolated schema action check, former-bytes negative controls (single inverse substitution on temporary copies, rejected independently by the new pins), FK referential-action drift injections (direct DELETE → NO ACTION, composite DELETE → CASCADE, unintended UPDATE cascade → post-0003 checkpoint), rejected household DELETE fail-closed stop (J failure, rollback+restoration, no K/L/repeatability/PASS), successful mock J row-state coverage; mock `enforceHouseholdDelete` now models the direct occurrence cascade (obsolete residual rejection removed). RETAINED — A–L scenarios, target guard, redaction, evidence, migration history, stage ordering, exact catalog, full row-preservation safeguards, all pre-existing corruption/fault tests.

Mock-only: NO live verification is claimed; the mock cannot prove PostgreSQL trigger/RI behavior; offline results cannot establish live cascade behavior or independent approval. WP4B-2 remains BLOCKED — CODEX REVIEW pending a separately authorized fresh-target live verification.
