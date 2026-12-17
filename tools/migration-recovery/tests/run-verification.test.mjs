/**
 * Stage 2A.1B-WP2A-R1 — Regression tests for fail-closed control flow in
 * run-verification.mjs.
 *
 * These tests use MOCKED database connections and MOCKED migration execution
 * only. No live database is contacted; no Docker container is started,
 * stopped or modified; no real migration is executed.
 *
 * Run:  node --test tools/migration-recovery/tests/
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  coreScenarioA,
  coreScenarioC,
  runCombined,
  withClient,
  MandatoryPreconditionError,
  getCheckResults,
  clearCheckResults,
  EXPECTED_TABLES,
  EXPECTED_FOREIGN_KEYS,
  EXPECTED_INDEXES,
} from '../run-verification.mjs';

// Config-validation-only target used to exercise withClient's pool-factory
// injection. The target guard validates this URL string only; no connection
// is ever made while these tests run.
process.env.HEARTH_MIGRATION_TEST_URL =
  'postgresql://hearth:r1_mock_only@127.0.0.1:5434/hearth_migration_test';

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
// Mock infrastructure
// ---------------------------------------------------------------------------

/**
 * Fake pool: routes queries by substring match, mimicking pg's { rows } shape.
 */
function fakePool(matchers) {
  const queries = [];
  return {
    queries,
    async query(sql) {
      queries.push(sql);
      const m = matchers.find((x) => sql.includes(x.match));
      if (!m) throw new Error(`FakePool: no mock for query: ${sql}`);
      return { rows: typeof m.rows === 'function' ? m.rows() : m.rows };
    },
  };
}

const identityMatcher = (identity) => ({
  match: 'current_database',
  rows: [{ ...CORRECT_IDENTITY, ...identity }],
});
const regclassMatcher = (present) => ({
  match: 'to_regclass',
  rows: [{ reg: present ? '16385' : null }],
});
const historyMatcher = (rows) => ({ match: 'FROM drizzle.__drizzle_migrations', rows });
const columnsMatcher = (rows) => ({ match: 'information_schema.columns', rows });
const fkMatcher = (rows) => ({ match: 'pg_constraint', rows });
const indexMatcher = (rows) => ({ match: 'pg_indexes', rows });

// Happy-path catalog rows matching the runner's expectations.
function happyHistoryRows() {
  return journal.entries.map((e, i) => ({
    id: i + 1,
    hash: sha256(e.tag),
    created_at: e.when,
  }));
}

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

function happyMatchers(overrides = {}) {
  // tables may be a static list of names or a function returning the list
  // (used to simulate tables appearing only after migration execution).
  const tablesRows = typeof overrides.tables === 'function'
    ? () => overrides.tables().map((tablename) => ({ tablename }))
    : (overrides.tables ?? EXPECTED_TABLES).map((tablename) => ({ tablename }));
  return [
    identityMatcher(overrides.identity ?? {}),
    regclassMatcher(overrides.historyExists ?? false),
    { match: 'FROM pg_tables', rows: tablesRows },
    columnsMatcher(happyColumnRows()),
    fkMatcher(happyFkRows()),
    indexMatcher(happyIndexRows()),
    historyMatcher(overrides.history ?? happyHistoryRows()),
  ];
}

function happyPool(overrides = {}) {
  return fakePool(happyMatchers(overrides));
}

/**
 * Connection-management harness for R2 tests: exercises the REAL withClient
 * (connection checkout, release, pool shutdown ordering) with an injected
 * fake pool that hands out a tracking client. The fake pool's own query()
 * throws if any scenario code attempts pool-level dispatch, proving the
 * dedicated-client path is used.
 */
function connectionHarness(matchers) {
  const order = [];
  const base = fakePool(matchers);
  const client = {
    async query(sql) {
      order.push('client-query');
      return base.query(sql);
    },
    release() {
      order.push('client-release');
    },
  };
  const pool = {
    async connect() {
      order.push('connect');
      return client;
    },
    async end() {
      order.push('end');
    },
    async query() {
      order.push('pool-query');
      throw new Error('pool.query must not be used by scenario cores');
    },
  };
  return { pool, client, order, base };
}

function countingMigrate(onCall) {
  const state = { calls: 0 };
  state.fn = () => { state.calls++; if (onCall) onCall(); };
  return state;
}

