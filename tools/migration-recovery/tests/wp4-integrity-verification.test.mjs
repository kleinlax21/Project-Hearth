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
import { test, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// WP4B-2-BASE-01 (Codex-reviewed): the runner import is a top-level await so
// the evidence-state fingerprint can be captured immediately before and after
// the FIRST runner import. A boolean exists-before/after comparison would miss
// writes inside an already-existing root; the fingerprint covers absence,
// creation and nested content/mtime changes.
const HERE = path.dirname(fileURLToPath(import.meta.url));
// R1-04: the approved WP4 evidence root is tools/migration-recovery/evidence-wp4/
// (sibling of evidence-wp2b/evidence-wp3), NOT nested under wp4/.
const EVIDENCE_WP4_DIR = path.join(HERE, '..', 'evidence-wp4');

function evidenceFingerprint(root) {
  const hash = crypto.createHash('sha256');
  function visit(file, rel) {
    const st = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
    if (!st && !rel) { hash.update('absent'); return; }
    if (!st || (!rel && !st.isDirectory()) || (!st.isDirectory() && !st.isFile())) {
      throw new Error('Unexpected WP4 evidence entry');
    }
    const kind = st.isDirectory() ? 'dir' : 'file';
    const content = st.isFile()
      ? crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
      : null;
    hash.update(JSON.stringify([rel, kind, st.mtimeNs.toString(), content]));
    if (st.isDirectory()) {
      for (const name of fs.readdirSync(file).sort()) visit(path.join(file, name), rel + '/' + name);
    }
  }
  visit(root, '');
  return hash.digest('hex');
}

const RUNNER_IMPORT_FP_BEFORE = evidenceFingerprint(EVIDENCE_WP4_DIR);
const {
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
  EVIDENCE_WP4_DIR: RUNNER_EVIDENCE_WP4_DIR,
  SUPPORTED_INTEGRITY_COMMANDS,
  integrityExecutionMode,
} = await import('../wp4/run-integrity-verification.mjs');
const RUNNER_IMPORT_FP_AFTER = evidenceFingerprint(EVIDENCE_WP4_DIR);
import {
  SCEN,
  SCENARIOS,
  ScenarioFailure,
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
  EXPECTED_WP4_INDEX_KEY_COLUMNS,
  EXPECTED_BASELINE_FOREIGN_KEYS,
  EXPECTED_STAGE0001_FOREIGN_KEYS,
  EXPECTED_BASELINE_COLUMN_METADATA,
  checkIndexLinkage,
  CONSTRAINTS_SQL,
  INDEXES_SQL,
} from '../wp4/integrity-catalog.mjs';
import {
  APPROVED_SQL_HASHES,
  APPROVED_SNAPSHOT_HASHES,
} from '../wp4/integrity-candidate.mjs';
import { UpgradeEvidenceRun } from '../wp2b-evidence.mjs';
import { registerSecret } from '../safe-report.mjs';
import cp from 'node:child_process';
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

// HERE and EVIDENCE_WP4_DIR are declared above the top-level runner import
// (WP4B-2-BASE-01) so the evidence fingerprint can bracket the first import.
const WP4_MIGRATIONS = path.join(HERE, '..', 'wp4', 'migrations');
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

// R2-02: the mock emulates the EXACT information_schema metadata of the 63
// baseline columns, derived from the pinned approved-SQL expectations
// (EXPECTED_BASELINE_COLUMN_METADATA). The previous generic 'text' placeholder
// shape could never satisfy the exact staged-set verification.
function baselineColumnRows() {
  const rows = [];
  for (const table of FIXTURE_INSERT_ORDER) {
    for (const column of BASELINE_COLUMNS[table]) {
      const meta = EXPECTED_BASELINE_COLUMN_METADATA[`${table}.${column}`];
      if (!meta) {
        throw new Error(`test fixture gap: no pinned metadata for ${table}.${column}`);
      }
      rows.push({
        table_name: table,
        column_name: column,
        data_type: meta.dataType,
        character_maximum_length: meta.maxLength === null ? null : meta.maxLength,
        column_default: meta.defaultText === null ? null : meta.defaultText,
        is_nullable: meta.nullable,
      });
    }
  }
  return rows;
}

function actionCode(rule) {
  return { 'no action': 'a', cascade: 'c', 'set null': 'n', restrict: 'r', 'set default': 'd' }[rule];
}

// R2-01: deterministic synthetic OID scheme SHARED by the constraint and index
// mocks so the conindid <-> index_oid LINKAGE is consistent WITHIN a capture.
// Server-generated OIDs are never pinned in production; the mock emulates a
// coherent PostgreSQL 16 catalog where every PRIMARY KEY / UNIQUE constraint's
// conindid resolves to its own backing index's index_oid in the same capture,
// and every FOREIGN KEY's conindid identifies the backing index of the
// REFERENCED key (PostgreSQL 16 pg_constraint.conindid: an FK creates no
// child index of its own — the field points at the referenced PK/UQ's
// supporting index, never a zero/null value). The bases mirror the literal
// offsets indexRows already used, so the two producers can never drift apart.
const MOCK_EXPLICIT_INDEX_OID_BASE = 16400;
const MOCK_PKEY_INDEX_OID_BASE = 16500;
function mockExplicitIndexOid(indexName) {
  const i = EXPECTED_WP4_EXPLICIT_INDEXES.findIndex((e) => e.indexName === indexName);
  return i === -1 ? null : String(MOCK_EXPLICIT_INDEX_OID_BASE + i);
}
function mockPkeyIndexOid(pkeyName) {
  const i = EXPECTED_PKEY_INDEXES.indexOf(pkeyName);
  return i === -1 ? null : String(MOCK_PKEY_INDEX_OID_BASE + i);
}

// R2-02: the mock emulates the STAGED catalog faithfully — the FK count tracks
// the applied migration stage (14 after 0000, 16 after 0001, 18 after 0003)
// so the runner's exact per-stage staged proof is exercised, not bypassed.
function constraintRows(state) {
  const fkCount = state.integrityApplied ? EXPECTED_WP4_FOREIGN_KEYS.length
    : state.additiveApplied ? EXPECTED_STAGE0001_FOREIGN_KEYS.length
    : EXPECTED_BASELINE_FOREIGN_KEYS.length;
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
    // R2 correction (Codex review of c7992a3): PostgreSQL 16
    // pg_constraint.conindid for an 'f' row identifies the backing index of
    // the REFERENCED key — single-column references to id resolve to the
    // target's <table>_pkey index; the occurrence composite FK resolves to
    // the recurring_tasks_id_household_uq backing index. An FK creates no
    // child index of its own; that has no bearing on conindid. The mock
    // emulates that coherent catalog so the corrected linkage check is
    // exercised, not bypassed. Zero/null FK conindid is REJECTED by the
    // production verifier (no fallback).
    conindid: e.targetColumns.length === 1 && e.targetColumns[0] === 'id'
      ? mockPkeyIndexOid(`${e.targetTable}_pkey`)
      : mockExplicitIndexOid('recurring_tasks_id_household_uq'),
  }));
  // R2-01: the capture now includes the nine contype 'p' rows
  // (confrelid = 0 -> NULL referenced relation). The mock emulates the real
  // catalog shape so the PK verification is exercised, not bypassed. Each PK
  // constraint's conindid resolves to its own backing <table>_pkey index's
  // index_oid WITHIN THE SAME CAPTURE (shared OID scheme above).
  for (const name of EXPECTED_PKEY_INDEXES) {
    rows.push({
      conname: name,
      contype: 'p',
      convalidated: true,
      source_table: name.replace(/_pkey$/, ''),
      target_table: null,
      source_columns: ['id'],
      target_columns: null,
      confdeltype: null,
      confupdtype: null,
      conindid: mockPkeyIndexOid(name),
    });
  }
  if (state.integrityApplied) {
    rows.push({
      conname: 'recurring_tasks_id_household_uq',
      contype: 'u',
      convalidated: true,
      source_table: 'recurring_tasks',
      target_table: null,
      source_columns: ['id', 'household_id'],
      target_columns: null,
      confdeltype: 'a',
      confupdtype: 'a',
      // R2-01: the unique constraint's conindid resolves to its backing unique
      // index's index_oid within the same capture.
      conindid: mockExplicitIndexOid('recurring_tasks_id_household_uq'),
    });
  }
  return rows;
}

