/**
 * Stage 2A.1B-WP2A-R3 — R3-01 regression tests: real CLI command dispatch
 * (executeCommand) and result handling.
 *
 * These tests exercise the ACTUAL production dispatch, result handling,
 * connection management (withClient/withPool via injectable seams) and
 * scenario implementations — including REAL installed Drizzle migration
 * execution (drizzle-orm/node-postgres/migrator) against a mocked database
 * client. No live database is contacted; no Docker container is started,
 * stopped or modified; evidence writes are suppressed via the evidence seam
 * (null directory), so no evidence file is created or modified.
 *
 * Run:  node --test tools/migration-recovery/tests/cli-dispatch.test.mjs
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  executeCommand,
  isFailure,
  configureSeams,
  resetSeams,
  clearCheckResults,
  getCheckResults,
  EXPECTED_TABLES,
  EXPECTED_FOREIGN_KEYS,
  EXPECTED_INDEXES,
} from '../run-verification.mjs';

// Config-validation-only target: the guard validates this URL string only;
// every pool factory used below is mocked, so no connection is ever made.
process.env.HEARTH_MIGRATION_TEST_URL =
  'postgresql://hearth:r3_mock_only@127.0.0.1:5434/hearth_migration_test';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = path.join(HERE, '..', 'migrations');
const journal = JSON.parse(
  fs.readFileSync(path.join(MIGRATIONS, 'meta', '_journal.json'), 'utf8'),
);
const sha256 = (tag) =>
  crypto.createHash('sha256')
    .update(fs.readFileSync(path.join(MIGRATIONS, `${tag}.sql`)).toString())
    .digest('hex');

const CORRECT_IDENTITY = {
  db: 'hearth_migration_test',
  usr: 'hearth',
  port: 5432, // container-internal listen port
  version: 'PostgreSQL 16.16 on x86_64-pc-linux-musl',
};

// ---------------------------------------------------------------------------
// Drizzle-aware mock client
//
// The installed Drizzle node-postgres implementation (0.45.4) issues, during
// migrate(): CREATE SCHEMA, CREATE TABLE IF NOT EXISTS "drizzle".
// "__drizzle_migrations", a history SELECT ... ORDER BY created_at DESC
// LIMIT 1, begin/commit around each migration's statements, and a history
// INSERT with $1/$2 params (verified against node_modules source:
// pg-core/dialect.js migrate(), node-postgres/session.js, driver.js).
// client.query receives ({ text, ... }, params) from drizzle sessions.
// This mock reproduces just enough PostgreSQL behaviour for the REAL
// migrator to run: app tables appear only when the migration SQL creates
// them, history rows appear only when drizzle records them.
// ---------------------------------------------------------------------------

function happyColumnRows() {
  const rows = [];
  const add = (table_name, column_name, data_type, character_maximum_length, column_default, is_nullable) =>
    rows.push({ table_name, column_name, data_type, character_maximum_length, column_default, is_nullable });
  add('recurring_tasks', 'interval_days', 'integer', null, '1', 'NO');
  add('recurring_tasks', 'start_mode', 'character varying', 20, "'date'::character varying", 'NO');
  add('recurring_tasks', 'start_date', 'timestamp without time zone', null, null, 'YES');
  add('recurring_tasks', 'supply_product_id', 'uuid', null, null, 'YES');
  add('recurring_tasks', 'supply_location_id', 'uuid', null, null, 'YES');
  add('recurring_tasks', 'supply_quantity', 'integer', null, '1', 'NO');
  add('recurring_tasks', 'frequency', 'character varying', 50, null, 'NO');
  add('recurring_tasks', 'due_date', 'timestamp without time zone', null, null, 'YES');
  add('recurring_tasks', 'next_due_date', 'timestamp without time zone', null, null, 'YES');
  add('recurring_tasks', 'supply_requirement_id', 'uuid', null, null, 'YES');
  add('stock_balances', 'threshold', 'integer', null, '0', 'NO');
  add('task_occurrences', 'household_id', 'uuid', null, null, 'YES');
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
  return EXPECTED_INDEXES.map((indexname) => ({ indexname, tablename: tableFor(indexname) }));
}

function happyHistoryRows() {
  return journal.entries.map((e, i) => ({
    id: i + 1,
    hash: sha256(e.tag),
    created_at: e.when,
  }));
}

function drizzleMock(options = {}) {
  const {
    identity = {},
    seedHistory = [],
    seedTables = [],
    seedHistoryTable = false,
    tablesProvider = null, // override fn() -> string[] for pg_tables
  } = options;

  const state = {
    tables: new Set(seedTables),
    history: seedHistory.map((r) => ({ ...r })),
    historyTableExists: seedHistoryTable,
    queries: [],
  };

  const client = {
    async query(q, params) {
      const text = typeof q === 'string' ? q : q.text;
      state.queries.push(text);
      // Trim: readMigrationFiles splits on '--> statement-breakpoint', so
      // every statement after the first carries leading whitespace/newlines.
      // Real PostgreSQL ignores that; the mock must too.
      const lower = text.toLowerCase().trim();

      // Runner's history-table existence probe (its string literal contains
      // 'drizzle.__drizzle_migrations' — must be matched first).
      if (lower.includes('to_regclass')) {
        return { rows: [{ reg: state.historyTableExists ? '16385' : null }] };
      }
      // Drizzle migrator internal queries.
      if (lower.includes('__drizzle_migrations')) {
        if (lower.includes('insert into')) {
          state.history.push({
            id: state.history.length + 1,
            hash: String(params?.[0]),
            created_at: String(params?.[1]),
          });
          return { rows: [] };
        }
        if (lower.includes('create table')) {
          state.historyTableExists = true;
          return { rows: [] };
        }
        // History SELECT — honour asc/desc like PostgreSQL would.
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
        const names = tablesProvider ? tablesProvider() : [...state.tables].sort();
        return { rows: names.map((tablename) => ({ tablename })) };
      }
      if (lower.includes('information_schema.columns')) {
        // Candidate columns exist only once the migration created the tables.
        return { rows: state.tables.size >= 9 ? happyColumnRows() : [] };
      }
      if (lower.includes('pg_constraint')) {
        return { rows: happyFkRows() };
      }
      if (lower.includes('pg_indexes')) {
        return { rows: happyIndexRows() };
      }
      const createTable = lower.match(/^create table(?: if not exists)? "?([a-z_][a-z0-9_]*)"?\s*\(/);
      if (createTable) {
        state.tables.add(createTable[1]);
        return { rows: [] };
      }
      if (/^(alter table|create (?:unique )?index|begin|commit|rollback|savepoint|release savepoint)\b/.test(lower)) {
        return { rows: [] };
      }
      throw new Error(`DrizzleMock: unmocked query: ${text}`);
    },
    release() {
      state.released = true;
    },
  };

  return { client, state };
}

/** Fake pool handing out the mock client. pool.query delegates to the mock
 * (read-only subcommands preflight/inspect/assert-fresh legitimately dispatch
 * pool-level queries through withPool — existing production behaviour);
 * order tracking still proves the mutating scenarios never use it. */
