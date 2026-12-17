#!/usr/bin/env node
/**
 * Stage 2A.1B-WP2A — Isolated migration verification runner.
 *
 * Runs ONLY against the authorized disposable target validated by
 * target-guard.mjs (127.0.0.1:5434/hearth_migration_test, user hearth).
 * The runner fails closed: any validation error, connection failure, or
 * unexpected catalog state aborts with a non-zero exit code.
 *
 * Subcommands:
 *   target-protection  Scenario D — config-validation rejection matrix (no connections)
 *   preflight           read-only identity + empty-database check
 *   migrate             Scenario A — fresh install via Drizzle migrate() + catalog assertions
 *   repeat              Scenario C — second migrate() run; before/after catalog comparison
 *   inspect             catalog snapshot dump (read-only)
 *   all                 target-protection, then migrate, then repeat (D before A/C)
 *
 * The target URL is supplied exclusively via HEARTH_MIGRATION_TEST_URL.
 * Credentials are never printed.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import url from 'node:url';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { validateMigrationTestTarget, describeTarget } from './target-guard.mjs';
import { describeThrown, registerPasswordFromUrl } from './safe-report.mjs';

const HERE = path.dirname(url.fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.join(HERE, 'migrations');
const EVIDENCE_DIR = path.join(HERE, 'evidence');

const journal = JSON.parse(
  fs.readFileSync(path.join(MIGRATIONS_DIR, 'meta', '_journal.json'), 'utf8'),
);

// Expected application tables from the preserved Stage 1 baseline (0000).
export const EXPECTED_TABLES = [
  'households', 'locations', 'products', 'purchase_receipts',
  'recurring_tasks', 'shopping_lines', 'stock_balances',
  'stock_movements', 'task_occurrences',
].sort();

// Expected foreign keys: [name, source table, target table, delete rule].
// confdeltype: a = NO ACTION, c = CASCADE, n = SET NULL.
export const EXPECTED_FOREIGN_KEYS = [
  // Baseline (0000) — must remain intact.
  ['locations_household_id_households_id_fk', 'locations', 'households', 'c'],
  ['locations_parent_id_fk', 'locations', 'locations', 'a'],
  ['products_household_id_households_id_fk', 'products', 'households', 'c'],
  ['purchase_receipts_household_id_households_id_fk', 'purchase_receipts', 'households', 'c'],
  ['purchase_receipts_shopping_line_id_shopping_lines_id_fk', 'purchase_receipts', 'shopping_lines', 'c'],
  ['recurring_tasks_household_id_households_id_fk', 'recurring_tasks', 'households', 'c'],
  ['shopping_lines_household_id_households_id_fk', 'shopping_lines', 'households', 'c'],
  ['shopping_lines_product_id_products_id_fk', 'shopping_lines', 'products', 'n'],
  ['stock_balances_product_id_products_id_fk', 'stock_balances', 'products', 'c'],
  ['stock_balances_location_id_locations_id_fk', 'stock_balances', 'locations', 'c'],
  ['stock_movements_household_id_households_id_fk', 'stock_movements', 'households', 'c'],
  ['stock_movements_product_id_products_id_fk', 'stock_movements', 'products', 'c'],
  ['stock_movements_location_id_locations_id_fk', 'stock_movements', 'locations', 'n'],
  ['task_occurrences_task_id_recurring_tasks_id_fk', 'task_occurrences', 'recurring_tasks', 'c'],
  // Candidate 0001 — additive.
  ['recurring_tasks_supply_product_fk', 'recurring_tasks', 'products', 'n'],
  ['recurring_tasks_supply_location_fk', 'recurring_tasks', 'locations', 'n'],
].sort((a, b) => (a[0] < b[0] ? -1 : 1));

// Expected explicit indexes: 13 baseline (0000) + 1 candidate (0001).
// Primary-key indexes (pkey) are implicit and checked separately via tables.
export const EXPECTED_INDEXES = [
  'households_name_idx',
  'locations_household_idx',
  'products_household_idx',
  'products_barcode_idx',
  'purchase_receipts_household_idx',
  'recurring_tasks_household_idx',
  'shopping_lines_household_idx',
  'stock_balances_product_location',
  'stock_movements_household_idx',
  'stock_movements_product_idx',
  'stock_movements_operation_idx',
  'task_occurrences_task_idx',
  'task_occurrences_operation_idx',
  'task_occurrences_household_idx',
].sort();

const checkResults = [];
function check(label, ok, detail = '') {
  checkResults.push({ label, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
}

// --- Fail-closed control flow (Stage 2A.1B-WP2A-R1) -----------------------
//
// Two classes of checks exist:
//
// 1. MANDATORY SAFETY PRECONDITIONS (identity, empty-database, migration
//    history). These use mandatoryCheck(): the first failure throws
//    MandatoryPreconditionError and IMMEDIATELY prevents any subsequent
//    database mutation (migration execution is never reached).
//
// 2. POST-EXECUTION VERIFICATION ASSERTIONS (catalog shape after a migration
//    run). These use check(): failures are collected for reporting and drive
//    a non-zero exit, but do not need to abort the current scenario.
//
// Exported for the mocked regression tests in tests/.
export class MandatoryPreconditionError extends Error {
  constructor(checkLabel) {
    super(`Mandatory precondition failed: ${checkLabel}`);
    this.name = 'MandatoryPreconditionError';
    this.checkLabel = checkLabel;
  }
}

function mandatoryCheck(label, ok, detail = '') {
  check(label, ok, detail);
  if (!ok) {
    throw new MandatoryPreconditionError(label);
  }
}

export function getCheckResults() {
  return checkResults.map((r) => ({ ...r }));
}

export function clearCheckResults() {
  checkResults.length = 0;
}

function fileSha256(tag) {
  const buf = fs.readFileSync(path.join(MIGRATIONS_DIR, `${tag}.sql`));
  return crypto.createHash('sha256').update(buf.toString()).digest('hex');
}

function requireTargetUrl() {
  const candidate = process.env.HEARTH_MIGRATION_TEST_URL;
  const validated = validateMigrationTestTarget(candidate);
  // Stage 2A.1B-WP2B-1 (independent review finding): register the supplied
  // password for safe redaction so it can never appear in reported errors.
  registerPasswordFromUrl(candidate);
  return validated;
}

async function withPool(fn, poolFactory = seams.poolFactory) {
  const target = requireTargetUrl(); // fail closed on invalid/missing config
  const pool = poolFactory(target);
  try {
    return await fn(pool);
  } finally {
    await pool.end().catch(() => {});
  }
}

export function createMigrationPool(target) {
  return new pg.Pool({
    connectionString: target.url,
    max: 3,
    connectionTimeoutMillis: 5000,
    statement_timeout: 60000,
  });
}

// ---------------------------------------------------------------------------
// Injectable seams (Stage 2A.1B-WP2A-R3)
//
// These exist ONLY so the regression suite can exercise the REAL production
// command dispatch, result handling, connection management and scenario
// implementations without a live database or evidence writes. Defaults are
// the production behaviour; resetSeams() restores them.
// ---------------------------------------------------------------------------

const seams = {
  poolFactory: createMigrationPool,
  evidenceDir: EVIDENCE_DIR,
};

/** Override production seams (regression tests only). */
export function configureSeams(overrides) {
  Object.assign(seams, overrides);
}