function failedChecks() {
  return getCheckResults().filter((r) => !r.ok);
}

// ---------------------------------------------------------------------------
// Scenario A — mandatory identity preconditions block migration execution
// ---------------------------------------------------------------------------

test('incorrect database name blocks fresh installation before migration', async () => {
  clearCheckResults();
  const migrateState = countingMigrate();
  const client = happyPool({ identity: { db: 'hearth_dev' } });
  await assert.rejects(
    () => coreScenarioA({ client, migrateFn: migrateState.fn }),
    MandatoryPreconditionError,
  );
  assert.equal(migrateState.calls, 0, 'migration execution must never be called');
});

test('incorrect database user blocks fresh installation before migration', async () => {
  clearCheckResults();
  const migrateState = countingMigrate();
  const client = happyPool({ identity: { usr: 'postgres' } });
  await assert.rejects(
    () => coreScenarioA({ client, migrateFn: migrateState.fn }),
    MandatoryPreconditionError,
  );
  assert.equal(migrateState.calls, 0);
});

test('incorrect server port blocks fresh installation before migration', async () => {
  clearCheckResults();
  const migrateState = countingMigrate();
  const client = happyPool({ identity: { port: 5433 } });
  await assert.rejects(
    () => coreScenarioA({ client, migrateFn: migrateState.fn }),
    MandatoryPreconditionError,
  );
  assert.equal(migrateState.calls, 0);
});

test('incorrect PostgreSQL version blocks fresh installation before migration', async () => {
  clearCheckResults();
  const migrateState = countingMigrate();
  const client = happyPool({ identity: { version: 'PostgreSQL 15.4 on x86_64-pc-linux-musl' } });
  await assert.rejects(
    () => coreScenarioA({ client, migrateFn: migrateState.fn }),
    MandatoryPreconditionError,
  );
  assert.equal(migrateState.calls, 0);
});

// ---------------------------------------------------------------------------
// Scenario A — nonempty database blocks fresh installation
// ---------------------------------------------------------------------------

test('existing application tables block fresh installation', async () => {
  clearCheckResults();
  const migrateState = countingMigrate();
  const client = happyPool({ tables: ['households'] });
  await assert.rejects(
    () => coreScenarioA({ client, migrateFn: migrateState.fn }),
    MandatoryPreconditionError,
  );
  assert.equal(migrateState.calls, 0);
});

test('existing migration history blocks fresh installation', async () => {
  clearCheckResults();
  const migrateState = countingMigrate();
  const client = happyPool({ historyExists: true });
  await assert.rejects(
    () => coreScenarioA({ client, migrateFn: migrateState.fn }),
    MandatoryPreconditionError,
  );
  assert.equal(migrateState.calls, 0);
});

// ---------------------------------------------------------------------------
// Scenario C — mandatory history precondition blocks repeatability execution
// ---------------------------------------------------------------------------

test('missing repeatability history blocks migration execution', async () => {
  clearCheckResults();
  const migrateState = countingMigrate();
  const client = happyPool({ history: [] });
  await assert.rejects(
    () => coreScenarioC({ client, migrateFn: migrateState.fn }),
    MandatoryPreconditionError,
  );
  assert.equal(migrateState.calls, 0);
});

test('incorrect migration history hash blocks repeatability execution', async () => {
  clearCheckResults();
  const migrateState = countingMigrate();
  const bad = happyHistoryRows();
  bad[1].hash = 'deadbeef'.repeat(8);
  const client = happyPool({ history: bad });
  await assert.rejects(
    () => coreScenarioC({ client, migrateFn: migrateState.fn }),
    MandatoryPreconditionError,
  );
  assert.equal(migrateState.calls, 0);
});

test('incorrect migration history ordering blocks repeatability execution', async () => {
  clearCheckResults();
  const migrateState = countingMigrate();
  const bad = happyHistoryRows();
  // Swap created_at values so history order contradicts the journal.
  const tmp = bad[0].created_at;
  bad[0].created_at = bad[1].created_at;
  bad[1].created_at = tmp;
  const client = happyPool({ history: bad });
  await assert.rejects(
    () => coreScenarioC({ client, migrateFn: migrateState.fn }),
    MandatoryPreconditionError,
  );
  assert.equal(migrateState.calls, 0);
});

