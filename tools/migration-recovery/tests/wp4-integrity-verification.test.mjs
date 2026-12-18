/**
 * Stage 2A.1B-WP4B-1B — isolated WP4 occurrence-integrity verification:
 * mock-only regression tests for the WP4 integrity runner.
 *
 * These tests exercise the ACTUAL production code paths — integrity-target
 * guard validation, approved migration hash verification, the core integrity
 * orchestration (coreIntegrityScenario), the occurrence-integrity scenarios
 * A–L (executeScenario against a constraint-emulating mock), catalog-shape
 * comparison and the real CLI dispatch (executeIntegrityCommand) — with the
 * installed Drizzle migrator running against a mocked database client. No
 * live database is contacted; no Docker container is started, stopped or
 * modified; evidence writes are suppressed via the evidence seam (null
 * directory) unless a test explicitly supplies a temporary directory.
 *
 * Run:  node --test tools/migration-recovery/tests/wp4-integrity-verification.test.mjs
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  executeIntegrityCommand,
  coreIntegrityScenario,
  configureSeams,
  resetSeams,
  clearCheckResults,
  getCheckResults,
  scenarioIntegrityTargetProtection,
  INTEGRITY_EVIDENCE_STAGES,
  integrityIdentityChecks,
  integrityEmptyDatabaseChecks,
  integrityHistoryChecks,
  insertIntegrityFixtures,
  integrityPreIntegrityCatalogChecks,
  integrityPostIntegrityCatalogChecks,
  integrityBackfillOwnershipChecks,
  integrityScenarioStage,
  createIntegrityPool,
  withIntegrityClient,
  EXPECTED_ADDITIVE_COLUMN_METADATA,
} from '../wp4/run-integrity-verification.mjs';
import {
  SCEN,
  SCENARIOS,
  executeScenario,
  classifyPgError,
  matchExpectedViolation,
  validateScenarioUuids,
  checkBackfilledOwnership,
} from '../wp4/integrity-scenarios.mjs';
import {
  EXPECTED_WP4_FOREIGN_KEYS,
  EXPECTED_WP4_EXPLICIT_INDEXES,
  EXPECTED_PKEY_INDEXES,
} from '../wp4/integrity-catalog.mjs';
import {
  FIXTURES,
  FIXTURE_INSERT_ORDER,
  BASELINE_COLUMNS,
  HOUSEHOLD_A,
  HOUSEHOLD_B,
  TASK,
  OCC,
} from '../fixtures.mjs';
import { validateIntegrityTarget } from '../wp4/integrity-target-guard.mjs';
import { validateMigrationTestTarget } from '../target-guard.mjs';
import { validateUpgradeTarget } from '../upgrade-target-guard.mjs';
import { validateBackfillTarget } from '../wp3/backfill-target-guard.mjs';
import { migrate as realMigrate } from 'drizzle-orm/node-postgres/migrator';

// Config-validation-only target: the guard validates this URL string only;
// every pool factory used below is mocked, so no connection is ever made.
const MOCK_URL =
  'postgresql://hearth_integrity_test:wp4b_mock_only@127.0.0.1:5437/hearth_migration_integrity_test';
process.env.HEARTH_MIGRATION_INTEGRITY_TEST_URL = MOCK_URL;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WP4_MIGRATIONS = path.join(HERE, '..', 'wp4', 'migrations');
const EVIDENCE_WP4_DIR = path.join(HERE, '..', 'wp4', 'evidence-wp4');
const sha256File = (p) =>
  crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const HASH_0000 = sha256File(path.join(WP4_MIGRATIONS, '0000_mean_spectrum.sql'));
const HASH_0001 = sha256File(path.join(WP4_MIGRATIONS, '0001_additive_stage2a.sql'));
const HASH_0002 = sha256File(path.join(WP4_MIGRATIONS, '0002_backfill_task_occurrence_households.sql'));
const HASH_0003 = sha256File(path.join(WP4_MIGRATIONS, '0003_occurrence_integrity.sql'));

const CORRECT_IDENTITY = {
  db: 'hearth_migration_integrity_test',
  usr: 'hearth_integrity_test',
  port: 5432, // container-internal listen port
  version: 'PostgreSQL 16.16 on x86_64-pc-linux-musl',
};
// Additive 0001 column defaults that PostgreSQL applies to pre-existing rows
// once ALTER TABLE ADD COLUMN ... DEFAULT runs (emulated by the mock).
const ADDITIVE_DEFAULTS = {
  recurring_tasks: {
    interval_days: '1',
    start_mode: 'date',
    start_date: null,
    supply_product_id: null,
    supply_location_id: null,
    supply_quantity: '1',
  },
  stock_balances: { threshold: '0' },
  task_occurrences: { household_id: null },
};

// Additive 0001 columns absent from the baseline schema, with the ACTUAL
// PostgreSQL 16 information_schema representations (confirmed against the
// WP2A/WP2B live evidence): node-postgres returns integer defaults as strings.
const ADDITIVE_COLUMN_ROWS = [
  ['recurring_tasks', 'interval_days', 'integer', null, '1', 'NO'],
  ['recurring_tasks', 'start_mode', 'character varying', 20, "'date'::character varying", 'NO'],
  ['recurring_tasks', 'start_date', 'timestamp without time zone', null, null, 'YES'],
  ['recurring_tasks', 'supply_product_id', 'uuid', null, null, 'YES'],
  ['recurring_tasks', 'supply_location_id', 'uuid', null, null, 'YES'],
  ['recurring_tasks', 'supply_quantity', 'integer', null, '1', 'NO'],
  ['stock_balances', 'threshold', 'integer', null, '0', 'NO'],
  ['task_occurrences', 'household_id', 'uuid', null, null, 'YES'],
].map(([table_name, column_name, data_type, character_maximum_length, column_default, is_nullable]) => ({
  table_name,
  column_name,
  data_type,
  character_maximum_length,
  column_default,
  is_nullable,
}));

const BASELINE_COLUMN_METADATA = {
  'recurring_tasks.frequency': { data_type: 'character varying', character_maximum_length: 50, is_nullable: 'NO' },
  'recurring_tasks.due_date': { data_type: 'timestamp without time zone', is_nullable: 'YES' },
  'recurring_tasks.next_due_date': { data_type: 'timestamp without time zone', is_nullable: 'YES' },
  'recurring_tasks.supply_requirement_id': { data_type: 'uuid', is_nullable: 'YES' },
};

function baselineColumnRows() {
  const rows = [];
  for (const table of FIXTURE_INSERT_ORDER) {
    for (const column of BASELINE_COLUMNS[table]) {
      const override = BASELINE_COLUMN_METADATA[`${table}.${column}`] ?? {};
      rows.push({
        table_name: table,
        column_name: column,
        data_type: override.data_type ?? 'text',
        character_maximum_length: override.character_maximum_length ?? null,
        column_default: override.column_default ?? null,
        is_nullable: override.is_nullable ?? 'YES',
      });
    }
  }
  return rows;
}

function actionCode(rule) {
  return { 'no action': 'a', cascade: 'c', 'set null': 'n', restrict: 'r', 'set default': 'd' }[rule];
}

function constraintRows(integrityApplied) {
  const fkCount = integrityApplied ? EXPECTED_WP4_FOREIGN_KEYS.length : 16;
  const rows = EXPECTED_WP4_FOREIGN_KEYS.slice(0, fkCount).map((e) => ({
    conname: e.conname,
    contype: 'f',
    convalidated: true,
    source_table: e.sourceTable,
    target_table: e.targetTable,
    source_columns: [...e.sourceColumns],
    target_columns: [...e.targetColumns],
    confdeltype: actionCode(e.deleteRule),
    confupdtype: actionCode(e.updateRule),
  }));
  if (integrityApplied) {
    rows.push({
      conname: 'recurring_tasks_id_household_uq',
      contype: 'u',
      convalidated: true,
      source_table: 'recurring_tasks',
      target_table: 'recurring_tasks',
      source_columns: ['id', 'household_id'],
      target_columns: null,
      confdeltype: 'a',
      confupdtype: 'a',
    });
  }
  return rows;
}

function indexRows(integrityApplied) {
  const explicit = integrityApplied
    ? EXPECTED_WP4_EXPLICIT_INDEXES
    : EXPECTED_WP4_EXPLICIT_INDEXES.filter((e) => e.indexName !== 'recurring_tasks_id_household_uq');
  const rows = explicit.map((e) => ({
    index_name: e.indexName,
    table_name: e.table,
    indisunique: e.unique,
    indisvalid: true,
    indisready: true,
    index_columns: e.indexName === 'recurring_tasks_id_household_uq'
      ? ['id', 'household_id']
      : null,
  }));
  rows.push(...EXPECTED_PKEY_INDEXES.map((name) => ({
    index_name: name,
    table_name: name.replace(/_pkey$/, ''),
    indisunique: false,
    indisvalid: true,
    indisready: true,
    index_columns: null,
  })));
  return rows;
}

// R2A-02 (inherited convention): split a SELECT column list on TOP-LEVEL
// commas only — to_char(...) expressions contain a comma inside their
// function arguments.
function splitTopLevelExpressions(list) {
  const parts = [];
  let current = '';
  let depth = 0;
  let inQuote = false;
  for (const ch of list) {
    if (ch === "'") inQuote = !inQuote;
    if (!inQuote && ch === '(') depth += 1;
    if (!inQuote && ch === ')') depth -= 1;
    if (ch === ',' && depth === 0 && !inQuote) {
      parts.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim() !== '') parts.push(current);
  return parts.map((p) => p.trim());
}

const TO_CHAR_EXPR = /^to_char\(\"([a-z_]+)\",\s*'[^']*'\)\s+as\s+\"([a-z_]+)\"$/;

// Emulates PostgreSQL to_char(timestamp, 'YYYY-MM-DD HH24:MI:SS.US'): exactly
// six fractional decimal places; SQL NULL stays SQL NULL. Actual PostgreSQL
// to_char behaviour is verified during the authorized WP4B-2 live run.
function mockToCharTimestamp(value) {
  if (value === null || value === undefined) return null;
  const m = String(value).match(/^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})(?:\.(\d+))?$/);
  if (!m) return String(value);
  const frac = (m[2] ?? '').padEnd(6, '0').slice(0, 6);
  return `${m[1]}.${frac}`;
}
class MockPgError extends Error {
  constructor(code, props = {}) {
    super(props.message ?? `mock PostgreSQL error ${code}`);
    this.name = 'MockPgError';
    this.code = code;
    Object.assign(this, props);
  }
}

// Mock database client with PostgreSQL constraint emulation. It answers the
// query shapes the integrity runner and the Drizzle migrator actually send:
//   * lifecycle: to_regclass / select 1 / current_database identity / create schema
//   * migrator: __drizzle_migrations (read/create/insert), DDL no-ops
//   * catalog: pg_tables / information_schema.columns / pg_constraint / pg_index
//   * scenarios: count(*), filtered selects, INSERT with FK/NOT-NULL enforcement,
//     UPDATE with FK enforcement, DELETE with cascade + NO ACTION emulation,
//     BEGIN/COMMIT/ROLLBACK snapshot transaction stack
// Fault-injection options let a test make a rejection NOT match its expected
// violation (wrong SQLSTATE) or make ROLLBACK fail (rollbackFailed path).

// Migration files open with `--` comment header blocks. The Drizzle migrator
// splits each file on `--> statement-breakpoint`, so the FIRST chunk of a file
// begins with those comment lines before the first real statement. Routing must
// see the first statement, so strip leading full-line `--` comments (and blank
// lines) before matching. Inline comments inside a statement are untouched.
function stripLeadingSqlComments(text) {
  const lines = String(text).split('\n');
  let i = 0;
  while (i < lines.length) {
    const t = lines[i].trim();
    if (t === '' || t.startsWith('--')) i += 1;
    else break;
  }
  return lines.slice(i).join('\n');
}

function integrityMock(options = {}) {
  const {
    identity = {},
    seedHistory = [],
    seedHistoryTable = false,
    seedTables = [],
    wrongNullErrorCode = null, // fault: NOT NULL rejection reports this SQLSTATE
    rollbackThrows = false, // fault: ROLLBACK fails (rollbackFailed path)
    noIntegrityEnforcement = false, // fault: 0003 constraints never fire (unexpected success)
  } = options;

  const state = {
    tables: new Set(seedTables),
    history: seedHistory.map((r) => ({ ...r })),
    historyTableExists: seedHistoryTable,
    rows: {},
    additiveApplied: false,
    backfilled: false,
    integrityApplied: false,
    queries: [],
    txStack: [],
  };

  const tasksById = () =>
    new Map((state.rows.recurring_tasks ?? []).map((t) => [String(t.id), t]));
  const householdsById = () =>
    new Set((state.rows.households ?? []).map((h) => String(h.id)));

  function applyBackfill() {
    // Emulates the 0002 backfill UPDATE ... WHERE household_id IS NULL: only
    // unresolved ownership is filled, from the authoritative parent task.
    const tasks = state.rows.recurring_tasks ?? [];
    for (const o of state.rows.task_occurrences ?? []) {
      if (o.household_id === null || o.household_id === undefined) {
        const t = tasks.find((task) => String(task.id) === String(o.task_id));
        o.household_id = t ? t.household_id : null;
      }
    }
    state.backfilled = true;
  }

  function enforceOccurrenceInsert(row) {
    // Baseline 0000 FK: task_id -> recurring_tasks.id (always present).
    if (!tasksById().has(String(row.task_id))) {
      throw new MockPgError('23503', {
        constraint: 'task_occurrences_task_id_recurring_tasks_id_fk',
        table: 'task_occurrences',
        column: 'task_id',
        message: 'insert or update on table "task_occurrences" violates foreign key constraint "task_occurrences_task_id_recurring_tasks_id_fk"',
      });
    }
    if (!state.integrityApplied || noIntegrityEnforcement) return;
    if (row.household_id === null || row.household_id === undefined) {
      throw new MockPgError(wrongNullErrorCode ?? '23502', {
        column: 'household_id',
        table: 'task_occurrences',
        message: 'null value in column "household_id" of relation "task_occurrences" violates not-null constraint',
      });
    }
    const t = tasksById().get(String(row.task_id));
    if (String(t.household_id ?? '') !== String(row.household_id ?? '')) {
      throw new MockPgError('23503', {
        constraint: 'occurrences_task_household_fk',
        table: 'task_occurrences',
        message: 'insert or update on table "task_occurrences" violates foreign key constraint "occurrences_task_household_fk"',
      });
    }
    if (!householdsById().has(String(row.household_id))) {
      throw new MockPgError('23503', {
        constraint: 'occurrences_household_fk',
        table: 'task_occurrences',
        column: 'household_id',
        message: 'insert or update on table "task_occurrences" violates foreign key constraint "occurrences_household_fk"',
      });
    }
  }

  function enforceTaskInsert(row) {
    if (!householdsById().has(String(row.household_id))) {
      throw new MockPgError('23503', {
        constraint: 'recurring_tasks_household_id_households_id_fk',
        table: 'recurring_tasks',
        column: 'household_id',
      });
    }
  }
  function enforceOccurrenceUpdate(target, changes) {
    const prospective = { ...target, ...changes };
    if (!state.integrityApplied) {
      Object.assign(target, changes);
      return;
    }
    if ('household_id' in changes && (changes.household_id === null || changes.household_id === undefined)) {
      throw new MockPgError(wrongNullErrorCode ?? '23502', { column: 'household_id', table: 'task_occurrences' });
    }
    if ('task_id' in changes && !tasksById().has(String(changes.task_id))) {
      throw new MockPgError('23503', {
        constraint: 'task_occurrences_task_id_recurring_tasks_id_fk',
        table: 'task_occurrences',
        column: 'task_id',
      });
    }
    const t = tasksById().get(String(prospective.task_id));
    if (!t) {
      throw new MockPgError('23503', {
        constraint: 'task_occurrences_task_id_recurring_tasks_id_fk',
        table: 'task_occurrences',
        column: 'task_id',
      });
    }
    if (String(t.household_id ?? '') !== String(prospective.household_id ?? '')) {
      throw new MockPgError('23503', {
        constraint: 'occurrences_task_household_fk',
        table: 'task_occurrences',
      });
    }
    if (!householdsById().has(String(prospective.household_id))) {
      throw new MockPgError('23503', {
        constraint: 'occurrences_household_fk',
        table: 'task_occurrences',
        column: 'household_id',
      });
    }
    Object.assign(target, changes);
  }

  function enforceTaskUpdate(target, changes) {
    if (!('household_id' in changes) || !state.integrityApplied) {
      Object.assign(target, changes);
      return;
    }
    const newHH = String(changes.household_id ?? '');
    const dependents = (state.rows.task_occurrences ?? []).filter(
      (o) => String(o.task_id) === String(target.id),
    );
    if (dependents.some((o) => String(o.household_id ?? '') !== newHH)) {
      // Immediate NO ACTION composite FK on task_occurrences.household_id.
      throw new MockPgError('23503', {
        constraint: 'occurrences_task_household_fk',
        table: 'task_occurrences',
      });
    }
    Object.assign(target, changes);
  }

  function enforceHouseholdDelete(hhId) {
    const hh = String(hhId);
    const tasksWithHH = (state.rows.recurring_tasks ?? []).filter(
      (t) => String(t.household_id) === hh,
    );
    const taskIds = new Set(tasksWithHH.map((t) => String(t.id)));
    // NO ACTION residual check: occurrences referencing this household whose
    // parent tasks are NOT deleted by the cascade would violate
    // occurrences_household_fk.
    const residual = (state.rows.task_occurrences ?? []).filter(
      (o) => String(o.household_id) === hh && !taskIds.has(String(o.task_id)),
    );
    if (residual.length > 0) {
      throw new MockPgError('23503', {
        constraint: 'occurrences_household_fk',
        table: 'task_occurrences',
        column: 'household_id',
      });
    }
    // Cascade: delete tasks of this household, then occurrences of those tasks.
    state.rows.recurring_tasks = (state.rows.recurring_tasks ?? []).filter(
      (t) => String(t.household_id) !== hh,
    );
    state.rows.task_occurrences = (state.rows.task_occurrences ?? []).filter(
      (o) => !taskIds.has(String(o.task_id)),
    );
    state.rows.households = (state.rows.households ?? []).filter(
      (h) => String(h.id) !== hh,
    );
  }

  function enforceTaskDelete(taskId) {
    const id = String(taskId);
    // The approved baseline FK task_occurrences_task_id_recurring_tasks_id_fk
    // is ON DELETE CASCADE: deleting a task cascades to its occurrences
    // (scenario I verifies this).
    state.rows.task_occurrences = (state.rows.task_occurrences ?? []).filter(
      (o) => String(o.task_id) !== id,
    );
    state.rows.recurring_tasks = (state.rows.recurring_tasks ?? []).filter(
      (t) => String(t.id) !== id,
    );
  }

  const client = {
    async query(q, params) {
      // The Drizzle migrator passes a query object ({ text, rowMode, types });
      // the runner passes plain strings. Mirror the upgrade mock convention.
      const text = typeof q === 'string' ? q : q.text;
      // Strip leading `--` comment headers so routing sees the first statement.
      const lower = stripLeadingSqlComments(text).toLowerCase().trim();
      state.queries.push(lower);

      // Transaction control (Drizzle session.transaction issues begin/commit/
      // rollback as bare statements). BEGIN snapshots the complete row state so
      // ROLLBACK restores it (scenario isolation + restoration verification).
      if (lower === 'begin') {
        state.txStack.push(JSON.parse(JSON.stringify(state.rows)));
        return { rows: [] };
      }
      if (lower === 'commit') {
        state.txStack.pop();
        return { rows: [] };
      }
      if (lower === 'rollback') {
        if (options.rollbackThrows) {
          throw new Error('simulated rollback failure (fault injection)');
        }
        const snapshot = state.txStack.pop();
        if (snapshot) state.rows = snapshot;
        return { rows: [] };
      }

      // Runner's history-table existence probe (HISTORY_EXISTS_SQL). Its string
      // literal contains 'drizzle.__drizzle_migrations', so this probe MUST be
      // matched before the migrator history-table branch below (same ordering
      // convention as tests/cli-dispatch.test.mjs).
      if (lower.includes('to_regclass')) {
        return { rows: [{ reg: state.historyTableExists ? '16385' : null }] };
      }

      // Drizzle migrator internal history table handling.
      if (lower.includes('__drizzle_migrations')) {
        if (lower.includes('insert into')) {
          const hash = String(params?.[0]);
          if (hash === HASH_0001) state.additiveApplied = true;
          if (hash === HASH_0002) applyBackfill();
          if (hash === HASH_0003) state.integrityApplied = true;
          state.history.push({
            id: state.history.length + 1,
            hash,
            created_at: String(params?.[1]),
          });
          return { rows: [] };
        }
        if (lower.includes('create table')) {
          state.historyTableExists = true;
          return { rows: [] };
        }
        const rows = [...state.history];
        if (lower.includes('desc')) {
          rows.sort((a, b) => Number(b.created_at) - Number(a.created_at));
        } else {
          rows.sort((a, b) => Number(a.created_at) - Number(b.created_at));
        }
        return { rows };
      }

      // Runner lifecycle / identity probes.
      if (lower === 'select 1') {
        return { rows: [{ '?column?': 1 }] };
      }
      if (lower.includes('current_database')) {
        return { rows: [{ ...CORRECT_IDENTITY, ...identity }] };
      }
      if (lower.includes('create schema')) {
        return { rows: [] };
      }
      // Catalog shape probes.
      if (lower.includes('pg_tables')) {
        const names = [...state.tables].sort();
        return { rows: names.map((tablename) => ({ tablename })) };
      }
      if (lower.includes('information_schema.columns')) {
        let rows = state.additiveApplied
          ? [...baselineColumnRows(), ...ADDITIVE_COLUMN_ROWS]
          : baselineColumnRows();
        if (state.integrityApplied) {
          rows = rows.map((r) =>
            r.table_name === 'task_occurrences' && r.column_name === 'household_id'
              ? { ...r, is_nullable: 'NO' }
              : r,
          );
        }
        return { rows };
      }
      if (lower.includes('pg_constraint')) {
        return { rows: constraintRows(state.integrityApplied) };
      }
      if (lower.includes('pg_index')) {
        return { rows: indexRows(state.integrityApplied) };
      }

      // Fixture count verification + scenario count probes (optional WHERE).
      if (lower.includes('count(*)')) {
        const m = lower.match(/from ([a-z_]+)(?: where ([a-z_]+) = \$1)?/);
        let rows = state.rows[m[1]] ?? [];
        if (m[2]) rows = rows.filter((r) => String(r[m[2]]) === String(params?.[0]));
        const n = rows.length;
        return { rows: [{ count: n, n }] };
      }

      // Migration DDL that carries no emulated data semantics. The 0002 DO
      // blocks: the backfill block performs the chain's only application-data
      // mutation and is emulated; the prerequisite/postcondition blocks are
      // no-ops (their PostgreSQL semantics are verified in WP4B-2 live).
      if (/^(lock table|do \$\$|alter table|create (?:unique )?index|savepoint|release savepoint|rollback to savepoint)/.test(lower)) {
        if (lower.startsWith('do $$') && lower.includes('update "task_occurrences"')) {
          applyBackfill();
        }
        return { rows: [] };
      }
      const createTable = lower.match(/^create table(?: if not exists)? "?([a-z_][a-z0-9_]*)"?\s*\(/);
      if (createTable) {
        state.tables.add(createTable[1]);
        return { rows: [] };
      }

      // Fixture + scenario INSERTs (parameterized, explicit column lists) with
      // PostgreSQL constraint emulation.
      const insert = lower.match(/^insert into ([a-z_]+) \(([^)]+)\) values/i);
      if (insert) {
        const table = insert[1];
        const cols = insert[2].split(',').map((c) => c.trim().replace(/"/g, ''));
        const row = {};
        cols.forEach((c, i) => {
          row[c] = params?.[i] ?? null;
        });
        if (table === 'task_occurrences') enforceOccurrenceInsert(row);
        if (table === 'recurring_tasks') enforceTaskInsert(row);
        (state.rows[table] ??= []).push(row);
        return { rows: [] };
      }
      // Scenario UPDATEs (single-column, WHERE id = $2) with FK emulation.
      const update = lower.match(/^update ([a-z_]+) set ([a-z_]+) = \$1 where id = \$2$/);
      if (update) {
        const [, table, column] = update;
        const target = (state.rows[table] ?? []).find(
          (r) => String(r.id) === String(params?.[1]),
        );
        if (!target) return { rows: [] };
        const changes = { [column]: params?.[0] };
        if (table === 'task_occurrences') enforceOccurrenceUpdate(target, changes);
        if (table === 'recurring_tasks') enforceTaskUpdate(target, changes);
        return { rows: [] };
      }

      // Scenario DELETEs (WHERE id = $1) with cascade emulation.
      const del = lower.match(/^delete from ([a-z_]+) where id = \$1$/);
      if (del) {
        const table = del[1];
        if (table === 'recurring_tasks') enforceTaskDelete(params?.[0]);
        else if (table === 'households') enforceHouseholdDelete(params?.[0]);
        else {
          state.rows[table] = (state.rows[table] ?? []).filter(
            (r) => String(r.id) !== String(params?.[0]),
          );
        }
        return { rows: [] };
      }

      // Generic SELECT projection over stored rows (capture queries format
      // timestamp columns server-side via to_char; scenario lookups filter by
      // WHERE column = $1).
      const select = lower.match(/^select (.+?) from ([a-z_]+)(.*)$/i);
      if (select) {
        const [, collist, table, rest] = select;
        let stored = state.rows[table] ?? [];
        const whereM = rest.match(/where ([a-z_]+) = \$1/);
        if (whereM) {
          stored = stored.filter((r) => String(r[whereM[1]]) === String(params?.[0]));
        }
        const exprs = splitTopLevelExpressions(collist);
        const rows = stored.map((r) => {
          const out = {};
          for (const expr of exprs) {
            const toChar = expr.match(TO_CHAR_EXPR);
            const c = toChar ? toChar[2] : expr.replace(/"/g, '');
            const src = toChar ? toChar[1] : c;
            let value = src in r ? r[src] : null;
            if (toChar && value !== null && value !== undefined) {
              value = mockToCharTimestamp(value);
            }
            out[c] = value;
            // Emulate ALTER TABLE ADD COLUMN ... DEFAULT for pre-existing rows.
            if (state.additiveApplied) {
              const defs = ADDITIVE_DEFAULTS[table] ?? {};
              if (defs[c] !== undefined && !(src in r)) out[c] = defs[c];
            }
          }
          return out;
        });
        if (rest.includes('order by')) {
          rows.sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1));
        }
        return { rows };
      }

      throw new Error(`IntegrityMock: unmocked query: ${text}`);
    },
    release() {
      state.released = true;
    },
  };

  return { client, state };
}

function integrityHarness(options = {}) {
  const mock = integrityMock(options);
  const order = [];
  const pool = {
    async connect() {
      order.push('connect');
      return mock.client;
    },
    async end() {
      order.push('end');
    },
  };
  return { mock, pool, order };
}

function useMocks(harness) {
  configureSeams({ poolFactory: () => harness.pool, evidenceDir: null });
}

function captureConsole() {
  const lines = [];
  const origLog = console.log;
  const origError = console.error;
  console.log = (...args) => lines.push(args.map((a) => String(a)).join(' '));
  console.error = (...args) => lines.push(args.map((a) => String(a)).join(' '));
  return {
    lines,
    async run(fn) {
      try {
        return await fn();
      } finally {
        console.log = origLog;
        console.error = origError;
      }
    },
  };
}

function failedChecks() {
  return getCheckResults().filter((r) => !r.ok);
}

beforeEach(() => {
  clearCheckResults();
});

afterEach(() => {
  resetSeams();
  clearCheckResults();
});
// ---------------------------------------------------------------------------
// Import-time purity (no env reads, no connects, no fs writes, no output)
// ---------------------------------------------------------------------------

test('the integrity runner has no import-time side effects', async () => {
  const { execFileSync } = await import('node:child_process');
  const script = path.join(os.tmpdir(), `wp4b-import-probe-${process.pid}.mjs`);
  fs.writeFileSync(
    script,
    `const mod = await import(${JSON.stringify(new URL(`../wp4/run-integrity-verification.mjs`, import.meta.url).href)});\n` +
      `process.stdout.write('EXPORTS:' + Object.keys(mod).length + '\\n');\n`,
  );
  try {
    // Import with the target configuration REMOVED: an import-time env read,
    // connection attempt or evidence write would surface as output, a throw or
    // a created directory.
    const env = { ...process.env };
    delete env.HEARTH_MIGRATION_INTEGRITY_TEST_URL;
    const stdout = execFileSync(process.execPath, [script], {
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30000,
    });
    assert.match(stdout, /^EXPORTS:\d+\n$/);
  } finally {
    fs.rmSync(script, { force: true });
  }
  // The evidence directory is created lazily on a LIVE run only — never by an
  // import.
  assert.equal(fs.existsSync(EVIDENCE_WP4_DIR), false,
    'importing the integrity runner must not create the evidence directory');
});

test('the runner exports the documented core surface', () => {
  assert.equal(typeof executeIntegrityCommand, 'function');
  assert.equal(typeof coreIntegrityScenario, 'function');
  assert.equal(typeof configureSeams, 'function');
  assert.equal(typeof resetSeams, 'function');
  assert.equal(typeof clearCheckResults, 'function');
  assert.equal(typeof getCheckResults, 'function');
  assert.equal(typeof scenarioIntegrityTargetProtection, 'function');
  assert.equal(typeof integrityIdentityChecks, 'function');
  assert.equal(typeof integrityEmptyDatabaseChecks, 'function');
  assert.equal(typeof integrityHistoryChecks, 'function');
  assert.equal(typeof insertIntegrityFixtures, 'function');
  assert.equal(typeof integrityPreIntegrityCatalogChecks, 'function');
  assert.equal(typeof integrityPostIntegrityCatalogChecks, 'function');
  assert.equal(typeof integrityBackfillOwnershipChecks, 'function');
  assert.equal(typeof integrityScenarioStage, 'function');
  assert.equal(typeof createIntegrityPool, 'function');
  assert.equal(typeof withIntegrityClient, 'function');
  assert.ok(Array.isArray(INTEGRITY_EVIDENCE_STAGES));
  assert.equal(INTEGRITY_EVIDENCE_STAGES.length, 11);
  assert.equal(typeof EXPECTED_ADDITIVE_COLUMN_METADATA, 'object');
});
// ---------------------------------------------------------------------------
// Integrity target guard — fail-closed rejection matrix (config validation only)
// ---------------------------------------------------------------------------

// The mock credential must NEVER appear verbatim in console output or evidence.
function assertNoSecret(text) {
  assert.ok(!String(text).includes('wp4b_mock_only'),
    'output must not contain the credential');
  assert.ok(!String(text).includes('://hearth_integrity_test:'),
    'output must not contain URL credentials');
}

test('integrity guard rejects every unauthorized target with the correct reason', () => {
  const cases = [
    [undefined, 'MISSING_CONFIG'],
    ['', 'MISSING_CONFIG'],
    ['not-a-url', 'INVALID_URL'],
    [' postgresql://hearth_integrity_test:pw@127.0.0.1:5437/hearth_migration_integrity_test', 'RAW_WHITESPACE_OR_CONTROL'],
    ['postgres://hearth_integrity_test:pw@127.0.0.1:5437/hearth_migration_integrity_test', 'UNSUPPORTED_PROTOCOL'],
    ['postgresql://hearth_integrity_test:pw@127.0.0.1:5432/hearth_migration_integrity_test', 'UNEXPECTED_PORT'],
    ['postgresql://hearth_integrity_test:pw@127.0.0.1:5433/hearth_migration_integrity_test', 'UNEXPECTED_PORT'],
    ['postgresql://hearth_integrity_test:pw@127.0.0.1:5434/hearth_migration_integrity_test', 'UNEXPECTED_PORT'],
    ['postgresql://hearth_integrity_test:pw@127.0.0.1:5435/hearth_migration_integrity_test', 'UNEXPECTED_PORT'],
    ['postgresql://hearth_integrity_test:pw@127.0.0.1:5436/hearth_migration_integrity_test', 'UNEXPECTED_PORT'],
    ['postgresql://hearth_integrity_test:pw@127.0.0.1:5437/hearth_migration_test', 'UNEXPECTED_DATABASE'],
    ['postgresql://hearth_integrity_test:pw@127.0.0.1:5437/hearth_migration_upgrade_test', 'UNEXPECTED_DATABASE'],
    ['postgresql://hearth_integrity_test:pw@127.0.0.1:5437/hearth_dev', 'UNEXPECTED_DATABASE'],
    ['postgresql://hearth:pw@127.0.0.1:5437/hearth_migration_integrity_test', 'UNEXPECTED_USER'],
    ['postgresql://postgres:pw@127.0.0.1:5437/hearth_migration_integrity_test', 'UNEXPECTED_USER'],
    ['postgresql://hearth_integrity_test:pw@192.168.1.50:5437/hearth_migration_integrity_test', 'NON_LOOPBACK_HOST'],
    ['postgresql://hearth_integrity_test:pw@localhost:5437/hearth_migration_integrity_test', 'NON_LOOPBACK_HOST'],
    ['postgresql://hearth_integrity_test:pw@127.0.0.1:5437/hearth_migration_integrity_test?host=127.0.0.1:5432', 'OVERRIDE_PARAMS'],
    ['postgresql://hearth_integrity_test:pw@127.0.0.1:5437/hearth_migration_integrity_test?dbname=hearth_dev', 'OVERRIDE_PARAMS'],
    ['postgresql://hearth_integrity_test@127.0.0.1:5437/hearth_migration_integrity_test', 'MISSING_PASSWORD'],
    ['postgresql://hearth_integrity_test:pw@hearth_integrity_test:pw@127.0.0.1:5437/hearth_migration_integrity_test', 'AMBIGUOUS_AUTHORITY'],
  ];
  for (const [candidate, expectedReason] of cases) {
    assert.throws(
      () => validateIntegrityTarget(candidate),
      (err) => {
        assert.equal(err.name, 'IntegrityTargetValidationError');
        assert.equal(err.reason, expectedReason);
        return true;
      },
      `candidate ${String(candidate).slice(0, 60)} must be rejected with ${expectedReason}`,
    );
  }
});

test('integrity guard accepts exactly the authorized target', () => {
  const t = validateIntegrityTarget(MOCK_URL);
  assert.equal(t.hostname, '127.0.0.1');
  assert.equal(t.port, '5437');
  assert.equal(t.database, 'hearth_migration_integrity_test');
  assert.equal(t.user, 'hearth_integrity_test');
});

test('cross-guard rejection: no runner can consume another target', () => {
  // Every guard surfaces its rejection reason on err.reason (the message text
  // differs per guard); assert on the stable reason code.
  const reasonOf = (fn) => {
    try {
      fn();
      return null;
    } catch (err) {
      return err.reason;
    }
  };
  // Each foreign guard rejects the integrity target (port 5437).
  assert.equal(reasonOf(() => validateMigrationTestTarget(MOCK_URL)), 'UNEXPECTED_PORT');
  assert.equal(reasonOf(() => validateUpgradeTarget(MOCK_URL)), 'UNEXPECTED_PORT');
  assert.equal(reasonOf(() => validateBackfillTarget(MOCK_URL)), 'UNEXPECTED_PORT');
  // The integrity guard rejects each foreign runner's authorized port.
  assert.equal(
    reasonOf(() => validateIntegrityTarget('postgresql://hearth_integrity_test:pw@127.0.0.1:5434/hearth_migration_integrity_test')),
    'UNEXPECTED_PORT',
  );
  assert.equal(
    reasonOf(() => validateIntegrityTarget('postgresql://hearth_integrity_test:pw@127.0.0.1:5435/hearth_migration_integrity_test')),
    'UNEXPECTED_PORT',
  );
  assert.equal(
    reasonOf(() => validateIntegrityTarget('postgresql://hearth_integrity_test:pw@127.0.0.1:5436/hearth_migration_integrity_test')),
    'UNEXPECTED_PORT',
  );
});

test('scenarioIntegrityTargetProtection exercises the full matrix and returns true', async () => {
  const cap = captureConsole();
  let ok;
  await cap.run(async () => {
    ok = scenarioIntegrityTargetProtection();
  });
  assert.equal(ok, true);
  const results = getCheckResults();
  assert.ok(results.length >= 22,
    `expected the rejection matrix + positive control + cross-guards, got ${results.length}`);
  assert.deepEqual(failedChecks(), [],
    `target protection recorded failures: ${failedChecks().map((r) => r.label).join('; ')}`);
  assertNoSecret(cap.lines.join('\n'));
});
// ---------------------------------------------------------------------------
// Pure failure classification (no database)
// ---------------------------------------------------------------------------

test('classifyPgError extracts the deterministic identity fields', () => {
  const err = new MockPgError('23503', {
    constraint: 'occurrences_task_household_fk',
    column: 'household_id',
    table: 'task_occurrences',
    message: 'violates foreign key constraint "occurrences_task_household_fk"',
  });
  const c = classifyPgError(err);
  assert.equal(c.sqlstate, '23503');
  assert.equal(c.constraint, 'occurrences_task_household_fk');
  assert.equal(c.column, 'household_id');
  assert.equal(c.table, 'task_occurrences');
  assert.equal(typeof c.message, 'string');
  // Non-error throwables still classify deterministically.
  assert.equal(classifyPgError(null).sqlstate, null);
  assert.equal(classifyPgError('plain string').sqlstate, null);
  assert.equal(classifyPgError(undefined).constraint, null);
});

test('matchExpectedViolation accepts the exact identity and rejects mismatches', () => {
  const ok = new MockPgError('23502', { column: 'household_id', table: 'task_occurrences' });
  assert.equal(matchExpectedViolation(ok, { sqlstate: '23502', column: 'household_id' }).ok, true);
  // Wrong SQLSTATE must NOT match.
  const wrongState = new MockPgError('23503', { column: 'household_id' });
  assert.equal(matchExpectedViolation(wrongState, { sqlstate: '23502', column: 'household_id' }).ok, false);
  // Wrong constraint must NOT match.
  const wrongConstraint = new MockPgError('23503', { constraint: 'occurrences_household_fk' });
  assert.equal(
    matchExpectedViolation(wrongConstraint, { sqlstate: '23503', constraintNames: ['occurrences_task_household_fk'] }).ok,
    false,
  );
  // A constraint inside the allowed list matches.
  assert.equal(
    matchExpectedViolation(wrongConstraint, {
      sqlstate: '23503',
      constraintNames: ['occurrences_household_fk', 'occurrences_task_household_fk'],
    }).ok,
    true,
  );
  // Missing constraint identity fails when one is required.
  const noConstraint = new MockPgError('23503', {});
  assert.equal(
    matchExpectedViolation(noConstraint, { sqlstate: '23503', constraintNames: ['occurrences_task_household_fk'] }).ok,
    false,
  );
});

test('validateScenarioUuids accepts every canonical scenario identifier', () => {
  const results = validateScenarioUuids();
  assert.ok(results.length > 0);
  assert.deepEqual(results.filter((r) => !r.ok), [],
    `scenario UUID preconditions failed: ${results.filter((r) => !r.ok).map((r) => r.label).join('; ')}`);
});

test('checkBackfilledOwnership accepts the fixture-derived ownership and rejects corruption', () => {
  // Build the expected post-backfill occurrence rows from the fixtures.
  const tasksById = new Map(FIXTURES.recurring_tasks.map((t) => [t.id, t]));
  const rows = FIXTURES.task_occurrences.map((o) => ({
    id: o.id,
    task_id: o.task_id,
    household_id: tasksById.get(o.task_id)?.household_id ?? null,
  }));
  assert.deepEqual(checkBackfilledOwnership(rows).filter((r) => !r.ok), []);
  // A NULL ownership must fail.
  const nullRow = rows.map((r, i) => (i === 0 ? { ...r, household_id: null } : r));
  assert.ok(checkBackfilledOwnership(nullRow).some((r) => !r.ok),
    'NULL occurrence ownership must fail the backfill verification');
  // A cross-household mismatch must fail.
  const mismatch = rows.map((r) => ({ ...r, household_id: r.household_id === HOUSEHOLD_A ? HOUSEHOLD_B : HOUSEHOLD_A }));
  assert.ok(checkBackfilledOwnership(mismatch).some((r) => !r.ok),
    'cross-household ownership mismatch must fail the backfill verification');
  // A missing occurrence must fail.
  assert.ok(checkBackfilledOwnership(rows.slice(0, -1)).some((r) => !r.ok),
    'a missing occurrence must fail the backfill verification');
  // A duplicate occurrence must fail.
  assert.ok(checkBackfilledOwnership([...rows, rows[0]]).some((r) => !r.ok),
    'a duplicate occurrence must fail the backfill verification');
});
// ---------------------------------------------------------------------------
// Core integrity orchestration (the REAL installed Drizzle migrator runs
// against the constraint-emulating mock client)
// ---------------------------------------------------------------------------

const JOURNAL_TAGS = [
  '0000_mean_spectrum',
  '0001_additive_stage2a',
  '0002_backfill_task_occurrence_households',
  '0003_occurrence_integrity',
];

test('coreIntegrityScenario applies staged prefixes 1/2/3 then the full assembly with zero failed checks', async () => {
  const harness = integrityHarness();
  useMocks(harness);
  const journalTags = [];
  const folders = [];
  const recordingMigrateFn = (db, config) => {
    folders.push(config.migrationsFolder);
    const journal = JSON.parse(
      fs.readFileSync(path.join(config.migrationsFolder, 'meta', '_journal.json'), 'utf8'),
    );
    journalTags.push(journal.entries.map((e) => e.tag));
    return realMigrate(db, config);
  };
  configureSeams({
    poolFactory: () => harness.pool,
    evidenceDir: null,
    fixtures: FIXTURES,
    migrateFn: recordingMigrateFn,
  });

  const cap = captureConsole();
  await cap.run(async () => {
    await coreIntegrityScenario({
      client: harness.mock.client,
      migrateFn: recordingMigrateFn,
      evidence: null,
    });
  });

  // Five migrator invocations: staged prefix 1, 2, 3, then the full assembly
  // twice (integrity stage + repeatability).
  assert.equal(folders.length, 5, `expected 5 migrator invocations, got ${folders.length}`);
  assert.deepEqual(journalTags[0], ['0000_mean_spectrum']);
  assert.deepEqual(journalTags[1], JOURNAL_TAGS.slice(0, 2));
  assert.deepEqual(journalTags[2], JOURNAL_TAGS.slice(0, 3));
  assert.deepEqual(journalTags[3], JOURNAL_TAGS);
  assert.deepEqual(journalTags[4], JOURNAL_TAGS);
  // The full-assembly invocations use the approved migrations folder.
  assert.equal(path.resolve(folders[3]), path.resolve(WP4_MIGRATIONS));
  assert.equal(path.resolve(folders[4]), path.resolve(WP4_MIGRATIONS));

  // Zero failed recorded checks across the entire workflow.
  assert.deepEqual(failedChecks(), [],
    `failed checks: ${failedChecks().map((r) => `${r.label}: ${r.detail}`).join('; ')}`);
  const results = getCheckResults();
  assert.ok(results.length > 40, `expected a substantial check record, got ${results.length}`);

  // Migration history: exactly four entries whose hashes match the approved SQL.
  assert.equal(harness.mock.state.history.length, 4);
  assert.deepEqual(
    harness.mock.state.history.map((h) => h.hash),
    [HASH_0000, HASH_0001, HASH_0002, HASH_0003],
  );
  // The backfill ran and the integrity constraints are active in the mock.
  assert.equal(harness.mock.state.backfilled, true);
  assert.equal(harness.mock.state.integrityApplied, true);
  assert.equal(harness.mock.state.additiveApplied, true);

  // No credential material in console output.
  assertNoSecret(cap.lines.join('\n'));
});
// ---------------------------------------------------------------------------
// Fail-closed gating: a mandatory precondition stops execution BEFORE any
// migration runs (the migrateFn seam is never invoked).
// ---------------------------------------------------------------------------

test('a corrupted fixture precondition stops execution before any migration', async () => {
  const harness = integrityHarness();
  useMocks(harness);
  let migrateCalls = 0;
  const countingMigrate = (...args) => { migrateCalls += 1; return realMigrate(...args); };
  configureSeams({
    poolFactory: () => harness.pool,
    evidenceDir: null,
    // Corrupt the fixture: drop one occurrence row so the count precondition fails.
    fixtures: { ...FIXTURES, task_occurrences: FIXTURES.task_occurrences.slice(0, -1) },
  });
  const cap = captureConsole();
  await assert.rejects(
    cap.run(() => coreIntegrityScenario({ client: harness.mock.client, migrateFn: countingMigrate, evidence: null })),
    (err) => !!err && err.name === 'MandatoryPreconditionError',
  );
  assert.equal(migrateCalls, 0, 'migration must never run when a mandatory precondition fails');
  assertNoSecret(cap.lines.join('\n'));
});

test('a wrong server identity stops execution before any migration', async () => {
  const harness = integrityHarness({ identity: { db: 'hearth_dev' } });
  useMocks(harness);
  let migrateCalls = 0;
  const countingMigrate = (...args) => { migrateCalls += 1; return realMigrate(...args); };
  configureSeams({ poolFactory: () => harness.pool, evidenceDir: null });
  const cap = captureConsole();
  await assert.rejects(
    cap.run(() => coreIntegrityScenario({ client: harness.mock.client, migrateFn: countingMigrate, evidence: null })),
    (err) => !!err && err.name === 'MandatoryPreconditionError',
  );
  assert.equal(migrateCalls, 0, 'migration must never run when identity verification fails');
  assertNoSecret(cap.lines.join('\n'));
});

test('a failed ROLLBACK stops further scenario mutations (fail closed)', async () => {
  const harness = integrityHarness({ rollbackThrows: true });
  useMocks(harness);
  configureSeams({ poolFactory: () => harness.pool, evidenceDir: null });
  const cap = captureConsole();
  // The scenario stage fails closed at scenario A; coreIntegrityScenario does
  // NOT throw (scenario failures are recorded checks), so this resolves.
  await cap.run(() => coreIntegrityScenario({ client: harness.mock.client, migrateFn: realMigrate, evidence: null }));
  const failed = failedChecks();
  assert.ok(failed.some((r) => r.label.startsWith('scenario A:')),
    `expected scenario A to fail closed, got: ${failed.map((r) => r.label).join('; ')}`);
  // The stage stopped at A: no later scenario was mutated or recorded.
  const recorded = getCheckResults();
  assert.ok(recorded.every((r) => !/^scenario [B-L]:/.test(r.label)),
    `stage must stop at the first failed scenario, recorded: ${recorded.map((r) => r.label).join('; ')}`);
  assertNoSecret(cap.lines.join('\n'));
});
test('a wrong-SQLSTATE rejection is recorded as a scenario failure and stops the stage', async () => {
  // Fault: the NOT NULL rejection reports 23503 instead of the expected 23502.
  // Scenario B must therefore be recorded as a FAILURE (fail closed), and the
  // stage must stop before scenario C.
  const harness = integrityHarness({ wrongNullErrorCode: '23503' });
  useMocks(harness);
  configureSeams({ poolFactory: () => harness.pool, evidenceDir: null });
  const cap = captureConsole();
  await cap.run(() => coreIntegrityScenario({ client: harness.mock.client, migrateFn: realMigrate, evidence: null }));
  const failed = failedChecks();
  assert.ok(failed.some((r) => r.label.startsWith('scenario B:')),
    `expected scenario B to fail on the wrong SQLSTATE, got: ${failed.map((r) => r.label).join('; ')}`);
  assert.ok(failed.every((r) => !r.label.startsWith('scenario A:')),
    'scenario A (valid insertion) must still pass');
  const recorded = getCheckResults();
  assert.ok(recorded.every((r) => !/^scenario [C-L]:/.test(r.label)),
    `stage must stop at scenario B, recorded: ${recorded.map((r) => r.label).join('; ')}`);
  assertNoSecret(cap.lines.join('\n'));
});

test('an unexpected-success insertion is recorded as a scenario failure and stops the stage', async () => {
  // Fault: the 0003 NOT NULL / composite-FK enforcement never fires, so the
  // NULL-household insertion that scenario B expects to be rejected instead
  // succeeds. That must be recorded as a scenario FAILURE — never as success.
  const harness = integrityHarness({ noIntegrityEnforcement: true });
  useMocks(harness);
  configureSeams({ poolFactory: () => harness.pool, evidenceDir: null });
  const cap = captureConsole();
  await cap.run(() => coreIntegrityScenario({ client: harness.mock.client, migrateFn: realMigrate, evidence: null }));
  const failed = failedChecks();
  assert.ok(failed.some((r) => r.label.startsWith('scenario B:')),
    `expected scenario B to fail on unexpected success, got: ${failed.map((r) => r.label).join('; ')}`);
  const recorded = getCheckResults();
  assert.ok(recorded.every((r) => !/^scenario [C-L]:/.test(r.label)),
    `stage must stop at scenario B, recorded: ${recorded.map((r) => r.label).join('; ')}`);
  assertNoSecret(cap.lines.join('\n'));
});
// ---------------------------------------------------------------------------
// CLI dispatch exit codes: 0 success, 1 failure, 2 invalid command.
// ---------------------------------------------------------------------------

test('executeIntegrityCommand("all") exits 0 on a clean mocked target', async () => {
  const harness = integrityHarness();
  useMocks(harness);
  configureSeams({ poolFactory: () => harness.pool, evidenceDir: null });
  const cap = captureConsole();
  const code = await cap.run(() => executeIntegrityCommand('all'));
  assert.equal(code, 0);
  assert.deepEqual(failedChecks(), [],
    `failed checks: ${failedChecks().map((r) => r.label).join('; ')}`);
  assertNoSecret(cap.lines.join('\n'));
});

test('executeIntegrityCommand("target-protection") exits 0', async () => {
  configureSeams({ evidenceDir: null });
  const cap = captureConsole();
  const code = await cap.run(() => executeIntegrityCommand('target-protection'));
  assert.equal(code, 0);
  assert.deepEqual(failedChecks(), []);
  assertNoSecret(cap.lines.join('\n'));
});

test('executeIntegrityCommand("preflight") exits 0 on an empty target', async () => {
  const harness = integrityHarness();
  useMocks(harness);
  configureSeams({ poolFactory: () => harness.pool, evidenceDir: null });
  const cap = captureConsole();
  const code = await cap.run(() => executeIntegrityCommand('preflight'));
  assert.equal(code, 0);
  assert.deepEqual(failedChecks(), []);
  assertNoSecret(cap.lines.join('\n'));
});

test('executeIntegrityCommand("preflight") exits 1 on a populated target', async () => {
  const harness = integrityHarness({
    seedTables: ['task_occurrences'],
    seedHistoryTable: true,
  });
  useMocks(harness);
  configureSeams({ poolFactory: () => harness.pool, evidenceDir: null });
  const cap = captureConsole();
  const code = await cap.run(() => executeIntegrityCommand('preflight'));
  assert.equal(code, 1);
  assert.ok(failedChecks().length > 0, 'a populated target must record a failed check');
  assertNoSecret(cap.lines.join('\n'));
});

test('executeIntegrityCommand with an unknown subcommand exits 2', async () => {
  configureSeams({ evidenceDir: null });
  const cap = captureConsole();
  const code = await cap.run(() => executeIntegrityCommand('not-a-real-command'));
  assert.equal(code, 2);
});

test('executeIntegrityCommand("all") exits 1 when a recorded check fails', async () => {
  const harness = integrityHarness({ rollbackThrows: true });
  useMocks(harness);
  configureSeams({ poolFactory: () => harness.pool, evidenceDir: null });
  const cap = captureConsole();
  const code = await cap.run(() => executeIntegrityCommand('all'));
  assert.equal(code, 1);
  assert.ok(failedChecks().length > 0);
  assertNoSecret(cap.lines.join('\n'));
});
// ---------------------------------------------------------------------------
// Evidence store: suppressed when the seam is null; a clean run finalizes
// PASS and a failed run finalizes FAIL — both secret-free.
// ---------------------------------------------------------------------------

test('evidence writes are suppressed when evidenceDir is null', async () => {
  const harness = integrityHarness();
  useMocks(harness);
  configureSeams({ poolFactory: () => harness.pool, evidenceDir: null });
  const cap = captureConsole();
  const code = await cap.run(() => executeIntegrityCommand('all'));
  assert.equal(code, 0);
  // The store is null, so no evidence path is ever logged.
  assert.ok(cap.lines.every((l) => !l.startsWith('Evidence:')),
    `expected no evidence path logged, got: ${cap.lines.join(' | ')}`);
});

test('a clean mocked run finalizes PASS evidence with no secrets', async () => {
  const harness = integrityHarness();
  useMocks(harness);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp4b-evidence-'));
  try {
    configureSeams({ poolFactory: () => harness.pool, evidenceDir: tmp });
    const cap = captureConsole();
    const code = await cap.run(() => executeIntegrityCommand('all'));
    assert.equal(code, 0);
    const runs = fs.readdirSync(tmp);
    assert.equal(runs.length, 1, `expected one evidence run dir, got: ${runs.join(', ')}`);
    const evidencePath = path.join(tmp, runs[0], 'evidence.json');
    assert.ok(fs.existsSync(evidencePath), 'evidence.json must exist');
    const raw = fs.readFileSync(evidencePath, 'utf8');
    const doc = JSON.parse(raw);
    assert.equal(doc.status, 'PASS');
    assert.equal(doc.outcome.result, 'PASS');
    assert.ok(Array.isArray(doc.outcome.checks) && doc.outcome.checks.length > 0,
      'PASS evidence must record the completed checks');
    assertNoSecret(raw);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('a failed run finalizes FAIL evidence, never PASS', async () => {
  const harness = integrityHarness({ rollbackThrows: true });
  useMocks(harness);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp4b-evidence-'));
  try {
    configureSeams({ poolFactory: () => harness.pool, evidenceDir: tmp });
    const cap = captureConsole();
    const code = await cap.run(() => executeIntegrityCommand('all'));
    assert.equal(code, 1);
    const runs = fs.readdirSync(tmp);
    assert.equal(runs.length, 1, `expected one evidence run dir, got: ${runs.join(', ')}`);
    const evidencePath = path.join(tmp, runs[0], 'evidence.json');
    const raw = fs.readFileSync(evidencePath, 'utf8');
    const doc = JSON.parse(raw);
    assert.equal(doc.status, 'FAIL');
    assert.equal(doc.outcome.result, 'FAIL');
    assertNoSecret(raw);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});