function dispatchHarness(options = {}) {
  const mock = drizzleMock(options);
  const order = [];
  const pool = {
    async connect() {
      order.push('connect');
      return mock.client;
    },
    async end() {
      order.push('end');
    },
    async query(q, params) {
      order.push('pool-query');
      return mock.client.query(q, params);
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
// R3-01 — successful standalone commands report PASS and exit 0
// ---------------------------------------------------------------------------

test('standalone migrate: successful execution reports PASS and exit code 0', async () => {
  const harness = dispatchHarness(); // fresh, empty database
  useMocks(harness);
  const capture = captureConsole();
  const exitCode = await capture.run(() => executeCommand('migrate'));
  assert.equal(exitCode, 0, 'successful standalone migrate must exit 0');
  assert.ok(capture.lines.some((l) => l.includes('RESULT: PASS')), 'must report PASS');
  assert.ok(!capture.lines.some((l) => l.includes('RESULT: FAIL')), 'must not report FAIL');
  assert.equal(failedChecks().length, 0);
  assert.ok(getCheckResults().length > 0, 'verification checks must have run');
  // REAL installed Drizzle migrate() executed against the mock: both
  // migrations applied, history recorded with sha256 hashes, tables created.
  assert.equal(harness.mock.state.tables.size, 9, 'nine application tables created');
  assert.deepEqual(
    harness.mock.state.history.map((r) => r.hash),
    [sha256('0000_mean_spectrum'), sha256('0001_additive_stage2a')],
    'history hashes match migration SQL files in journal order',
  );
  assert.equal(harness.order.filter((e) => e === 'pool-query').length, 0,
    'pool-level dispatch never used');
});

test('standalone repeat: successful execution reports PASS and exit code 0', async () => {
  const harness = dispatchHarness({
    seedHistory: happyHistoryRows(),
    seedTables: EXPECTED_TABLES,
    seedHistoryTable: true,
  });
  useMocks(harness);
  const capture = captureConsole();
  const exitCode = await capture.run(() => executeCommand('repeat'));
  assert.equal(exitCode, 0, 'successful standalone repeat must exit 0');
  assert.ok(capture.lines.some((l) => l.includes('RESULT: PASS')), 'must report PASS');
  assert.ok(!capture.lines.some((l) => l.includes('RESULT: FAIL')), 'must not report FAIL');
  assert.equal(failedChecks().length, 0);
  // Repeatability: the second migrate() run applied nothing — history
  // remained exactly the two seeded rows (no duplicate inserts).
  assert.equal(harness.mock.state.history.length, 2);
  assert.deepEqual(
    harness.mock.state.history.map((r) => r.hash),
    [sha256('0000_mean_spectrum'), sha256('0001_additive_stage2a')],
  );
  assert.equal(harness.order.filter((e) => e === 'pool-query').length, 0);
});

// ---------------------------------------------------------------------------
// R3-01 — failure paths still exit non-zero
// ---------------------------------------------------------------------------

test('standalone explicit false is a failure under the production predicate', () => {
  // Only an EXPLICIT false is a failure under the production predicate.
  assert.equal(isFailure(false), true);
  assert.equal(isFailure(undefined), false);
  assert.equal(isFailure(true), false);
  assert.equal(isFailure(null), false);
  assert.equal(isFailure(0), false);
  assert.equal(isFailure(''), false);
});

test('standalone recorded failed checks report FAIL and exit code 1', async () => {
  // Migration "executes" but the post-execution catalog is wrong (no tables),
  // so verification checks fail even though the command completes.
  const harness = dispatchHarness({ tablesProvider: () => [] });
  useMocks(harness);
  const capture = captureConsole();
  const exitCode = await capture.run(() => executeCommand('migrate'));
  assert.equal(exitCode, 1, 'failed recorded checks must exit 1');
  assert.ok(capture.lines.some((l) => l.includes('RESULT: FAIL')), 'must report FAIL');
  assert.ok(failedChecks().length > 0, 'failed checks must be recorded');
});

test('standalone thrown/rejected failures report FAIL and exit code 1', async () => {
  // (a) client checkout rejection
  const harnessA = dispatchHarness();
  harnessA.pool.connect = async () => { throw new Error('checkout rejected'); };
  useMocks(harnessA);
  const captureA = captureConsole();
  const exitA = await captureA.run(() => executeCommand('migrate'));
  assert.equal(exitA, 1, 'rejected checkout must exit 1');
  assert.ok(captureA.lines.some((l) => l.includes('RESULT: FAIL')));
  assert.ok(captureA.lines.some((l) => l.includes('FAIL-CLOSE')));

  // (b) mandatory precondition failure (wrong database identity)
  clearCheckResults();
  const harnessB = dispatchHarness({ identity: { db: 'hearth_dev' } });
  useMocks(harnessB);
  const captureB = captureConsole();
  const exitB = await captureB.run(() => executeCommand('repeat'));
  assert.equal(exitB, 1, 'mandatory precondition failure must exit 1');
  assert.ok(captureB.lines.some((l) => l.includes('RESULT: FAIL')));
  assert.ok(captureB.lines.some((l) => l.includes('FAIL-CLOSE')));
});

test('invalid command exits with code 2', async () => {
  const capture = captureConsole();
  const exitCode = await capture.run(() => executeCommand('bogus-command'));
  assert.equal(exitCode, 2);
  assert.ok(capture.lines.some((l) => l.includes('Unknown subcommand')));
});

test('read-only preflight command succeeds and fails closed on bad identity', async () => {
  const good = dispatchHarness();
  useMocks(good);
  const captureGood = captureConsole();
  assert.equal(await captureGood.run(() => executeCommand('preflight')), 0);

  clearCheckResults();
  const bad = dispatchHarness({ identity: { usr: 'postgres' } });
  useMocks(bad);
  const captureBad = captureConsole();
  assert.equal(await captureBad.run(() => executeCommand('preflight')), 1);
});

// ---------------------------------------------------------------------------
// Combined execution through the real dispatch
// ---------------------------------------------------------------------------

test('combined all command succeeds end-to-end through real dispatch', async () => {
  const harness = dispatchHarness(); // fresh empty database
  useMocks(harness);
  const capture = captureConsole();
  const exitCode = await capture.run(() => executeCommand('all'));
  assert.equal(exitCode, 0, 'combined all must exit 0 when every scenario succeeds');
  assert.ok(capture.lines.some((l) => l.includes('RESULT: PASS')));
  assert.equal(failedChecks().length, 0);
  assert.ok(getCheckResults().length >= 14, 'Scenario D checks plus scenario checks recorded');
  // Scenario A migrated the fresh mock database; scenario C then observed the
  // stable state without adding history rows.
  assert.equal(harness.mock.state.tables.size, 9);
  assert.equal(harness.mock.state.history.length, 2);
});