test('incorrect identity blocks repeatability execution', async () => {
  clearCheckResults();
  const migrateState = countingMigrate();
  const client = happyPool({ identity: { db: 'hearth_test' } });
  await assert.rejects(
    () => coreScenarioC({ client, migrateFn: migrateState.fn }),
    MandatoryPreconditionError,
  );
  assert.equal(migrateState.calls, 0);
});

// ---------------------------------------------------------------------------
// Combined execution stops after any failed scenario
// ---------------------------------------------------------------------------

test('combined execution stops after a throwing scenario', async () => {
  clearCheckResults();
  const calls = [];
  const result = await runCombined([
    ['step-1-throws', async () => { calls.push('step-1'); throw new Error('boom'); }],
    ['step-2', async () => { calls.push('step-2'); }],
    ['step-3', async () => { calls.push('step-3'); }],
  ]);
  assert.equal(result, false);
  assert.deepEqual(calls, ['step-1'], 'later steps must not run after a failure');
});

test('combined execution stops after a scenario with failed checks', async () => {
  clearCheckResults();
  const calls = [];
  // Scenario A whose post-execution catalog is wrong: preflight passes (empty
  // DB), migration is "applied", but catalog assertions fail (collected).
  const badPool = happyPool({ tables: [] }); // snapshot sees zero tables
  const result = await runCombined([
    ['scenario-A-bad-catalog', () => coreScenarioA({ client: badPool, migrateFn: () => { calls.push('A'); } })],
    ['scenario-C', () => { calls.push('C'); return Promise.resolve(); }],
  ]);
  assert.equal(result, false);
  assert.deepEqual(calls, ['A'], 'combined execution must stop after a failed scenario');
  assert.ok(failedChecks().length > 0, 'failed checks must be recorded');
});

test('combined execution completes when all scenarios pass', async () => {
  clearCheckResults();
  const calls = [];
  const result = await runCombined([
    ['ok-1', async () => { calls.push('ok-1'); }],
    ['ok-2', async () => { calls.push('ok-2'); }],
  ]);
  assert.equal(result, true);
  assert.deepEqual(calls, ['ok-1', 'ok-2']);
  assert.equal(failedChecks().length, 0);
});

// ---------------------------------------------------------------------------
// Successful valid preconditions allow migration execution
// ---------------------------------------------------------------------------

test('valid preconditions allow fresh installation migration execution', async () => {
  clearCheckResults();
  // Stateful mock: the database is empty before migration and gains the nine
  // application tables only when migration execution occurs — mirroring the
  // real fresh-install flow the runner must guard.
  let applied = false;
  const migrateState = countingMigrate(() => { applied = true; });
  const client = happyPool({ tables: () => (applied ? EXPECTED_TABLES : []) });
  const snap = await coreScenarioA({ client, migrateFn: migrateState.fn });
  assert.equal(migrateState.calls, 1, 'migration execution must run exactly once');
  assert.equal(failedChecks().length, 0, 'all post-execution assertions must pass');
  assert.deepEqual(snap.tables, [...EXPECTED_TABLES]);
});

test('valid preconditions allow repeatability migration execution', async () => {
  clearCheckResults();
  const migrateState = countingMigrate();
  const client = happyPool();
  const { before, after } = await coreScenarioC({ client, migrateFn: migrateState.fn });
  assert.equal(migrateState.calls, 1, 'second migration run must be invoked exactly once');
  assert.equal(failedChecks().length, 0, 'all post-execution comparisons must pass');
  assert.deepEqual(before.history, after.history);
});

// ---------------------------------------------------------------------------
// R2 — physical connection consistency (dedicated client checkout)
// ---------------------------------------------------------------------------

test('same checked-out client performs identity checks, preconditions and migration execution', async () => {
  clearCheckResults();
  let applied = false;
  const { pool, order, base } = connectionHarness(
    happyMatchers({ tables: () => (applied ? EXPECTED_TABLES : []) }),
  );
  let migrateCalls = 0;
  const snap = await withClient(
    (client) => coreScenarioA({
      client,
      migrateFn: () => { migrateCalls++; applied = true; },
    }),
    () => pool,
  );
  assert.equal(migrateCalls, 1);
  // Identity verification and all preflight queries ran through the
  // checked-out client, never through pool-level dispatch.
  assert.ok(base.queries.some((q) => q.includes('current_database')),
    'identity query must be issued on the checked-out client');
  assert.ok(!order.includes('pool-query'), 'pool.query must never be used');
  assert.equal(order[0], 'connect');
  assert.equal(failedChecks().length, 0);
  assert.deepEqual(snap.tables, [...EXPECTED_TABLES]);
});

