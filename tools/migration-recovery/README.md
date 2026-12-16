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