function indexRows(state) {
  // R2-02 staged fidelity: explicit index count tracks the applied stage —
  // 13 after 0000, 14 after 0001 (task_occurrences_household_idx), 15 after
  // 0003 (recurring_tasks_id_household_uq backing index).
  const explicitCount = state.integrityApplied ? 15 : state.additiveApplied ? 14 : 13;
  const explicit = EXPECTED_WP4_EXPLICIT_INDEXES.slice(0, explicitCount);
  // R2-01: the capture now projects the ORDERED key columns, indnkeyatts and
  // the index OID. The mock supplies the approved ordered projection so wrong
  // key order / unexpected INCLUDE positions would be detectable.
  const rows = explicit.map((e, i) => {
    const cols = EXPECTED_WP4_INDEX_KEY_COLUMNS[e.indexName] ?? null;
    return {
      index_name: e.indexName,
      table_name: e.table,
      indisunique: e.unique,
      indisvalid: true,
      indisready: true,
      index_columns: cols ? [...cols] : null,
      indnkeyatts: cols ? cols.length : null,
      index_oid: String(MOCK_EXPLICIT_INDEX_OID_BASE + i),
    };
  });
  rows.push(...EXPECTED_PKEY_INDEXES.map((name, i) => ({
    index_name: name,
    table_name: name.replace(/_pkey$/, ''),
    indisunique: true,
    indisvalid: true,
    indisready: true,
    index_columns: ['id'],
    indnkeyatts: 1,
    index_oid: String(MOCK_PKEY_INDEX_OID_BASE + i),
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
    // Follow-up fault: the composite FK occurrences_task_household_fk reports
    // this (wrong) constraint name — proves observed identity preservation on
    // mismatches and actual-observation flow from the operation.
    wrongFkConstraintName = null,
    // Follow-up fault: the FIRST task_occurrences INSERT is rejected (used to
    // exercise the fixture-phase failure/discard paths).
    failFirstOccurrenceInsert = false,
    // Follow-up fault hook (Codex review of f467fd1): a predicate invoked for
    // EVERY query BEFORE any handling; returning undefined means "no fault",
    // any other value (including falsy) is thrown. Lets probes target one
    // specific statement deterministically (e.g. scenario B's BEGIN).
    queryFault = null,
    // R2-02/R2-03 fault hook: function(kind, rows) for the catalog query
    // families 'columns' | 'constraints' | 'indexes'. Returning undefined
    // means "no fault"; the returned value REPLACES the rows. Probes use it
    // to corrupt the emulated catalog (extra column, wrong key order, wrong
    // default, missing object) and prove the staged verification fails.
    catalogFault = null,
    // R2-03 fault hook: occurrence IDs whose INSERT is silently discarded
    // (success reported, row never persisted). Proves scenario L's row-level
    // in-transaction ordering proof is non-vacuous: an executor that drops
    // the valid L insertion cannot pass.
    dropInsertIds = null,
    // R2-03 fault hook: an occurrence id that enforceTaskDelete corrupts with
    // SAME-COUNT identity corruption — the row is removed and a clone under a
    // DIFFERENT id is re-inserted, so every COUNT check still passes and only
    // the row-level fixture-survival proof detects it.
    sameCountCascadeCorruptionId = null,
  } = options;

  // Follow-up fault hook: the composite FK's reported constraint name.
  const compositeFkName = wrongFkConstraintName ?? 'occurrences_task_household_fk';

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
    releaseCalls: [],
    occurrenceInsertFaultFired: false,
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
        constraint: compositeFkName,
        table: 'task_occurrences',
        message: 'insert or update on table "task_occurrences" violates foreign key constraint',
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
        constraint: compositeFkName,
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
        constraint: compositeFkName,
        table: 'task_occurrences',
      });
    }
    Object.assign(target, changes);
  }

  function enforceHouseholdDelete(hhId) {
    const hh = String(hhId);
    // WP4B-2-D2 (defect WP4B-2-J-01): occurrences_household_fk is ON DELETE
    // CASCADE — deleting a household cascades to ALL of its occurrences
    // DIRECTLY. The obsolete direct NO ACTION residual rejection is removed;
    // the composite FK occurrences_task_household_fk remains NO ACTION and the
    // task-cascade chain is unchanged. Unrelated rows are preserved.
    const taskIds = new Set((state.rows.recurring_tasks ?? [])
      .filter((t) => String(t.household_id) === hh)
      .map((t) => String(t.id)));
    // Cascade: delete tasks of this household (household FK cascade), then
    // occurrences of those tasks (task cascade) AND every occurrence directly
    // referencing this household (direct FK cascade).
    state.rows.task_occurrences = (state.rows.task_occurrences ?? []).filter(
      (o) => String(o.household_id) !== hh && !taskIds.has(String(o.task_id)),
    );
    state.rows.recurring_tasks = (state.rows.recurring_tasks ?? []).filter(
      (t) => String(t.household_id) !== hh,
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
    // R2-03 probe: SAME-COUNT identity corruption — the designated occurrence
    // is removed and a clone under a DIFFERENT id is re-inserted. Every count
    // check still passes; only the row-level fixture-survival proof detects
    // the corrupted identity.
    if (options.sameCountCascadeCorruptionId) {
      const corruptedId = String(options.sameCountCascadeCorruptionId);
      const victim = (state.rows.task_occurrences ?? []).find(
        (o) => String(o.id) === corruptedId,
      );
      state.rows.task_occurrences = (state.rows.task_occurrences ?? []).filter(
        (o) => String(o.id) !== corruptedId,
      );
      if (victim) {
        state.rows.task_occurrences.push({
          ...victim,
          id: `${corruptedId}-corrupted`,
        });
      }
    }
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

      // Follow-up fault hook (probes): invoked for every query before any
      // handling; undefined = no fault, any other value is thrown.
      if (options.queryFault) {
        const fault = options.queryFault(lower, params);
        if (fault !== undefined) throw fault;
      }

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
        if (options.catalogFault) {
          const faulty = options.catalogFault('columns', rows);
          if (faulty !== undefined) rows = faulty;
        }
        return { rows };
      }
      if (lower.includes('pg_constraint')) {
        let rows = constraintRows(state);
        if (options.catalogFault) {
          const faulty = options.catalogFault('constraints', rows);
          if (faulty !== undefined) rows = faulty;
        }
        return { rows };
      }
      if (lower.includes('pg_index')) {
        let rows = indexRows(state);
        if (options.catalogFault) {
          const faulty = options.catalogFault('indexes', rows);
          if (faulty !== undefined) rows = faulty;
        }
        return { rows };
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
        // Follow-up fault: one-shot fixture-phase occurrence INSERT rejection.
        if (table === 'task_occurrences' && options.failFirstOccurrenceInsert
          && !state.occurrenceInsertFaultFired) {
          state.occurrenceInsertFaultFired = true;
          throw new MockPgError('23503', {
            constraint: 'occurrences_household_fk',
            table: 'task_occurrences',
            column: 'household_id',
            message: 'injected fixture-phase occurrence insertion rejection',
          });
        }
        const cols = insert[2].split(',').map((c) => c.trim().replace(/"/g, ''));
        const row = {};
        cols.forEach((c, i) => {
          row[c] = params?.[i] ?? null;
        });
        if (table === 'task_occurrences') enforceOccurrenceInsert(row);
        if (table === 'recurring_tasks') enforceTaskInsert(row);
        // R2-03 probe: silently discard a designated occurrence INSERT while
        // reporting success (an executor that drops the valid L insertion).
        if (table === 'task_occurrences' && options.dropInsertIds
          && options.dropInsertIds.some((id) => String(id) === String(row.id))) {
          return { rows: [] };
        }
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
    release(err) {
      state.released = true;
      // Follow-up: record HOW the client was released — undefined (normal
      // release()) vs an error/true value (pg discard behavior).
      state.releaseCalls.push(err === undefined ? null : err);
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
  // WP4B-2-BASE-01: importing the real runner must leave the evidence state
  // unchanged — the fingerprint pair captured at module scope immediately
  // before and after the first runner import must be equal, whether the root
  // is absent or already exists.
  assert.equal(RUNNER_IMPORT_FP_AFTER, RUNNER_IMPORT_FP_BEFORE,
    'importing the integrity runner must not change the WP4 evidence state');
  const { execFileSync } = await import('node:child_process');
  const script = path.join(os.tmpdir(), `wp4b-import-probe-${process.pid}.mjs`);
  fs.writeFileSync(
    script,
    `const mod = await import(${JSON.stringify(new URL(`../wp4/run-integrity-verification.mjs`, import.meta.url).href)});\n` +
      `process.stdout.write('EXPORTS:' + Object.keys(mod).length + '\\n');\n`,
  );
  const childProbeFpBefore = evidenceFingerprint(EVIDENCE_WP4_DIR);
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
  // The evidence root is created lazily on a LIVE run only — never by an
  // import. WP4B-2-BASE-01: the fingerprint comparison covers both an absent
  // root and an existing root; a boolean exists-check would miss writes inside
  // an already-existing directory.
  assert.equal(evidenceFingerprint(EVIDENCE_WP4_DIR), childProbeFpBefore,
    'a child-process import of the integrity runner must not change the WP4 evidence state');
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
  assert.equal(typeof integrityExecutionMode, 'function');
  assert.ok(Array.isArray(SUPPORTED_INTEGRITY_COMMANDS));
  assert.deepEqual([...SUPPORTED_INTEGRITY_COMMANDS], ['target-protection', 'preflight', 'all']);
  assert.equal(typeof EVIDENCE_WP4_DIR, 'string');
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
  let migrateCalls = 0;
  const countingMigrate = (...args) => { migrateCalls += 1; return realMigrate(...args); };
  const cap = captureConsole();
  // R1-02: a failed ROLLBACK compromises the client — the core must REJECT
  // before any further client use, repeatability or PASS.
  await assert.rejects(
    cap.run(() => coreIntegrityScenario({ client: harness.mock.client, migrateFn: countingMigrate, evidence: null })),
    (err) => !!err && err.name === 'MandatoryPreconditionError',
  );
  // Exactly four migrator invocations (baseline, additive, backfill, integrity)
  // — the repeated baseline invocation never runs after the failed rollback.
  assert.equal(migrateCalls, 4, 'scenario failure must stop before the repeatability stage');
  // No SQL is issued after the failed rollback.
  const queries = harness.mock.state.queries;
  assert.match(queries[queries.length - 1], /^rollback$/i,
    'the failed rollback must be the last SQL issued on the compromised client');
  assert.ok(failedChecks().some((r) => r.label.startsWith('scenario A:')));
  assertNoSecret(cap.lines.join('\n'));
});
test('a wrong-SQLSTATE rejection is recorded as a scenario failure and stops the stage', async () => {
  // Fault: the NOT NULL rejection reports 23503 instead of the expected 23502.
  // Scenario B must therefore be recorded as a FAILURE (fail closed), and the
  // stage must stop before scenario C.
  const harness = integrityHarness({ wrongNullErrorCode: '23503' });
  useMocks(harness);
  configureSeams({ poolFactory: () => harness.pool, evidenceDir: null });
  let migrateCalls = 0;
  const countingMigrate = (...args) => { migrateCalls += 1; return realMigrate(...args); };
  const cap = captureConsole();
  // R1-02: the failed scenario result must reject the core before any further
  // client use, repeatability or PASS.
  await assert.rejects(
    cap.run(() => coreIntegrityScenario({ client: harness.mock.client, migrateFn: countingMigrate, evidence: null })),
    (err) => !!err && err.name === 'MandatoryPreconditionError',
  );
  assert.equal(migrateCalls, 4, 'scenario failure must stop before the repeatability stage');
  assert.ok(failedChecks().some((r) => r.label.startsWith('scenario B:')),
    `expected scenario B to fail on the wrong SQLSTATE, got: ${failedChecks().map((r) => r.label).join('; ')}`);
  assert.ok(failedChecks().every((r) => !r.label.startsWith('scenario A:')),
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
  let migrateCalls = 0;
  const countingMigrate = (...args) => { migrateCalls += 1; return realMigrate(...args); };
  const cap = captureConsole();
  // R1-02: the failed scenario result must reject the core before any further
  // client use, repeatability or PASS.
  await assert.rejects(
    cap.run(() => coreIntegrityScenario({ client: harness.mock.client, migrateFn: countingMigrate, evidence: null })),
    (err) => !!err && err.name === 'MandatoryPreconditionError',
  );
  assert.equal(migrateCalls, 4, 'scenario failure must stop before the repeatability stage');
  assert.ok(failedChecks().some((r) => r.label.startsWith('scenario B:')));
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
// ===========================================================================
// WP4B-1B-R1 execution-safety corrections (R1-01…R1-04) — mock-only.
// All fault injection uses synthetic fixtures/mocks; scratch output uses
// exclusively owned system temp directories outside the repository.
// ===========================================================================

// ---------------------------------------------------------------------------
// R1-01 — no implicit live action: strict command contract
// ---------------------------------------------------------------------------

test('R1-01: executeIntegrityCommand rejects absent, empty and unknown commands with usage and exit 2', async () => {
  const cap = captureConsole();
  await cap.run(async () => {
    assert.equal(await executeIntegrityCommand(), 2);
    assert.equal(await executeIntegrityCommand(''), 2);
    assert.equal(await executeIntegrityCommand('not-a-real-command'), 2);
    assert.equal(await executeIntegrityCommand(null), 2);
  });
  assert.equal(cap.lines.length, 4,
    `expected exactly one usage message per rejected command, got: ${cap.lines.length}`);
  for (const line of cap.lines) {
    assert.match(line, /Usage: node run-integrity-verification\.mjs <command>/);
  }
  // R1-01: arbitrary input is never echoed.
  assert.ok(!cap.lines.join('\n').includes('not-a-real-command'));
  assert.deepEqual(failedChecks(), []);
});

test('R1-01: the CLI subprocess rejects absent, empty, unknown and extra arguments (scrubbed env)', () => {
  const runner = path.join(HERE, '..', 'wp4', 'run-integrity-verification.mjs');
  const scrubbedEnv = { ...process.env };
  for (const key of Object.keys(scrubbedEnv)) {
    if (key.startsWith('HEARTH_')) delete scrubbedEnv[key];
  }
  const run = (args) => {
    const r = cp.spawnSync(process.execPath, [runner, ...args], {
      env: scrubbedEnv,
      encoding: 'utf8',
      timeout: 30000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  const absent = run([]);
  assert.equal(absent.status, 2);
  assert.match(absent.out, /Usage/);
  const emptyArg = run(['']);
  assert.equal(emptyArg.status, 2);
  assert.match(emptyArg.out, /Usage/);
  const unknown = run(['definitely-not-a-command']);
  assert.equal(unknown.status, 2);
  assert.match(unknown.out, /Usage/);
  assert.ok(!unknown.out.includes('definitely-not-a-command'),
    'arbitrary input must never be echoed');
  const extra = run(['all', 'extra']);
  assert.equal(extra.status, 2);
  assert.match(extra.out, /Usage/);
});

test('R1-01: connected commands validate the target before any pool access (fail-fast pool spy)', async () => {
  const saved = process.env.HEARTH_MIGRATION_INTEGRITY_TEST_URL;
  const cap = captureConsole();
  try {
    configureSeams({
      poolFactory: () => { throw new Error('POOL_MUST_NOT_BE_CREATED'); },
      evidenceDir: null,
    });
    delete process.env.HEARTH_MIGRATION_INTEGRITY_TEST_URL;
    await cap.run(async () => {
      assert.equal(await executeIntegrityCommand('preflight'), 1);
      assert.equal(await executeIntegrityCommand('all'), 1);
    });
  } finally {
    if (saved !== undefined) process.env.HEARTH_MIGRATION_INTEGRITY_TEST_URL = saved;
  }
  // The pool factory must never have been reached: target validation fails
  // closed BEFORE any pool creation.
  assert.ok(!cap.lines.join('\n').includes('POOL_MUST_NOT_BE_CREATED'),
    'pool creation must be gated behind target validation');
});

test('R1-01: the core gates a failed target-protection outcome before any migration', async () => {
  process.env.HEARTH_MIGRATION_INTEGRITY_TEST_URL = MOCK_URL;
  let migrateCalls = 0;
  const countingMigrate = (...args) => { migrateCalls += 1; return realMigrate(...args); };
  const harness = integrityHarness();
  configureSeams({ poolFactory: () => harness.pool, evidenceDir: null, targetProtection: () => false });
  try {
    await assert.rejects(
      () => coreIntegrityScenario({ client: harness.mock.client, migrateFn: countingMigrate, evidence: null }),
      (err) => !!err && err.name === 'MandatoryPreconditionError',
    );
  } finally {
    resetSeams();
    clearCheckResults();
  }
  assert.equal(migrateCalls, 0, 'the target-protection gate must precede every migration');
  assert.ok(!harness.mock.state.queries.some((q) => q.startsWith('insert into')),
    'no fixture or scenario operation may run after a failed target-protection gate');
});

test('R1-01: per-run check results are cleared at the command boundary', async () => {
  process.env.HEARTH_MIGRATION_INTEGRITY_TEST_URL = MOCK_URL;
  const failing = integrityHarness({ rollbackThrows: true });
  useMocks(failing);
  assert.equal(await executeIntegrityCommand('all'), 1);
  assert.ok(failedChecks().length > 0);
  // The next run starts with a clean per-run record — no inherited failures.
  const clean = integrityHarness();
  useMocks(clean);
  assert.equal(await executeIntegrityCommand('all'), 0);
  assert.deepEqual(failedChecks(), []);
});

test('R1-01: the runner never claims Docker inspection', async () => {
  process.env.HEARTH_MIGRATION_INTEGRITY_TEST_URL = MOCK_URL;
  const harness = integrityHarness();
  useMocks(harness);
  const cap = captureConsole();
  const code = await cap.run(() => executeIntegrityCommand('preflight'));
  assert.equal(code, 0);
  const labels = getCheckResults().map((r) => r.label).join('\n');
  assert.ok(!labels.includes('docker inspect'));
  assert.ok(!labels.includes('verified via docker'));
});
// ---------------------------------------------------------------------------
// R1-02 — stop on the first failed/incomplete scenario result
// ---------------------------------------------------------------------------

test('R1-02: executeScenario treats thrown falsy values as failures', async () => {
  for (const falsy of [null, undefined, false, 0, '']) {
    const mock = integrityMock();
    const result = await executeScenario(mock.client, {
      id: 'X',
      label: 'falsy throw probe',
      expectedViolation: null,
      fn: async () => { throw falsy; },
    });
    assert.equal(result.ok, false, `thrown ${String(falsy)} must be recorded as a failure`);
    assert.equal(result.rollbackFailed, false);
    assert.equal(result.restoration.ok, true);
  }
});

test('R1-02: a setup failure is recorded as a failure, never confused with an expected rejection', async () => {
  const mock = integrityMock();
  const result = await executeScenario(mock.client, {
    id: 'SETUP',
    label: 'setup failure probe',
    expectedViolation: { sqlstate: '23503', constraintNames: ['occurrences_task_household_fk'] },
    fn: async () => {
      // Setup precondition fails before the expected operation ever runs.
      throw new ScenarioFailure('SETUP', 'setup precondition failure');
    },
  });
  assert.equal(result.ok, false);
  assert.ok(result.scenarioError.includes('setup precondition failure'));
  // No operation identity was observed — the intended operation never ran, so
  // observedViolation stays null: never reconstructed, never all-null.
  assert.equal(result.observedViolation, null);
  assert.equal(result.expectedViolation.sqlstate, '23503');
});

test('R1-02: a failed ROLLBACK is recorded and no restoration capture is attempted', async () => {
  const mock = integrityMock({ rollbackThrows: true });
  const result = await executeScenario(mock.client, {
    id: 'RB',
    label: 'rollback failure probe',
    expectedViolation: null,
    fn: async () => { /* succeeds */ },
  });
  assert.equal(result.ok, false);
  assert.equal(result.rollbackFailed, true);
  assert.equal(result.restoration, null);
  // No SQL is issued after the failed rollback.
  const queries = mock.state.queries;
  assert.match(queries[queries.length - 1], /^rollback$/i);
});

test('R1-02: a failed restoration capture is recorded as a scenario failure', async () => {
  const mock = integrityMock();
  let rolledBack = false;
  const wrapper = {
    async query(sql) {
      const res = await mock.client.query(sql);
      if (/^\s*rollback/i.test(sql)) rolledBack = true;
      if (rolledBack && /^\s*select/i.test(sql)) {
        throw new Error('restoration capture failure');
      }
      return res;
    },
  };
  const result = await executeScenario(wrapper, {
    id: 'RESTORE',
    label: 'restoration failure probe',
    expectedViolation: null,
    fn: async () => { /* succeeds */ },
  });
  assert.equal(result.ok, false);
  assert.ok(result.restorationError, 'restoration failure must be recorded');
  assert.ok(result.scenarioError);
});

test('R1-02: combined scenario and rollback failures are both recorded and stop the stage', async () => {
  const mock = integrityMock({ rollbackThrows: true });
  const result = await executeScenario(mock.client, {
    id: 'COMBO',
    label: 'combined failure probe',
    expectedViolation: null,
    fn: async () => { throw new Error('scenario operation failure'); },
  });
  assert.equal(result.ok, false);
  assert.equal(result.rollbackFailed, true);
  assert.ok(result.scenarioError);
  // No restoration capture is attempted on a compromised transaction.
  assert.equal(result.restoration, null);
});

test('R1-02: a failed scenario rejects the command with exactly four migrator invocations', async () => {
  process.env.HEARTH_MIGRATION_INTEGRITY_TEST_URL = MOCK_URL;
  const harness = integrityHarness({ wrongNullErrorCode: '23503' });
  useMocks(harness);
  let migrateCalls = 0;
  const countingMigrate = (...args) => { migrateCalls += 1; return realMigrate(...args); };
  configureSeams({ migrateFn: countingMigrate });
  const cap = captureConsole();
  const code = await cap.run(() => executeIntegrityCommand('all'));
  assert.equal(code, 1);
  assert.equal(migrateCalls, 4,
    'a failed scenario must stop before the repeatability baseline invocation');
  assertNoSecret(cap.lines.join('\n'));
});
// ---------------------------------------------------------------------------
// R1-03 — resource cleanup failures are preserved and bounded
// ---------------------------------------------------------------------------

test('R1-03: a failed client.release() is never swallowed (exit 1)', async () => {
  process.env.HEARTH_MIGRATION_INTEGRITY_TEST_URL = MOCK_URL;
  const harness = integrityHarness();
  useMocks(harness);
  harness.mock.client.release = () => { throw new Error('release failure'); };
  const cap = captureConsole();
  const code = await cap.run(() => executeIntegrityCommand('all'));
  assert.equal(code, 1);
  assertNoSecret(cap.lines.join('\n'));
});

test('R1-03: a rejecting pool.end() is never swallowed (exit 1)', async () => {
  process.env.HEARTH_MIGRATION_INTEGRITY_TEST_URL = MOCK_URL;
  const harness = integrityHarness();
  useMocks(harness);
  const pool = {
    async connect() { return harness.mock.client; },
    async end() { throw new Error('end failure'); },
  };
  configureSeams({ poolFactory: () => pool });
  const cap = captureConsole();
  const code = await cap.run(() => executeIntegrityCommand('all'));
  assert.equal(code, 1);
});

test('R1-03: primary and cleanup failures are preserved together (AggregateError)', async () => {
  process.env.HEARTH_MIGRATION_INTEGRITY_TEST_URL = MOCK_URL;
  const harness = integrityHarness();
  useMocks(harness);
  const primary = new Error('primary failure');
  const releaseFailure = new Error('release failure');
  const endFailure = new Error('end failure');
  harness.mock.client.release = () => { throw releaseFailure; };
  const pool = {
    async connect() { return harness.mock.client; },
    async end() { throw endFailure; },
  };
  configureSeams({ poolFactory: () => pool });
  await assert.rejects(
    () => withIntegrityClient(async () => { throw primary; }),
    (err) => {
      assert.ok(err instanceof AggregateError, 'combined failures must be preserved');
      assert.equal(err.errors.length, 3);
      assert.strictEqual(err.errors[0], primary);
      assert.ok(err.errors.includes(releaseFailure));
      assert.ok(err.errors.includes(endFailure));
      return true;
    },
  );
});

test('R1-03: a failed connect still attempts bounded pool shutdown', async () => {
  process.env.HEARTH_MIGRATION_INTEGRITY_TEST_URL = MOCK_URL;
  let endCalls = 0;
  const pool = {
    async connect() { throw new Error('connect failure'); },
    async end() { endCalls += 1; },
  };
  configureSeams({ poolFactory: () => pool });
  await assert.rejects(() => withIntegrityClient(async () => {}), /connect failure/);
  assert.equal(endCalls, 1, 'pool shutdown must still be attempted when connect fails');
});

test('R1-03: shutdown cannot wait indefinitely on a client whose release failed', async () => {
  process.env.HEARTH_MIGRATION_INTEGRITY_TEST_URL = MOCK_URL;
  configureSeams({
    poolFactory: () => ({
      async connect() { return { release: () => { throw new Error('release failure'); } }; },
      end: () => new Promise(() => {}), // never settles
    }),
    evidenceDir: null,
    shutdownTimeoutMs: 50,
  });
  const started = Date.now();
  await assert.rejects(() => withIntegrityClient(async () => {}));
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 10000, `bounded shutdown must not hang indefinitely (elapsed ${elapsed}ms)`);
});

test('R1-03: insertIntegrityFixtures preserves a failed ROLLBACK alongside the original error', async () => {
  let insertAttempts = 0;
  const failingClient = {
    async query(sql) {
      const text = String(sql).trim().toLowerCase();
      if (text.startsWith('insert')) {
        insertAttempts += 1;
        throw new Error('insert failure');
      }
      if (text.startsWith('rollback')) throw new Error('rollback failure');
      return { rows: [] };
    },
  };
  await assert.rejects(
    () => insertIntegrityFixtures(failingClient),
    (err) => {
      assert.ok(err instanceof AggregateError, 'combined insert+rollback failure must be preserved');
      assert.equal(err.errors.length, 2);
      assert.ok(err.errors[0].message.includes('insert failure'));
      assert.ok(err.errors[1].message.includes('rollback failure'));
      return true;
    },
  );
  assert.ok(insertAttempts >= 1);
  // A successful ROLLBACK still rethrows the original error unchanged.
  const cleanRollbackClient = {
    async query(sql) {
      if (String(sql).trim().toLowerCase().startsWith('insert')) throw new Error('insert failure');
      return { rows: [] };
    },
  };
  await assert.rejects(() => insertIntegrityFixtures(cleanRollbackClient), /insert failure/);
});
// ---------------------------------------------------------------------------
// R1-04 — evidence integrity: mock/live distinction, pinned candidate
// identity, observed-vs-expected violation identity, no row dumps, and
// injected evidence failures failing closed.
// ---------------------------------------------------------------------------

test('R1-04: execution mode distinguishes mock from live', () => {
  assert.equal(integrityExecutionMode(), 'LIVE'); // production default seams
  configureSeams({ poolFactory: () => ({}) });
  assert.equal(integrityExecutionMode(), 'MOCK');
  resetSeams();
  assert.equal(integrityExecutionMode(), 'LIVE');
});

test('R1-04: the saved evidence record pins candidate identity and distinguishes mock execution', async () => {
  process.env.HEARTH_MIGRATION_INTEGRITY_TEST_URL = MOCK_URL;
  const harness = integrityHarness();
  useMocks(harness);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp4b1b-r1-evidence-'));
  try {
    configureSeams({ evidenceDir: tmp });
    const cap = captureConsole();
    const code = await cap.run(() => executeIntegrityCommand('all'));
    assert.equal(code, 0);
    const runs = fs.readdirSync(tmp);
    assert.equal(runs.length, 1, `expected one evidence run dir, got: ${runs.join(', ')}`);
    const raw = fs.readFileSync(path.join(tmp, runs[0], 'evidence.json'), 'utf8');
    const doc = JSON.parse(raw);
    assert.equal(doc.status, 'PASS');
    assert.equal(doc.sections.runIdentity.executionMode, 'MOCK');
    assert.equal(doc.sections.staticCandidateVerification.executionMode, 'MOCK');
    // Pinned candidate source identity is recorded (observed constants).
    assert.deepEqual(doc.sections.staticCandidateVerification.candidateSource.sqlHashes, APPROVED_SQL_HASHES);
    assert.deepEqual(doc.sections.staticCandidateVerification.candidateSource.snapshotHashes, APPROVED_SNAPSHOT_HASHES);
    assert.ok(Array.isArray(doc.sections.staticCandidateVerification.checks)
      && doc.sections.staticCandidateVerification.checks.length > 0,
      'the candidate verification check list must be recorded');
    // No full row dumps: observed counts only.
    const preState = doc.sections.preIntegrityApplicationState;
    assert.ok(preState.rowCountByTable, 'per-table row counts must be recorded');
    assert.equal(preState.rows, undefined, 'full row dumps must never be persisted');
    const ownership = doc.sections.backfillOwnership;
    assert.ok(typeof ownership.rowCount === 'number');
    assert.ok(ownership.byHousehold && typeof ownership.byHousehold === 'object');
    assert.equal(ownership.rows, undefined, 'full row dumps must never be persisted');
    assertNoSecret(raw);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('R1-04: observed violation identity is classified from the operation, never reconstructed from expectations', async () => {
  process.env.HEARTH_MIGRATION_INTEGRITY_TEST_URL = MOCK_URL;
  const harness = integrityHarness({ wrongNullErrorCode: '23503' });
  useMocks(harness);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp4b1b-r1-evidence-'));
  try {
    configureSeams({ evidenceDir: tmp });
    const cap = captureConsole();
    const code = await cap.run(() => executeIntegrityCommand('all'));
    assert.equal(code, 1);
    const runs = fs.readdirSync(tmp);
    assert.equal(runs.length, 1);
    const raw = fs.readFileSync(path.join(tmp, runs[0], 'evidence.json'), 'utf8');
    const doc = JSON.parse(raw);
    assert.equal(doc.status, 'FAIL');
    // Scenario B: observed SQLSTATE 23503 (from the operation), expected 23502.
    const b = doc.sections.scenarioB;
    assert.ok(b, 'the failed scenario must be recorded in evidence');
    assert.equal(b.ok, false);
    assert.equal(b.observedViolation.sqlstate, '23503');
    assert.equal(b.expectedViolation.sqlstate, '23502');
    // Missing stages can never finalize PASS: the record reflects the stopped
    // stage plan (repeatability was never reached).
    assert.ok(doc.stagePlan.includes('repeatability'));
    assert.ok(!doc.stagesReached.includes('repeatability'));
    assertNoSecret(raw);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
test('R1-04: an injected evidence write failure fails closed before any pool or migration', async () => {
  process.env.HEARTH_MIGRATION_INTEGRITY_TEST_URL = MOCK_URL;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp4b1b-r1-evidence-'));
  const blocker = path.join(tmp, 'not-a-directory');
  fs.writeFileSync(blocker, 'blocker');
  let migrateCalls = 0;
  const countingMigrate = (...args) => { migrateCalls += 1; return realMigrate(...args); };
  configureSeams({
    migrateFn: countingMigrate,
    poolFactory: () => { throw new Error('POOL_MUST_NOT_BE_CREATED'); },
    evidenceDir: blocker,
  });
  try {
    const cap = captureConsole();
    const code = await cap.run(() => executeIntegrityCommand('all'));
    assert.equal(code, 1);
    assert.equal(migrateCalls, 0, 'evidence failure must fail closed before any migration');
    assert.ok(!cap.lines.join('\n').includes('POOL_MUST_NOT_BE_CREATED'),
      'the pool must never be created when evidence initialisation fails');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('R1-04: an injected evidence serialization failure fails closed (exit 1, never 0)', async () => {
  process.env.HEARTH_MIGRATION_INTEGRITY_TEST_URL = MOCK_URL;
  const harness = integrityHarness();
  useMocks(harness);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp4b1b-r1-evidence-'));
  const origRecord = UpgradeEvidenceRun.prototype.record;
  UpgradeEvidenceRun.prototype.record = function (name, value) {
    if (name === 'scenarioSummary') throw new Error('injected serialization failure');
    return origRecord.call(this, name, value);
  };
  try {
    configureSeams({ evidenceDir: tmp });
    const cap = captureConsole();
    const code = await cap.run(() => executeIntegrityCommand('all'));
    assert.equal(code, 1);
  } finally {
    UpgradeEvidenceRun.prototype.record = origRecord;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('R1-04: injected PASS and FAIL finalization failures fail closed (exit 1, never 0)', async () => {
  process.env.HEARTH_MIGRATION_INTEGRITY_TEST_URL = MOCK_URL;
  const origPass = UpgradeEvidenceRun.prototype.finalizePass;
  const origFail = UpgradeEvidenceRun.prototype.finalizeFail;
  // PASS finalization failure.
  UpgradeEvidenceRun.prototype.finalizePass = function () {
    throw new Error('injected finalization failure');
  };
  try {
    const harness = integrityHarness();
    useMocks(harness);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp4b1b-r1-evidence-'));
    try {
      configureSeams({ evidenceDir: tmp });
      const cap = captureConsole();
      const code = await cap.run(() => executeIntegrityCommand('all'));
      assert.equal(code, 1);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  } finally {
    UpgradeEvidenceRun.prototype.finalizePass = origPass;
  }
  // FAIL finalization failure must never be silently swallowed either.
  UpgradeEvidenceRun.prototype.finalizeFail = function () {
    throw new Error('injected finalization failure');
  };
  try {
    const harness = integrityHarness({ rollbackThrows: true });
    useMocks(harness);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp4b1b-r1-evidence-'));
    try {
      configureSeams({ evidenceDir: tmp });
      const cap = captureConsole();
      const code = await cap.run(() => executeIntegrityCommand('all'));
      assert.equal(code, 1);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  } finally {
    UpgradeEvidenceRun.prototype.finalizeFail = origFail;
  }
});
test('R1-04: nested synthetic secrets are sanitized in saved evidence and console output', async () => {
  process.env.HEARTH_MIGRATION_INTEGRITY_TEST_URL = MOCK_URL;
  registerSecret('nested-synthetic-secret-xyz');
  const harness = integrityHarness();
  useMocks(harness);
  const nested = new AggregateError(
    [new Error('connection detail nested-synthetic-secret-xyz')],
    'nested aggregate carrying a synthetic secret',
  );
  const pool = {
    async connect() { return harness.mock.client; },
    async end() { throw nested; },
  };
  configureSeams({ poolFactory: () => pool });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp4b1b-r1-evidence-'));
  try {
    configureSeams({ evidenceDir: tmp });
    const cap = captureConsole();
    const code = await cap.run(() => executeIntegrityCommand('all'));
    assert.equal(code, 1);
    const runs = fs.readdirSync(tmp);
    assert.equal(runs.length, 1);
    const raw = fs.readFileSync(path.join(tmp, runs[0], 'evidence.json'), 'utf8');
    assert.ok(!raw.includes('nested-synthetic-secret-xyz'),
      'saved evidence must be sanitized at the recorded-value boundary');
    assert.ok(!cap.lines.join('\n').includes('nested-synthetic-secret-xyz'),
      'console output must be sanitized');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('R1-04: the WP4 evidence root is the approved tools/migration-recovery/evidence-wp4/ location', () => {
  assert.equal(RUNNER_EVIDENCE_WP4_DIR, EVIDENCE_WP4_DIR);
  assert.equal(RUNNER_EVIDENCE_WP4_DIR, path.join(HERE, '..', 'evidence-wp4'));
  assert.ok(!RUNNER_EVIDENCE_WP4_DIR.split(path.sep).includes('wp4'),
    'the evidence root must not be nested under the wp4/ module directory');
  const gitignore = fs.readFileSync(path.join(HERE, '..', '..', '..', '.gitignore'), 'utf8');
  const lines = gitignore.split(/\r?\n/);
  assert.ok(lines.includes('/tools/migration-recovery/evidence-wp4/'),
    'the root .gitignore must carry a rule for the approved evidence location');
  assert.ok(!lines.includes('/tools/migration-recovery/wp4/evidence-wp4/'),
    'the old nested rule must be removed');
});

test('preservation: existing evidence roots are not moved or removed by these corrections', () => {
  assert.ok(fs.existsSync(path.join(HERE, '..', 'evidence')),
    'tools/migration-recovery/evidence/ must still exist');
  assert.ok(fs.existsSync(path.join(HERE, '..', 'evidence-wp2b')),
    'tools/migration-recovery/evidence-wp2b/ must still exist');
  assert.ok(fs.existsSync(path.join(HERE, '..', 'evidence-wp3')),
    'tools/migration-recovery/evidence-wp3/ must still exist');
  // The old (incorrect) nested WP4 evidence location must not exist.
  assert.equal(fs.existsSync(path.join(HERE, '..', 'wp4', 'evidence-wp4')), false);
});
// ===========================================================================
// WP4B-1B-R1 follow-up — explicit scenario outcome contract, preserved
// observed identity (including mismatches), compromised-client discard and
// terminal-SQL enforcement. Mock-only; scratch uses exclusively owned system
// temp directories outside the repository.
// ===========================================================================

// Follow-up tests use exclusively owned system temp directories (created
// here; removed here only) — the same convention as the R1 tests above.
const followUpTempDirs = [];
function makeTempEvidence(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  followUpTempDirs.push(dir);
  return dir;
}
function readEvidence(evidenceDir) {
  const runs = fs.readdirSync(evidenceDir);
  assert.equal(runs.length, 1, `expected one evidence run dir, got: ${runs.join(', ')}`);
  return JSON.parse(fs.readFileSync(path.join(evidenceDir, runs[0], 'evidence.json'), 'utf8'));
}
after(() => {
  for (const dir of followUpTempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// WP4B-2-BASE-01: the evidence fingerprint helper must distinguish absence,
// creation and nested content changes. Synthetic files only (owned temp dirs,
// removed by the after() hook above).
test('WP4 evidence fingerprint distinguishes creation and nested changes', () => {
  const root = path.join(makeTempEvidence('wp4b-base-01-'), 'synthetic');
  const snap = () => evidenceFingerprint(root);
  const absent = snap();
  assert.equal(snap(), absent);
  fs.mkdirSync(root);
  assert.notEqual(snap(), absent);
  const run = path.join(root, 'run');
  fs.mkdirSync(run);
  const file = path.join(run, 'example.txt');
  fs.writeFileSync(file, 'one');
  const populated = snap();
  assert.equal(snap(), populated);
  fs.writeFileSync(file, 'two');
  assert.notEqual(snap(), populated);
  const changed = snap();
  fs.writeFileSync(path.join(run, 'extra.txt'), 'x');
  assert.notEqual(snap(), changed);
});

test('R1-follow-up: executeScenario rejects missing, undefined, no-op, false and wrong-scenario outcomes', async () => {
  const mock = integrityMock();
  // A valid explicit success outcome passes.
  const good = await executeScenario(mock.client, {
    id: 'FUP-S', label: 'success contract probe', expectedViolation: null,
    fn: async () => ({ id: 'FUP-S', outcome: 'success' }),
  });
  assert.equal(good.ok, true);
  assert.equal(good.rollbackError, null);
  // Missing / undefined / no-op / false / 0 / '' outcomes must ALL fail —
  // the detached no-op copy of scenario B can never masquerade as success.
  for (const outcome of [undefined, null, false, 0, '']) {
    const result = await executeScenario(mock.client, {
      id: 'FUP-NOOP', label: 'no-op outcome probe', expectedViolation: null,
      fn: async () => outcome,
    });
    assert.equal(result.ok, false, `outcome ${String(outcome)} must fail`);
    assert.equal(result.rollbackFailed, false);
    assert.ok(typeof result.scenarioError === 'string');
  }
  // Wrong-scenario identity must fail.
  const wrongIdentity = await executeScenario(mock.client, {
    id: 'FUP-WRONG', label: 'wrong identity probe', expectedViolation: null,
    fn: async () => ({ id: 'SOMEWHERE-ELSE', outcome: 'success' }),
  });
  assert.equal(wrongIdentity.ok, false);
  // Expected-rejection scenarios require outcome 'rejected' with a matching
  // observed identity; a 'success' outcome or incomplete observed fails.
  const rejectionExpectation = Object.freeze({
    sqlstate: '23503',
    constraintNames: Object.freeze(['occurrences_task_household_fk']),
  });
  const wrongOutcome = await executeScenario(mock.client, {
    id: 'FUP-R', label: 'wrong outcome probe', expectedViolation: rejectionExpectation,
    fn: async () => ({ id: 'FUP-R', outcome: 'success' }),
  });
  assert.equal(wrongOutcome.ok, false);
  const incompleteObserved = await executeScenario(mock.client, {
    id: 'FUP-INC', label: 'incomplete observed probe', expectedViolation: rejectionExpectation,
    fn: async () => ({
      id: 'FUP-INC',
      outcome: 'rejected',
      observed: { sqlstate: '23503', constraint: 'wrong_constraint_name' },
    }),
  });
  assert.equal(incompleteObserved.ok, false);
  // A correct rejection outcome passes and retains the observed identity.
  const correctRejection = await executeScenario(mock.client, {
    id: 'FUP-OK', label: 'correct rejection probe', expectedViolation: rejectionExpectation,
    fn: async () => ({
      id: 'FUP-OK',
      outcome: 'rejected',
      observed: { sqlstate: '23503', constraint: 'occurrences_task_household_fk', table: null, column: null },
    }),
  });
  assert.equal(correctRejection.ok, true);
  assert.equal(correctRejection.observedViolation.sqlstate, '23503');
  assert.equal(correctRejection.observedViolation.constraint, 'occurrences_task_household_fk');
});

test('R1-follow-up: dual operation+ROLLBACK failures preserve both diagnostics, including falsy operation failures', async () => {
  for (const falsy of [null, undefined, false, 0, '']) {
    const mock = integrityMock({ rollbackThrows: true });
    const result = await executeScenario(mock.client, {
      id: 'DUAL', label: 'dual failure probe', expectedViolation: null,
      fn: async () => { throw falsy; },
    });
    assert.equal(result.ok, false);
    assert.equal(result.rollbackFailed, true);
    // BOTH phase-specific SAFE diagnostics are preserved: the operation
    // failure AND the ROLLBACK failure (previously only the rollbackFailed
    // flag survived). Raw driver messages are NEVER persisted — the rollback
    // diagnostic is the controlled phase description.
    assert.equal(typeof result.scenarioError, 'string');
    assert.equal(typeof result.rollbackError, 'string');
    assert.ok(!result.rollbackError.includes('simulated rollback failure'),
      `raw driver message must not be persisted (falsy operation failure ${String(falsy)})`);
    assert.match(result.rollbackError, /rollback phase failure/);
    assert.match(result.scenarioError, /operation phase failure/);
    assert.equal(result.restoration, null);
  }
});

test('R1-follow-up: a failed scenario leaves no mutation SQL after the necessary rollback/restoration', async () => {
  process.env.HEARTH_MIGRATION_INTEGRITY_TEST_URL = MOCK_URL;
  const harness = integrityHarness({ wrongNullErrorCode: '23503' });
  useMocks(harness);
  configureSeams({ poolFactory: () => harness.pool, evidenceDir: null });
  const cap = captureConsole();
  const code = await cap.run(() => executeIntegrityCommand('all'));
  assert.equal(code, 1);
  const queries = harness.mock.state.queries;
  const lastRollback = queries.lastIndexOf('rollback');
  assert.ok(lastRollback >= 0, 'the failed scenario must issue its ROLLBACK');
  // After the necessary rollback (+ restoration capture SELECTs) NO further
  // mutation SQL is issued on the client.
  const after = queries.slice(lastRollback + 1);
  assert.ok(!after.some((query) => /^(insert|update|delete)/.test(query)),
    `no mutation SQL after the failed scenario's rollback: ${after.join(' | ')}`);
  assert.ok(failedChecks().some((r) => r.label.startsWith('scenario B:')));
  assertNoSecret(cap.lines.join('\n'));
});

// ---------------------------------------------------------------------------
// Follow-up item 2 — retained observed violation identity for successful
// expected rejections (individual sections AND scenarioSummary).
// ---------------------------------------------------------------------------

test('R1-follow-up: a clean mocked PASS record retains observed violation identity for every expected-rejection scenario', async () => {
  process.env.HEARTH_MIGRATION_INTEGRITY_TEST_URL = MOCK_URL;
  const harness = integrityHarness();
  useMocks(harness);
  const evidenceDir = makeTempEvidence('wp4-followup-observed');
  configureSeams({ poolFactory: () => harness.pool, evidenceDir });
  const cap = captureConsole();
  const code = await cap.run(() => executeIntegrityCommand('all'));
  assert.equal(code, 0);
  assert.equal(failedChecks().length, 0);
  const doc = readEvidence(evidenceDir);
  assert.equal(doc.status, 'PASS');

  // Expected observed SQLSTATE + constraint/table/column per scenario.
  const expectedObserved = {
    scenarioB: { sqlstate: '23502', table: 'task_occurrences', column: 'household_id', constraint: null },
    scenarioC: { sqlstate: '23503', table: 'task_occurrences', column: null, constraint: 'occurrences_task_household_fk' },
    scenarioD: { sqlstate: '23503', table: 'task_occurrences', column: null, constraint: 'occurrences_task_household_fk' },
    scenarioE: { sqlstate: '23503', table: 'task_occurrences', column: null, constraint: 'occurrences_task_household_fk' },
    scenarioF: { sqlstate: '23503', table: 'task_occurrences', column: null, constraint: 'occurrences_task_household_fk' },
    scenarioG: { sqlstate: '23503', table: 'task_occurrences', column: 'task_id', constraint: 'task_occurrences_task_id_recurring_tasks_id_fk' },
    scenarioH: { sqlstate: '23503', table: 'task_occurrences', column: null, constraint: 'occurrences_task_household_fk' },
    scenarioL: { sqlstate: '23502', table: 'task_occurrences', column: 'household_id', constraint: null },
  };
  for (const [section, expected] of Object.entries(expectedObserved)) {
    assert.equal(doc.sections[section]?.ok, true, `${section} must be successful`);
    const observed = doc.sections[section]?.observedViolation;
    assert.ok(observed && typeof observed === 'object', `${section}: observed identity retained`);
    assert.equal(observed.sqlstate, expected.sqlstate, `${section} sqlstate`);
    assert.equal(observed.table, expected.table, `${section} table`);
    assert.equal(observed.constraint, expected.constraint, `${section} constraint`);
    assert.equal(observed.column, expected.column, `${section} column`);
  }
  // Success-only scenarios retain null observed identity.
  for (const section of ['scenarioA', 'scenarioI', 'scenarioJ', 'scenarioK']) {
    assert.equal(doc.sections[section]?.ok, true);
    assert.equal(doc.sections[section]?.observedViolation, null,
      `${section} (expected success) has no observed violation`);
  }
  // scenarioSummary: exactly A–L once each, in order, all successful, with
  // observed identity retained alongside the expectation.
  const summary = doc.sections.scenarioSummary;
  assert.ok(Array.isArray(summary));
  assert.equal(summary.length, SCENARIOS.length);
  assert.deepEqual(summary.map((r) => r.id), SCENARIOS.map((s) => s.id));
  for (const row of summary) {
    assert.equal(row.ok, true);
    assert.equal(row.rollbackFailed, false);
    assert.equal(row.rollbackError, null);
    assert.equal(row.restorationOk, true);
  }
  const summaryB = summary.find((r) => r.id === 'B');
  assert.equal(summaryB.observedViolation.sqlstate, '23502');
  assert.equal(summaryB.observedViolation.column, 'household_id');
  const summaryC = summary.find((r) => r.id === 'C');
  assert.equal(summaryC.observedViolation.constraint, 'occurrences_task_household_fk');
  assert.ok(Array.isArray(summaryC.expectedViolation?.constraintNames));
});

test('R1-follow-up: an alternative permitted constraint on scenario C proves actual observation (not expectation fabrication)', async () => {
  process.env.HEARTH_MIGRATION_INTEGRITY_TEST_URL = MOCK_URL;
  const harness = integrityHarness();
  useMocks(harness);
  configureSeams({ poolFactory: () => harness.pool, evidenceDir: null });
  await insertIntegrityFixtures(harness.mock.client);
  // Same semantic rejection (23503 cross-household), DIFFERENT permitted
  // constraint name: the runner must accept it AND retain the actually
  // observed identity, proving the identity came from the operation.
  const altClient = {
    ...harness.mock.client,
    async query(sql, params) {
      const text = String(sql).trim().toLowerCase();
      if (text.startsWith('insert into task_occurrences')) {
        throw new MockPgError('23503', {
          constraint: 'occurrences_household_fk',
          table: 'task_occurrences',
          column: 'household_id',
        });
      }
      return harness.mock.client.query(sql, params);
    },
  };
  const scenarioC = SCENARIOS.find((s) => s.id === 'C');
  const result = await executeScenario(altClient, scenarioC);
  assert.equal(result.ok, true, `alternative constraint accepted: ${result.scenarioError ?? ''}`);
  assert.equal(result.observedViolation.sqlstate, '23503');
  assert.equal(result.observedViolation.constraint, 'occurrences_household_fk');
  assert.deepEqual(result.expectedViolation.constraintNames,
    ['occurrences_household_fk', 'occurrences_task_household_fk']);
});

test('R1-follow-up: observed identity is preserved on the record when an expected rejection mismatches (mismatch is not disguised)', async () => {
  process.env.HEARTH_MIGRATION_INTEGRITY_TEST_URL = MOCK_URL;
  const harness = integrityHarness({ wrongFkConstraintName: 'injected_wrong_composite_fk' });
  useMocks(harness);
  const evidenceDir = makeTempEvidence('wp4-followup-mismatch');
  configureSeams({ poolFactory: () => harness.pool, evidenceDir });
  const cap = captureConsole();
  const code = await cap.run(() => executeIntegrityCommand('all'));
  assert.equal(code, 1);
  const doc = readEvidence(evidenceDir);
  assert.equal(doc.status, 'FAIL');
  // Scenario C failed closed: the stage stopped at C (A and B passed).
  assert.equal(doc.sections.scenarioA?.ok, true);
  assert.equal(doc.sections.scenarioB?.ok, true);
  assert.equal(doc.sections.scenarioC?.ok, false);
  assert.equal(doc.sections.scenarioD, undefined, 'stage stops at C');
  const observed = doc.sections.scenarioC?.observedViolation;
  assert.ok(observed, 'mismatched observed identity retained');
  assert.equal(observed.sqlstate, '23503');
  assert.equal(observed.constraint, 'injected_wrong_composite_fk');
  const expected = doc.sections.scenarioC?.expectedViolation;
  assert.deepEqual(expected?.constraintNames,
    ['occurrences_household_fk', 'occurrences_task_household_fk']);
  assert.ok(String(doc.sections.scenarioC?.scenarioError ?? '').includes('unexpected rejection identity'),
    'failure diagnostic explains the identity mismatch');
  // The scenarioSummary retains both observed and expected for C.
  const summary = doc.sections.scenarioSummary;
  assert.deepEqual(summary.map((r) => r.id), ['A', 'B', 'C']);
  const summaryC = summary.find((r) => r.id === 'C');
  assert.equal(summaryC.ok, false);
  assert.equal(summaryC.observedViolation?.constraint, 'injected_wrong_composite_fk');
  assertNoSecret(cap.lines.join('\n'));
});

// ---------------------------------------------------------------------------
// Follow-up item 4 — a client whose ROLLBACK failed is explicitly discarded
// (release(error)), never returned to the pool; a healthy client releases
// normally. Failed fixture ROLLBACK discards too; successful ROLLBACK does not.
// ---------------------------------------------------------------------------

test('R1-follow-up: a compromised client is discarded via release(error); a healthy client releases normally', async () => {
  process.env.HEARTH_MIGRATION_INTEGRITY_TEST_URL = MOCK_URL;

  // (a) Failed scenario ROLLBACK → the client is marked compromised and
  // discarded; the only release call carries the error (pg discard semantics).
  {
    const harness = integrityHarness({ rollbackThrows: true });
    useMocks(harness);
    configureSeams({ poolFactory: () => harness.pool, evidenceDir: null });
    const cap = captureConsole();
    const code = await cap.run(() => executeIntegrityCommand('all'));
    assert.equal(code, 1);
    assert.equal(harness.mock.state.releaseCalls.length, 1);
    assert.ok(harness.mock.state.releaseCalls[0] instanceof Error,
      'compromised client is released WITH an error (discard), not released()');
    const queries = harness.mock.state.queries;
    assert.equal(queries[queries.length - 1], 'rollback',
      'no further SQL is issued on the compromised client');
    assert.ok(failedChecks().some((r) => r.label.startsWith('scenario A:')));
    assertNoSecret(cap.lines.join('\n'));
  }

  // (b) Healthy run → exactly one NORMAL release (undefined → recorded null).
  {
    const harness = integrityHarness();
    useMocks(harness);
    configureSeams({ poolFactory: () => harness.pool, evidenceDir: null });
    const cap = captureConsole();
    const code = await cap.run(() => executeIntegrityCommand('all'));
    assert.equal(code, 0);
    assert.equal(harness.mock.state.releaseCalls.length, 1);
    assert.equal(harness.mock.state.releaseCalls[0], null,
      'healthy client is released normally');
  }
});

test('R1-follow-up: fixture-phase failure discards the client on failed ROLLBACK, releases normally on successful ROLLBACK', async () => {
  process.env.HEARTH_MIGRATION_INTEGRITY_TEST_URL = MOCK_URL;

  // (a) Failed fixture ROLLBACK → compromised client discarded (release(error)),
  // no scenario SQL after the terminal rollback, only the baseline migration ran.
  {
    const harness = integrityHarness({
      failFirstOccurrenceInsert: true,
      rollbackThrows: true,
    });
    useMocks(harness);
    configureSeams({ poolFactory: () => harness.pool, evidenceDir: null });
    const cap = captureConsole();
    const code = await cap.run(() => executeIntegrityCommand('all'));
    assert.equal(code, 1);
    assert.equal(harness.mock.state.releaseCalls.length, 1);
    assert.ok(harness.mock.state.releaseCalls[0] instanceof Error,
      'fixture-phase failed ROLLBACK discards the client');
    const queries = harness.mock.state.queries;
    assert.equal(queries[queries.length - 1], 'rollback',
      'no scenario SQL after the failed fixture rollback');
    assert.equal(harness.mock.state.history.length, 1,
      'only the baseline migration is recorded');
    assertNoSecret(cap.lines.join('\n'));
  }

  // (b) Successful fixture ROLLBACK → the client stays healthy: normal release.
  {
    const harness = integrityHarness({ failFirstOccurrenceInsert: true });
    useMocks(harness);
    configureSeams({ poolFactory: () => harness.pool, evidenceDir: null });
    const cap = captureConsole();
    const code = await cap.run(() => executeIntegrityCommand('all'));
    assert.equal(code, 1);
    assert.equal(harness.mock.state.releaseCalls.length, 1);
    assert.equal(harness.mock.state.releaseCalls[0], null,
      'successful fixture ROLLBACK keeps the client healthy (normal release)');
    assert.equal(harness.mock.state.history.length, 1);
    assertNoSecret(cap.lines.join('\n'));
  }
});
// ===========================================================================
// WP4B-1B-R1 follow-up (Codex review of f467fd1) — probe regressions for the
// three full-run misreports: explicit operation-rejection attribution and
// safe phase-specific diagnostics. Mock-only; scratch uses exclusively owned
// system temp directories outside the repository.
// ===========================================================================

test('probe 1a: a synthetic error thrown at scenario B BEGIN is never attributed as B operation identity', async () => {
  process.env.HEARTH_MIGRATION_INTEGRITY_TEST_URL = MOCK_URL;
  const synthetic = Object.assign(new Error('RAW_SETUP_MARKER'), {
    code: '23502',
    table: 'task_occurrences',
    column: 'household_id',
  });
  // Scenario B's BEGIN is matched by CONTENT, not an absolute count: it is
  // the first BEGIN after scenario A's OCC_A insertion (the migration phase
  // issues transaction control of its own, so absolute counts are fragile).
  let sawOccAInsert = false;
  let fired = false;
  const harness = integrityHarness({
    queryFault: (sql, params) => {
      if (!sawOccAInsert && sql.startsWith('insert into task_occurrences')
        && params[0] === SCEN.OCC_A) {
        sawOccAInsert = true;
      }
      if (sawOccAInsert && !fired && sql === 'begin') {
        fired = true;
        throw synthetic;
      }
      return undefined;
    },
  });
  useMocks(harness);
  const tmp = makeTempEvidence('wp4b1b-probe-1a-');
  try {
    configureSeams({ evidenceDir: tmp });
    const cap = captureConsole();
    const code = await cap.run(() => executeIntegrityCommand('all'));
    assert.equal(code, 1);
    const doc = readEvidence(tmp);
    assert.equal(doc.status, 'FAIL');
    // Stop behavior: A passed, B failed at its BEGIN, C–L never ran.
    assert.equal(doc.sections.scenarioA.ok, true);
    assert.equal(doc.sections.scenarioB.ok, false);
    assert.equal(doc.sections.scenarioC, undefined);
    assert.deepEqual(doc.sections.scenarioSummary.map((r) => r.id), ['A', 'B']);
    // The synthetic setup error is NEVER attributed as B's operation
    // identity — the intended operation never ran, so none was observed.
    assert.equal(doc.sections.scenarioB.observedViolation, null);
    assert.equal(doc.sections.scenarioB.rollbackFailed, false);
    // Controlled phase diagnostic only — the raw driver message is excluded
    // from the ENTIRE record and the captured output.
    assert.equal(typeof doc.sections.scenarioB.scenarioError, 'string');
    assert.ok(!JSON.stringify(doc).includes('RAW_SETUP_MARKER'),
      'saved evidence must not contain the raw driver message');
    assert.ok(!cap.lines.join('\n').includes('RAW_SETUP_MARKER'),
      'console output must not contain the raw driver message');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('probe 1b: a synthetic error thrown at L first valid INSERT is never attributed as the L expected violation', async () => {
  process.env.HEARTH_MIGRATION_INTEGRITY_TEST_URL = MOCK_URL;
  const synthetic = Object.assign(new Error('RAW_SETUP_MARKER_L'), {
    code: '23502',
    table: 'task_occurrences',
    column: 'household_id',
  });
  let fired = 0;
  const harness = integrityHarness({
    queryFault: (sql, params) => {
      if (fired === 0 && sql.startsWith('insert into task_occurrences')
        && params[0] === SCEN.OCC_L) {
        fired += 1;
        throw synthetic;
      }
      return undefined;
    },
  });
  useMocks(harness);
  const tmp = makeTempEvidence('wp4b1b-probe-1b-');
  try {
    configureSeams({ evidenceDir: tmp });
    const cap = captureConsole();
    const code = await cap.run(() => executeIntegrityCommand('all'));
    assert.equal(code, 1);
    const doc = readEvidence(tmp);
    assert.equal(doc.status, 'FAIL');
    // Stop behavior: A–K passed, L failed at its first (valid) INSERT; the
    // intended second (rejection) INSERT never ran.
    assert.deepEqual(doc.sections.scenarioSummary.map((r) => r.id),
      ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L']);
    assert.equal(doc.sections.scenarioL.ok, false);
    // The synthetic setup error is NEVER attributed as L's expected violation.
    assert.equal(doc.sections.scenarioL.observedViolation, null);
    assert.ok(!JSON.stringify(doc).includes('RAW_SETUP_MARKER_L'),
      'saved evidence must not contain the raw driver message');
    assert.ok(!cap.lines.join('\n').includes('RAW_SETUP_MARKER_L'),
      'console output must not contain the raw driver message');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('probe 2: falsy operation rejection + failed ROLLBACK — safe phase diagnostics, no raw rollback message, client discarded', async () => {
  process.env.HEARTH_MIGRATION_INTEGRITY_TEST_URL = MOCK_URL;
  const rollbackMarker = new Error('RAW_ROLLBACK_MARKER');
  let bRejected = false;
  const harness = integrityHarness({
    queryFault: (sql, params) => {
      if (!bRejected && sql.startsWith('insert into task_occurrences')
        && params[0] === SCEN.OCC_B) {
        bRejected = true;
        throw false; // falsy rejection at B's intended operation
      }
      if (bRejected && sql === 'rollback') {
        throw rollbackMarker; // failed ROLLBACK carrying a raw marker message
      }
      return undefined;
    },
  });
  useMocks(harness);
  const tmp = makeTempEvidence('wp4b1b-probe-2-');
  try {
    configureSeams({ evidenceDir: tmp });
    const cap = captureConsole();
    const code = await cap.run(() => executeIntegrityCommand('all'));
    assert.equal(code, 1);
    const doc = readEvidence(tmp);
    assert.equal(doc.status, 'FAIL');
    // Stop behavior: A passed, B failed (the falsy rejection was detected via
    // explicit throw detection), C–L never ran.
    assert.equal(doc.sections.scenarioA.ok, true);
    assert.equal(doc.sections.scenarioB.ok, false);
    assert.equal(doc.sections.scenarioC, undefined);
    assert.deepEqual(doc.sections.scenarioSummary.map((r) => r.id), ['A', 'B']);
    const b = doc.sections.scenarioB;
    assert.equal(b.rollbackFailed, true);
    // BOTH phase-specific SAFE diagnostics are preserved...
    assert.equal(typeof b.scenarioError, 'string');
    assert.equal(typeof b.rollbackError, 'string');
    // ...the operation diagnostic reports the rejection phase — never
    // "unexpected success" (the falsy value WAS a rejection)...
    assert.ok(b.scenarioError.includes('unexpected rejection identity'));
    assert.ok(!JSON.stringify(doc).includes('unexpected success'),
      'record must not claim an unexpected success for B');
    assert.ok(!cap.lines.join('\n').includes('unexpected success'),
      'console output must not claim an unexpected success for B');
    // ...raw driver messages are NEVER persisted or printed.
    assert.ok(!JSON.stringify(doc).includes('RAW_ROLLBACK_MARKER'),
      'saved evidence must not contain the raw rollback message');
    assert.ok(!cap.lines.join('\n').includes('RAW_ROLLBACK_MARKER'),
      'console output must not contain the raw rollback message');
    // The falsy rejection carries no identity fields — none is fabricated.
    assert.equal(b.observedViolation, null);
    // Compromised client explicitly discarded via release(error).
    assert.equal(harness.mock.state.releaseCalls.length, 1);
    assert.ok(harness.mock.state.releaseCalls[0] instanceof Error,
      'failed ROLLBACK discards the client via release(error)');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
// ===========================================================================
// WP4B-1B-R2 — non-vacuous fault probes for the R2 verification additions.
// Each injected fault MUST fail at its intended checkpoint with exit 1; the
// healthy control run must PASS with the staged proofs recorded. Mock-only;
// scratch evidence uses exclusively owned system temp directories outside the
// repository. No live database, Docker or network access.
// ===========================================================================

test('R2-02: catalog fidelity faults fail at the intended staged checkpoint (exit 1)', async () => {
  process.env.HEARTH_MIGRATION_INTEGRITY_TEST_URL = MOCK_URL;

  const runWithFault = async (catalogFault) => {
    const harness = integrityHarness({ catalogFault });
    useMocks(harness);
    configureSeams({ poolFactory: () => harness.pool, evidenceDir: null });
    const cap = captureConsole();
    const code = await cap.run(() => executeIntegrityCommand('all'));
    return { code, failed: failedChecks(), harness };
  };

  // (a) EXTRA COLUMN: the exact staged column set must reject an unexpected
  // column at the FIRST catalog proof (stage-0000), stopping the run before
  // the additive migration (history stays at exactly the baseline entry).
  {
    const { code, failed, harness } = await runWithFault((kind, rows) => (
      kind === 'columns'
        ? [...rows, {
            table_name: 'task_occurrences',
            column_name: 'unexpected_extra_column',
            data_type: 'text',
            character_maximum_length: null,
            column_default: null,
            is_nullable: 'YES',
          }]
        : undefined
    ));
    assert.equal(code, 1);
    assert.ok(failed.some((r) => r.label === 'stage-0000 catalog: exact 63-column baseline metadata'),
      `expected the staged 63-column proof to fail, got: ${failed.map((r) => r.label).join(' | ')}`);
    assert.equal(harness.mock.state.history.length, 1,
      'the run must stop at the first staged proof (baseline only)');
  }

  // (b) WRONG KEY ORDER: the ordered key-column projection must reject a
  // reversed composite key (stock_balances_product_location exists after
  // 0000, so the stage-0000 proof is the intended checkpoint).
  {
    const { code, failed, harness } = await runWithFault((kind, rows) => (
      kind === 'indexes'
        ? rows.map((r) => (r.index_name === 'stock_balances_product_location'
            ? { ...r, index_columns: [...r.index_columns].reverse() }
            : r))
        : undefined
    ));
    assert.equal(code, 1);
    assert.ok(failed.some((r) => r.label === 'stage-0000 catalog: complete staged index set (13 explicit + 9 PK)'),
      `expected the staged index proof to fail, got: ${failed.map((r) => r.label).join(' | ')}`);
    assert.equal(harness.mock.state.history.length, 1);
  }

  // (c) WRONG DEFAULT RENDERING: a literal default rendered without its
  // information_schema cast must be rejected by the exact column proof.
  {
    const { code, failed, harness } = await runWithFault((kind, rows) => (
      kind === 'columns'
        ? rows.map((r) => (r.table_name === 'households' && r.column_name === 'timezone'
            ? { ...r, column_default: "'America/Chicago'" }
            : r))
        : undefined
    ));
    assert.equal(code, 1);
    assert.ok(failed.some((r) => r.label === 'stage-0000 catalog: exact 63-column baseline metadata'),
      `expected the staged 63-column proof to fail, got: ${failed.map((r) => r.label).join(' | ')}`);
    assert.equal(harness.mock.state.history.length, 1);
  }

  // (d) MISSING CONSTRAINT: a removed baseline foreign key must be rejected by
  // the exact staged constraint proof.
  {
    const { code, failed, harness } = await runWithFault((kind, rows) => {
      if (kind !== 'constraints') return undefined;
      const firstFk = rows.findIndex((r) => r.contype === 'f');
      return [...rows.slice(0, firstFk), ...rows.slice(firstFk + 1)];
    });
    assert.equal(code, 1);
    assert.ok(failed.some((r) => r.label === 'stage-0000 catalog: complete staged constraint set (14 FK + 9 PK + 0 UQ)'),
      `expected the staged constraint proof to fail, got: ${failed.map((r) => r.label).join(' | ')}`);
    assert.equal(harness.mock.state.history.length, 1);
  }

  // (e) EXTRA CONSTRAINT: an unexpected foreign key must be rejected by the
  // exact staged constraint proof.
  {
    const { code, failed, harness } = await runWithFault((kind, rows) => (
      kind === 'constraints'
        ? [...rows, {
            conname: 'surprise_extra_fk',
            contype: 'f',
            convalidated: true,
            source_table: 'task_occurrences',
            target_table: 'households',
            source_columns: ['household_id'],
            target_columns: ['id'],
            confdeltype: 'a',
            confupdtype: 'a',
          }]
        : undefined
    ));
    assert.equal(code, 1);
    assert.ok(failed.some((r) => r.label === 'stage-0000 catalog: complete staged constraint set (14 FK + 9 PK + 0 UQ)'),
      `expected the staged constraint proof to fail, got: ${failed.map((r) => r.label).join(' | ')}`);
    assert.equal(harness.mock.state.history.length, 1);
  }
});

test('R2-02: repeatability catalog drift is detected at the repeatability checkpoint (exit 1)', async () => {
  process.env.HEARTH_MIGRATION_INTEGRITY_TEST_URL = MOCK_URL;
  let columnsQueries = 0;
  const harness = integrityHarness({
    catalogFault: (kind, rows) => {
      if (kind !== 'columns') return undefined;
      columnsQueries += 1;
      // The full flow issues exactly 8 catalog columns queries, in order:
      // (1) stage-0000 proof, (2) stage-0001 proof, (3)+(4) the data-only
      // 0002 before/after captures, (5) pre-0003, (6) post-0003, and
      // (7)+(8) the repeatability before/after captures. Corrupt ONLY the
      // repeatability pair, with DISTINCT content per invocation, so the two
      // captures differ and every migration-phase proof stays healthy.
      if (columnsQueries <= 6) return undefined;
      return [...rows, {
        table_name: 'task_occurrences',
        column_name: `drift_${columnsQueries}`,
        data_type: 'text',
        character_maximum_length: null,
        column_default: null,
        is_nullable: 'YES',
      }];
    },
  });
  useMocks(harness);
  configureSeams({ poolFactory: () => harness.pool, evidenceDir: null });
  const cap = captureConsole();
  const code = await cap.run(() => executeIntegrityCommand('all'));
  assert.equal(code, 1);
  assert.equal(columnsQueries, 8, 'the full flow issues exactly 8 catalog columns queries');
  const failed = failedChecks();
  assert.equal(failed.length, 1,
    `the drift must fail ONLY the repeatability catalog check, got: ${failed.map((r) => r.label).join(' | ')}`);
  assert.equal(failed[0].label, 'repeatability: complete catalog identical after the repeated invocation');
});

test('R2-03: a silently discarded valid L insertion fails scenario L row-level (exit 1)', async () => {
  process.env.HEARTH_MIGRATION_INTEGRITY_TEST_URL = MOCK_URL;
  // The executor reports success for the valid L INSERT but never persists it.
  // Scenario L's row-level ordering proof must catch the missing row before
  // the intended invalid statement runs; fail-closed then stops at L.
  const harness = integrityHarness({ dropInsertIds: [SCEN.OCC_L] });
  useMocks(harness);
  const tmp = makeTempEvidence('wp4b-r2-drop-l-');
  try {
    configureSeams({ evidenceDir: tmp });
    const cap = captureConsole();
    const code = await cap.run(() => executeIntegrityCommand('all'));
    assert.equal(code, 1);
    const doc = readEvidence(tmp);
    assert.equal(doc.status, 'FAIL');
    assert.deepEqual(doc.sections.scenarioSummary.map((r) => r.id),
      ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L']);
    assert.equal(doc.sections.scenarioL.ok, false);
    assert.ok(String(doc.sections.scenarioL.scenarioError ?? '').includes('not observable in-transaction'),
      `scenario L must fail at the row-level ordering proof, got: ${doc.sections.scenarioL.scenarioError}`);
    assertNoSecret(cap.lines.join('\n'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('R2-03: same-count cascade corruption fails scenario I row-level (exit 1)', async () => {
  process.env.HEARTH_MIGRATION_INTEGRITY_TEST_URL = MOCK_URL;
  // The cascade removes fixture occurrence OCC.A_FILTER_DONE and re-inserts a
  // clone under a DIFFERENT id: every COUNT check still passes, so only the
  // row-level fixture-survival proof can detect the corruption. Fail-closed
  // stops at I.
  const harness = integrityHarness({ sameCountCascadeCorruptionId: OCC.A_FILTER_DONE });
  useMocks(harness);
  const tmp = makeTempEvidence('wp4b-r2-same-count-cascade-');
  try {
    configureSeams({ evidenceDir: tmp });
    const cap = captureConsole();
    const code = await cap.run(() => executeIntegrityCommand('all'));
    assert.equal(code, 1);
    const doc = readEvidence(tmp);
    assert.equal(doc.status, 'FAIL');
    assert.deepEqual(doc.sections.scenarioSummary.map((r) => r.id),
      ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I']);
    assert.equal(doc.sections.scenarioI.ok, false);
    assert.ok(String(doc.sections.scenarioI.scenarioError ?? '').includes('A_FILTER_DONE'),
      `scenario I must fail at the row-level fixture-survival proof, got: ${doc.sections.scenarioI.scenarioError}`);
    assertNoSecret(cap.lines.join('\n'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('R2: healthy mock run records every staged catalog proof and exits 0', async () => {
  process.env.HEARTH_MIGRATION_INTEGRITY_TEST_URL = MOCK_URL;
  const harness = integrityHarness();
  useMocks(harness);
  configureSeams({ poolFactory: () => harness.pool, evidenceDir: null });
  const cap = captureConsole();
  const code = await cap.run(() => executeIntegrityCommand('all'));
  assert.equal(code, 0);
  assert.equal(failedChecks().length, 0);
  const results = getCheckResults();
  // The staged proof families are RECORDED (non-vacuous) and all pass. The
  // stage-0002 family is a single shape-identity comparison recorded twice
  // (check + mandatory aggregation); the 0000/0001 families carry the full
  // constraint/index/column sub-checks plus their aggregation.
  for (const [family, minimum] of [
    ['stage-0000 catalog:', 8],
    ['stage-0001 catalog:', 8],
    ['stage-0002 catalog:', 2],
  ]) {
    const familyResults = results.filter((r) => r.label.startsWith(family));
    assert.ok(familyResults.length >= minimum,
      `expected staged ${family} proof checks to be recorded, got ${familyResults.length}`);
    assert.ok(familyResults.every((r) => r.ok),
      `all staged ${family} proof checks must pass`);
  }
  assert.ok(results.some((r) => r.label.startsWith('repeatability: complete catalog identical')),
    'the repeatability catalog comparison must be recorded');
  assertNoSecret(cap.lines.join('\n'));
});
// ── Fault-injection regressions for the Codex-flagged false passes ──
//
// Each test below drives a MOCK-ONLY fault through the same harness used by
// the healthy control run, then asserts the corresponding mandatory proof
// actually fails closed. These are the regression tests that close R2-01
// (constraint <-> backing-index linkage), R2-02 (actual application data
// per migration transition) and R2-03 (in-transaction unrelated-row
// survival). They never touch a real database.

test('R2-01 fault injection: a wrong conindid on a PK row fails the linkage checkpoint (exit 1)', async () => {
  process.env.HEARTH_MIGRATION_INTEGRITY_TEST_URL = MOCK_URL;
  let fired = 0;
  const harness = integrityHarness({
    catalogFault: (kind, rows) => {
      if (kind === 'constraints') {
        fired += 1;
        return rows.map((r) => (r.contype === 'p' ? { ...r, conindid: '9999999' } : r));
      }
      return undefined;
    },
  });
  useMocks(harness);
  configureSeams({ poolFactory: () => harness.pool, evidenceDir: null });
  const cap = captureConsole();
  const code = await cap.run(() => executeIntegrityCommand('all'));
  assert.equal(code, 1, 'the run must exit 1 when the linkage proof is corrupted');
  assert.ok(fired > 0, 'the catalog fault must have fired at least once');
  const failed = failedChecks();
  assert.ok(
    failed.some((r) => r.label.includes('linkage')),
    `expected a linkage failure, got: ${failed.map((r) => r.label).join(' | ')}`,
  );
  assertNoSecret(cap.lines.join('\n'));
});

test('R2-02 fault injection: a mutated fixture value fails the fixture-state checkpoint (exit 1)', async () => {
  process.env.HEARTH_MIGRATION_INTEGRITY_TEST_URL = MOCK_URL;
  let corrupted = 0;
  const harness = integrityHarness({
    queryFault: (sql, params) => {
      // task_occurrences baseline column order is
      // [id, task_id, due_date, completed_at, completed_by, operation_id];
      // completed_by (index 4) is nullable and not FK-checked at this stage,
      // so this corruption can ONLY be caught by the value-level proof.
      if (corrupted === 0 && sql.startsWith('insert into task_occurrences')
        && Array.isArray(params) && params.length > 4) {
        corrupted += 1;
        params[4] = 'mutated-fixture-value';
      }
      return undefined;
    },
  });
  useMocks(harness);
  configureSeams({ poolFactory: () => harness.pool, evidenceDir: null });
  const cap = captureConsole();
  const code = await cap.run(() => executeIntegrityCommand('all'));
  assert.equal(code, 1, 'the run must exit 1 when a stored fixture value is corrupted');
  assert.equal(corrupted, 1, 'the injection must fire exactly once');
  const failed = failedChecks();
  assert.ok(
    failed.some((r) => r.label.startsWith('fixture state:')),
    `expected a fixture-state failure, got: ${failed.map((r) => r.label).join(' | ')}`,
  );
  assertNoSecret(cap.lines.join('\n'));
});

test('R2-03 fault injection: same-count cascade corruption fails scenario I (exit 1)', async () => {
  process.env.HEARTH_MIGRATION_INTEGRITY_TEST_URL = MOCK_URL;
  const harness = integrityHarness({ sameCountCascadeCorruptionId: OCC.A_FILTER_DONE });
  useMocks(harness);
  configureSeams({ poolFactory: () => harness.pool, evidenceDir: null });
  const cap = captureConsole();
  const code = await cap.run(() => executeIntegrityCommand('all'));
  assert.equal(code, 1, 'the run must exit 1 when an in-transaction row is corrupted');
  const joined = cap.lines.join('\n');
  assert.ok(/scenario I/i.test(joined), 'scenario I must report the corruption');
  assertNoSecret(joined);
});
// ---------------------------------------------------------------------------
// R2 correction (Codex review of c7992a3): PostgreSQL 16 pg_constraint
// .conindid semantics for FOREIGN KEY rows.
//
// The pre-fix verifier required every FK row to report conindid 0/null and
// REJECTED every nonzero value — the inverse of actual PostgreSQL 16
// semantics, where an FK's conindid identifies the backing index of the
// REFERENCED key (an FK creates no child index of its own; the field points
// at the referenced PK/UQ constraint's supporting index). The corrected
// verifier requires each FK's NON-ZERO conindid to resolve, in the same
// capture, to the expected referenced PK/UQ backing index BY OID, validating
// target relation, approved ordered target columns and the validated
// referenced constraint. The mock emulates that coherent catalog.
//
// The unit fixtures below use LOCAL synthetic OIDs ('71001'...), deliberately
// different from the mock's OID scheme — proving the verifier matches conindid
// against the index_oid values captured in the SAME capture and never against
// pinned OID literals.
// ---------------------------------------------------------------------------

function fkLinkageFixture() {
  const OID_HH_PKEY = '71001'; // households_pkey backing index
  const OID_RT_PKEY = '71002'; // recurring_tasks_pkey backing index
  const OID_RT_UQ = '71003';   // recurring_tasks_id_household_uq backing index
  const constraints = [
    // Single-column FK -> households(id).
    { conname: 'occurrences_household_fk', contype: 'f', convalidated: true,
      source_table: 'task_occurrences', target_table: 'households',
      source_columns: ['household_id'], target_columns: ['id'],
      confdeltype: 'a', confupdtype: 'a', conindid: OID_HH_PKEY },
    // Composite FK -> recurring_tasks(id, household_id): the referenced key is
    // the 0003 UNIQUE constraint recurring_tasks_id_household_uq.
    { conname: 'occurrences_task_household_fk', contype: 'f', convalidated: true,
      source_table: 'task_occurrences', target_table: 'recurring_tasks',
      source_columns: ['task_id', 'household_id'], target_columns: ['id', 'household_id'],
      confdeltype: 'a', confupdtype: 'a', conindid: OID_RT_UQ },
    // PK constraints (confrelid = 0 -> NULL target via the LEFT JOIN).
    { conname: 'households_pkey', contype: 'p', convalidated: true,
      source_table: 'households', target_table: null,
      source_columns: ['id'], target_columns: null,
      confdeltype: null, confupdtype: null, conindid: OID_HH_PKEY },
    { conname: 'recurring_tasks_pkey', contype: 'p', convalidated: true,
      source_table: 'recurring_tasks', target_table: null,
      source_columns: ['id'], target_columns: null,
      confdeltype: null, confupdtype: null, conindid: OID_RT_PKEY },
    // The 0003 unique constraint.
    { conname: 'recurring_tasks_id_household_uq', contype: 'u', convalidated: true,
      source_table: 'recurring_tasks', target_table: null,
      source_columns: ['id', 'household_id'], target_columns: null,
      confdeltype: 'a', confupdtype: 'a', conindid: OID_RT_UQ },
  ];
  const indexes = [
    { index_name: 'households_pkey', table_name: 'households', index_oid: OID_HH_PKEY,
      indisunique: true, indisvalid: true, indisready: true,
      index_columns: ['id'], indnkeyatts: 1 },
    { index_name: 'recurring_tasks_pkey', table_name: 'recurring_tasks', index_oid: OID_RT_PKEY,
      indisunique: true, indisvalid: true, indisready: true,
      index_columns: ['id'], indnkeyatts: 1 },
    { index_name: 'recurring_tasks_id_household_uq', table_name: 'recurring_tasks', index_oid: OID_RT_UQ,
      indisunique: true, indisvalid: true, indisready: true,
      index_columns: ['id', 'household_id'], indnkeyatts: 2 },
  ];
  const expectations = {
    foreignKeys: [
      { conname: 'occurrences_household_fk', targetTable: 'households', targetColumns: ['id'] },
      { conname: 'occurrences_task_household_fk', targetTable: 'recurring_tasks', targetColumns: ['id', 'household_id'] },
    ],
    uniqueConstraints: [
      { conname: 'recurring_tasks_id_household_uq', sourceTable: 'recurring_tasks', sourceColumns: ['id', 'household_id'] },
    ],
    primaryKeys: [
      { conname: 'households_pkey', sourceTable: 'households', sourceColumns: ['id'] },
      { conname: 'recurring_tasks_pkey', sourceTable: 'recurring_tasks', sourceColumns: ['id'] },
    ],
  };
  return { constraints, indexes, expectations, OID_HH_PKEY, OID_RT_PKEY, OID_RT_UQ };
}
test('FK conindid regression: null, zero, dangling and wrong-index FK conindids are rejected; the correct target is accepted', () => {
  // (a) Healthy baseline: every FK conindid resolves to its referenced key's
  // backing index within the same capture — both linkage checks pass.
  const base = fkLinkageFixture();
  const healthy = checkIndexLinkage(base.constraints, base.indexes, base.expectations);
  assert.ok(healthy.length > 0);
  for (const r of healthy) {
    assert.equal(r.ok, true, `healthy fixture must pass (${r.label}): ${r.detail}`);
  }

  const variants = [
    {
      name: 'null FK conindid',
      mutate: (rows) => rows.map((r) => (r.contype === 'f' ? { ...r, conindid: null } : r)),
      expect: /zero\/null is rejected|missing conindid/,
    },
    {
      name: 'zero FK conindid',
      mutate: (rows) => rows.map((r) => (r.contype === 'f' ? { ...r, conindid: '0' } : r)),
      expect: /zero\/null is rejected|conindid 0/,
    },
    {
      name: 'dangling FK conindid',
      mutate: (rows) => rows.map((r) => (r.contype === 'f' ? { ...r, conindid: '9999999' } : r)),
      expect: /does not resolve to an index within the same capture/,
    },
    {
      name: 'composite FK conindid -> recurring_tasks_pkey (wrong existing index)',
      mutate: (rows) => rows.map((r) => (r.conname === 'occurrences_task_household_fk' ? { ...r, conindid: '71002' } : r)),
      expect: /backing index key columns/,
    },
    {
      name: 'single-column FK conindid -> two-column UQ index (wrong key arity)',
      mutate: (rows) => rows.map((r) => (r.conname === 'occurrences_household_fk' ? { ...r, conindid: '71003' } : r)),
      expect: /backing index key columns/,
    },
    {
      name: 'FK conindid -> index on the wrong table',
      mutate: (rows) => rows.map((r) => (r.conname === 'occurrences_household_fk' ? { ...r, conindid: '71002' } : r)),
      expect: /backing index is on table/,
    },
  ];
  for (const v of variants) {
    const f = fkLinkageFixture();
    const results = checkIndexLinkage(v.mutate(f.constraints), f.indexes, f.expectations);
    const fkCheck = results.find((r) => /foreign key conindid linkage/.test(r.label));
    assert.ok(fkCheck, `variant "${v.name}": the FK linkage check must be recorded`);
    assert.equal(fkCheck.ok, false, `variant "${v.name}" must be rejected`);
    assert.match(fkCheck.detail, v.expect, `variant "${v.name}": diagnostic must explain the rejection`);
  }
});

test('PK backing-index fidelity: households_pkey indisunique=false and indisready=false are independently rejected', () => {
  // The negative PK tests are retained (the wrong-conindid-on-a-PK-row full-run
  // fault injection above); these flip the backing index's uniqueness / readiness
  // flags INDEPENDENTLY and prove the PK/UQ linkage check rejects each.
  const variants = [
    { name: 'indisunique=false', field: 'indisunique', expect: /backing index is not unique/ },
    { name: 'indisready=false', field: 'indisready', expect: /backing index not ready/ },
  ];
  for (const v of variants) {
    const f = fkLinkageFixture();
    const indexes = f.indexes.map((r) =>
      r.index_name === 'households_pkey' ? { ...r, [v.field]: false } : r,
    );
    const results = checkIndexLinkage(f.constraints, indexes, f.expectations);
    const pkCheck = results.find((r) => /unique constraint \(PK\/UQ\) conindid/.test(r.label));
    assert.ok(pkCheck, `variant "${v.name}": the PK/UQ linkage check must be recorded`);
    assert.equal(pkCheck.ok, false, `variant "${v.name}" must be rejected`);
    assert.match(pkCheck.detail, v.expect, `variant "${v.name}": diagnostic must explain the rejection`);
  }
});
test('installed pg type parsers: OID 1003 (name[]) passes through as a raw string while OID 1009 (text[]) parses to a real array', async () => {
  // The R2-01 ::text[] casts in CONSTRAINTS_SQL/INDEXES_SQL exist precisely
  // because the installed driver's result shape depends on the catalog type:
  // OID 1003 (name[]) has no registered parser and passes through as the raw
  // PostgreSQL array literal string, while OID 1009 (text[]) parses into a
  // real JS array. This probe pins that driver behaviour so the explicit casts
  // remain necessary and correctly shaped.
  const pg = (await import('pg')).default;
  assert.equal(typeof pg.types.getTypeParser, 'function');
  const parseNameArray = pg.types.getTypeParser(1003);
  const parseTextArray = pg.types.getTypeParser(1009);
  assert.equal(typeof parseNameArray, 'function');
  assert.equal(typeof parseTextArray, 'function');
  const nameResult = parseNameArray('{a,b}');
  const textResult = parseTextArray('{a,b}');
  assert.equal(typeof nameResult, 'string', 'OID 1003 must pass through as a raw string');
  assert.ok(Array.isArray(textResult), 'OID 1009 must parse into a real JS array');
  assert.deepEqual(textResult, ['a', 'b']);
});

test('CONSTRAINTS_SQL / INDEXES_SQL preserve the R2-01 capture shapes', () => {
  // CONSTRAINTS_SQL: the LEFT JOIN preserves confrelid = 0 PK/UQ rows; the
  // contype filter includes 'p'; the ordered column arrays are cast explicitly
  // ::text[]; WITH ORDINALITY preserves the declared column order; conindid is
  // projected for the constraint <-> backing-index linkage.
  assert.match(CONSTRAINTS_SQL, /LEFT JOIN pg_class t ON con\.confrelid = t\.oid/);
  assert.match(CONSTRAINTS_SQL, /contype IN \('f', 'u', 'p'\)/);
  assert.equal((CONSTRAINTS_SQL.match(/::text\[\]/g) ?? []).length, 2);
  assert.equal((CONSTRAINTS_SQL.match(/WITH ORDINALITY/g) ?? []).length, 2);
  assert.match(CONSTRAINTS_SQL, /con\.conindid/);
  // INDEXES_SQL: the full ordered indkey projection keeps expression keys as
  // the explicit '<<expression>>' placeholder; indnkeyatts separates key from
  // INCLUDE positions; index_oid supports conindid linkage; the ordered array
  // is cast explicitly ::text[].
  assert.match(INDEXES_SQL, /<<expression>>/);
  assert.match(INDEXES_SQL, /::text\[\]/);
  assert.match(INDEXES_SQL, /i\.indnkeyatts/);
  assert.match(INDEXES_SQL, /ic\.oid AS index_oid/);
  assert.match(INDEXES_SQL, /WITH ORDINALITY/);
  assert.match(INDEXES_SQL, /LEFT JOIN pg_attribute/);
});
test('R2 correction fault injection: FK conindid null/zero/dangling/composite-wrong-index variants fail at the intended checkpoint (exit 1)', async () => {
  // Each variant injects a FK conindid fault through the catalog seam and runs
  // the REAL executeIntegrityCommand('all') chain. The null/zero/dangling
  // variants corrupt EVERY FK row from the very first pg_constraint capture, so
  // the chain must stop at the stage-0000 linkage checkpoint (history stops at
  // the baseline). The composite-wrong-index variant targets
  // occurrences_task_household_fk, which first exists after 0003, so the chain
  // must stop at the post-0003 linkage checkpoint (history stops at 4). The
  // healthy control must still exit 0 — the fault, not the harness shape,
  // causes the failure.
  const variants = [
    {
      name: 'null FK conindid',
      fault: (rows) => rows.map((r) => (r.contype === 'f' ? { ...r, conindid: null } : r)),
      checkpoint: /stage-0000 catalog/i,
      historyLen: 1,
      reason: /zero\/null is rejected|missing conindid/,
    },
    {
      name: 'zero FK conindid',
      fault: (rows) => rows.map((r) => (r.contype === 'f' ? { ...r, conindid: '0' } : r)),
      checkpoint: /stage-0000 catalog/i,
      historyLen: 1,
      reason: /zero\/null is rejected|conindid 0/,
    },
    {
      name: 'dangling FK conindid',
      fault: (rows) => rows.map((r) => (r.contype === 'f' ? { ...r, conindid: '9999999' } : r)),
      checkpoint: /stage-0000 catalog/i,
      historyLen: 1,
      reason: /does not resolve to an index within the same capture/,
    },
    {
      name: 'composite FK conindid -> recurring_tasks_pkey',
      fault: (rows) => rows.map((r) => (r.conname === 'occurrences_task_household_fk' ? { ...r, conindid: mockPkeyIndexOid('recurring_tasks_pkey') } : r)),
      checkpoint: /post-0003 catalog/i,
      historyLen: 4,
      reason: /backing index key columns/,
    },
  ];
  for (const v of variants) {
    const harness = integrityHarness({
      catalogFault: (kind, rows) => (kind === 'constraints' ? v.fault(rows) : undefined),
    });
    useMocks(harness);
    const capture = captureConsole();
    let exitCode;
    await capture.run(async () => {
      exitCode = await executeIntegrityCommand('all');
    });
    assert.equal(exitCode, 1, `variant "${v.name}" must exit 1`);
    const joined = capture.lines.join('\n');
    assert.match(joined, v.checkpoint, `variant "${v.name}" must fail at the intended checkpoint`);
    assert.match(joined, v.reason, `variant "${v.name}" must report the corrected FK conindid rejection`);
    // No downstream mutation beyond the trigger point: the chain stops at the
    // intended checkpoint (mandatory failure aborts the run).
    assert.equal(harness.mock.state.history.length, v.historyLen,
      `variant "${v.name}": history must stop at ${v.historyLen} entr(y/ies)`);
    // The failed linkage check is recorded as a failed check.
    assert.ok(failedChecks().some((r) => /linkage/i.test(r.label)),
      `variant "${v.name}": the linkage failure must be recorded`);
    assertNoSecret(joined);
  }
  // Healthy control: the same harness shape WITHOUT the fault still exits 0.
  const healthy = integrityHarness();
  useMocks(healthy);
  const healthyCapture = captureConsole();
  let healthyExit;
  await healthyCapture.run(async () => {
    healthyExit = await executeIntegrityCommand('all');
  });
  assert.equal(healthyExit, 0, 'the healthy control run must exit 0');
});
// Exercise stored data after the mock applies a query, before the runner reads it.
for (const [name, history, checkpoint, trigger, mutate] of [
  ['changed fixture', 1, 'fixture state: products',
    (rows) => rows.products?.length, (rows) => { rows.products[0].name = 'CORRUPT'; }],
  ['wrong additive default', 2, 'additive transition: stock_balances',
    () => true, (rows) => { rows.stock_balances[0].threshold = 999; }],
  ['premature ownership', 2, 'additive transition: task_occurrences',
    () => true, (rows) => {
      const o = rows.task_occurrences[0];
      o.household_id = rows.recurring_tasks.find((t) => t.id === o.task_id).household_id;
    }],
  ['backfill changed interval', 3, 'backfill transition: recurring_tasks',
    () => true, (rows) => { rows.recurring_tasks[0].interval_days = 888; }],
  ['task cascade changed product', 4, 'scenario I:',
    (_, sql) => sql.startsWith('delete from recurring_tasks'),
    (rows) => { rows.products[0].name = 'CORRUPT'; }],
  ['household cascade changed product', 4, 'scenario J:',
    (_, sql) => sql.startsWith('delete from households'),
    (rows) => { rows.products[0].name = 'CORRUPT'; }],
]) {
  test('R2 stored data: ' + name, async () => {
    process.env.HEARTH_MIGRATION_INTEGRITY_TEST_URL = MOCK_URL;
    const { pool, mock: { client, state } } = integrityHarness();
    const evidenceDir = makeTempEvidence('wp4-r2-data-');
    configureSeams({ poolFactory: () => pool, evidenceDir });
    const query = client.query.bind(client);
    let injected = false;
    client.query = async (...args) => {
      const result = await query(...args);
      const sql = String(args[0]?.text ?? args[0]).trim().toLowerCase();
      if (!injected && state.history.length === history && trigger(state.rows, sql)) {
        mutate(state.rows);
        injected = true;
      }
      return result;
    };
    const code = await captureConsole().run(() => executeIntegrityCommand('all'));
    assert.equal(injected, true);
    assert.equal(code, 1);
    assert.ok(failedChecks()[0]?.label.startsWith(checkpoint));
    assert.equal(state.history.length, history);
    const doc = readEvidence(evidenceDir);
    assert.equal(doc.status, 'FAIL');
    assert.equal(doc.sections.repeatability, undefined);
    if (history === 4) {
      const last = doc.sections.scenarioSummary.at(-1);
      assert.equal(last.id, checkpoint.split(' ')[1][0]);
      assert.equal(last.ok, false);
      assert.equal(last.restorationOk, true);
    } else {
      assert.equal(doc.sections.scenarioA, undefined);
    }
  });
}

// ===========================================================================
// WP4B-2-D2 — FK referential-action drift, rejected household DELETE and
// successful mock J coverage. Mock-only: the mock is a model of the intended
// outcome and cannot prove PostgreSQL trigger/RI behavior. The injected
// rejection SQLSTATE is SYNTHETIC (the live D1 run captured NO SQLSTATE).
// No live database, Docker or network access.
// ===========================================================================

test('WP4B-2-D2: FK referential-action drift is rejected at the post-0003 checkpoint (exit 1)', async () => {
  // Each variant injects an OBSERVED catalog drift (literal action codes,
  // independent of the pinned expectation constants) through the real catalog
  // seam and runs the REAL executeIntegrityCommand('all') chain. Both
  // occurrence FKs first exist after 0003, so every variant must stop the
  // chain at the post-0003 checkpoint (history stops at 4). The healthy
  // control must still exit 0 — the drift, not the harness shape, causes the
  // failure.
  const variants = [
    {
      name: 'direct FK DELETE reverting to NO ACTION',
      fault: (rows) => rows.map((r) => (r.conname === 'occurrences_household_fk' ? { ...r, confdeltype: 'a' } : r)),
      problem: 'occurrences_household_fk: delete rule no action != cascade',
    },
    {
      name: 'composite FK DELETE becoming CASCADE',
      fault: (rows) => rows.map((r) => (r.conname === 'occurrences_task_household_fk' ? { ...r, confdeltype: 'c' } : r)),
      problem: 'occurrences_task_household_fk: delete rule cascade != no action',
    },
    {
      name: 'unintended UPDATE cascade on the direct FK',
      fault: (rows) => rows.map((r) => (r.conname === 'occurrences_household_fk' ? { ...r, confupdtype: 'c' } : r)),
      problem: 'occurrences_household_fk: update rule cascade != no action',
    },
  ];
  for (const v of variants) {
    const harness = integrityHarness({
      catalogFault: (kind, rows) => (kind === 'constraints' ? v.fault(rows) : undefined),
    });
    useMocks(harness);
    const capture = captureConsole();
    let exitCode;
    await capture.run(async () => {
      exitCode = await executeIntegrityCommand('all');
    });
    assert.equal(exitCode, 1, `variant "${v.name}" must exit 1`);
    const joined = capture.lines.join('\n');
    assert.match(joined, /post-0003 catalog/i, `variant "${v.name}" must fail at the post-0003 checkpoint`);
    assert.ok(joined.includes(v.problem),
      `variant "${v.name}" must report "${v.problem}", got: ${joined}`);
    // The drift is recorded as a failed check naming the FK and the action.
    assert.ok(JSON.stringify(failedChecks()).includes(v.problem),
      `variant "${v.name}": the drift must be recorded against the named FK and action`);
    assert.equal(harness.mock.state.history.length, 4,
      `variant "${v.name}": history must stop at 4 entr(y/ies)`);
    assertNoSecret(joined);
  }
  // Healthy control: the same harness shape WITHOUT the fault still exits 0.
  const healthy = integrityHarness();
  useMocks(healthy);
  const healthyCapture = captureConsole();
  let healthyExit;
  await healthyCapture.run(async () => {
    healthyExit = await executeIntegrityCommand('all');
  });
  assert.equal(healthyExit, 0, 'the D2 drift healthy control run must exit 0');
});

test('WP4B-2-D2: a rejected household DELETE fails scenario J and stops the run fail-closed (exit 1)', async () => {
  process.env.HEARTH_MIGRATION_INTEGRITY_TEST_URL = MOCK_URL;
  // Inject the rejection AT the scenario J household DELETE statement. The
  // mock error code is SYNTHETIC — this proves the fail-closed stop behavior
  // (J failure, successful rollback + restoration, no K/L, no repeatability,
  // no PASS), NOT that the live D1 run captured this SQLSTATE (it did not;
  // SQLSTATE was NOT_CAPTURED). Violation attribution is unchanged.
  let fired = false;
  const harness = integrityHarness({
    queryFault: (sql) => {
      if (!fired && sql.startsWith('delete from households')) {
        fired = true;
        throw new MockPgError('23503', {
          constraint: 'occurrences_household_fk',
          table: 'task_occurrences',
          column: 'household_id',
          message: 'injected household DELETE rejection (synthetic fault)',
        });
      }
      return undefined;
    },
  });
  useMocks(harness);
  const tmp = makeTempEvidence('wp4b-d2-reject-hh-');
  try {
    configureSeams({ evidenceDir: tmp });
    const cap = captureConsole();
    const code = await cap.run(() => executeIntegrityCommand('all'));
    assert.equal(code, 1);
    assert.equal(fired, true, 'the injected rejection must fire');
    const doc = readEvidence(tmp);
    assert.equal(doc.status, 'FAIL');
    // Fail-closed stop: A–I passed, J failed; K/L never ran; no repeatability
    // section and no PASS. Rollback + restoration succeeded on the healthy
    // client path.
    assert.deepEqual(doc.sections.scenarioSummary.map((r) => r.id),
      ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J']);
    assert.equal(doc.sections.scenarioJ.ok, false);
    const jSummary = doc.sections.scenarioSummary.find((r) => r.id === 'J');
    assert.equal(jSummary.ok, false);
    assert.equal(jSummary.restorationOk, true);
    assert.equal(doc.sections.scenarioK, undefined);
    assert.equal(doc.sections.repeatability, undefined);
    assertNoSecret(cap.lines.join('\n'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('WP4B-2-D2: a successful mock J removes the controlled chain, preserves fixtures and restores state (exit 0)', async () => {
  process.env.HEARTH_MIGRATION_INTEGRITY_TEST_URL = MOCK_URL;
  const harness = integrityHarness();
  useMocks(harness);
  const tmp = makeTempEvidence('wp4b-d2-mock-j-');
  try {
    configureSeams({ evidenceDir: tmp });
    const cap = captureConsole();
    const code = await cap.run(() => executeIntegrityCommand('all'));
    assert.equal(code, 0);
    assert.equal(failedChecks().length, 0);
    const doc = readEvidence(tmp);
    assert.equal(doc.status, 'PASS');
    assert.deepEqual(doc.sections.scenarioSummary.map((r) => r.id),
      ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L']);
    const j = doc.sections.scenarioSummary.find((r) => r.id === 'J');
    assert.equal(j.ok, true);
    assert.equal(j.restorationOk, true);
    // The controlled household is gone (direct occurrence cascade modeled) and
    // exactly the two fixture households survive; unrelated state is restored.
    assert.equal(harness.mock.state.rows.households.length, 2);
    assertNoSecret(cap.lines.join('\n'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
