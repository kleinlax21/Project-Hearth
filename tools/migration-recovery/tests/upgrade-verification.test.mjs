/**
 * Stage 2A.1B-WP2B-1 — isolated EXISTING-HOUSEHOLD upgrade verification:
 * mock-only regression tests for the WP2B upgrade runner.
 *
 * These tests exercise the ACTUAL production code paths —
 * upgrade-target-guard validation, approved migration hash verification,
 * baseline directory preparation, fixture integrity, the core upgrade
 * orchestration (coreUpgradeScenario) and the real CLI dispatch
 * (executeUpgradeCommand) — with the installed Drizzle migrator running
 * against a mocked database client. No live database is contacted; no Docker
 * container is started, stopped or modified; evidence writes are suppressed
 * via the evidence seam (null directory).
 *
 * Run:  node --test tools/migration-recovery/tests/upgrade-verification.test.mjs
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  executeUpgradeCommand,
  coreUpgradeScenario,
  configureSeams,
  resetSeams,
  clearCheckResults,
  getCheckResults,
  verifyMigrationArtifactHashes,
  prepareBaselineMigrationDirectory,
  APPROVED_MIGRATION_HASHES,
  MigrationArtifactError,
  VerificationGateError,
  withUpgradeClient,
  normalizeValue,
  normalizeRow,
  compareCaptured,
  captureAllRows,
  ADDITIVE_COLUMNS,
  checkOccurrenceHouseholdIdsNull,
  checkOwnershipDerivation,
  checkRecurringTaskAdditiveDefaults,
  checkStockBalanceThresholds,
  checkHistoryAfterUpgrade,
  checkCatalogCounts,
  checkCandidateCatalogMetadata,
  captureColumnExpressions,
} from '../run-upgrade-verification.mjs';
import {
  checkFixtureIntegrity,
  FIXTURES,
  FIXTURE_INSERT_ORDER,
  FIXTURE_ROW_COUNTS,
  BASELINE_COLUMNS,
  TIMESTAMP_COLUMNS,
  UUID_COLUMNS,
  NULLABLE_UUID_COLUMNS,
  UUID_PATTERN,
  isValidUuid,
  MOV,
  OCC_OP,
  SHOP,
  BAL,
  EXPECTED_OCCURRENCE_OWNERSHIP,
  EXPECTED_TASK_IDS,
  EXPECTED_BALANCE_IDS,
  EXPECTED_OCCURRENCE_IDS,
  LOC,
  PROD,
  HOUSEHOLD_A,
  HOUSEHOLD_B,
} from '../fixtures.mjs';
import { migrate as realMigrate } from 'drizzle-orm/node-postgres/migrator';
import { validateUpgradeTarget } from '../upgrade-target-guard.mjs';
import {
  EXPECTED_TABLES,
  EXPECTED_FOREIGN_KEYS,
  EXPECTED_INDEXES,
} from '../run-verification.mjs';

// Config-validation-only target: the guard validates this URL string only;
// every pool factory used below is mocked, so no connection is ever made.
const MOCK_URL =
  'postgresql://hearth_upgrade_test:wp2b_mock_only@127.0.0.1:5435/hearth_migration_upgrade_test';
process.env.HEARTH_MIGRATION_UPGRADE_TEST_URL = MOCK_URL;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = path.join(HERE, '..', 'migrations');
const journal = JSON.parse(
  fs.readFileSync(path.join(MIGRATIONS, 'meta', '_journal.json'), 'utf8'),
);
const sha256File = (p) =>
  crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const sha256 = (tag) => sha256File(path.join(MIGRATIONS, `${tag}.sql`));

const CORRECT_IDENTITY = {
  db: 'hearth_migration_upgrade_test',
  usr: 'hearth_upgrade_test',
  port: 5432, // container-internal listen port
  version: 'PostgreSQL 16.16 on x86_64-pc-linux-musl',
};
// ---------------------------------------------------------------------------
// Drizzle-aware mock client for the UPGRADE flow
//
// Same proven approach as cli-dispatch.test.mjs: the REAL installed
// Drizzle node-postgres migrator runs against this mock. Additions needed
// for the upgrade workflow:
//   - fixture INSERT tracking (parameterized inserts stored per table),
//   - count(*) and SELECT-projection queries answered from stored rows,
//   - the ownership-derivation JOIN computed from stored rows,
//   - additive 0001 column defaults synthesised for existing rows once the
//     0001 hash has been recorded in the mock history (emulating ALTER TABLE
//     ADD COLUMN ... DEFAULT semantics).
// ---------------------------------------------------------------------------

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
// PostgreSQL 16 information_schema representations (confirmed read-only
// against the WP2A Scenario A evidence snapshot): node-postgres returns
// integer defaults as strings; the varchar default carries its cast suffix.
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

// Baseline columns whose metadata is verified by R2A-03 checks must carry the
// actual PostgreSQL 16 representations; every other baseline column keeps the
// generic placeholder shape (counts-only verification).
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

function happyFkRows() {
  return EXPECTED_FOREIGN_KEYS.map(([conname, source_table, target_table, confdeltype]) => ({
    conname, source_table, target_table, confdeltype,
  }));
}

function happyIndexRows() {
  const tableFor = (name) => {
    if (name === 'households_name_idx') return 'households';
    if (name.startsWith('locations_')) return 'locations';
    if (name.startsWith('products_')) return 'products';
    if (name.startsWith('purchase_receipts_')) return 'purchase_receipts';
    if (name.startsWith('recurring_tasks_')) return 'recurring_tasks';
    if (name.startsWith('shopping_lines_')) return 'shopping_lines';
    if (name.startsWith('stock_balances_')) return 'stock_balances';
    if (name.startsWith('stock_movements_')) return 'stock_movements';
    if (name.startsWith('task_occurrences_')) return 'task_occurrences';
    throw new Error(`no table for index ${name}`);
  };
  // 14 explicit indexes plus the 9 implicit primary-key indexes PostgreSQL
  // creates for the baseline tables (total catalog shape: 23).
  const pkeyRows = EXPECTED_TABLES.map((tablename) => ({
    indexname: `${tablename}_pkey`,
    tablename,
  }));
  return [...EXPECTED_INDEXES.map((indexname) => ({ indexname, tablename: tableFor(indexname) })), ...pkeyRows];
}

// R2A-02: split a SELECT column list on TOP-LEVEL commas only — to_char(...)
// expressions contain a comma inside their function arguments, so a naive
// split would corrupt them.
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

// Matches a to_char(timestamp column, '<format>') AS "alias" projection
// expression (the query text is lowercased before matching).
const TO_CHAR_EXPR = /^to_char\("([a-z_]+)",\s*'[^']*'\)\s+as\s+"([a-z_]+)"$/;

// R2A-02: emulate PostgreSQL to_char(timestamp, 'YYYY-MM-DD HH24:MI:SS.US'):
// exactly six fractional decimal places; SQL NULL stays SQL NULL. This is the
// mock's representation of the production capture query's server-side
// formatting; actual PostgreSQL to_char behaviour against a live target is
// verified during the authorized WP2B-2 run (documented limitation).
function mockToCharTimestamp(value) {
  if (value === null || value === undefined) return null;
  const m = String(value).match(/^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})(?:\.(\d+))?$/);
  if (!m) return String(value); // pass through unexpected shapes unchanged
  const frac = (m[2] ?? '').padEnd(6, '0').slice(0, 6);
  return `${m[1]}.${frac}`;
}

function upgradeMock(options = {}) {
  const {
    identity = {},
    seedTables = [],
    seedHistory = [],
    seedHistoryTable = false,
    failInsertTable = null,
    corruptOwnership = null,
    corruptCatalog = null,
  } = options;

  const state = {
    tables: new Set(seedTables),
    history: seedHistory.map((r) => ({ ...r })),
    historyTableExists: seedHistoryTable,
    rows: {}, // table -> array of inserted row objects
    upgraded: false, // true once the 0001 hash is recorded
    queries: [],
  };

  const client = {
    async query(q, params) {
      const text = typeof q === 'string' ? q : q.text;
      state.queries.push(text);
      const lower = text.toLowerCase().trim();

      // Runner's history-table existence probe.
      if (lower.includes('to_regclass')) {
        return { rows: [{ reg: state.historyTableExists ? '16385' : null }] };
      }
      // Lifecycle smoke query.
      if (lower === 'select 1') {
        return { rows: [{ '?column?': 1 }] };
      }
      // Drizzle migrator internal queries + runner history SELECT.
      if (lower.includes('__drizzle_migrations')) {
        if (lower.includes('insert into')) {
          const hash = String(params?.[0]);
          if (hash === APPROVED_MIGRATION_HASHES['0001_additive_stage2a']) {
            state.upgraded = true;
          }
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
      if (lower.includes('current_database')) {
        return { rows: [{ ...CORRECT_IDENTITY, ...identity }] };
      }
      if (lower.includes('create schema')) {
        return { rows: [] };
      }
      if (lower.includes('pg_tables')) {
        const names = [...state.tables].sort();
        return { rows: names.map((tablename) => ({ tablename })) };
      }
      if (lower.includes('information_schema.columns')) {
        // Additive 0001 columns exist only once the upgrade was applied.
        let rows = state.upgraded
          ? [...baselineColumnRows(), ...ADDITIVE_COLUMN_ROWS]
          : baselineColumnRows();
        if (corruptCatalog?.columns) rows = corruptCatalog.columns(rows);
        return { rows };
      }
      if (lower.includes('pg_constraint')) {
        let rows = happyFkRows();
        if (corruptCatalog?.foreignKeys) rows = corruptCatalog.foreignKeys(rows);
        return { rows };
      }
      if (lower.includes('pg_indexes')) {
        let rows = happyIndexRows();
        if (corruptCatalog?.indexes) rows = corruptCatalog.indexes(rows);
        return { rows };
      }
      // Fixture count verification.
      if (lower.includes('count(*)')) {
        const m = lower.match(/from ([a-z_]+)/);
        return { rows: [{ count: (state.rows[m[1]] ?? []).length }] };
      }
      // Ownership derivation JOIN (occurrences -> tasks). LEFT JOIN semantics:
      // an occurrence whose task is missing yields a null task_household_id.
      // NOTE: match the LEFT JOIN explicitly — a loose 'from task_occurrences o'
      // substring would also capture 'from task_occurrences order by id'.
      if (lower.includes('from task_occurrences o left join')) {
        const occ = state.rows.task_occurrences ?? [];
        const tasks = state.rows.recurring_tasks ?? [];
        const rows = occ.map((o) => {
          const t = tasks.find((task) => task.id === o.task_id);
          return {
            occurrence_id: o.id,
            task_id: o.task_id,
            occurrence_household_id: o.household_id ?? null,
            task_household_id: t?.household_id ?? null,
          };
        });
        // R1-04 negative-test fault injection: systematically reverse every
        // Household A <-> Household B assignment.
        if (corruptOwnership === 'reverse') {
          for (const r of rows) {
            if (r.task_household_id === HOUSEHOLD_A) r.task_household_id = HOUSEHOLD_B;
            else if (r.task_household_id === HOUSEHOLD_B) r.task_household_id = HOUSEHOLD_A;
          }
        }
        return { rows };
      }
      // Migration DDL executed by the real migrator.
      const createTable = lower.match(/^create table(?: if not exists)? "?([a-z_][a-z0-9_]*)"? ?\(/);
      if (createTable) {
        state.tables.add(createTable[1]);
        return { rows: [] };
      }
      // Fixture inserts (parameterized, explicit baseline columns).
      const insert = lower.match(/^insert into ([a-z_]+) \(([^)]+)\) values/i);
      if (insert) {
        const table = insert[1];
        if (failInsertTable && table === failInsertTable) {
          throw new Error(`simulated insert failure for ${table}`);
        }
        const cols = insert[2].split(',').map((c) => c.trim().replace(/"/g, ''));
        const row = {};
        cols.forEach((c, i) => {
          row[c] = params?.[i] ?? null;
        });
        (state.rows[table] ??= []).push(row);
        return { rows: [] };
      }
      // Generic SELECT projection over stored fixture rows. R2A-02: capture
      // queries format timestamp columns server-side via
      // to_char(col, 'YYYY-MM-DD HH24:MI:SS.US'); the mock emulates that
      // exact formatting so the production capture/comparison path is tested.
      const select = lower.match(/^select (.+?) from ([a-z_]+)(.*)$/i);
      if (select) {
        const [, collist, table, rest] = select;
        const stored = state.rows[table] ?? [];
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
            if (state.upgraded) {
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
      if (/^(begin|commit|rollback|savepoint|release savepoint|alter table|create (?:unique )?index)\b/.test(lower)) {
        return { rows: [] };
      }
      throw new Error(`UpgradeMock: unmocked query: ${text}`);
    },
    release() {
      state.released = true;
    },
  };

  return { client, state };
}

function upgradeHarness(options = {}) {
  const mock = upgradeMock(options);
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
// Upgrade target guard — fail-closed rejection matrix (config validation only)
// ---------------------------------------------------------------------------

test('upgrade guard rejects every unauthorized target with the correct reason', () => {
  const cases = [
    [undefined, 'MISSING_CONFIG'],
    ['', 'MISSING_CONFIG'],
    ['not-a-url', 'INVALID_URL'],
    ['postgresql://hearth_upgrade_test:pw@127.0.0.1:5432/hearth_migration_upgrade_test', 'UNEXPECTED_PORT'],
    ['postgresql://hearth_upgrade_test:pw@127.0.0.1:5433/hearth_migration_upgrade_test', 'UNEXPECTED_PORT'],
    ['postgresql://hearth_upgrade_test:pw@127.0.0.1:5434/hearth_migration_upgrade_test', 'UNEXPECTED_PORT'],
    ['postgresql://hearth_upgrade_test:pw@127.0.0.1:5435/hearth_migration_test', 'UNEXPECTED_DATABASE'],
    ['postgresql://hearth_upgrade_test:pw@127.0.0.1:5435/hearth_dev', 'UNEXPECTED_DATABASE'],
    ['postgresql://hearth_upgrade_test:pw@127.0.0.1:5435/hearth_test', 'UNEXPECTED_DATABASE'],
    ['postgresql://hearth_upgrade_test:pw@127.0.0.1:5435/hearth', 'UNEXPECTED_DATABASE'],
    ['postgresql://hearth:pw@127.0.0.1:5435/hearth_migration_upgrade_test', 'UNEXPECTED_USER'],
    ['postgresql://postgres:pw@127.0.0.1:5435/hearth_migration_upgrade_test', 'UNEXPECTED_USER'],
    ['postgresql://hearth_upgrade_test:pw@192.168.1.50:5435/hearth_migration_upgrade_test', 'NON_LOOPBACK_HOST'],
    ['postgresql://hearth_upgrade_test:pw@localhost:5435/hearth_migration_upgrade_test', 'NON_LOOPBACK_HOST'],
    ['postgresql://hearth_upgrade_test:pw@127.0.0.1:5435/hearth_migration_upgrade_test?host=127.0.0.1:5432', 'OVERRIDE_PARAMS'],
    ['postgresql://hearth_upgrade_test:pw@127.0.0.1:5435/hearth_migration_upgrade_test?dbname=hearth_dev', 'OVERRIDE_PARAMS'],
    ['postgresql://hearth_upgrade_test:pw@127.0.0.1:5435/hearth_migration_upgrade_test#fragment', 'OVERRIDE_PARAMS'],
    ['postgresql://hearth_upgrade_test@127.0.0.1:5435/hearth_migration_upgrade_test', 'MISSING_PASSWORD'],
    ['mysql://hearth_upgrade_test:pw@127.0.0.1:5435/hearth_migration_upgrade_test', 'UNSUPPORTED_PROTOCOL'],
  ];
  for (const [candidate, expectedReason] of cases) {
    assert.throws(
      () => validateUpgradeTarget(candidate),
      (err) => {
        assert.equal(err.name, 'UpgradeTargetValidationError');
        assert.equal(err.reason, expectedReason);
        return true;
      },
      `candidate ${String(candidate).slice(0, 60)} must be rejected with ${expectedReason}`,
    );
  }
});

test('upgrade guard accepts exactly the authorized target', () => {
  const t = validateUpgradeTarget(MOCK_URL);
  assert.equal(t.hostname, '127.0.0.1');
  assert.equal(t.port, '5435');
  assert.equal(t.database, 'hearth_migration_upgrade_test');
  assert.equal(t.user, 'hearth_upgrade_test');
});

// ---------------------------------------------------------------------------
// Approved migration artifact hashes + baseline directory preparation
// ---------------------------------------------------------------------------

test('approved migration hashes match the preserved SQL files exactly', () => {
  const computed = verifyMigrationArtifactHashes();
  assert.deepEqual(computed, { ...APPROVED_MIGRATION_HASHES });
  assert.equal(computed['0000_mean_spectrum'], APPROVED_MIGRATION_HASHES['0000_mean_spectrum']);
  assert.equal(computed['0001_additive_stage2a'], APPROVED_MIGRATION_HASHES['0001_additive_stage2a']);
});

test('verifyMigrationArtifactHashes fails closed on a tampered expectation', () => {
  const tampered = { ...APPROVED_MIGRATION_HASHES, '0000_mean_spectrum': 'deadbeef' };
  assert.throws(
    () => verifyMigrationArtifactHashes(tampered),
    (err) => {
      assert.equal(err.name, 'MigrationArtifactError');
      assert.match(err.message, /0000_mean_spectrum/);
      return true;
    },
  );
});

test('prepareBaselineMigrationDirectory yields a byte-identical 0000 and a single-entry journal', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp2b-baseline-test-'));
  try {
    prepareBaselineMigrationDirectory(MIGRATIONS, dir);
    const destSql = path.join(dir, '0000_mean_spectrum.sql');
    assert.ok(fs.existsSync(destSql));
    assert.equal(
      sha256File(destSql),
      APPROVED_MIGRATION_HASHES['0000_mean_spectrum'],
      'copied 0000 must be byte-identical to the approved file',
    );
    const derived = JSON.parse(fs.readFileSync(path.join(dir, 'meta', '_journal.json'), 'utf8'));
    assert.equal(derived.entries.length, 1, 'derived journal has exactly one entry');
    assert.equal(derived.entries[0].tag, '0000_mean_spectrum');
    assert.equal(derived.entries[0].when, journal.entries[0].when);
    // The source migration directory is never altered.
    assert.equal(journal.entries.length, 2);
    assert.ok(fs.existsSync(path.join(MIGRATIONS, '0001_additive_stage2a.sql')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Deterministic fixture integrity (pure)
// ---------------------------------------------------------------------------

test('fixture integrity passes and row counts match the fixture data', () => {
  const results = checkFixtureIntegrity();
  assert.ok(results.length > 0, 'integrity checks must run');
  const failed = results.filter((r) => !r.ok);
  assert.deepEqual(failed.map((r) => r.label), [], 'all fixture integrity checks must pass');

  // Row counts agree with the actual fixture arrays.
  for (const table of FIXTURE_INSERT_ORDER) {
    assert.equal(
      FIXTURES[table].length,
      FIXTURE_ROW_COUNTS[table],
      `FIXTURE_ROW_COUNTS[${table}] must match FIXTURES[${table}].length`,
    );
  }
  // Baseline column bookkeeping: 63 columns across the nine tables.
  const totalColumns = FIXTURE_INSERT_ORDER.reduce(
    (sum, table) => sum + BASELINE_COLUMNS[table].length, 0);
  assert.equal(totalColumns, 63, 'baseline schema must contribute 63 columns');
  for (const table of FIXTURE_INSERT_ORDER) {
    assert.equal(BASELINE_COLUMNS[table][0], 'id', "'id' is always first");
  }
});

test('checkFixtureIntegrity detects corrupted fixture variants', () => {
  // Corrupt one household reference so an occurrence points at a missing task.
  const corrupted = JSON.parse(JSON.stringify(FIXTURES));
  corrupted.task_occurrences[0].task_id = 'ffffffff-0000-4000-8000-00000000000f';
  const results = checkFixtureIntegrity(corrupted);
  assert.ok(results.some((r) => !r.ok), 'integrity must fail on a dangling task reference');
});

// ---------------------------------------------------------------------------
// Pure post-upgrade verification logic
// ---------------------------------------------------------------------------

test('normalizeValue/normalizeRow keep NULL distinct from missing fields', () => {
  assert.equal(normalizeValue(null), null);
  assert.equal(normalizeValue(undefined), '<<missing-field>>');
  assert.equal(normalizeValue(new Date('2026-01-02T03:04:05.000Z')), '2026-01-02T03:04:05.000Z');
  assert.equal(normalizeValue(7), 7);
  assert.equal(normalizeValue('x'), 'x');
  const row = { id: 'a', name: 'x', missing: undefined };
  assert.deepEqual(normalizeRow(row, ['id', 'name', 'missing']), ['a', 'x', '<<missing-field>>']);
});

test('compareCaptured detects missing, added and changed rows', () => {
  const before = { households: [['h1', 'A'], ['h2', 'B']] };
  const after = { households: [['h1', 'A'], ['h2', 'C'], ['h3', 'C']] };
  const [result] = compareCaptured(before, after);
  assert.equal(result.table, 'households');
  assert.equal(result.ok, false);
  // Diff lists are keyed on the JSON-stringified first column ('id').
  assert.deepEqual(result.changed, [JSON.stringify('h2')]);
  assert.deepEqual(result.added, [JSON.stringify('h3')]);
  assert.deepEqual(result.missing, []);

  const identical = compareCaptured(before, { households: [['h1', 'A'], ['h2', 'B']] });
  assert.equal(identical[0].ok, true);
});

test('checkOccurrenceHouseholdIdsNull flags premature backfill', () => {
  const ok = checkOccurrenceHouseholdIdsNull(
    [{ id: 'o1', household_id: null }, { id: 'o2', household_id: null }],
    ['o1', 'o2']);
  assert.ok(ok.every((r) => r.ok));
  const bad = checkOccurrenceHouseholdIdsNull(
    [{ id: 'o1', household_id: HOUSEHOLD_A }], ['o1']);
  assert.ok(bad.some((r) => !r.ok && /premature backfill/.test(r.detail)));
});

test('R1-05: checkOccurrenceHouseholdIdsNull rejects missing household_id properties and empty sets', () => {
  // A MISSING household_id property must NOT be accepted as SQL NULL.
  const missing = checkOccurrenceHouseholdIdsNull([{ id: 'o1' }], ['o1']);
  assert.ok(missing.some((r) => !r.ok && /missing from the result row/.test(r.detail)));
  // An empty result set must not pass vacuously (coverage check fails).
  const empty = checkOccurrenceHouseholdIdsNull([], ['o1']);
  assert.ok(empty.some((r) => !r.ok));
  // An incomplete set (missing expected identity) fails coverage.
  const incomplete = checkOccurrenceHouseholdIdsNull(
    [{ id: 'o1', household_id: null }], ['o1', 'o2']);
  assert.ok(incomplete.some((r) => !r.ok));
});

test('checkOwnershipDerivation enforces exact fixture-derived ownership (R1-04)', () => {
  // Correct mapping derived independently from the fixture definitions.
  const correct = Object.entries(EXPECTED_OCCURRENCE_OWNERSHIP).map(([occId, exp]) => ({
    occurrence_id: occId,
    task_id: exp.taskId,
    occurrence_household_id: null,
    task_household_id: exp.householdId,
  }));
  assert.ok(checkOwnershipDerivation(correct).every((r) => r.ok),
    `correct mapping must pass: ${checkOwnershipDerivation(correct).filter((r) => !r.ok).map((r) => r.label).join('; ')}`);

  // R1-04: a SYSTEMATIC reversal of Household A <-> Household B must FAIL,
  // even though both household IDs remain represented.
  const reversed = correct.map((r) => ({
    ...r,
    task_household_id: r.task_household_id === HOUSEHOLD_A ? HOUSEHOLD_B : HOUSEHOLD_A,
  }));
  const reversedResults = checkOwnershipDerivation(reversed);
  assert.ok(reversedResults.some((r) => !r.ok), 'systematic reversal must be detected');
  assert.ok(reversedResults.some((r) => !r.ok && r.label.includes('reversal-safe')));

  // Missing occurrence, duplicate occurrence, unexpected occurrence, unknown
  // household ID, null derived household and premature backfill are all detected.
  const missingOcc = checkOwnershipDerivation(correct.slice(1));
  assert.ok(missingOcc.some((r) => !r.ok && r.label.includes('exactly once')));
  const duplicateOcc = checkOwnershipDerivation([...correct, correct[0]]);
  assert.ok(duplicateOcc.some((r) => !r.ok && r.label.includes('exactly once')));
  const unexpectedOcc = checkOwnershipDerivation([
    ...correct,
    { occurrence_id: 'unexpected-occ', task_id: 't-x', occurrence_household_id: null, task_household_id: HOUSEHOLD_A },
  ]);
  assert.ok(unexpectedOcc.some((r) => !r.ok && r.label.includes('exactly once')));
  const unknownHousehold = checkOwnershipDerivation(
    correct.map((r, i) => (i === 0 ? { ...r, task_household_id: 'cccccccc-0000-4000-8000-0000000000cc' } : r)),
  );
  assert.ok(unknownHousehold.some((r) => !r.ok && r.label.includes('unknown household')));
  const nullDerived = checkOwnershipDerivation(
    correct.map((r, i) => (i === 0 ? { ...r, task_household_id: null } : r)),
  );
  assert.ok(nullDerived.some((r) => !r.ok && r.label.includes('null or missing derived household')));
  const backfilled = checkOwnershipDerivation(
    correct.map((r, i) => (i === 0 ? { ...r, occurrence_household_id: HOUSEHOLD_A } : r)),
  );
  assert.ok(backfilled.some((r) => !r.ok && r.label.includes('remains SQL NULL')),
    'premature backfill of occurrence_household_id must be detected');
  const empty = checkOwnershipDerivation([]);
  assert.ok(empty.some((r) => !r.ok));
});

test('EXPECTED_OCCURRENCE_OWNERSHIP is fixture-consistent and household-complete', () => {
  const entries = Object.entries(EXPECTED_OCCURRENCE_OWNERSHIP);
  assert.equal(entries.length, FIXTURE_ROW_COUNTS.task_occurrences);
  const tasksById = new Map(FIXTURES.recurring_tasks.map((t) => [t.id, t]));
  for (const [occId, exp] of entries) {
    const task = tasksById.get(exp.taskId);
    assert.ok(task, `occurrence ${occId} must reference a fixture task`);
    assert.equal(exp.householdId, task.household_id);
  }
  const households = new Set(entries.map(([, exp]) => exp.householdId));
  assert.ok(households.has(HOUSEHOLD_A) && households.has(HOUSEHOLD_B));
  assert.deepEqual([...EXPECTED_OCCURRENCE_IDS].sort(), Object.keys(EXPECTED_OCCURRENCE_OWNERSHIP).sort());
  assert.deepEqual([...EXPECTED_TASK_IDS].sort(), FIXTURES.recurring_tasks.map((t) => t.id).sort());
  assert.deepEqual([...EXPECTED_BALANCE_IDS].sort(), FIXTURES.stock_balances.map((b) => b.id).sort());
});

test('checkRecurringTaskAdditiveDefaults enforces the 0001 defaults', () => {
  const good = {
    id: 't1', interval_days: 1, start_mode: 'date', start_date: null,
    supply_product_id: null, supply_location_id: null, supply_quantity: 1,
  };
  assert.ok(checkRecurringTaskAdditiveDefaults([good], ['t1']).every((r) => r.ok));
  // The actual node-postgres driver returns integer columns as strings; both
  // representations are accepted exactly.
  const goodString = { ...good, interval_days: '1', supply_quantity: '1' };
  assert.ok(checkRecurringTaskAdditiveDefaults([goodString], ['t1']).every((r) => r.ok));

  const bad = { ...good, interval_days: 7, start_mode: 'immediate' };
  assert.ok(checkRecurringTaskAdditiveDefaults([bad], ['t1']).some((r) => !r.ok));
});

test('R1-05: checkRecurringTaskAdditiveDefaults rejects null/missing/empty/wrong-type values and empty sets', () => {
  const base = {
    id: 't1', interval_days: 1, start_mode: 'date', start_date: null,
    supply_product_id: null, supply_location_id: null, supply_quantity: 1,
  };
  // interval_days = null must NOT be accepted (Number(null) coercion removed).
  assert.ok(checkRecurringTaskAdditiveDefaults(
    [{ ...base, interval_days: null }], ['t1']).some((r) => !r.ok));
  // Missing required/nullable additive properties must fail.
  const { start_date, supply_product_id, ...missingFields } = base;
  assert.ok(checkRecurringTaskAdditiveDefaults([missingFields], ['t1']).some((r) => !r.ok));
  // Empty strings and unexpected types must not silently pass.
  assert.ok(checkRecurringTaskAdditiveDefaults(
    [{ ...base, interval_days: '', supply_quantity: '' }], ['t1']).some((r) => !r.ok));
  assert.ok(checkRecurringTaskAdditiveDefaults(
    [{ ...base, interval_days: true, supply_quantity: ['1'] }], ['t1']).some((r) => !r.ok));
  // An empty result set must not pass vacuously.
  assert.ok(checkRecurringTaskAdditiveDefaults([], ['t1']).some((r) => !r.ok));
  // An incomplete set fails coverage.
  assert.ok(checkRecurringTaskAdditiveDefaults([base], ['t1', 't2']).some((r) => !r.ok));
});

test('checkStockBalanceThresholds requires threshold 0 on existing rows', () => {
  assert.ok(checkStockBalanceThresholds(
    [{ id: 'b1', threshold: 0 }, { id: 'b2', threshold: '0' }], ['b1', 'b2']).every((r) => r.ok));
  assert.ok(checkStockBalanceThresholds([{ id: 'b1', threshold: 5 }], ['b1']).some((r) => !r.ok));
});

test('R1-05: checkStockBalanceThresholds rejects null/missing/empty threshold and empty sets', () => {
  // threshold = null must fail — Number(null) === 0 coercion is gone.
  assert.ok(checkStockBalanceThresholds([{ id: 'b1', threshold: null }], ['b1']).some((r) => !r.ok));
  // A missing threshold property must fail.
  assert.ok(checkStockBalanceThresholds([{ id: 'b1' }], ['b1']).some((r) => !r.ok));
  // Empty strings and unexpected types must not silently pass.
  assert.ok(checkStockBalanceThresholds([{ id: 'b1', threshold: '' }], ['b1']).some((r) => !r.ok));
  assert.ok(checkStockBalanceThresholds([{ id: 'b1', threshold: true }], ['b1']).some((r) => !r.ok));
  // An empty result set must not pass vacuously.
  assert.ok(checkStockBalanceThresholds([], ['b1']).some((r) => !r.ok));
});

test('checkHistoryAfterUpgrade validates count, ordering and hashes', () => {
  const good = journal.entries.map((e, i) => ({
    id: i + 1,
    hash: sha256(e.tag),
    created_at: String(e.when),
  }));
  assert.ok(checkHistoryAfterUpgrade(good).every((r) => r.ok));

  const wrongHash = [{ ...good[0], hash: 'deadbeef' }, good[1]];
  assert.ok(checkHistoryAfterUpgrade(wrongHash).some((r) => !r.ok));

  const single = [good[0]];
  assert.ok(checkHistoryAfterUpgrade(single).some((r) => !r.ok));
});

test('checkCatalogCounts validates the candidate catalog shape', () => {
  const goodSnap = {
    tables: EXPECTED_TABLES,
    columns: [...baselineColumnRows(), ...ADDITIVE_COLUMN_ROWS],
    foreignKeys: happyFkRows(),
    indexes: happyIndexRows(),
    history: [],
  };
  assert.ok(checkCatalogCounts(goodSnap).every((r) => r.ok));

  const fewTables = { ...goodSnap, tables: EXPECTED_TABLES.slice(0, 8) };
  assert.ok(checkCatalogCounts(fewTables).some((r) => !r.ok));

  const fewColumns = { ...goodSnap, columns: goodSnap.columns.slice(0, 70) };
  assert.ok(checkCatalogCounts(fewColumns).some((r) => !r.ok));
});

// ---------------------------------------------------------------------------
// Core upgrade orchestration (mocked client + REAL installed Drizzle migrator)
// ---------------------------------------------------------------------------

test('core upgrade scenario completes end-to-end with correct phase ordering', async () => {
  const harness = upgradeHarness(); // fresh, empty upgrade target
  useMocks(harness);
  const migrateCalls = [];
  // The baseline temp directory is removed by the runner's finally block, so
  // journal contents are captured synchronously DURING each migrate() call.
  const journals = [];
  const capture = captureConsole();

  const result = await capture.run(() =>
    coreUpgradeScenario({
      client: harness.mock.client,
      migrateFn: async (db, config) => {
        migrateCalls.push(config.migrationsFolder);
        journals.push(
          JSON.parse(fs.readFileSync(path.join(config.migrationsFolder, 'meta', '_journal.json'), 'utf8')),
        );
        const { migrate } = await import('drizzle-orm/node-postgres/migrator');
        return migrate(db, config);
      },
    }),
  );

  // migrate() ran exactly three times: baseline-only, upgrade, repeatability.
  assert.equal(migrateCalls.length, 3, 'baseline + upgrade + repeatability runs');
  assert.equal(journals[0].entries.length, 1, 'baseline phase sees ONLY 0000');
  assert.equal(journals[0].entries[0].tag, '0000_mean_spectrum');
  assert.equal(migrateCalls[1], migrateCalls[2], 'upgrade and repeatability use the full directory');
  assert.equal(journals[1].entries.length, 2);
  assert.deepEqual(
    journals[1].entries.map((e) => e.tag),
    ['0000_mean_spectrum', '0001_additive_stage2a'],
  );

  // Final mock state: nine application tables, two history entries with the
  // approved hashes, additive columns live.
  assert.equal(harness.mock.state.tables.size, 9);
  assert.deepEqual(
    harness.mock.state.history.map((r) => r.hash),
    [APPROVED_MIGRATION_HASHES['0000_mean_spectrum'], APPROVED_MIGRATION_HASHES['0001_additive_stage2a']],
  );
  assert.equal(harness.mock.state.upgraded, true);

  // Every recorded verification check passed; before/after captures identical.
  assert.equal(failedChecks().length, 0,
    `failed checks: ${failedChecks().map((r) => r.label).join('; ')}`);
  assert.ok(getCheckResults().length >= 30, 'verification checks must have run');
  assert.deepEqual(result.before, result.after);
  assert.ok(result.comparisons.every((c) => c.ok));

  // Fixture inserts happened inside one transaction on the checked-out client.
  const insertIdx = harness.mock.state.queries.findIndex((q) => q.toLowerCase().startsWith('begin'));
  assert.ok(insertIdx >= 0, 'fixture transaction began');
  assert.ok(harness.mock.state.queries.some((q) => q.toLowerCase().trim() === 'commit'));
});

test('mandatory identity precondition aborts before any migration execution', async () => {
  const harness = upgradeHarness({ identity: { db: 'hearth_dev' } });
  useMocks(harness);
  let migrateCalls = 0;
  const capture = captureConsole();
  await capture.run(async () => {
    await assert.rejects(
      () => coreUpgradeScenario({
        client: harness.mock.client,
        migrateFn: async () => { migrateCalls += 1; },
      }),
      /identity|precondition/i,
    );
  });
  assert.equal(migrateCalls, 0, 'migration must never execute after a failed precondition');
  assert.ok(failedChecks().some((r) => r.label.startsWith('identity:')),
    'the failed identity check must be recorded');
});

test('mandatory empty-database precondition refuses a populated upgrade target', async () => {
  const harness = upgradeHarness({
    seedTables: EXPECTED_TABLES,
    seedHistoryTable: true,
    seedHistory: [{ id: 1, hash: APPROVED_MIGRATION_HASHES['0000_mean_spectrum'], created_at: '1' }],
  });
  useMocks(harness);
  let migrateCalls = 0;
  const capture = captureConsole();
  await capture.run(async () => {
    await assert.rejects(
      () => coreUpgradeScenario({
        client: harness.mock.client,
        migrateFn: async () => { migrateCalls += 1; },
      }),
    );
  });
  assert.equal(migrateCalls, 0, 'a populated target is refused, never reset');
  assert.ok(failedChecks().some((r) => r.label.includes('empty')));
});

test('fixture insertion failure rolls back and never reaches the upgrade', async () => {
  const harness = upgradeHarness({ failInsertTable: 'products' });
  useMocks(harness);
  let migrateCalls = 0;
  const capture = captureConsole();
  await capture.run(async () => {
    await assert.rejects(
      () => coreUpgradeScenario({
        client: harness.mock.client,
        migrateFn: async (db, config) => {
          migrateCalls += 1;
          const { migrate } = await import('drizzle-orm/node-postgres/migrator');
          return migrate(db, config);
        },
      }),
      /simulated insert failure/,
    );
  });
  assert.ok(harness.mock.state.queries.some((q) => q.toLowerCase().trim() === 'rollback'),
    'the failed fixture transaction must be rolled back');
  assert.equal(migrateCalls, 1, 'only the baseline phase may run; the upgrade never starts');
});

// ---------------------------------------------------------------------------
// Connection lifecycle: explicit checkout, release, pool shutdown
// ---------------------------------------------------------------------------

test('withUpgradeClient releases the client and ends the pool after success', async () => {
  const harness = upgradeHarness();
  useMocks(harness);
  const capture = captureConsole();
  await capture.run(() =>
    withUpgradeClient(async (client) => {
      assert.ok(client, 'a dedicated client is handed to the workflow');
      await client.query('SELECT 1');
    }),
  );
  assert.deepEqual(harness.order, ['connect', 'end'], 'pool ended after release');
  assert.equal(harness.mock.state.released, true, 'client released');
});

test('withUpgradeClient releases and ends the pool after a workflow failure', async () => {
  const harness = upgradeHarness();
  useMocks(harness);
  const capture = captureConsole();
  await capture.run(async () => {
    await assert.rejects(() =>
      withUpgradeClient(async () => {
        throw new Error('workflow failure');
      }),
    );
  });
  assert.deepEqual(harness.order, ['connect', 'end']);
  assert.equal(harness.mock.state.released, true);
});

test('withUpgradeClient ends the pool when checkout fails, without releasing', async () => {
  const harness = upgradeHarness();
  harness.pool.connect = async () => {
    throw new Error('checkout rejected');
  };
  useMocks(harness);
  const capture = captureConsole();
  await capture.run(async () => {
    await assert.rejects(() => withUpgradeClient(async () => {}), /checkout rejected/);
  });
  assert.deepEqual(harness.order, ['end'], 'pool still ended after checkout failure');
  assert.notEqual(harness.mock.state.released, true, 'no unacquired client may be released');
});

test('withUpgradeClient fails closed on missing or invalid target config', async () => {
  let poolCreated = 0;
  configureSeams({
    poolFactory: () => {
      poolCreated += 1;
      throw new Error('pool must not be created');
    },
    evidenceDir: null,
  });
  const saved = process.env.HEARTH_MIGRATION_UPGRADE_TEST_URL;
  try {
    process.env.HEARTH_MIGRATION_UPGRADE_TEST_URL = '';
    await assert.rejects(() => withUpgradeClient(async () => {}));
    process.env.HEARTH_MIGRATION_UPGRADE_TEST_URL = 'not-a-url';
    await assert.rejects(() => withUpgradeClient(async () => {}));
    process.env.HEARTH_MIGRATION_UPGRADE_TEST_URL =
      'postgresql://hearth_upgrade_test:pw@127.0.0.1:5434/hearth_migration_test';
    await assert.rejects(() => withUpgradeClient(async () => {}));
    assert.equal(poolCreated, 0, 'no pool may be created for an invalid target');
  } finally {
    process.env.HEARTH_MIGRATION_UPGRADE_TEST_URL = saved;
  }
});

// ---------------------------------------------------------------------------
// Real CLI command dispatch
// ---------------------------------------------------------------------------

test('executeUpgradeCommand target-protection reports PASS and exit 0', async () => {
  useMocks(upgradeHarness()); // evidence suppressed; no connections
  const capture = captureConsole();
  const exitCode = await capture.run(() => executeUpgradeCommand('target-protection'));
  assert.equal(exitCode, 0);
  assert.ok(capture.lines.some((l) => l.includes('RESULT: PASS')));
  assert.equal(failedChecks().length, 0);
  assert.ok(getCheckResults().length >= 19, 'the full rejection matrix ran');
});

test('executeUpgradeCommand rejects an unknown subcommand with exit 2', async () => {
  useMocks(upgradeHarness());
  const capture = captureConsole();
  const exitCode = await capture.run(() => executeUpgradeCommand('bogus-command'));
  assert.equal(exitCode, 2);
  assert.ok(capture.lines.some((l) => l.includes('Unknown subcommand')));
});

test('executeUpgradeCommand all succeeds end-to-end against the mocked target', async () => {
  const harness = upgradeHarness(); // fresh, empty upgrade target
  useMocks(harness);
  const capture = captureConsole();
  const exitCode = await capture.run(() => executeUpgradeCommand('all'));
  const failedLabels = failedChecks().map((r) => `${r.label} [${r.detail}]`);
  assert.equal(exitCode, 0, `successful upgrade verification must exit 0; failed: ${failedLabels.join('; ') || '(none)'}`);
  assert.ok(capture.lines.some((l) => l.includes('RESULT: PASS')));
  assert.ok(!capture.lines.some((l) => l.includes('RESULT: FAIL')));
  assert.equal(failedChecks().length, 0);
  assert.equal(harness.mock.state.tables.size, 9);
  assert.equal(harness.mock.state.history.length, 2);
});

test('executeUpgradeCommand all fails closed on a wrong-database identity', async () => {
  const harness = upgradeHarness({ identity: { usr: 'postgres' } });
  useMocks(harness);
  const capture = captureConsole();
  const exitCode = await capture.run(() => executeUpgradeCommand('all'));
  assert.equal(exitCode, 1, 'mandatory precondition failure must exit 1');
  assert.ok(capture.lines.some((l) => l.includes('RESULT: FAIL')));
  assert.ok(capture.lines.some((l) => l.includes('FAIL-CLOSE')));
  assert.equal(harness.mock.state.tables.size, 0, 'nothing was created on the wrong target');
});

test('executeUpgradeCommand preflight succeeds on the correct identity', async () => {
  const good = upgradeHarness();
  useMocks(good);
  const captureGood = captureConsole();
  assert.equal(await captureGood.run(() => executeUpgradeCommand('preflight')), 0);

  clearCheckResults();
  const bad = upgradeHarness({ identity: { db: 'hearth_dev' } });
  useMocks(bad);
  const captureBad = captureConsole();
  assert.equal(await captureBad.run(() => executeUpgradeCommand('preflight')), 1);
});

// ---------------------------------------------------------------------------
// R1-01 — Fixture UUID validity (canonical 8-4-4-4-12 formatting)
// ---------------------------------------------------------------------------

test('R1-01: every production fixture UUID value is canonical and integrity validates every UUID field', () => {
  const results = checkFixtureIntegrity();
  const uuidCheck = results.find((r) => r.label.includes('canonical 8-4-4-4-12'));
  assert.ok(uuidCheck, 'a UUID-format integrity check must run');
  assert.ok(uuidCheck.ok);

  // Every UUID-typed fixture field is canonical, or null only where the
  // preserved 0000 schema declares the column NULLable.
  for (const table of FIXTURE_INSERT_ORDER) {
    for (const row of FIXTURES[table]) {
      for (const col of UUID_COLUMNS[table]) {
        const value = row[col];
        if (value === null || value === undefined) {
          assert.ok((NULLABLE_UUID_COLUMNS[table] ?? []).includes(col),
            `${table}.${col} is null but not schema-NULLable`);
        } else {
          assert.ok(isValidUuid(value), `${table}.${col} malformed: ${String(value)}`);
        }
      }
    }
  }
  // The previously malformed families (9 movement IDs, 5 occurrence operation
  // IDs) now have exactly 12-character final UUID groups.
  for (const value of Object.values(MOV)) {
    assert.ok(isValidUuid(value));
    assert.equal(value.split('-')[4].length, 12);
  }
  for (const value of Object.values(OCC_OP)) {
    assert.ok(isValidUuid(value));
    assert.equal(value.split('-')[4].length, 12);
  }
  // The canonical pattern rejects the previously shipped malformed shape.
  assert.ok(!UUID_PATTERN.test('aaaaaaaa-0006-4000-8000-0000000000a601'));
});

test('R1-01: checkFixtureIntegrity detects invalid UUIDs in primary key, foreign key and operation ID fields', () => {
  const malformed = 'aaaaaaaa-0006-4000-8000-0000000000a601'; // 14-char final group
  const corruptedPk = JSON.parse(JSON.stringify(FIXTURES));
  corruptedPk.stock_movements[0].id = malformed;
  assert.ok(checkFixtureIntegrity(corruptedPk).some((r) => !r.ok && r.label.includes('canonical')),
    'an invalid primary-key UUID must be detected');

  const corruptedFk = JSON.parse(JSON.stringify(FIXTURES));
  corruptedFk.stock_movements[0].household_id = malformed;
  assert.ok(checkFixtureIntegrity(corruptedFk).some((r) => !r.ok && r.label.includes('canonical')),
    'an invalid foreign-key UUID must be detected');

  const corruptedOp = JSON.parse(JSON.stringify(FIXTURES));
  corruptedOp.task_occurrences[0].operation_id = malformed;
  corruptedOp.stock_movements[0].operation_id = malformed;
  assert.ok(checkFixtureIntegrity(corruptedOp).some((r) => !r.ok && r.label.includes('canonical')),
    'an invalid operation-ID UUID must be detected');

  const duplicatedPk = JSON.parse(JSON.stringify(FIXTURES));
  duplicatedPk.products[1].id = duplicatedPk.products[0].id;
  assert.ok(checkFixtureIntegrity(duplicatedPk).some((r) => !r.ok && r.label.includes('ids are unique')),
    'duplicate primary keys must be detected');

  const duplicatedOp = JSON.parse(JSON.stringify(FIXTURES));
  duplicatedOp.task_occurrences[1].operation_id = duplicatedOp.task_occurrences[0].operation_id;
  assert.ok(checkFixtureIntegrity(duplicatedOp).some((r) => !r.ok && r.label.includes('operation IDs are unique')),
    'duplicate operation IDs must be detected');
});

test('R1-01: malformed fixture UUIDs prevent the FIRST migrator invocation', async () => {
  const harness = upgradeHarness();
  useMocks(harness);
  const corrupted = JSON.parse(JSON.stringify(FIXTURES));
  corrupted.stock_movements[0].id = 'aaaaaaaa-0006-4000-8000-0000000000a601';
  configureSeams({ fixtures: corrupted });
  let migrateCalls = 0;
  const capture = captureConsole();
  await capture.run(async () => {
    await assert.rejects(
      () => coreUpgradeScenario({
        client: harness.mock.client,
        migrateFn: async () => { migrateCalls += 1; },
      }),
      /fixture integrity/,
    );
  });
  assert.equal(migrateCalls, 0, 'malformed fixtures must prevent the first migrator invocation');
  assert.ok(!harness.mock.state.queries.some((q) => {
    const m = q.toLowerCase().trim().match(/^insert into "?([a-z_]+)/);
    return m && FIXTURE_INSERT_ORDER.includes(m[1]);
  }), 'no fixture insertion may occur');
});

test('R1-01: overlapping location names exist across households and the 39-row dataset is preserved', () => {
  const results = checkFixtureIntegrity();
  const locOverlap = results.filter((r) => r.label.includes('overlapping location names'));
  assert.ok(locOverlap.length >= 1 && locOverlap.every((r) => r.ok),
    `location overlap checks: ${JSON.stringify(locOverlap)}`);
  // The dataset still totals 39 rows (the overlap was created by renaming one
  // synthetic location, not by adding rows).
  const total = FIXTURE_INSERT_ORDER.reduce((sum, t) => sum + FIXTURES[t].length, 0);
  assert.equal(total, 39);
  // The existing truck hierarchy is retained.
  const byId = new Map(FIXTURES.locations.map((l) => [l.id, l]));
  assert.equal(byId.get(LOC.A_TRUCK_DRAWER).parent_id, LOC.A_TRUCK);
  assert.equal(byId.get(LOC.A_TRUCK).parent_id, LOC.A_GARAGE);
  // No vehicle-specific application entities were introduced: locations remain
  // exactly the six synthetic rows.
  assert.equal(FIXTURES.locations.length, FIXTURE_ROW_COUNTS.locations);
});

// ---------------------------------------------------------------------------
// R1-02 — Mandatory verification boundary: a failed post-upgrade check
// prevents the repeatability migration invocation. Actual migrator invocation
// counts and ordering are asserted in every case.
// ---------------------------------------------------------------------------

function isGateError(err) {
  return !!err && err.name === 'VerificationGateError';
}

test('R1-02: tampered baseline history prevents fixture insertion and the upgrade', async () => {
  const harness = upgradeHarness();
  useMocks(harness);
  const calls = [];
  const migrateFn = async (db, config) => {
    calls.push(config.migrationsFolder);
    const result = await realMigrate(db, config);
    if (calls.length === 1) {
      // Tamper with the recorded baseline history hash after the baseline phase.
      harness.mock.state.history[0].hash = 'deadbeef';
    }
    return result;
  };
  const capture = captureConsole();
  await capture.run(async () => {
    await assert.rejects(
      () => coreUpgradeScenario({ client: harness.mock.client, migrateFn }),
      (err) => err instanceof Error && /history/i.test(err.message),
    );
  });
  assert.equal(calls.length, 1, 'only the baseline migration invocation may run');
  assert.ok(!harness.mock.state.queries.some((q) => {
    const m = q.toLowerCase().trim().match(/^insert into "?([a-z_]+)/);
    return m && FIXTURE_INSERT_ORDER.includes(m[1]);
  }), 'fixture insertion must never occur after a failed baseline verification');
});

test('R1-02: changed original data prevents the repeatability migration invocation', async () => {
  const harness = upgradeHarness();
  useMocks(harness);
  const calls = [];
  const migrateFn = async (db, config) => {
    calls.push(config.migrationsFolder);
    const result = await realMigrate(db, config);
    if (calls.length === 2) {
      // Change an original (baseline) column after the upgrade was applied.
      harness.mock.state.rows.stock_balances[0].quantity = 99;
    }
    return result;
  };
  const capture = captureConsole();
  await capture.run(async () => {
    await assert.rejects(
      () => coreUpgradeScenario({ client: harness.mock.client, migrateFn }),
      isGateError,
    );
  });
  assert.equal(calls.length, 2, 'baseline + upgrade ran; repeatability must NOT be invoked');
  assert.equal(calls[0] !== calls[1], true, 'baseline used the isolated directory; upgrade used the full directory');
});

test('R1-02: incorrect threshold prevents the repeatability migration invocation', async () => {
  const harness = upgradeHarness();
  useMocks(harness);
  const calls = [];
  const migrateFn = async (db, config) => {
    calls.push(config.migrationsFolder);
    const result = await realMigrate(db, config);
    if (calls.length === 2) {
      // Codex's independent reproduction: inject threshold=9 after the upgrade.
      for (const row of harness.mock.state.rows.stock_balances) row.threshold = '9';
    }
    return result;
  };
  const capture = captureConsole();
  await capture.run(async () => {
    await assert.rejects(
      () => coreUpgradeScenario({ client: harness.mock.client, migrateFn }),
      isGateError,
    );
  });
  assert.equal(calls.length, 2, 'repeatability must not be invoked when threshold verification fails');
  assert.ok(failedChecks().some((r) => r.label.includes('threshold defaults to 0')),
    'the failed threshold checks must be recorded');
});

test('R1-02: incorrect migration history prevents the repeatability migration invocation', async () => {
  const harness = upgradeHarness();
  useMocks(harness);
  const calls = [];
  const migrateFn = async (db, config) => {
    calls.push(config.migrationsFolder);
    const result = await realMigrate(db, config);
    if (calls.length === 2) {
      // Tamper with a recorded history timestamp after the upgrade.
      harness.mock.state.history[1].created_at = '999';
    }
    return result;
  };
  const capture = captureConsole();
  await capture.run(async () => {
    await assert.rejects(
      () => coreUpgradeScenario({ client: harness.mock.client, migrateFn }),
      isGateError,
    );
  });
  assert.equal(calls.length, 2, 'repeatability must not be invoked when history verification fails');
  assert.ok(failedChecks().some((r) => r.label.startsWith('history:')),
    'the failed history checks must be recorded');
});

test('R1-02: failed ownership derivation prevents the repeatability migration invocation', async () => {
  const harness = upgradeHarness({ corruptOwnership: 'reverse' });
  useMocks(harness);
  const calls = [];
  const migrateFn = async (db, config) => {
    calls.push(config.migrationsFolder);
    return realMigrate(db, config);
  };
  const capture = captureConsole();
  await capture.run(async () => {
    await assert.rejects(
      () => coreUpgradeScenario({ client: harness.mock.client, migrateFn }),
      isGateError,
    );
  });
  assert.equal(calls.length, 2, 'repeatability must not be invoked when ownership verification fails');
  assert.ok(failedChecks().some((r) => r.label.includes('reversal-safe')),
    'the failed ownership checks must be recorded');
});

// ---------------------------------------------------------------------------
// R1-03 — Complete repeatability: every application column present after 0001
// (63 original + 8 additive = 71) is captured and compared on BOTH sides of
// the repeatability migration invocation.
// ---------------------------------------------------------------------------

test('R1-03: ADDITIVE_COLUMNS matches the preserved 0001 SQL and totals 71 columns', () => {
  const sql = fs.readFileSync(path.join(MIGRATIONS, '0001_additive_stage2a.sql'), 'utf8');
  const parsed = {};
  const re = /ALTER TABLE "([a-z_]+)" ADD COLUMN "([a-z_]+)"/g;
  let m;
  while ((m = re.exec(sql)) !== null) {
    (parsed[m[1]] ??= []).push(m[2]);
  }
  assert.deepEqual(Object.keys(parsed).sort(), Object.keys(ADDITIVE_COLUMNS).sort(),
    'the additive column map must cover exactly the tables altered by 0001');
  for (const table of Object.keys(ADDITIVE_COLUMNS)) {
    assert.deepEqual([...parsed[table]].sort(), [...ADDITIVE_COLUMNS[table]].sort(),
      `additive columns for ${table} must match the preserved 0001 SQL`);
  }
  // 63 original + 8 additive = 71 total application columns.
  const total = FIXTURE_INSERT_ORDER.reduce(
    (sum, t) => sum + BASELINE_COLUMNS[t].length + (ADDITIVE_COLUMNS[t]?.length ?? 0), 0);
  assert.equal(total, 71);
});

test('R1-03: captureAllRows returns every post-upgrade column for every row', async () => {
  const harness = upgradeHarness();
  useMocks(harness);
  const capture = captureConsole();
  await capture.run(() => coreUpgradeScenario({
    client: harness.mock.client,
    migrateFn: (db, config) => realMigrate(db, config),
  }));
  const all = await captureAllRows(harness.mock.client);
  for (const table of FIXTURE_INSERT_ORDER) {
    const width = BASELINE_COLUMNS[table].length + (ADDITIVE_COLUMNS[table]?.length ?? 0);
    assert.equal(all[table].length, FIXTURE_ROW_COUNTS[table]);
    for (const row of all[table]) assert.equal(row.length, width);
  }
  // The additive threshold projection is present and strict ('0').
  const thresholdIdx = BASELINE_COLUMNS.stock_balances.length;
  for (const row of all.stock_balances) assert.equal(row[thresholdIdx], '0');
});

function runAllWithRepeatMutation(mutate) {
  const harness = upgradeHarness();
  let migrateCalls = 0;
  configureSeams({
    poolFactory: () => harness.pool,
    evidenceDir: null,
    migrateFn: async (db, config) => {
      migrateCalls += 1;
      const result = await realMigrate(db, config);
      if (migrateCalls === 3) mutate(harness);
      return result;
    },
  });
  const capture = captureConsole();
  return capture.run(async () => {
    const exitCode = await executeUpgradeCommand('all');
    return { exitCode, migrateCalls, lines: capture.lines };
  });
}

const repeatMutations = [
  ['changed maintenance interval', (h) => { h.mock.state.rows.recurring_tasks[0].interval_days = '7'; }],
  ['changed supply quantity', (h) => { h.mock.state.rows.recurring_tasks[0].supply_quantity = '9'; }],
  ['changed supply product', (h) => { h.mock.state.rows.recurring_tasks[0].supply_product_id = PROD.A_FILTER; }],
  ['changed supply location', (h) => { h.mock.state.rows.recurring_tasks[0].supply_location_id = LOC.A_PANTRY; }],
  ['changed occurrence household_id', (h) => { h.mock.state.rows.task_occurrences[0].household_id = HOUSEHOLD_A; }],
  ['changed original legacy field', (h) => { h.mock.state.rows.recurring_tasks[0].name = 'Tampered'; }],
  ['changed migration history', (h) => { h.mock.state.history[1].created_at = '999'; }],
];
for (const [label, mutate] of repeatMutations) {
  test(`R1-03: CLI 'all' detects ${label} during the third migrator invocation (exit 1)`, async () => {
    const { exitCode, migrateCalls } = await runAllWithRepeatMutation(mutate);
    assert.equal(exitCode, 1, 'the complete repeatability comparison must detect the change');
    assert.equal(migrateCalls, 3, 'repeatability did run; the failure is detected by the comparison');
  });
}

test('R1-03: Codex threshold reproduction — threshold 0 before repeat, 9 during repeat, overall FAIL and exit 1', async () => {
  // Before repeat: threshold=0 (phase-5 verification passes). During the third
  // migrator invocation the simulated threshold becomes 9. Expected: overall
  // FAIL and exit 1.
  const { exitCode, migrateCalls, lines } = await runAllWithRepeatMutation((h) => {
    for (const row of h.mock.state.rows.stock_balances) row.threshold = '9';
  });
  assert.equal(exitCode, 1);
  assert.equal(migrateCalls, 3);
  assert.ok(lines.some((l) => l.includes('RESULT: FAIL')));
  assert.ok(lines.some((l) => l.startsWith('FAIL') && l.includes('repeatability')),
    'the repeatability data comparison check must be recorded as FAIL');
});

// ---------------------------------------------------------------------------
// R2A-01 — Household fixture consistency (corrupted/future fixtures)
// ---------------------------------------------------------------------------

function corruptedFixtures(mutate) {
  const corrupted = JSON.parse(JSON.stringify(FIXTURES));
  mutate(corrupted);
  return corrupted;
}

function failedIntegrityLabels(results) {
  return results.filter((r) => !r.ok).map((r) => r.label);
}

test('R2A-01: cross-household stock movement household/product/location fails integrity', () => {
  // Codex reproduction: a movement whose household is B while its product and
  // location belong to A.
  const byHousehold = corruptedFixtures((f) => {
    f.stock_movements[0].household_id = HOUSEHOLD_B;
  });
  let labels = failedIntegrityLabels(checkFixtureIntegrity(byHousehold));
  assert.ok(labels.includes('fixtures: stock movement products belong to the movement household'),
    `movement-product household check must fail: ${labels.join('; ')}`);
  assert.ok(labels.includes('fixtures: stock movement locations belong to the movement household (NULL permitted)'),
    `movement-location household check must fail: ${labels.join('; ')}`);

  // A movement keeping household A but referencing a Household B product.
  const byProduct = corruptedFixtures((f) => {
    f.stock_movements[0].product_id = PROD.B_FILTER;
  });
  labels = failedIntegrityLabels(checkFixtureIntegrity(byProduct));
  assert.ok(labels.includes('fixtures: stock movement products belong to the movement household'));

  // A movement keeping household A but referencing a Household B location.
  const byLocation = corruptedFixtures((f) => {
    f.stock_movements[0].location_id = LOC.B_KITCHEN;
  });
  labels = failedIntegrityLabels(checkFixtureIntegrity(byLocation));
  assert.ok(labels.includes('fixtures: stock movement locations belong to the movement household (NULL permitted)'));
});

test('R2A-01: cross-household shopping product and balance references fail integrity', () => {
  // Codex reproduction: a Household A shopping line referencing a Household B
  // product.
  const line = corruptedFixtures((f) => {
    f.shopping_lines[0].product_id = PROD.B_FILTER;
  });
  let labels = failedIntegrityLabels(checkFixtureIntegrity(line));
  assert.ok(labels.includes('fixtures: shopping line products belong to the shopping line household (NULL permitted)'),
    `cross-household shopping product must fail: ${labels.join('; ')}`);

  // A stock balance whose product (A) and location (B) belong to different
  // households.
  const balance = corruptedFixtures((f) => {
    f.stock_balances[0].location_id = LOC.B_KITCHEN;
  });
  labels = failedIntegrityLabels(checkFixtureIntegrity(balance));
  assert.ok(labels.includes('fixtures: stock balance product and location belong to the same household'),
    `cross-household balance must fail: ${labels.join('; ')}`);
});

test('R2A-01: cross-household location parent and purchase receipt fail integrity', () => {
  const parent = corruptedFixtures((f) => {
    f.locations[0].parent_id = LOC.B_KITCHEN; // A garage -> B kitchen parent
  });
  let labels = failedIntegrityLabels(checkFixtureIntegrity(parent));
  assert.ok(labels.includes('fixtures: location parent references resolve within the same household'),
    `cross-household location parent must fail: ${labels.join('; ')}`);

  const receipt = corruptedFixtures((f) => {
    f.purchase_receipts[0].household_id = HOUSEHOLD_B; // receipt for an A line
  });
  labels = failedIntegrityLabels(checkFixtureIntegrity(receipt));
  assert.ok(labels.includes('fixtures: receipts reference same-household shopping lines'),
    `cross-household receipt must fail: ${labels.join('; ')}`);
});

test('R2A-01: valid permitted NULL relationships remain accepted', () => {
  // The production dataset (with its permitted NULLs: shopping-line product,
  // movement location, legacy fields) passes every integrity check.
  assert.deepEqual(failedIntegrityLabels(checkFixtureIntegrity()), []);

  // A NULL movement location is schema-permitted (0000: stock_movements
  // location_id is nullable) — the household-consistency checks must accept
  // it; only movement-total reconciliation may react.
  const nullLocation = corruptedFixtures((f) => {
    f.stock_movements[0].location_id = null;
  });
  const labels = failedIntegrityLabels(checkFixtureIntegrity(nullLocation));
  assert.ok(!labels.some((l) => l.includes('stock movement locations belong to the movement household')),
    `NULL movement location must remain accepted: ${labels.join('; ')}`);
  assert.ok(!labels.some((l) => l.includes('stock movement products belong to the movement household')));
});

test('R2A-01: invalid fixture relationships prevent the first migrator invocation', async () => {
  const corrupted = corruptedFixtures((f) => {
    f.stock_movements[0].household_id = HOUSEHOLD_B; // B household, A product/location
    f.shopping_lines[0].product_id = PROD.B_FILTER; // cross-household product
  });
  configureSeams({ fixtures: corrupted });
  const harness = upgradeHarness();
  useMocks(harness);
  let migrateCalls = 0;
  const capture = captureConsole();
  await capture.run(async () => {
    await assert.rejects(
      () => coreUpgradeScenario({
        client: harness.mock.client,
        migrateFn: async (db, config) => { migrateCalls += 1; return realMigrate(db, config); },
      }),
      /fixture integrity/,
    );
  });
  assert.equal(migrateCalls, 0, 'malformed fixture relationships must block the FIRST migration');
  assert.equal(harness.mock.state.tables.size, 0, 'nothing may be created on the target');
  assert.ok(failedChecks().some((r) => r.label.includes('stock movement products belong to the movement household')));
  assert.ok(failedChecks().some((r) => r.label.includes('shopping line products belong to the shopping line household')));
});

test('R2A-01: fixture insertion uses the same dataset as integrity validation', async () => {
  // An integrity-valid fixture override must be the dataset actually inserted
  // (insertFixtures reads the same seam as checkFixtureIntegrity).
  const harness = upgradeHarness();
  useMocks(harness);
  const overridden = corruptedFixtures((f) => {
    f.shopping_lines[0].name = 'R2A-OVERRIDE-NAME';
  });
  configureSeams({ fixtures: overridden });
  const capture = captureConsole();
  await capture.run(() =>
    coreUpgradeScenario({
      client: harness.mock.client,
      migrateFn: (db, config) => realMigrate(db, config),
    }));
  const inserted = harness.mock.state.rows.shopping_lines.find((r) => r.id === SHOP.A_FILTER_LINE);
  assert.ok(inserted, 'the overridden line must have been inserted');
  assert.equal(inserted.name, 'R2A-OVERRIDE-NAME',
    'inserted rows must come from the validated seam dataset, not module FIXTURES');
});

// ---------------------------------------------------------------------------
// R2A-02 — Lossless PostgreSQL timestamp capture/comparison
//
// The installed pg driver parses PostgreSQL OID 1114 (timestamp without time
// zone) into JavaScript Date values with MILLISECOND precision: the Codex
// reproduction showed 2026-01-01 12:00:00.123001 and .123999 collapsing to
// one Date. The production capture queries therefore format every timestamp
// column server-side with to_char(col, 'YYYY-MM-DD HH24:MI:SS.US'); these
// tests exercise that ACTUAL capture/comparison path (the mock emulates the
// exact to_char formatting; live PostgreSQL confirmation is a WP2B-2 item).
// ---------------------------------------------------------------------------

test('R2A-02: capture queries wrap exactly the timestamp columns in to_char', () => {
  for (const table of FIXTURE_INSERT_ORDER) {
    const ts = new Set(TIMESTAMP_COLUMNS[table] ?? []);
    const exprs = captureColumnExpressions(table, BASELINE_COLUMNS[table]);
    assert.equal(exprs.length, BASELINE_COLUMNS[table].length, 'explicit column ordering preserved');
    for (const expr of exprs) {
      const m = expr.match(/^to_char\("([a-z_]+)", '([^']+)'\) AS "([a-z_]+)"$/);
      if (m) {
        assert.equal(m[1], m[3], 'the alias preserves the column name');
        assert.ok(ts.has(m[1]), `only timestamp columns are wrapped: ${table}.${m[1]}`);
        assert.equal(m[2], 'YYYY-MM-DD HH24:MI:SS.US');
      } else {
        assert.ok(!ts.has(expr.replace(/"/g, '')), `non-timestamp columns stay verbatim: ${expr}`);
      }
    }
  }
});

test('R2A-02: microsecond-distinct timestamps remain distinct through the production capture path', async () => {
  const harness = upgradeHarness();
  useMocks(harness);
  // Codex reproduction values: these two timestamps become IDENTICAL
  // JavaScript Date values under the pg OID 1114 parser, but must remain
  // distinct six-decimal strings through the capture path.
  const fixtures = corruptedFixtures((f) => {
    f.households[0].created_at = '2026-01-01 12:00:00.123001';
    f.households[1].created_at = '2026-01-01 12:00:00.123999';
    // Zero fractional seconds and an identical-microsecond pair:
    f.products[0].created_at = '2026-01-01 12:00:00';
    f.products[1].created_at = '2026-01-01 12:00:00.123456';
    f.products[2].created_at = '2026-01-01 12:00:00.123456';
  });
  configureSeams({ fixtures });
  const capture = captureConsole();
  const result = await capture.run(() =>
    coreUpgradeScenario({
      client: harness.mock.client,
      migrateFn: (db, config) => realMigrate(db, config),
    }));

  const createdIdx = BASELINE_COLUMNS.households.indexOf('created_at');
  const a = result.before.households[0][createdIdx];
  const b = result.before.households[1][createdIdx];
  assert.equal(a, '2026-01-01 12:00:00.123001');
  assert.equal(b, '2026-01-01 12:00:00.123999');
  assert.notEqual(a, b, 'microsecond-distinct timestamps must remain distinct');
  // After the upgrade the same representation is used on both sides.
  assert.equal(result.after.households[0][createdIdx], a);
  assert.equal(result.after.households[1][createdIdx], b);
  assert.deepEqual(result.before, result.after, 'no spurious change is introduced');

  // Zero fractional seconds gain exactly six decimal places.
  const productIdx = BASELINE_COLUMNS.products.indexOf('created_at');
  assert.equal(result.before.products[0][productIdx], '2026-01-01 12:00:00.000000');
  // Identical microsecond values capture identically.
  assert.equal(result.before.products[1][productIdx], result.before.products[2][productIdx]);
  assert.equal(result.before.products[1][productIdx], '2026-01-01 12:00:00.123456');

  // SQL NULL stays SQL NULL (never conflated with missing or zeroed values).
  const lastMovementIdx = BASELINE_COLUMNS.stock_balances.indexOf('last_movement_at');
  const nullBalance = result.before.stock_balances.find((r) => r[0] === BAL.A_FILTER_TRUCK);
  assert.equal(nullBalance[lastMovementIdx], null);
  // Missing fields stay distinguishable from SQL NULL at the normalization layer.
  assert.equal(normalizeValue(undefined), '<<missing-field>>');
  assert.equal(normalizeValue(null), null);
});

test('R2A-02: microsecond-only change between legacy-preservation captures fails the gate', async () => {
  const harness = upgradeHarness();
  useMocks(harness);
  const fixtures = corruptedFixtures((f) => {
    f.households[0].created_at = '2026-01-01 12:00:00.123001';
    f.households[1].created_at = '2026-01-01 12:00:00.123999';
  });
  configureSeams({ fixtures });
  let migrateCalls = 0;
  const capture = captureConsole();
  await capture.run(async () => {
    await assert.rejects(
      () => coreUpgradeScenario({
        client: harness.mock.client,
        migrateFn: async (db, config) => {
          migrateCalls += 1;
          const result = await realMigrate(db, config);
          if (migrateCalls === 2) {
            // A microsecond-only change during the upgrade phase. Under the
            // old Date-based comparison (.123001 vs .123999) this was
            // INVISIBLE; the to_char capture path must detect it.
            harness.mock.state.rows.households[0].created_at = '2026-01-01 12:00:00.123999';
          }
          return result;
        },
      }),
      (err) => err.name === 'VerificationGateError',
    );
  });
  assert.equal(migrateCalls, 2, 'the gate must stop execution before the repeatability migration');
  assert.ok(failedChecks().some((r) => r.label === 'data preserved: households'),
    'the microsecond-only change must fail the households preservation check');
});

test('R2A-02: microsecond-only change during repeatability exits 1', async () => {
  const harness = upgradeHarness();
  let migrateCalls = 0;
  configureSeams({
    poolFactory: () => harness.pool,
    evidenceDir: null,
    migrateFn: async (db, config) => {
      migrateCalls += 1;
      const result = await realMigrate(db, config);
      if (migrateCalls === 3) {
        harness.mock.state.rows.households[0].created_at = '2026-01-01 12:00:00.999999';
      }
      return result;
    },
  });
  const capture = captureConsole();
  const exitCode = await capture.run(() => executeUpgradeCommand('all'));
  assert.equal(exitCode, 1, 'a microsecond-only change during repeatability must fail');
  assert.equal(migrateCalls, 3);
  assert.ok(capture.lines.some((l) => l.includes('RESULT: FAIL')));
});

// ---------------------------------------------------------------------------
// R2A-03 — Candidate catalog metadata verification
// ---------------------------------------------------------------------------

function corruptCatalogColumn(rows, table, column, patch) {
  return rows.map((r) => (r.table_name === table && r.column_name === column ? { ...r, ...patch } : r));
}

function goodCatalogSnap() {
  return {
    tables: EXPECTED_TABLES,
    columns: [...baselineColumnRows(), ...ADDITIVE_COLUMN_ROWS],
    foreignKeys: happyFkRows(),
    indexes: happyIndexRows(),
    history: [],
  };
}

function failedMetadataLabels(snap) {
  return checkCandidateCatalogMetadata(snap).filter((r) => !r.ok).map((r) => r.label);
}

test('R2A-03: the actual-shape catalog snapshot passes every metadata check', () => {
  assert.deepEqual(failedMetadataLabels(goodCatalogSnap()), []);
});

test('R2A-03: incorrect additive type, varchar length, default and nullability are detected', () => {
  // Incorrect additive column type (interval_days integer -> bigint).
  let snap = { ...goodCatalogSnap(), columns: corruptCatalogColumn(
    goodCatalogSnap().columns, 'recurring_tasks', 'interval_days', { data_type: 'bigint' }) };
  assert.ok(failedMetadataLabels(snap).some((l) => l === 'catalog metadata: recurring_tasks.interval_days'));

  // Incorrect varchar length (start_mode varchar(20) -> varchar(10)).
  snap = { ...goodCatalogSnap(), columns: corruptCatalogColumn(
    goodCatalogSnap().columns, 'recurring_tasks', 'start_mode', { character_maximum_length: 10 }) };
  assert.ok(failedMetadataLabels(snap).some((l) => l === 'catalog metadata: recurring_tasks.start_mode'));

  // Incorrect additive defaults (threshold 0 -> 9; start_mode default removed).
  snap = { ...goodCatalogSnap(), columns: corruptCatalogColumn(
    corruptCatalogColumn(goodCatalogSnap().columns, 'stock_balances', 'threshold', { column_default: '9' }),
    'recurring_tasks', 'start_mode', { column_default: null }) };
  let labels = failedMetadataLabels(snap);
  assert.ok(labels.some((l) => l === 'catalog metadata: stock_balances.threshold'));
  assert.ok(labels.some((l) => l === 'catalog metadata: recurring_tasks.start_mode'));

  // Incorrect nullability (start_date nullable -> NOT NULL).
  snap = { ...goodCatalogSnap(), columns: corruptCatalogColumn(
    goodCatalogSnap().columns, 'recurring_tasks', 'start_date', { is_nullable: 'NO' }) };
  assert.ok(failedMetadataLabels(snap).some((l) => l === 'catalog metadata: recurring_tasks.start_date'));
});

test('R2A-03: missing AND unexpected columns are detected even with an unchanged count', () => {
  // Rename one baseline column identity: the total count stays 71.
  const snap = {
    ...goodCatalogSnap(),
    columns: goodCatalogSnap().columns.map((r) =>
      r.table_name === 'households' && r.column_name === 'timezone'
        ? { ...r, column_name: 'unexpected_col' }
        : r),
  };
  assert.equal(snap.columns.length, 71, 'the count is unchanged');
  assert.ok(checkCatalogCounts(snap).every((r) => r.ok), 'the count-only check cannot see this');
  assert.ok(failedMetadataLabels(snap).some((l) => l.startsWith('catalog metadata: exact 71-column identity set')));
});

test('R2A-03: premature occurrence household_id default / NOT NULL are rejected', () => {
  // 0002/0003 are NOT implemented here: household_id must stay nullable with
  // no default and no premature household foreign key.
  let snap = { ...goodCatalogSnap(), columns: corruptCatalogColumn(
    goodCatalogSnap().columns, 'task_occurrences', 'household_id',
    { column_default: "'aaaaaaaa-0000-4000-8000-000000000001'::uuid" }) };
  assert.ok(failedMetadataLabels(snap).some((l) => l === 'catalog metadata: task_occurrences.household_id'));

  snap = { ...goodCatalogSnap(), columns: corruptCatalogColumn(
    goodCatalogSnap().columns, 'task_occurrences', 'household_id', { is_nullable: 'NO' }) };
  assert.ok(failedMetadataLabels(snap).some((l) => l === 'catalog metadata: task_occurrences.household_id'));

  snap = {
    ...goodCatalogSnap(),
    foreignKeys: [...happyFkRows(), {
      conname: 'task_occurrences_household_id_households_id_fk',
      source_table: 'task_occurrences', target_table: 'households', confdeltype: 'c',
    }],
  };
  assert.ok(failedMetadataLabels(snap).some(
    (l) => l.includes('no premature household foreign key')));
  assert.ok(checkCatalogCounts(snap).some((r) => !r.ok), 'the FK set check also rejects it');
});

test('R2A-03: shortened legacy frequency and wrong/missing index associations are rejected', () => {
  // Legacy frequency shortened to varchar(20).
  let snap = { ...goodCatalogSnap(), columns: corruptCatalogColumn(
    goodCatalogSnap().columns, 'recurring_tasks', 'frequency', { character_maximum_length: 20 }) };
  assert.ok(failedMetadataLabels(snap).some(
    (l) => l.includes('recurring_tasks.frequency remains character varying(50)')));

  // A matching index name on the WRONG table must not be accepted.
  snap = {
    ...goodCatalogSnap(),
    indexes: goodCatalogSnap().indexes.map((r) =>
      r.indexname === 'households_name_idx' ? { ...r, tablename: 'products' } : r),
  };
  assert.ok(failedMetadataLabels(snap).some(
    (l) => l.includes('every expected explicit index is associated with its table')));

  // A missing expected index is rejected.
  snap = {
    ...goodCatalogSnap(),
    indexes: goodCatalogSnap().indexes.filter((r) => r.indexname !== 'task_occurrences_household_idx'),
  };
  assert.ok(failedMetadataLabels(snap).some(
    (l) => l.includes('every expected explicit index is associated with its table')));
});

test('R2A-03: a missing expected foreign key is rejected', () => {
  const snap = {
    ...goodCatalogSnap(),
    foreignKeys: happyFkRows().filter(
      (r) => r.conname !== 'task_occurrences_task_id_recurring_tasks_id_fk'),
  };
  assert.ok(checkCatalogCounts(snap).some((r) => !r.ok && r.label.includes('foreign keys')));
});

test('R2A-03: failed candidate catalog checks stop execution before the repeatability migration', async () => {
  // Incorrect additive default in the live catalog snapshot.
  const harness = upgradeHarness({
    corruptCatalog: {
      columns: (rows) => corruptCatalogColumn(rows, 'stock_balances', 'threshold', { column_default: '9' }),
    },
  });
  useMocks(harness);
  let migrateCalls = 0;
  const capture = captureConsole();
  await capture.run(async () => {
    await assert.rejects(
      () => coreUpgradeScenario({
        client: harness.mock.client,
        migrateFn: async (db, config) => { migrateCalls += 1; return realMigrate(db, config); },
      }),
      (err) => err.name === 'VerificationGateError',
    );
  });
  assert.equal(migrateCalls, 2, 'a failed catalog check must stop before the repeatability migration');
  assert.ok(failedChecks().some((r) => r.label === 'catalog metadata: stock_balances.threshold'));

  // An index associated with the wrong table also stops the workflow.
  const harness2 = upgradeHarness({
    corruptCatalog: {
      indexes: (rows) => rows.map((r) =>
        r.indexname === 'households_name_idx' ? { ...r, tablename: 'products' } : r),
    },
  });
  useMocks(harness2);
  let migrateCalls2 = 0;
  const capture2 = captureConsole();
  await capture2.run(async () => {
    await assert.rejects(
      () => coreUpgradeScenario({
        client: harness2.mock.client,
        migrateFn: async (db, config) => { migrateCalls2 += 1; return realMigrate(db, config); },
      }),
      (err) => err.name === 'VerificationGateError',
    );
  });
  assert.equal(migrateCalls2, 2);
  assert.ok(failedChecks().some((r) => r.label.includes('index is associated with its table')));
});