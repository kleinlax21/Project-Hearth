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
  withUpgradeClient,
  normalizeValue,
  normalizeRow,
  compareCaptured,
  checkOccurrenceHouseholdIdsNull,
  checkOwnershipDerivation,
  checkRecurringTaskAdditiveDefaults,
  checkStockBalanceThresholds,
  checkHistoryAfterUpgrade,
  checkCatalogCounts,
} from '../run-upgrade-verification.mjs';
import {
  checkFixtureIntegrity,
  FIXTURES,
  FIXTURE_INSERT_ORDER,
  FIXTURE_ROW_COUNTS,
  BASELINE_COLUMNS,
  HOUSEHOLD_A,
  HOUSEHOLD_B,
} from '../fixtures.mjs';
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

// Additive 0001 columns absent from the baseline schema, with the defaults
// PostgreSQL would apply to pre-existing rows.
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

const ADDITIVE_COLUMN_ROWS = [
  ['recurring_tasks', 'interval_days'],
  ['recurring_tasks', 'start_mode'],
  ['recurring_tasks', 'start_date'],
  ['recurring_tasks', 'supply_product_id'],
  ['recurring_tasks', 'supply_location_id'],
  ['recurring_tasks', 'supply_quantity'],
  ['stock_balances', 'threshold'],
  ['task_occurrences', 'household_id'],
].map(([table_name, column_name]) => ({
  table_name,
  column_name,
  data_type: 'integer',
  character_maximum_length: null,
  column_default: null,
  is_nullable: 'YES',
}));

function baselineColumnRows() {
  const rows = [];
  for (const table of FIXTURE_INSERT_ORDER) {
    for (const column of BASELINE_COLUMNS[table]) {
      rows.push({
        table_name: table,
        column_name: column,
        data_type: 'text',
        character_maximum_length: null,
        column_default: null,
        is_nullable: 'YES',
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

function upgradeMock(options = {}) {
  const {
    identity = {},
    seedTables = [],
    seedHistory = [],
    seedHistoryTable = false,
    failInsertTable = null,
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
        return {
          rows: state.upgraded
            ? [...baselineColumnRows(), ...ADDITIVE_COLUMN_ROWS]
            : baselineColumnRows(),
        };
      }
      if (lower.includes('pg_constraint')) {
        return { rows: happyFkRows() };
      }
      if (lower.includes('pg_indexes')) {
        return { rows: happyIndexRows() };
      }
      // Fixture count verification.
      if (lower.includes('count(*)')) {
        const m = lower.match(/from ([a-z_]+)/);
        return { rows: [{ count: (state.rows[m[1]] ?? []).length }] };
      }
      // Ownership derivation JOIN (occurrences -> tasks).
      if (lower.includes('from task_occurrences o')) {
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
      // Generic SELECT projection over stored fixture rows.
      const select = lower.match(/^select (.+?) from ([a-z_]+)(.*)$/i);
      if (select) {
        const [, collist, table, rest] = select;
        const stored = state.rows[table] ?? [];
        const cols = collist.split(',').map((c) => c.trim().replace(/"/g, ''));
        const rows = stored.map((r) => {
          const out = {};
          for (const c of cols) {
            out[c] = c in r ? r[c] : null;
            // Emulate ALTER TABLE ADD COLUMN ... DEFAULT for pre-existing rows.
            if (state.upgraded) {
              const defs = ADDITIVE_DEFAULTS[table] ?? {};
              if (defs[c] !== undefined && !(c in r)) out[c] = defs[c];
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
  const ok = checkOccurrenceHouseholdIdsNull([
    { id: 'o1', household_id: null },
    { id: 'o2', household_id: null },
  ]);
  assert.ok(ok.every((r) => r.ok));
  const bad = checkOccurrenceHouseholdIdsNull([{ id: 'o1', household_id: HOUSEHOLD_A }]);
  assert.equal(bad[0].ok, false);
  assert.match(bad[0].detail, /premature backfill/);
});

test('checkOwnershipDerivation requires both synthetic households', () => {
  const rows = [
    { occurrence_id: 'o1', task_id: 't1', occurrence_household_id: null, task_household_id: HOUSEHOLD_A },
    { occurrence_id: 'o2', task_id: 't2', occurrence_household_id: null, task_household_id: HOUSEHOLD_B },
  ];
  assert.ok(checkOwnershipDerivation(rows).every((r) => r.ok));

  const oneHousehold = checkOwnershipDerivation([rows[0]]);
  assert.equal(oneHousehold.find((r) => r.label.includes('both synthetic households')).ok, false);

  const empty = checkOwnershipDerivation([]);
  assert.ok(empty.every((r) => !r.ok));
});

test('checkRecurringTaskAdditiveDefaults enforces the 0001 defaults', () => {
  const good = {
    id: 't1', interval_days: 1, start_mode: 'date', start_date: null,
    supply_product_id: null, supply_location_id: null, supply_quantity: 1,
  };
  assert.ok(checkRecurringTaskAdditiveDefaults([good]).every((r) => r.ok));

  const bad = { ...good, interval_days: 7, start_mode: 'immediate' };
  assert.equal(checkRecurringTaskAdditiveDefaults([bad])[0].ok, false);
});

test('checkStockBalanceThresholds requires threshold 0 on existing rows', () => {
  assert.ok(checkStockBalanceThresholds([{ id: 'b1', threshold: 0 }, { id: 'b2', threshold: '0' }]).every((r) => r.ok));
  assert.equal(checkStockBalanceThresholds([{ id: 'b1', threshold: 5 }])[0].ok, false);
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