/** Restore production seam defaults. */
export function resetSeams() {
  seams.poolFactory = createMigrationPool;
  seams.evidenceDir = EVIDENCE_DIR;
}

/**
 * Success contract (standalone and combined execution):
 *   - success:  a step returns undefined or true
 *   - failure:  a step returns explicit false, throws/rejects ANY value,
 *               or records failed verification checks
 * isFailure() is the single production predicate used by both executeCommand
 * (standalone dispatch) and runCombined; the entry point directly uses it.
 */
export function isFailure(result) {
  return result === false;
}

/**
 * Safe description of a thrown/rejected value.
 *
 * Stage 2A.1B-WP2B-1 (independent review finding): the previous local
 * implementation forwarded error.message without redaction; a synthetic
 * connection error containing a simulated PostgreSQL URL exposed its synthetic
 * password in output. Reporting now delegates to safe-report.mjs, which
 * redacts credential-bearing URLs and registered secret values.
 */
// describeThrown is imported from safe-report.mjs (see imports above).

/** Evidence writer honouring the injectable seam (null directory suppresses). */
function writeEvidence(filename, payload) {
  const dir = seams.evidenceDir;
  if (!dir) return; // suppressed (regression tests must never write evidence)
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, filename), JSON.stringify(payload, null, 2));
}

