-- Stage 2A.1B-WP3A — candidate custom migration 0002: controlled DATA BACKFILL
-- of task_occurrences.household_id.
--
-- Authoritative ownership relationship (the ONLY derivation used here):
--   task_occurrences.task_id -> recurring_tasks.id -> recurring_tasks.household_id
--
-- This migration performs NO schema changes. The only application-data mutation
-- is assignment of previously NULL task_occurrences.household_id from the
-- authoritative parent recurring task. Final constraints (NOT NULL enforcement,
-- occurrence household foreign keys) belong to WP4 and are deliberately NOT
-- implemented here.
--
-- Transaction behavior: the installed Drizzle PostgreSQL migrator
-- (drizzle-orm 0.45.4, PgDialect.migrate) executes all pending migration
-- statements and the migration-history INSERT inside ONE session transaction.
-- This file therefore contains NO BEGIN/COMMIT. Any RAISE EXCEPTION below
-- aborts that transaction, rolling back every statement of this migration; the
-- history row is only inserted after all statements succeed.
--
-- Concurrency: statements 1-2 take the two table-level locks. PostgreSQL
-- applies ONE lock mode to an entire comma-separated table list, so the two
-- different modes require two separate LOCK statements (WP3A-R1-01). They
-- ensure the prerequisite checks, the backfill UPDATE and the postcondition
-- checks observe a stable dataset within the single migration transaction:
--   * recurring_tasks IN SHARE MODE — blocks concurrent INSERT/UPDATE/DELETE
--     (ROW EXCLUSIVE conflicts with SHARE) while still allowing reads.
--   * task_occurrences IN SHARE ROW EXCLUSIVE MODE — blocks concurrent writes
--     while still allowing reads.
-- Application writers to these two tables block only for the duration of the
-- migration transaction; no database-wide lock is taken. Concurrent writers that
-- hold row locks may still surface as a PostgreSQL deadlock-detector abort,
-- which is fail-closed (the whole migration transaction rolls back). Migrations
-- should be run during a maintenance window.
--
-- Semantics:
--   A. Prerequisites (statement 3): abort on orphan occurrences, NULL or
--      missing authoritative task households, or conflicting non-null
--      occurrence ownership. Conflicts are never silently corrected.
--   B. Backfill (statement 4): updates ONLY rows whose household_id IS SQL
--      NULL, deriving the value exclusively from the parent recurring task.
--      Matching existing non-null ownership is never rewritten.
--   C. Postconditions (statement 5): abort unless no NULL ownership remains,
--      every occurrence agrees with its parent task, no orphan or invalid
--      authoritative relationship exists, and populated ownership was not
--      reduced (post count == pre count + updated count).
--   D. Empty datasets: every check is a count over a set; zero rows pass
--      trivially. Already-correct datasets: the UPDATE matches no rows and all
--      checks pass. The Drizzle migrator's history-based skip (created_at
--      ordering) normally prevents re-execution; the SQL itself is also
--      non-destructive if it were re-run against an already-backfilled dataset.

LOCK TABLE "recurring_tasks" IN SHARE MODE;
--> statement-breakpoint

LOCK TABLE "task_occurrences" IN SHARE ROW EXCLUSIVE MODE;
--> statement-breakpoint

DO $$
DECLARE
  v_orphan_occurrences bigint;
  v_null_task_household bigint;
  v_missing_household bigint;
  v_conflicting_ownership bigint;
BEGIN
  -- A1. Every task occurrence must reference an existing recurring task.
  SELECT count(*) INTO v_orphan_occurrences
  FROM "task_occurrences" o
  LEFT JOIN "recurring_tasks" t ON t."id" = o."task_id"
  WHERE t."id" IS NULL;

  -- A2a. Every referenced recurring task must have a non-null household.
  SELECT count(*) INTO v_null_task_household
  FROM "task_occurrences" o
  JOIN "recurring_tasks" t ON t."id" = o."task_id"
  WHERE t."household_id" IS NULL;

  -- A2b. Every derived household must exist in the households table.
  SELECT count(*) INTO v_missing_household
  FROM "task_occurrences" o
  JOIN "recurring_tasks" t ON t."id" = o."task_id"
  LEFT JOIN "households" h ON h."id" = t."household_id"
  WHERE t."household_id" IS NOT NULL AND h."id" IS NULL;

  -- A3. Existing non-null occurrence ownership must agree with the
  -- authoritative recurring-task household. A conflicting non-null household
  -- is NEVER silently corrected; the migration aborts instead.
  SELECT count(*) INTO v_conflicting_ownership
  FROM "task_occurrences" o
  JOIN "recurring_tasks" t ON t."id" = o."task_id"
  WHERE o."household_id" IS NOT NULL
    AND o."household_id" IS DISTINCT FROM t."household_id";

  IF v_orphan_occurrences > 0 THEN
    RAISE EXCEPTION 'WP3A 0002 prerequisite failure: % task occurrence(s) reference a missing recurring task', v_orphan_occurrences;
  END IF;
  IF v_null_task_household > 0 THEN
    RAISE EXCEPTION 'WP3A 0002 prerequisite failure: % task occurrence(s) reference a recurring task with a NULL household_id', v_null_task_household;
  END IF;
  IF v_missing_household > 0 THEN
    RAISE EXCEPTION 'WP3A 0002 prerequisite failure: % task occurrence(s) derive a household_id that does not exist in households', v_missing_household;
  END IF;
  IF v_conflicting_ownership > 0 THEN
    RAISE EXCEPTION 'WP3A 0002 prerequisite failure: % task occurrence(s) have a non-null household_id conflicting with their parent recurring task', v_conflicting_ownership;
  END IF;
