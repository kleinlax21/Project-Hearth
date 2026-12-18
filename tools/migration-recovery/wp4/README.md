# WP4 — maintenance inventory chain (Stage 2A.1B)

Isolated copy of the WP3B schema (base 1e732e1) plus WP4A occurrence integrity. Not part of the active application; no live database is touched by this package.

## Layout
- schema.ts — copy of the WP3B isolated schema with the WP4A edits applied
- drizzle.config.ts — local config (schema ./schema.ts, out ./migrations, postgresql, no credentials)
- integrity.test.mjs — static regression test (Node built-ins only)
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