/**
 * Stage 2A.1B-WP2A-R2 — explicit physical-connection checkout.
 *
 * Sharing a pg.Pool does NOT guarantee connection identity: pool.query may
 * dispatch to any pooled connection. Mutating scenarios therefore acquire a
 * dedicated PoolClient via pool.connect() and use that SAME client for
 * identity verification, mandatory preconditions, migration execution
 * (drizzle(client)) and catalog inspection. The client is released in
 * finally, and the pool is shut down AFTER client release — including on
 * failure paths. max: 1 is deliberately NOT used as a substitute for this.
 *
 * poolFactory is injectable for mocked regression tests; production uses
 * createMigrationPool (real pg.Pool). No connection is made by this module
 * when tests supply a fake pool factory.
 */
export async function withClient(fn, poolFactory = seams.poolFactory) {
  const target = requireTargetUrl(); // fail closed on invalid/missing config
  const pool = poolFactory(target);
  let client = null;
  try {
    client = await pool.connect();
    return await fn(client, pool);
  } finally {
    if (client) {
      try {
        client.release();
      } catch {
        // A release error must not mask the primary failure; the pool is
        // still shut down below.
      }
    }
    // Pool shutdown occurs AFTER client release, including failure paths.
    await pool.end().catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// Catalog snapshot (read-only) and scenario assertions
// ---------------------------------------------------------------------------

async function snapshot(pool) {
  const tables = (await pool.query(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`,
  )).rows.map((r) => r.tablename);

  const columns = (await pool.query(
    `SELECT table_name, column_name, data_type, character_maximum_length,
            column_default, is_nullable
       FROM information_schema.columns
      WHERE table_schema = 'public'
      ORDER BY table_name, ordinal_position`,
  )).rows;

  const foreignKeys = (await pool.query(
    `SELECT con.conname, s.relname AS source_table, t.relname AS target_table,
            con.confdeltype
       FROM pg_constraint con
       JOIN pg_class s ON con.conrelid = s.oid
       JOIN pg_class t ON con.confrelid = t.oid
       JOIN pg_namespace ns ON con.connamespace = ns.oid
      WHERE ns.nspname = 'public' AND con.contype = 'f'
      ORDER BY con.conname`,
  )).rows;

  const indexes = (await pool.query(
    `SELECT indexname, tablename FROM pg_indexes
      WHERE schemaname = 'public' ORDER BY indexname`,
  )).rows;

  const history = (await pool.query(
    `SELECT id, hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id`,
  )).rows;

  return { tables, columns, foreignKeys, indexes, history };
}

function assertFreshInstall(snap) {
  // 1. Exactly the nine expected application tables exist (and nothing else).
  check('tables: exactly 9 expected application tables',
    JSON.stringify(snap.tables) === JSON.stringify(EXPECTED_TABLES),
    `found: ${snap.tables.join(', ') || '(none)'}`);

  // 2. Migration history: exactly two entries, correct order and hashes.
  const expectedHistory = journal.entries.map((e) => ({
    hash: fileSha256(e.tag),
    created_at: String(e.when),
  }));
  const actualHistory = snap.history.map((r) => ({
    hash: String(r.hash),
    created_at: String(r.created_at),
  }));
  check('history: exactly 2 entries', actualHistory.length === 2,
    `found ${actualHistory.length}`);
  check('history: created_at ordering matches journal (0000 then 0001)',
    JSON.stringify(actualHistory.map((h) => h.created_at)) ===
    JSON.stringify(expectedHistory.map((h) => h.created_at)),
    `journal when: ${expectedHistory.map((h) => h.created_at).join(', ')}`);
  check('history: recorded hashes match sha256 of migration SQL files',
    JSON.stringify(actualHistory.map((h) => h.hash)) ===
    JSON.stringify(expectedHistory.map((h) => h.hash)),
    'sha256 of 0000_mean_spectrum.sql and 0001_additive_stage2a.sql');

  // 3. Foreign keys: exact expected set, no duplicates, baseline intact.
  const actualFks = snap.foreignKeys
    .map((r) => [r.conname, r.source_table, r.target_table, r.confdeltype])
    .sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const missingFks = EXPECTED_FOREIGN_KEYS.filter(
    (e) => !actualFks.some((a) => a[0] === e[0] && a[1] === e[1] && a[2] === e[2] && a[3] === e[3]),
  );
  const extraFks = actualFks.filter(
    (a) => !EXPECTED_FOREIGN_KEYS.some((e) => e[0] === a[0]),
  );
  check('constraints: all 16 expected foreign keys present (14 baseline + 2 candidate)',
    missingFks.length === 0,
    missingFks.length ? `missing: ${missingFks.map((f) => f[0]).join(', ')}` : '');
  check('constraints: no unexpected or duplicate foreign keys',
    extraFks.length === 0 && new Set(actualFks.map((f) => f[0])).size === actualFks.length,
    extraFks.length ? `unexpected: ${extraFks.map((f) => f[0]).join(', ')}` : '');

  const ruleName = (r) => (r === 'n' ? 'SET NULL' : r === 'a' ? 'NO ACTION' : r === 'c' ? 'CASCADE' : r);
  for (const [name, src, tgt, rule] of [
    ['recurring_tasks_supply_product_fk', 'recurring_tasks', 'products', 'n'],
    ['recurring_tasks_supply_location_fk', 'recurring_tasks', 'locations', 'n'],
    ['locations_parent_id_fk', 'locations', 'locations', 'a'],
  ]) {
    const found = snap.foreignKeys.find((r) => r.conname === name);
    check(`constraint: ${name} (${src} -> ${tgt}, ON DELETE ${ruleName(rule)})`,
      !!found && found.source_table === src && found.target_table === tgt && found.confdeltype === rule,
      found ? `confdeltype=${found.confdeltype} (${ruleName(found.confdeltype)})` : 'absent');
  }

  // 4. Indexes: exact expected explicit set (13 baseline + 1 candidate).
  const actualIdx = snap.indexes
    .map((r) => r.indexname)
    .filter((n) => !n.endsWith('_pkey'))
    .sort();
  const missingIdx = EXPECTED_INDEXES.filter((n) => !actualIdx.includes(n));
  const extraIdx = actualIdx.filter((n) => !EXPECTED_INDEXES.includes(n));
  check('indexes: all 14 expected explicit indexes present',
    missingIdx.length === 0, missingIdx.length ? `missing: ${missingIdx.join(', ')}` : '');
  check('indexes: no unexpected or duplicate explicit indexes',
    extraIdx.length === 0 && new Set(actualIdx).size === actualIdx.length,
    extraIdx.length ? `unexpected: ${extraIdx.join(', ')}` : '');
  check('index: task_occurrences_household_idx exists',
    snap.indexes.some((r) => r.indexname === 'task_occurrences_household_idx'));

  // 5. Column-level expectations.
  const col = (table, name) =>
    snap.columns.find((c) => c.table_name === table && c.column_name === name);

  const it = col('recurring_tasks', 'interval_days');
  check('column: recurring_tasks.interval_days integer DEFAULT 1 NOT NULL',
    it && it.data_type === 'integer' && it.column_default === '1' && it.is_nullable === 'NO',
    it ? `${it.data_type} default=${it.column_default} nullable=${it.is_nullable}` : 'absent');

  const sm = col('recurring_tasks', 'start_mode');
  check("column: recurring_tasks.start_mode varchar(20) DEFAULT 'date' NOT NULL",
    sm && sm.data_type === 'character varying' && sm.character_maximum_length === 20 &&
    sm.column_default === "'date'::character varying" && sm.is_nullable === 'NO',
    sm ? `${sm.data_type}(${sm.character_maximum_length}) default=${sm.column_default} nullable=${sm.is_nullable}` : 'absent');

  const sd = col('recurring_tasks', 'start_date');
  check('column: recurring_tasks.start_date timestamp nullable, no default',
    sd && sd.data_type === 'timestamp without time zone' && sd.is_nullable === 'YES' &&
    sd.column_default === null,
    sd ? `${sd.data_type} nullable=${sd.is_nullable} default=${sd.column_default}` : 'absent');

  for (const name of ['supply_product_id', 'supply_location_id']) {
    const c = col('recurring_tasks', name);
    check(`column: recurring_tasks.${name} uuid nullable, no default`,
      c && c.data_type === 'uuid' && c.is_nullable === 'YES' && c.column_default === null,
      c ? `${c.data_type} nullable=${c.is_nullable} default=${c.column_default}` : 'absent');
  }

  const sq = col('recurring_tasks', 'supply_quantity');
  check('column: recurring_tasks.supply_quantity integer DEFAULT 1 NOT NULL',
    sq && sq.data_type === 'integer' && sq.column_default === '1' && sq.is_nullable === 'NO',
    sq ? `${sq.data_type} default=${sq.column_default} nullable=${sq.is_nullable}` : 'absent');

  const th = col('stock_balances', 'threshold');
  check('column: stock_balances.threshold integer DEFAULT 0 NOT NULL',
    th && th.data_type === 'integer' && th.column_default === '0' && th.is_nullable === 'NO',
    th ? `${th.data_type} default=${th.column_default} nullable=${th.is_nullable}` : 'absent');

  const ho = col('task_occurrences', 'household_id');
  check('column: task_occurrences.household_id uuid nullable, no placeholder default',
    ho && ho.data_type === 'uuid' && ho.is_nullable === 'YES' && ho.column_default === null,
    ho ? `${ho.data_type} nullable=${ho.is_nullable} default=${ho.column_default}` : 'absent');

  const fq = col('recurring_tasks', 'frequency');
  check('column: recurring_tasks.frequency remains varchar(50) NOT NULL',
    fq && fq.data_type === 'character varying' && fq.character_maximum_length === 50 &&
    fq.is_nullable === 'NO',
    fq ? `${fq.data_type}(${fq.character_maximum_length}) nullable=${fq.is_nullable}` : 'absent');

  for (const name of ['due_date', 'next_due_date', 'supply_requirement_id']) {
    const c = col('recurring_tasks', name);
    check(`legacy column preserved: recurring_tasks.${name}`, !!c,
      c ? `${c.data_type} nullable=${c.is_nullable}` : 'absent');
  }
}

// ---------------------------------------------------------------------------
// Scenario D — target protection (configuration validation only, no connects)
// ---------------------------------------------------------------------------

function scenarioD() {
  const cases = [
    ['reject port 5432 (dev)', 'postgresql://hearth:pw@127.0.0.1:5432/hearth_migration_test', 'UNEXPECTED_PORT'],
    ['reject port 5433 (test)', 'postgresql://hearth:pw@127.0.0.1:5433/hearth_migration_test', 'UNEXPECTED_PORT'],
    ['reject database hearth_dev', 'postgresql://hearth:pw@127.0.0.1:5434/hearth_dev', 'UNEXPECTED_DATABASE'],
    ['reject database hearth_test', 'postgresql://hearth:pw@127.0.0.1:5434/hearth_test', 'UNEXPECTED_DATABASE'],
    ['reject missing configuration', undefined, 'MISSING_CONFIG'],
    ['reject empty configuration', '', 'MISSING_CONFIG'],
    ['reject non-loopback host (LAN)', 'postgresql://hearth:pw@192.168.1.50:5434/hearth_migration_test', 'NON_LOOPBACK_HOST'],
    ['reject non-loopback host (name)', 'postgresql://hearth:pw@database.example.com:5434/hearth_migration_test', 'NON_LOOPBACK_HOST'],
    ['reject override param host', 'postgresql://hearth:pw@127.0.0.1:5434/hearth_migration_test?host=127.0.0.1:5432', 'OVERRIDE_PARAMS'],
    ['reject override param dbname', 'postgresql://hearth:pw@127.0.0.1:5434/hearth_migration_test?dbname=hearth_dev', 'OVERRIDE_PARAMS'],
    ['reject garbage string', 'not-a-url', 'INVALID_URL'],
    ['reject unexpected user', 'postgresql://postgres:pw@127.0.0.1:5434/hearth_migration_test', 'UNEXPECTED_USER'],
    ['reject missing password', 'postgresql://hearth@127.0.0.1:5434/hearth_migration_test', 'MISSING_PASSWORD'],
  ];

  const results = [];
  for (const [label, candidate, expectedReason] of cases) {
    let reason = null;
    try {
      validateMigrationTestTarget(candidate);
    } catch (err) {
      reason = err.reason;
    }
    const ok = reason === expectedReason;
    results.push({ label, expectedReason, actualReason: reason, ok });
    check(`Scenario D: ${label}`, ok, ok ? `rejected with ${reason}` : `expected ${expectedReason}, got ${reason}`);
  }

  // Positive control: the authorized target must validate.
  const authorized = `postgresql://hearth:${process.env.HEARTH_MIGRATION_TEST_PASSWORD ?? 'pw'}@127.0.0.1:5434/hearth_migration_test`;
  let positiveOk = false;
  let positiveDetail = 'validation did not throw';
  try {
    const t = validateMigrationTestTarget(authorized);
    positiveOk = t.database === 'hearth_migration_test' && t.port === '5434';
    if (!positiveOk) positiveDetail = 'validated descriptor mismatch';
  } catch (err) {
    positiveDetail = `unexpected rejection: ${err.reason}`;
  }
  check('Scenario D: authorized target validates', positiveOk, positiveDetail);
  results.push({ label: 'authorized target validates', ok: positiveOk });

  writeEvidence('wp2a-scenario-d-target-protection.json', {
    generatedAt: new Date().toISOString(),
    results,
  });
  return results.every((r) => r.ok);
}

// ---------------------------------------------------------------------------
// Mandatory safety preconditions (fail-closed)
//
// All mandatory checks run on the SAME dedicated connection (PoolClient)
// that the scenario later uses for migration execution, so identity
// verification cannot diverge from the mutating connection. A failure
// throws MandatoryPreconditionError and migration execution is never
// reached. (Stage 2A.1B-WP2A-R2: the executor argument is a checked-out
// client, not a shared pool.)
// ---------------------------------------------------------------------------

export async function identityChecks(pool) {
  const identity = (await pool.query(
    `SELECT current_database() AS db, current_user AS usr,
            inet_server_port() AS port, version() AS version`,
  )).rows[0];

  // MANDATORY: incorrect database identity prevents migration execution.
  mandatoryCheck('identity: connected database is hearth_migration_test',
    identity.db === 'hearth_migration_test', `current_database()=${identity.db}`);
  mandatoryCheck('identity: connected user is hearth',
    identity.usr === 'hearth', `current_user=${identity.usr}`);
  // inet_server_port() reports the server-side listen port INSIDE the
  // container (5432). The host-side mapping 127.0.0.1:5434 -> container
  // 5432 is verified separately via docker inspect (see evidence).
  mandatoryCheck('identity: server listen port is 5432 (container-internal; host mapping 5434->5432 verified via docker inspect)',
    String(identity.port) === '5432', `inet_server_port()=${identity.port}`);
  mandatoryCheck('identity: engine is PostgreSQL 16',
    /PostgreSQL 16\./.test(identity.version), identity.version.split(',')[0]);
}

export async function emptyDatabaseChecks(pool) {
  const publicTables = (await pool.query(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`,
  )).rows.map((r) => r.tablename);
  const historyExists = (await pool.query(
    `SELECT to_regclass('drizzle.__drizzle_migrations') AS reg`,
  )).rows[0].reg !== null;

  // MANDATORY: a nonempty database blocks fresh installation.
  mandatoryCheck('preflight: database is empty (no application tables, no migration history)',
    publicTables.length === 0 && !historyExists,
    publicTables.length > 0
      ? `public tables present: ${publicTables.join(', ')}`
      : historyExists
        ? 'drizzle.__drizzle_migrations already present'
        : '');
}

export async function preflight(pool) {
  await identityChecks(pool);
  await emptyDatabaseChecks(pool);
}

function historyPreconditionChecks(rows) {
  const expected = journal.entries.map((e) => ({
    hash: fileSha256(e.tag),
    created_at: String(e.when),
  }));
  const actual = rows.map((r) => ({
    hash: String(r.hash),
    created_at: String(r.created_at),
  }));

  // MANDATORY: incorrect migration history blocks repeatability execution.
  mandatoryCheck('Scenario C precondition: migration history has exactly 2 entries',
    actual.length === 2, `found ${actual.length}`);
  mandatoryCheck('Scenario C precondition: history ordering matches journal',
    JSON.stringify(actual.map((h) => h.created_at)) ===
    JSON.stringify(expected.map((h) => h.created_at)),
    `expected when values: ${expected.map((h) => h.created_at).join(', ')}`);
  mandatoryCheck('Scenario C precondition: history hashes match migration SQL files',
    JSON.stringify(actual.map((h) => h.hash)) ===
    JSON.stringify(expected.map((h) => h.hash)),
    'sha256 of 0000_mean_spectrum.sql and 0001_additive_stage2a.sql');
}

export async function repeatHistoryPrecondition(pool) {
  await identityChecks(pool);
  const rows = (await pool.query(
    `SELECT id, hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id`,
  )).rows;
  historyPreconditionChecks(rows);
}

// ---------------------------------------------------------------------------
// Scenario A — fresh installation via the installed Drizzle migrator
// ---------------------------------------------------------------------------

/**
 * Testable core: mandatory preflight runs on the SAME checked-out client that
 * executes the migration (drizzle(client)), so connection identity cannot
 * diverge. migrateFn is injected so regression tests can prove that migration
 * execution is never reached when a mandatory precondition fails, and that
 * migration execution receives the client-bound database, not the pool.
 */
export async function coreScenarioA({ client, migrateFn }) {
  await preflight(client); // MANDATORY — throws on failure; migration not reached
  const db = drizzle(client); // same physical connection as preflight
  await migrateFn(db, { migrationsFolder: MIGRATIONS_DIR });
  // Post-execution verification (collects failures for reporting).
  const snap = await snapshot(client);
  assertFreshInstall(snap);
  return snap;
}

async function scenarioA() {
  await withClient(async (client) => {
    console.log(`Target: ${describeTarget(process.env.HEARTH_MIGRATION_TEST_URL)}`);
    console.log(`Applying migrations from ${MIGRATIONS_DIR} via drizzle-orm migrate()`);
    const snap = await coreScenarioA({
      client,
      migrateFn: (db, config) => migrate(db, config),
    });
    writeEvidence('wp2a-scenario-a-fresh-install.json', {
      generatedAt: new Date().toISOString(),
      snapshot: snap,
    });
    if (seams.evidenceDir) {
      console.log('Evidence: tools/migration-recovery/evidence/wp2a-scenario-a-fresh-install.json');
    }
  });
}

// ---------------------------------------------------------------------------
// Scenario C — repeatability: second migrate() run, before/after comparison
// ---------------------------------------------------------------------------

/**
 * Testable core: the mandatory migration-history precondition (exactly two
 * entries, correct ordering, correct hashes) is verified on the SAME
 * checked-out client that executes the second migration run
 * (drizzle(client)). A failure throws MandatoryPreconditionError and
 * migration execution is never reached.
 */
export async function coreScenarioC({ client, migrateFn }) {
  await repeatHistoryPrecondition(client); // MANDATORY — throws on failure
  const before = await snapshot(client);

  // Post-execution verification (collects failures for reporting).
  let secondRunError = null;
  try {
    await migrateFn(drizzle(client), { migrationsFolder: MIGRATIONS_DIR });
  } catch (err) {
    secondRunError = err;
  }
  check('Scenario C: second migrate() run completes without errors',
    secondRunError === null, secondRunError ? describeThrown(secondRunError) : '');

  const after = await snapshot(client);
  check('Scenario C: migration history unchanged',
    JSON.stringify(before.history) === JSON.stringify(after.history),
    `rows before=${before.history.length}, after=${after.history.length}`);
  check('Scenario C: no duplicate migrations (history still exactly 2 rows)',
    after.history.length === 2, `rows: ${after.history.length}`);
  check('Scenario C: table set unchanged',
    JSON.stringify(before.tables) === JSON.stringify(after.tables));
  check('Scenario C: column metadata unchanged',
    JSON.stringify(before.columns) === JSON.stringify(after.columns));
  check('Scenario C: constraint metadata unchanged',
    JSON.stringify(before.foreignKeys) === JSON.stringify(after.foreignKeys));
  check('Scenario C: index metadata unchanged',
    JSON.stringify(before.indexes) === JSON.stringify(after.indexes));

  return { before, after };
}

async function scenarioC() {
  await withClient(async (client) => {
    const { before, after } = await coreScenarioC({
      client,
      migrateFn: (db, config) => migrate(db, config),
    });
    writeEvidence('wp2a-scenario-c-repeat.json', {
      generatedAt: new Date().toISOString(),
      before, after,
      identical: JSON.stringify(before) === JSON.stringify(after),
    });
    if (seams.evidenceDir) {
      console.log('Evidence: tools/migration-recovery/evidence/wp2a-scenario-c-repeat.json');
    }
  });
}

// ---------------------------------------------------------------------------
// CLI dispatcher
// ---------------------------------------------------------------------------

/**
 * Combined execution orchestrator: runs each step in order and STOPS
 * immediately when a step throws or rejects ANY value (Stage 2A.1B-WP2A-R3-02:
 * exception occurrence is tracked independently of the exception value's
 * truthiness — null, undefined, false, 0 and '' all stop execution), when a
 * step returns or resolves to explicit false, or when failed verification
 * checks were recorded. Successful steps returning undefined remain fully
 * supported.
 */
export async function runCombined(steps) {
  for (const [label, fn] of steps) {
    console.log(`=== ${label} ===`);
    const before = checkResults.length;
    let threw = false;
    let thrown;
    let returned;
    try {
      returned = await fn();
    } catch (err) {
      threw = true;
      thrown = err;
    }
    const failedHere = checkResults.slice(before).filter((r) => !r.ok).length;
    if (threw) {
      console.error(`FAIL-CLOSE in "${label}": ${describeThrown(thrown)}`);
    }
    if (!threw && isFailure(returned)) {
      console.error(`FAIL-CLOSE in "${label}": scenario returned explicit false`);
    }
    if (threw || isFailure(returned) || failedHere > 0) {
      console.error(`Combined execution stopped after "${label}".`);
      return false;
    }
  }
  return true;
}

/**
 * Real CLI command dispatch (Stage 2A.1B-WP2A-R3-01).
 *
 * Returns the process exit status instead of calling process.exit directly:
 *   0 — success; 1 — failure (throw/reject, explicit false, or failed
 *   recorded checks); 2 — invalid command.
 * main() is the only production caller; regression tests call executeCommand
 * directly with injected seams, so the tested path IS the shipped path.
 *
 * Success contract: standalone scenarios succeed by returning undefined or
 * true (see isFailure); only an explicit false fails them.
 */
export async function executeCommand(command = 'all') {
  let ok = true;
  try {
    switch (command) {
      case 'target-protection': ok = !isFailure(scenarioD()); break;
      case 'preflight':
        await withPool((pool) => preflight(pool));
        break;
      case 'migrate': ok = !isFailure(await scenarioA()); break;
      case 'assert-fresh':
        // Read-only: run the Scenario A catalog assertions against the current
        // database state without executing any migration.
        await withPool(async (pool) => {
          const snap = await snapshot(pool);
          assertFreshInstall(snap);
          writeEvidence('wp2a-scenario-a-fresh-install.json', {
            generatedAt: new Date().toISOString(),
            snapshot: snap,
          });
          if (seams.evidenceDir) {
            console.log('Evidence: tools/migration-recovery/evidence/wp2a-scenario-a-fresh-install.json');
          }
        });
        break;
      case 'repeat': ok = !isFailure(await scenarioC()); break;
      case 'inspect':
        await withPool(async (pool) => {
          const snap = await snapshot(pool);
          console.log(JSON.stringify(snap, null, 2));
        });
        break;
      case 'all':
        ok = await runCombined([
          ['Scenario D: target protection (config validation only)', scenarioD],
          ['Scenario A: fresh installation', scenarioA],
          ['Scenario C: repeatability', scenarioC],
        ]);
        break;
      default:
        console.error(`Unknown subcommand: ${command}`);
        return 2;
    }
  } catch (err) {
    console.error(`FAIL-CLOSE: ${describeThrown(err)}`);
    ok = false;
  }
  const failed = checkResults.filter((r) => !r.ok);
  console.log(`\nChecks: ${checkResults.length - failed.length} passed, ${failed.length} failed.`);
  if (!ok || failed.length > 0) {
    console.error('RESULT: FAIL');
    return 1;
  }
  console.log('RESULT: PASS');
  return 0;
}

async function main() {
  const exitCode = await executeCommand(process.argv[2] ?? 'all');
  if (exitCode !== 0) process.exit(exitCode);
}

// Only run the CLI when this module is the entry point; regression tests import
// the exported cores without triggering main().
const invokedAsMain = process.argv[1] &&
  import.meta.url === url.pathToFileURL(process.argv[1]).href;
if (invokedAsMain) {
  main();
}