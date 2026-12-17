/**
 * Stage 2A.1B-WP2B-1-R2B — mock-only hardening regression tests.
 *
 * Coverage (all against the ACTUAL production code paths):
 *   R2B-01 — the complete 17-column timestamp identity set is derived
 *            INDEPENDENTLY from the preserved 0000/0001 migration SQL and
 *            compared with the production fixtures.mjs TIMESTAMP_COLUMNS.
 *   R2B-02 — 13 credential cases (C1..C13): encoded vs decoded-once
 *            password registration, malformed-encoding rejection, thrown
 *            Error/string sanitisation, connection/migration failure paths,
 *            guard validation messages, console output of real dispatches.
 *   R2B-03 — 13 evidence cases (E1..E13): run-scoped evidence lifecycle
 *            (RUNNING -> PASS/FAIL), no-overwrite across runs, failed runs
 *            never masquerade as prior PASS, incomplete runs never PASS,
 *            precondition/init/persistence failures block migration and
 *            drive non-zero exit, payload redaction, production evidence
 *            untouched.
 *
 * Mock-only: no live database is contacted; no Docker container is started,
 * stopped or modified; no real migration runs against a real server. Every
 * test that needs an evidence root uses an fs.mkdtempSync temp directory;
 * the production evidence/ directory and the (never-created-by-tests)
 * evidence-wp2b/ root are asserted untouched in the after() hook.
 *
 * Run:  node --test tools/migration-recovery/tests/r2b-hardening.test.mjs
 */
import { test, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  executeUpgradeCommand,
  configureSeams,
  resetSeams,
  clearCheckResults,
  getCheckResults,
  APPROVED_MIGRATION_HASHES,
} from '../run-upgrade-verification.mjs';
import {
  checkFixtureIntegrity,
  FIXTURES,
  FIXTURE_INSERT_ORDER,
  FIXTURE_ROW_COUNTS,
  BASELINE_COLUMNS,
  TIMESTAMP_COLUMNS,
} from '../fixtures.mjs';
import {
  redactSensitive,
  describeThrown,
  registerPasswordFromUrl,
  registerSecret,
  clearRegisteredSecrets,
  getRegisteredSecretCount,
} from '../safe-report.mjs';
import {
  validateUpgradeTarget,
  upgradeConnectionProperties,
  describeUpgradeTarget,
} from '../upgrade-target-guard.mjs';
import {
  createUpgradeEvidenceRun,
  UpgradeEvidenceRun,
  EVIDENCE_SCHEMA_VERSION,
} from '../wp2b-evidence.mjs';
import { migrate as realMigrate } from 'drizzle-orm/node-postgres/migrator';
import {
  EXPECTED_TABLES,
  EXPECTED_FOREIGN_KEYS,
  EXPECTED_INDEXES,
} from '../run-verification.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = path.join(HERE, '..', 'migrations');
const PROD_EVIDENCE_DIR = path.join(HERE, '..', 'evidence');
const PROD_EVIDENCE_WP2B = path.join(HERE, '..', 'evidence-wp2b');

// R2B-02 credential fixture: the RAW form is what appears in the URL and what
// WHATWG URL.password returns (percent-ENCODED). The DECODED form is what
// decodeURIComponent produces EXACTLY ONCE — the value the installed
// pg-connection-string delivers to PostgreSQL.
const RAW_PASSWORD = 'r2b%40pw%2540x';
const DECODED_PASSWORD = 'r2b@pw%40x';
const MOCK_URL =
  `postgresql://hearth_upgrade_test:${RAW_PASSWORD}@127.0.0.1:5435/hearth_migration_upgrade_test`;
process.env.HEARTH_MIGRATION_UPGRADE_TEST_URL = MOCK_URL;
process.env.HEARTH_MIGRATION_UPGRADE_TEST_PASSWORD = RAW_PASSWORD;