test('migration execution does not receive the pool', async () => {
  clearCheckResults();
  let applied = false;
  const { pool, client, order } = connectionHarness(
    happyMatchers({ tables: () => (applied ? EXPECTED_TABLES : []) }),
  );
  let receivedDb;
  await withClient(
    (client) => coreScenarioA({
      client,
      migrateFn: (db) => { receivedDb = db; applied = true; },
    }),
    () => pool,
  );
  assert.ok(receivedDb, 'migration execution must receive a database instance');
  assert.notEqual(receivedDb, pool, 'migration execution must not receive the pool');
  assert.equal(typeof receivedDb.select, 'function', 'migration execution receives the client-bound drizzle instance');
  assert.equal(receivedDb.$client, client,
    'the underlying Drizzle client ($client) must be exactly the checked-out physical client');
  assert.notEqual(receivedDb.$client, pool, 'the underlying Drizzle client must not be the pool');
  assert.ok(!order.includes('pool-query'), 'pool.query must never be used');
});

test('client is released exactly once on success', async () => {
  clearCheckResults();
  let applied = false;
  const { pool, order } = connectionHarness(
    happyMatchers({ tables: () => (applied ? EXPECTED_TABLES : []) }),
  );
  await withClient(
    (client) => coreScenarioA({ client, migrateFn: () => { applied = true; } }),
    () => pool,
  );
  assert.equal(order.filter((e) => e === 'client-release').length, 1,
    'client released exactly once on success');
  assert.equal(order.filter((e) => e === 'end').length, 1);
});

test('client is released exactly once on failure', async () => {
  clearCheckResults();
  const { pool, order } = connectionHarness(happyMatchers({ identity: { db: 'hearth_dev' } }));
  await assert.rejects(
    () => withClient(
      (client) => coreScenarioA({ client, migrateFn: () => { throw new Error('migration must not run'); } }),
      () => pool,
    ),
    MandatoryPreconditionError,
  );
  assert.equal(order.filter((e) => e === 'client-release').length, 1,
    'client released exactly once on failure');
  assert.equal(order.filter((e) => e === 'end').length, 1);
});

test('pool shutdown occurs after client release', async () => {
  clearCheckResults();
  let applied = false;
  const { pool, order } = connectionHarness(
    happyMatchers({ tables: () => (applied ? EXPECTED_TABLES : []) }),
  );
  await withClient(
    (client) => coreScenarioA({ client, migrateFn: () => { applied = true; } }),
    () => pool,
  );
  assert.ok(order.includes('client-release'), 'client release recorded');
  assert.ok(order.includes('end'), 'pool shutdown recorded');
  assert.ok(order.indexOf('client-release') < order.indexOf('end'),
    'pool shutdown must follow client release');
});

// ---------------------------------------------------------------------------
// R2 — combined execution honors explicit false returns
// ---------------------------------------------------------------------------

test('explicit false stops combined execution', async () => {
  clearCheckResults();
  const calls = [];
  const result = await runCombined([
    ['false', () => false],
    ['next', () => { calls.push('next'); }],
  ]);
  assert.equal(result, false);
  assert.deepEqual(calls, [], 'later steps must not run after an explicit false');
});

test('Promise.resolve(false) stops combined execution', async () => {
  clearCheckResults();
  const calls = [];
  const result = await runCombined([
    ['false-promise', () => Promise.resolve(false)],
    ['next', () => { calls.push('next'); }],
  ]);
  assert.equal(result, false);
  assert.deepEqual(calls, [], 'later steps must not run after a resolved false');
});

test('successful undefined returns remain supported', async () => {
  clearCheckResults();
  const calls = [];
  const result = await runCombined([
    ['undefined-async', async () => { calls.push('undefined-async'); }],
    ['undefined-sync', () => { calls.push('undefined-sync'); }],
  ]);
  assert.equal(result, true);
  assert.deepEqual(calls, ['undefined-async', 'undefined-sync']);
});