END
$$;
--> statement-breakpoint

DO $$
DECLARE
  v_pre_populated bigint;
  v_updated bigint;
BEGIN
  -- Capture the pre-update populated-ownership count as a transaction-local
  -- setting so the postcondition block can verify that populated ownership was
  -- not reduced. set_config(..., true) scopes the setting to this transaction;
  -- it disappears on rollback.
  SELECT count(*) INTO v_pre_populated
  FROM "task_occurrences"
  WHERE "household_id" IS NOT NULL;
  PERFORM set_config('hearth.wp3a_0002.pre_populated', v_pre_populated::text, true);

  -- B. Backfill only unresolved ownership: update ONLY rows whose household_id
  -- is SQL NULL, deriving the value exclusively from the referenced recurring
  -- task (task_id -> recurring_tasks.id -> household_id). Deterministic,
  -- set-based; matching existing non-null ownership is never rewritten.
  -- The parent IS NOT NULL guard is defense in depth: the prerequisite block
  -- above must already have aborted if any referenced task lacked a household.
  UPDATE "task_occurrences" o
  SET "household_id" = t."household_id"
  FROM "recurring_tasks" t
  WHERE o."household_id" IS NULL
    AND o."task_id" = t."id"
    AND t."household_id" IS NOT NULL;

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  PERFORM set_config('hearth.wp3a_0002.updated', v_updated::text, true);
END
$$;
--> statement-breakpoint

DO $$
DECLARE
  v_pre_populated bigint;
  v_updated bigint;
  v_post_populated bigint;
  v_null_remaining bigint;
  v_mismatched bigint;
  v_orphan_occurrences bigint;
  v_invalid_authoritative bigint;
BEGIN
  -- Fail closed if the transaction-local bookkeeping settings from the previous
  -- block are missing (they are set within this same migration transaction).
  v_pre_populated := nullif(current_setting('hearth.wp3a_0002.pre_populated', true), '')::bigint;
  v_updated := nullif(current_setting('hearth.wp3a_0002.updated', true), '')::bigint;
  IF v_pre_populated IS NULL OR v_updated IS NULL THEN
    RAISE EXCEPTION 'WP3A 0002 postcondition failure: migration bookkeeping settings are missing';
  END IF;

  -- C1. No task occurrence may have a NULL household_id afterwards.
  SELECT count(*) INTO v_null_remaining
  FROM "task_occurrences"
  WHERE "household_id" IS NULL;

  -- C2. Every occurrence household must match its parent recurring task.
  SELECT count(*) INTO v_mismatched
  FROM "task_occurrences" o
  JOIN "recurring_tasks" t ON t."id" = o."task_id"
  WHERE o."household_id" IS DISTINCT FROM t."household_id";

  -- C3a. No orphan occurrences (every occurrence references an existing task).
  SELECT count(*) INTO v_orphan_occurrences
  FROM "task_occurrences" o
  LEFT JOIN "recurring_tasks" t ON t."id" = o."task_id"
  WHERE t."id" IS NULL;

  -- C3b. No invalid authoritative relationship: every recurring task has a
  -- non-null household that exists in the households table.
  SELECT count(*) INTO v_invalid_authoritative
  FROM "recurring_tasks" t
  LEFT JOIN "households" h ON h."id" = t."household_id"
  WHERE t."household_id" IS NULL OR h."id" IS NULL;

  -- C4. Existing correctly populated ownership remains unchanged: the
  -- populated count after the backfill must equal the pre-update count plus
  -- exactly the number of rows the backfill UPDATE reported. The UPDATE
  -- matches only NULL-household rows, so non-null ownership cannot be altered.
  SELECT count(*) INTO v_post_populated
  FROM "task_occurrences"
  WHERE "household_id" IS NOT NULL;

  IF v_null_remaining > 0 THEN
    RAISE EXCEPTION 'WP3A 0002 postcondition failure: % task occurrence(s) still have a NULL household_id', v_null_remaining;
  END IF;
  IF v_mismatched > 0 THEN
    RAISE EXCEPTION 'WP3A 0002 postcondition failure: % task occurrence(s) have a household_id that differs from their parent recurring task', v_mismatched;
  END IF;
  IF v_orphan_occurrences > 0 THEN
    RAISE EXCEPTION 'WP3A 0002 postcondition failure: % task occurrence(s) reference a missing recurring task', v_orphan_occurrences;
  END IF;
  IF v_invalid_authoritative > 0 THEN
    RAISE EXCEPTION 'WP3A 0002 postcondition failure: % recurring task(s) have a NULL or non-existent household_id', v_invalid_authoritative;
  END IF;
  IF v_post_populated <> v_pre_populated + v_updated THEN
    RAISE EXCEPTION 'WP3A 0002 postcondition failure: populated ownership count changed unexpectedly (pre=%, updated=%, post=%)', v_pre_populated, v_updated, v_post_populated;
  END IF;
END
$$;