const CORRECT_IDENTITY = {
  db: 'hearth_migration_upgrade_test',
  usr: 'hearth_upgrade_test',
  port: 5432, // container-internal listen port
  version: 'PostgreSQL 16.16 on x86_64-pc-linux-musl',
};
// ---------------------------------------------------------------------------
// Drizzle-aware mock client (same proven approach as upgrade-verification
// .test.mjs): the REAL installed Drizzle node-postgres migrator runs against
// this mock. No live database is contacted.
// ---------------------------------------------------------------------------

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
  const pkeyRows = EXPECTED_TABLES.map((tablename) => ({
    indexname: `${tablename}_pkey`,
    tablename,
  }));
  return [...EXPECTED_INDEXES.map((indexname) => ({ indexname, tablename: tableFor(indexname) })), ...pkeyRows];
}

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

const TO_CHAR_EXPR = /^to_char\("([a-z_]+)",\s*'[^']*'\)\s+as\s+"([a-z_]+)"$/;

function mockToCharTimestamp(value) {
  if (value === null || value === undefined) return null;
  const m = String(value).match(/^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})(?:\.(\d+))?$/);
  if (!m) return String(value);
  const frac = (m[2] ?? '').padEnd(6, '0').slice(0, 6);
  return `${m[1]}.${frac}`;
}
function makeMockClient(options = {}) {
  const {
    identity = {},
    seedTables = [],
    seedHistory = [],
    seedHistoryTable = false,
    failInsertTable = null,
    corruptCatalog = null,
  } = options;

  const state = {
    tables: new Set(seedTables),
    history: seedHistory.map((r) => ({ ...r })),
    historyTableExists: seedHistoryTable,
    rows: {},
    upgraded: false,
    queries: [],
    released: false,
  };

  const client = {
    async query(q, params) {
      const text = typeof q === 'string' ? q : q.text;
      state.queries.push(text);
      const lower = text.toLowerCase().trim();

      if (lower.includes('to_regclass')) {
        return { rows: [{ reg: state.historyTableExists ? '16385' : null }] };
      }
      if (lower === 'select 1') {
        return { rows: [{ '?column?': 1 }] };
      }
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
      if (lower.includes('count(*)')) {
        const m = lower.match(/from ([a-z_]+)/);
        return { rows: [{ count: (state.rows[m[1]] ?? []).length }] };
      }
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
        return { rows };
      }
      const createTable = lower.match(/^create table(?: if not exists)? "?([a-z_][a-z0-9_]*)"?\s*\(/);
      if (createTable) {
        state.tables.add(createTable[1]);
        return { rows: [] };
      }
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
function makeHarness(options = {}) {
  const mock = makeMockClient(options);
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

function tempRoot(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function readRunEvidence(root) {
  const runs = fs.readdirSync(root).sort();
  assert.equal(runs.length, 1, `expected exactly one run directory, found ${runs.length}`);
  const payload = JSON.parse(
    fs.readFileSync(path.join(root, runs[0], 'evidence.json'), 'utf8'),
  );
  return { runId: runs[0], payload };
}

function assertNoSecret(text, what) {
  assert.ok(!String(text).includes(RAW_PASSWORD), `${what}: encoded credential form leaked`);
  assert.ok(!String(text).includes(DECODED_PASSWORD), `${what}: decoded credential form leaked`);
}

// Production evidence snapshot (R2B-03 E9): tests must never touch it.
function snapshotEvidenceDir(dir) {
  const snap = {};
  if (!fs.existsSync(dir)) return snap;
  for (const name of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    if (fs.statSync(full).isFile()) {
      snap[name] = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
    }
  }
  return snap;
}
const PROD_EVIDENCE_SNAPSHOT = snapshotEvidenceDir(PROD_EVIDENCE_DIR);

beforeEach(() => {
  clearCheckResults();
  clearRegisteredSecrets();
});

afterEach(() => {
  resetSeams();
  clearCheckResults();
  clearRegisteredSecrets();
});

after(() => {
  // R2B-03 E9: the preserved production evidence directory is untouched and
  // no test ever creates the production evidence-wp2b/ root.
  assert.deepEqual(
    snapshotEvidenceDir(PROD_EVIDENCE_DIR),
    PROD_EVIDENCE_SNAPSHOT,
    'production evidence directory must remain untouched',
  );
  assert.ok(
    !fs.existsSync(PROD_EVIDENCE_WP2B),
    'tests must never create tools/migration-recovery/evidence-wp2b/',
  );
});
// ---------------------------------------------------------------------------
// R2B-01 — the 17-timestamp identity set, derived INDEPENDENTLY from the
// preserved 0000/0001 migration SQL
// ---------------------------------------------------------------------------

test('R2B-01: the production timestamp identity set matches an independent derivation from the preserved SQL', () => {
  const sql0000 = fs.readFileSync(path.join(MIGRATIONS, '0000_mean_spectrum.sql'), 'utf8');
  const sql0001 = fs.readFileSync(path.join(MIGRATIONS, '0001_additive_stage2a.sql'), 'utf8');

  // Independent derivation: CREATE TABLE column declarations of type
  // `timestamp` (without time zone) in 0000, plus the single ADD COLUMN
  // timestamp in 0001. The \b boundary excludes any timestamptz shape.
  const derived = {};
  for (const m of sql0000.matchAll(/CREATE TABLE "([a-z_]+)"\s*\(([\s\S]*?)\)\s*;/g)) {
    const [, table, body] = m;
    const cols = [...body.matchAll(/"([a-z_]+)"\s+timestamp\b/g)].map((c) => c[1]);
    if (cols.length > 0) derived[table] = cols;
  }
  for (const m of sql0001.matchAll(/ALTER TABLE "([a-z_]+)" ADD COLUMN "([a-z_]+)" timestamp\b/g)) {
    const [, table, col] = m;
    (derived[table] ??= []).push(col);
  }

  // The independently derived identity set has exactly 17 timestamp columns.
  const derivedTotal = Object.values(derived).reduce((sum, cols) => sum + cols.length, 0);
  assert.equal(derivedTotal, 17, 'the preserved SQL declares exactly 17 timestamp columns');
  assert.deepEqual(Object.keys(derived).sort(), Object.keys(TIMESTAMP_COLUMNS).sort());
  for (const table of FIXTURE_INSERT_ORDER) {
    assert.deepEqual(
      [...(derived[table] ?? [])].sort(),
      [...TIMESTAMP_COLUMNS[table]].sort(),
      `timestamp identity for ${table}`,
    );
  }
  // The R2B-01 correction itself: candidate 0001 start_date is covered.
  assert.ok(TIMESTAMP_COLUMNS.recurring_tasks.includes('start_date'),
    'recurring_tasks.start_date (0001) must be in the production timestamp set');
  // No timestamptz columns exist in the preserved SQL (all without time zone).
  assert.ok(!/timestamptz/.test(sql0000) && !/timestamptz/.test(sql0001),
    'the preserved SQL declares only timestamp without time zone');
  // Fixture integrity still validates cleanly against the preserved SQL shape.
  assert.equal(checkFixtureIntegrity().filter((r) => !r.ok).length, 0);
});

// ---------------------------------------------------------------------------
// R2B-02 — credential protection (13 cases, C1..C13)
// ---------------------------------------------------------------------------

test('R2B-02 C1: registerPasswordFromUrl registers the ENCODED password form (URL.password)', () => {
  registerPasswordFromUrl(MOCK_URL);
  assert.ok(getRegisteredSecretCount() >= 1, 'a secret was registered');
  const out = redactSensitive(`password=${RAW_PASSWORD}`);
  assert.ok(!out.includes(RAW_PASSWORD), 'the encoded form is redacted');
  assert.ok(out.includes('[REDACTED-SECRET]'));
});

test('R2B-02 C2: registerPasswordFromUrl registers the DECODED-ONCE form that PostgreSQL receives', () => {
  // Sanity: the fixture relationship itself — decoded exactly once differs
  // from the raw form, and a SECOND decode would change it again.
  assert.equal(decodeURIComponent(RAW_PASSWORD), DECODED_PASSWORD);
  assert.notEqual(decodeURIComponent(DECODED_PASSWORD), DECODED_PASSWORD);
  registerPasswordFromUrl(MOCK_URL);
  const out = redactSensitive(`password=${DECODED_PASSWORD}`);
  assert.ok(!out.includes(DECODED_PASSWORD), 'the decoded form is redacted');
  assert.ok(out.includes('[REDACTED-SECRET]'));
});

test('R2B-02 C3: malformed percent-encoding is never decoded, never reproduced, and never throws during registration', () => {
  const badUrl = 'postgresql://hearth_upgrade_test:%zz@127.0.0.1:5435/hearth_migration_upgrade_test';
  assert.doesNotThrow(() => registerPasswordFromUrl(badUrl));
  // The raw encoded fragment is registered as a secret (redacted); no
  // decoded variant can exist because decoding is refused.
  assert.ok(!redactSensitive('leak %zz here').includes('%zz'));
});

test('R2B-02 C4: describeThrown redacts the encoded credential form inside Error messages', () => {
  registerPasswordFromUrl(MOCK_URL);
  const err = new Error(
    `connection rejected for postgresql://hearth_upgrade_test:${RAW_PASSWORD}@127.0.0.1:5435/hearth_migration_upgrade_test`,
  );
  assertNoSecret(describeThrown(err), 'C4 describeThrown(Error)');
});

test('R2B-02 C5: describeThrown redacts the decoded credential form inside Error messages', () => {
  registerPasswordFromUrl(MOCK_URL);
  const err = new Error(`authentication failed for password ${DECODED_PASSWORD}`);
  assertNoSecret(describeThrown(err), 'C5 describeThrown(Error)');
});

test('R2B-02 C6: describeThrown redacts thrown strings, null, undefined and objects', () => {
  registerPasswordFromUrl(MOCK_URL);
  assertNoSecret(describeThrown(`raw failure ${RAW_PASSWORD} / ${DECODED_PASSWORD}`), 'C6 thrown string');
  assertNoSecret(describeThrown(null), 'C6 null');
  assertNoSecret(describeThrown(undefined), 'C6 undefined');
  assertNoSecret(describeThrown({ message: `nested ${DECODED_PASSWORD}` }), 'C6 object');
});
test('R2B-02 C7: upgradeConnectionProperties decodes validated URL credentials EXACTLY once', () => {
  const props = upgradeConnectionProperties(MOCK_URL);
  assert.equal(props.password, DECODED_PASSWORD, 'exactly one decode: what PostgreSQL expects');
  assert.notEqual(props.password, RAW_PASSWORD, 'never the raw encoded form');
  assert.notEqual(props.password, decodeURIComponent(DECODED_PASSWORD), 'never double-decoded');
  assert.equal(props.host, '127.0.0.1');
  assert.equal(props.port, 5435);
  assert.equal(props.user, 'hearth_upgrade_test');
  assert.equal(props.database, 'hearth_migration_upgrade_test');
});

test('R2B-02 C8: upgradeConnectionProperties rejects malformed percent-encoding without reproducing credential content', () => {
  const badUrl = 'postgresql://hearth_upgrade_test:%zz@127.0.0.1:5435/hearth_migration_upgrade_test';
  assert.throws(() => upgradeConnectionProperties(badUrl), (err) => {
    assert.equal(err.name, 'UpgradeTargetValidationError');
    assert.equal(err.reason, 'MALFORMED_CREDENTIAL_ENCODING');
    assert.ok(!err.message.includes('%zz'), 'no credential content is reproduced');
    return true;
  });
});

test('R2B-02 C9: a plain (unencoded) password passes through unchanged — no decode side effects', () => {
  const plainUrl = 'postgresql://hearth_upgrade_test:simplePw@127.0.0.1:5435/hearth_migration_upgrade_test';
  const props = upgradeConnectionProperties(plainUrl);
  assert.equal(props.password, 'simplePw');
  assert.equal(props.database, 'hearth_migration_upgrade_test');
});

test('R2B-02 C10: target-protection console output never contains either credential form', async () => {
  configureSeams({ evidenceDir: null });
  const capture = captureConsole();
  const exitCode = await capture.run(() => executeUpgradeCommand('target-protection'));
  assert.equal(exitCode, 0);
  for (const line of capture.lines) assertNoSecret(line, 'C10 target-protection console');
});

test('R2B-02 C11: a connection failure carrying both credential forms is sanitized in console and evidence', async () => {
  const root = tempRoot('r2b-c11-');
  try {
    configureSeams({
      poolFactory: () => {
        throw new Error(
          `connection refused: postgresql://hearth_upgrade_test:${RAW_PASSWORD}@127.0.0.1:5435/hearth_migration_upgrade_test (${DECODED_PASSWORD})`,
        );
      },
      evidenceDir: null,
      upgradeEvidenceDir: root,
    });
    const capture = captureConsole();
    const exitCode = await capture.run(() => executeUpgradeCommand('all'));
    assert.equal(exitCode, 1);
    for (const line of capture.lines) assertNoSecret(line, 'C11 console');
    const { payload } = readRunEvidence(root);
    assert.equal(payload.status, 'FAIL');
    assertNoSecret(JSON.stringify(payload), 'C11 evidence');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('R2B-02 C12: a migration failure carrying the decoded credential is sanitized in console and evidence', async () => {
  const root = tempRoot('r2b-c12-');
  try {
    const harness = makeHarness();
    configureSeams({
      poolFactory: () => harness.pool,
      evidenceDir: null,
      upgradeEvidenceDir: root,
      migrateFn: async () => {
        throw new Error(`migration aborted: invalid credentials for ${DECODED_PASSWORD}`);
      },
    });
    const capture = captureConsole();
    const exitCode = await capture.run(() => executeUpgradeCommand('all'));
    assert.equal(exitCode, 1);
    for (const line of capture.lines) assertNoSecret(line, 'C12 console');
    const { payload } = readRunEvidence(root);
    assert.equal(payload.status, 'FAIL');
    assertNoSecret(JSON.stringify(payload), 'C12 evidence');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('R2B-02 C13: guard validation errors and target descriptions never reproduce the supplied credential', () => {
  const cases = [
    [`postgresql://hearth_upgrade_test:${RAW_PASSWORD}@127.0.0.1:5432/hearth_migration_upgrade_test`, 'UNEXPECTED_PORT'],
    [`postgresql://postgres:${RAW_PASSWORD}@127.0.0.1:5435/hearth_migration_upgrade_test`, 'UNEXPECTED_USER'],
    [`postgresql://hearth_upgrade_test:${RAW_PASSWORD}@127.0.0.1:5435/hearth_migration_upgrade_test?host=127.0.0.1:5432`, 'OVERRIDE_PARAMS'],
    [`postgresql://hearth_upgrade_test:${RAW_PASSWORD}@127.0.0.1:5435/hearth_migration_test`, 'UNEXPECTED_DATABASE'],
    ['not-a-url', 'INVALID_URL'],
  ];
  for (const [candidate, expectedReason] of cases) {
    assert.throws(() => validateUpgradeTarget(candidate), (err) => {
      assert.equal(err.name, 'UpgradeTargetValidationError');
      assert.equal(err.reason, expectedReason);
      assertNoSecret(err.message, `C13 ${expectedReason}`);
      return true;
    });
  }
  // describeUpgradeTarget exposes user@host:port/database only.
  assert.equal(
    describeUpgradeTarget(MOCK_URL),
    'hearth_upgrade_test@127.0.0.1:5435/hearth_migration_upgrade_test',
  );
});
// ---------------------------------------------------------------------------
// R2B-03 — run-scoped durable evidence (13 cases, E1..E13)
// ---------------------------------------------------------------------------

test('R2B-03 E1: a run-scoped evidence directory is created exclusively with status RUNNING', () => {
  const root = tempRoot('r2b-e1-');
  try {
    const run = createUpgradeEvidenceRun(root);
    assert.ok(run instanceof UpgradeEvidenceRun);
    assert.equal(run.status, 'RUNNING');
    assert.ok(fs.existsSync(run.runDir));
    const { payload } = readRunEvidence(root);
    assert.equal(payload.status, 'RUNNING');
    assert.equal(payload.evidenceSchemaVersion, EVIDENCE_SCHEMA_VERSION);
    assert.equal(payload.command, 'upgrade-all');
    assert.equal(payload.runId, run.runId);
    run.planStages(['a', 'b']);
    const afterPlan = JSON.parse(
      fs.readFileSync(path.join(run.runDir, 'evidence.json'), 'utf8'),
    );
    assert.deepEqual(afterPlan.stagePlan, ['a', 'b'], 'the stage plan is persisted immediately');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('R2B-03 E2: two runs on the same root never overwrite each other', () => {
  const root = tempRoot('r2b-e2-');
  try {
    const run1 = createUpgradeEvidenceRun(root);
    run1.planStages(['x']);
    run1.finalizePass({ target: 't1' });
    const run2 = createUpgradeEvidenceRun(root);
    assert.notEqual(run1.runId, run2.runId, 'run identifiers are unique');
    assert.equal(fs.readdirSync(root).length, 2, 'both run directories persist side by side');
    const p1 = JSON.parse(fs.readFileSync(path.join(run1.runDir, 'evidence.json'), 'utf8'));
    const p2 = JSON.parse(fs.readFileSync(path.join(run2.runDir, 'evidence.json'), 'utf8'));
    assert.equal(p1.status, 'PASS');
    assert.equal(p2.status, 'RUNNING');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('R2B-03 E3: a failed run can never overwrite or masquerade as a prior PASS run', () => {
  const root = tempRoot('r2b-e3-');
  try {
    const run1 = createUpgradeEvidenceRun(root);
    run1.planStages(['x']);
    run1.finalizePass({ target: 't' });
    const run1Before = fs.readFileSync(path.join(run1.runDir, 'evidence.json'), 'utf8');
    const run2 = createUpgradeEvidenceRun(root);
    run2.finalizeFail({ target: 't', reason: 'simulated failure', errorName: 'Error' });
    assert.notEqual(run1.runId, run2.runId);
    // Run 1's persisted evidence is byte-identical after run 2 completes.
    assert.equal(fs.readFileSync(path.join(run1.runDir, 'evidence.json'), 'utf8'), run1Before);
    const p2 = JSON.parse(fs.readFileSync(path.join(run2.runDir, 'evidence.json'), 'utf8'));
    assert.equal(p2.status, 'FAIL');
    assert.equal(fs.readdirSync(root).length, 2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('R2B-03 E4: an incomplete run is never PASS — it stays RUNNING on disk', () => {
  const root = tempRoot('r2b-e4-');
  try {
    const run = createUpgradeEvidenceRun(root);
    run.planStages(['mandatory-preconditions', 'baseline-migration', 'fixtures']);
    run.markStage('mandatory-preconditions');
    run.record('observedDatabaseIdentity', { database: 'hearth_migration_upgrade_test' });
    // Simulated interruption: finalize is never called.
    const payload = JSON.parse(
      fs.readFileSync(path.join(run.runDir, 'evidence.json'), 'utf8'),
    );
    assert.equal(payload.status, 'RUNNING');
    assert.equal(payload.outcome, null);
    assert.deepEqual(payload.stagesReached, ['mandatory-preconditions']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('R2B-03 E5: a failed mandatory precondition blocks migration and writes a sanitized FAIL record', async () => {
  const root = tempRoot('r2b-e5-');
  try {
    const harness = makeHarness({ identity: { db: 'hearth_dev' } });
    let migrateCalls = 0;
    configureSeams({
      poolFactory: () => harness.pool,
      evidenceDir: null,
      upgradeEvidenceDir: root,
      migrateFn: async () => { migrateCalls += 1; },
    });
    const capture = captureConsole();
    const exitCode = await capture.run(() => executeUpgradeCommand('all'));
    assert.equal(exitCode, 1);
    assert.equal(migrateCalls, 0, 'migration must never execute after a failed precondition');
    const { payload } = readRunEvidence(root);
    assert.equal(payload.status, 'FAIL');
    assert.deepEqual(payload.stagesReached, ['mandatory-preconditions']);
    assert.ok(payload.outcome.failure.reason, 'a sanitized failure reason is recorded');
    assertNoSecret(JSON.stringify(payload), 'E5 evidence');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('R2B-03 E6: evidence initialisation failure blocks migration (fail closed before any connection)', async () => {
  const dir = tempRoot('r2b-e6-');
  try {
    // A regular file where the evidence root must be: mkdir can never succeed.
    const blocker = path.join(dir, 'not-a-directory');
    fs.writeFileSync(blocker, 'x');
    const invalidRoot = path.join(blocker, 'evidence-wp2b');
    let poolCreated = 0;
    let migrateCalls = 0;
    configureSeams({
      poolFactory: () => {
        poolCreated += 1;
        throw new Error('pool must not be created');
      },
      evidenceDir: null,
      upgradeEvidenceDir: invalidRoot,
      migrateFn: async () => { migrateCalls += 1; },
    });
    const capture = captureConsole();
    const exitCode = await capture.run(() => executeUpgradeCommand('all'));
    assert.equal(exitCode, 1);
    assert.equal(poolCreated, 0, 'no connection may be opened when evidence cannot be initialized');
    assert.equal(migrateCalls, 0, 'migration must never run when evidence cannot be initialized');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('R2B-03 E7: an evidence persistence failure mid-run drives a non-zero exit without re-running the workflow', async () => {
  const root = tempRoot('r2b-e7-');
  const origWrite = fs.writeFileSync;
  let evidenceWrites = 0;
  try {
    // Fail closed on the FIFTH evidence persistence (constructor persist,
    // planStages, runIdentity record and the first stage mark succeed; the
    // observed-identity record throws) — mid-workflow, before any migration.
    fs.writeFileSync = function patched(target, ...rest) {
      if (typeof target === 'string' && target.startsWith(root + path.sep)) {
        evidenceWrites += 1;
        if (evidenceWrites > 4) throw new Error('simulated evidence persistence failure');
      }
      return origWrite.call(fs, target, ...rest);
    };
    const harness = makeHarness();
    let migrateCalls = 0;
    configureSeams({
      poolFactory: () => harness.pool,
      evidenceDir: null,
      upgradeEvidenceDir: root,
      migrateFn: async () => { migrateCalls += 1; },
    });
    const capture = captureConsole();
    const exitCode = await capture.run(() => executeUpgradeCommand('all'));
    assert.equal(exitCode, 1, 'evidence persistence failure must drive a non-zero status');
    assert.equal(migrateCalls, 0, 'the workflow is never re-run after a persistence failure');
    assert.ok(capture.lines.some((l) => l.includes('FAIL-CLOSE')));
    // The interrupted run remains RUNNING on disk — it can never be PASS.
    const runs = fs.readdirSync(root);
    assert.equal(runs.length, 1);
    const payload = JSON.parse(
      fs.readFileSync(path.join(root, runs[0], 'evidence.json'), 'utf8'),
    );
    assert.equal(payload.status, 'RUNNING');
  } finally {
    fs.writeFileSync = origWrite;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('R2B-03 E8: a successful run persists PASS evidence containing no credential markers in console or file', async () => {
  const root = tempRoot('r2b-e8-');
  try {
    const harness = makeHarness();
    configureSeams({
      poolFactory: () => harness.pool,
      evidenceDir: null,
      upgradeEvidenceDir: root,
    });
    const capture = captureConsole();
    const exitCode = await capture.run(() => executeUpgradeCommand('all'));
    assert.equal(exitCode, 0,
      `failed checks: ${failedChecks().map((r) => r.label).join('; ') || '(none)'}`);
    for (const line of capture.lines) assertNoSecret(line, 'E8 console');
    const { payload } = readRunEvidence(root);
    assert.equal(payload.status, 'PASS');
    assertNoSecret(JSON.stringify(payload), 'E8 evidence');
    assert.deepEqual(payload.outcome.unreachedPhases, [], 'every planned stage was reached');
    assert.ok(payload.completedAt, 'a completed run has a completion timestamp');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('R2B-03 E9: evidence suppression leaves the production evidence locations untouched', async () => {
  const harness = makeHarness();
  // Legacy suppression contract: evidenceDir null suppresses ALL evidence.
  configureSeams({ poolFactory: () => harness.pool, evidenceDir: null });
  const capture = captureConsole();
  const exitCode = await capture.run(() => executeUpgradeCommand('all'));
  assert.equal(exitCode, 0);
  assert.deepEqual(snapshotEvidenceDir(PROD_EVIDENCE_DIR), PROD_EVIDENCE_SNAPSHOT,
    'the preserved production evidence directory is untouched');
  assert.ok(!fs.existsSync(PROD_EVIDENCE_WP2B),
    'no test may create the production evidence-wp2b/ root');
});
test('R2B-03 E10: recorded evidence sections are redacted defence-in-depth before persistence', () => {
  const root = tempRoot('r2b-e10-');
  try {
    registerPasswordFromUrl(MOCK_URL); // register both credential forms
    const run = createUpgradeEvidenceRun(root);
    run.record('leakProbe', { encoded: RAW_PASSWORD, decoded: DECODED_PASSWORD });
    const text = fs.readFileSync(path.join(run.runDir, 'evidence.json'), 'utf8');
    assertNoSecret(text, 'E10 persisted evidence');
    assert.ok(text.includes('[REDACTED-SECRET]'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('R2B-03 E11: an interrupted run records the stages ACTUALLY reached and never PASS', async () => {
  const root = tempRoot('r2b-e11-');
  try {
    const harness = makeHarness({ failInsertTable: 'products' });
    let migrateCalls = 0;
    configureSeams({
      poolFactory: () => harness.pool,
      evidenceDir: null,
      upgradeEvidenceDir: root,
      migrateFn: async (db, config) => { migrateCalls += 1; return realMigrate(db, config); },
    });
    const capture = captureConsole();
    const exitCode = await capture.run(() => executeUpgradeCommand('all'));
    assert.equal(exitCode, 1);
    assert.equal(migrateCalls, 1, 'only the baseline phase may run before the interruption');
    const { payload } = readRunEvidence(root);
    assert.equal(payload.status, 'FAIL');
    assert.deepEqual(payload.stagesReached,
      ['mandatory-preconditions', 'baseline-migration', 'fixtures']);
    assert.ok(payload.outcome.unreachedPhases.includes('legacy-capture'));
    assert.ok(payload.outcome.unreachedPhases.includes('repeatability'));
    assert.ok(payload.outcome.unreachedPhases.includes('finalization'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('R2B-03 E12: failed verification checks gate the repeatability migration and record unreached phases', async () => {
  const root = tempRoot('r2b-e12-');
  try {
    const harness = makeHarness({
      corruptCatalog: {
        columns: (rows) => rows.filter(
          (r) => !(r.table_name === 'stock_balances' && r.column_name === 'threshold'),
        ),
      },
    });
    let migrateCalls = 0;
    configureSeams({
      poolFactory: () => harness.pool,
      evidenceDir: null,
      upgradeEvidenceDir: root,
      migrateFn: async (db, config) => { migrateCalls += 1; return realMigrate(db, config); },
    });
    const capture = captureConsole();
    const exitCode = await capture.run(() => executeUpgradeCommand('all'));
    assert.equal(exitCode, 1);
    assert.equal(migrateCalls, 2, 'baseline + upgrade ran; the repeatability migration was gated');
    const { payload } = readRunEvidence(root);
    assert.equal(payload.status, 'FAIL');
    assert.deepEqual(payload.stagesReached, [
      'mandatory-preconditions', 'baseline-migration', 'fixtures', 'legacy-capture',
      'upgrade-migration', 'post-upgrade-verification', 'verification-gate',
    ]);
    assert.ok(payload.outcome.unreachedPhases.includes('repeatability'));
    assert.ok(!payload.outcome.unreachedPhases.includes('verification-gate'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('R2B-03 E13: the suppression seam and run-identity contract hold across repeated runs', () => {
  // Falsy roots suppress evidence entirely (mocked-test contract).
  assert.equal(createUpgradeEvidenceRun(null), null);
  assert.equal(createUpgradeEvidenceRun(''), null);
  assert.equal(createUpgradeEvidenceRun(undefined), null);
  // Repeated runs on one root produce unique, non-colliding identifiers and
  // all run directories persist side by side.
  const root = tempRoot('r2b-e13-');
  try {
    const ids = [];
    for (let i = 0; i < 5; i += 1) {
      const run = createUpgradeEvidenceRun(root);
      ids.push(run.runId);
      run.finalizePass({});
    }
    assert.equal(new Set(ids).size, 5, 'every run gets a unique identifier');
    assert.deepEqual(fs.readdirSync(root).sort(), [...ids].sort(),
      'all run directories persist side by side');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