// ---------------------------------------------------------------------------
// R3-02 — combined execution stops on ANY thrown/rejected value, regardless
// of the exception value's truthiness (null, undefined, false, 0, '')
// ---------------------------------------------------------------------------

const FALSY_THROWN = [
  ['null', null],
  ['undefined', undefined],
  ['false', false],
  ['zero', 0],
  ['empty string', ''],
];

for (const [label, value] of FALSY_THROWN) {
  test(`combined execution stops after a rejected ${label}`, async () => {
    clearCheckResults();
    const calls = [];
    const result = await runCombined([
      ['reject-falsy', () => Promise.reject(value)],
      ['later', () => { calls.push('later'); }],
    ]);
    assert.equal(result, false);
    assert.deepEqual(calls, [], `later steps must not run after a rejected ${label}`);
  });

  test(`combined execution stops after a thrown ${label}`, async () => {
    clearCheckResults();
    const calls = [];
    const result = await runCombined([
      ['throw-falsy', () => { throw value; }],
      ['later', () => { calls.push('later'); }],
    ]);
    assert.equal(result, false);
    assert.deepEqual(calls, [], `later steps must not run after a thrown ${label}`);
  });
}

// ---------------------------------------------------------------------------
// R3 — exact underlying Drizzle client identity (db.$client) for scenarios A
// and C: the Drizzle instance handed to migration execution must wrap exactly
// the physical client returned from the injected pool's connect().
// ---------------------------------------------------------------------------

test('scenario A migration execution receives the exact checked-out physical client', async () => {
  clearCheckResults();
  let applied = false;
  const { pool, client } = connectionHarness(
    happyMatchers({ tables: () => (applied ? EXPECTED_TABLES : []) }),
  );
  let receivedDb;
  await withClient(
    (c) => coreScenarioA({
      client: c,
      migrateFn: (db) => { receivedDb = db; applied = true; },
    }),
    () => pool,
  );
  assert.ok(receivedDb, 'migration execution must receive a database instance');
  assert.equal(receivedDb.$client, client,
    'the underlying Drizzle client must be exactly the checked-out physical client');
  assert.notEqual(receivedDb.$client, pool,
    'the underlying Drizzle client must not be the pool');
});

test('scenario C migration execution receives the exact checked-out physical client', async () => {
  clearCheckResults();
  const { pool, client } = connectionHarness(happyMatchers({ history: happyHistoryRows() }));
  let receivedDb;
  await withClient(
    (c) => coreScenarioC({
      client: c,
      migrateFn: (db) => { receivedDb = db; },
    }),
    () => pool,
  );
  assert.ok(receivedDb, 'migration execution must receive a database instance');
  assert.equal(receivedDb.$client, client,
    'the underlying Drizzle client must be exactly the checked-out physical client');
  assert.notEqual(receivedDb.$client, pool,
    'the underlying Drizzle client must not be the pool');
});

// ---------------------------------------------------------------------------
// R3 — connection lifecycle failure paths
// ---------------------------------------------------------------------------

test('client release and pool shutdown follow an exception during migration execution', async () => {
  clearCheckResults();
  const { pool, order } = connectionHarness(happyMatchers({ tables: () => [] }));
  await assert.rejects(
    () => withClient(
      (client) => coreScenarioA({
        client,
        migrateFn: () => { throw new Error('migration execution failed'); },
      }),
      () => pool,
    ),
    /migration execution failed/,
  );
  assert.equal(order.filter((e) => e === 'client-release').length, 1,
    'client released exactly once after a migration-execution exception');
  assert.equal(order.filter((e) => e === 'end').length, 1,
    'pool shut down exactly once after a migration-execution exception');
  assert.ok(order.indexOf('client-release') < order.indexOf('end'),
    'pool shutdown must follow client release');
});

test('pool shutdown when client checkout fails, without releasing an unacquired client', async () => {
  clearCheckResults();
  const order = [];
  const pool = {
    async connect() {
      order.push('connect-attempt');
      throw new Error('checkout failed');
    },
    async end() {
      order.push('end');
    },
    async query() {
      order.push('pool-query');
      throw new Error('pool.query must not be used');
    },
  };
  await assert.rejects(
    () => withClient(() => { order.push('fn-must-not-run'); }, () => pool),
    /checkout failed/,
  );
  assert.deepEqual(order, ['connect-attempt', 'end'],
    'a failed checkout must still shut the pool down and never release');
});