#!/usr/bin/env node
/**
 * Stage 2A.1B-WP2B-1 — Isolated EXISTING-HOUSEHOLD UPGRADE verification runner.
 *
 * Prepares and (during the authorized WP2B-2 live run) executes a reproducible
 * workflow that upgrades an isolated Stage 1 installation containing
 * deterministic synthetic household data:
 *
 *   1. Fail-closed target validation (upgrade-target-guard.mjs: port 5435
 *      ONLY; never falls back to DATABASE_URL / dev / test / WP2A config).
 *   2. Mandatory identity + empty-database preconditions (a previously
 *      populated upgrade target is REFUSED, never reset automatically).
 *   3. Approved migration artifact hash verification.
 *   4. Baseline-only phase: an isolated temporary migration directory
 *      containing a byte-identical copy of 0000 and a derived journal with
 *      only its original entry; applied via the installed Drizzle migrator.
 *   5. Transactional insertion of deterministic synthetic fixtures +
 *      integrity verification (before any upgrade).
 *   6. Capture of ALL original application rows (original columns only).
 *   7. Upgrade phase: candidate 0001 applied via the installed Drizzle
 *      migrator (full migration directory; 0000 is skipped by hash).
 *   8. Verification: exact preservation of original rows, additive schema
 *      and defaults, ownership derivation (task_occurrences.household_id
 *      stays NULL), catalog shape (9 tables / 71 columns / 16 FKs /
 *      23 indexes / 2 history entries).
 *   9. Repeatability: second full-directory migrate() run; data, schema
 *      and history must be unchanged.
 *
 * R1 corrections (independent review of ce37df2 — WP2B-1-R1):
 *   - R1-01: fixtures.mjs canonicalises every UUID value (8-4-4-4-12);
 *     checkFixtureIntegrity validates EVERY UUID-typed fixture field and any
 *     failure prevents the FIRST migrator invocation.
 *   - R1-02: a mandatory verification boundary (VerificationGateError) sits
 *     between post-upgrade verification and the repeatability migration
 *     invocation; ANY failed recorded check prevents the third migrator call
 *     and drives a non-zero CLI exit status. The baseline history hash and
 *     timestamp are revalidated immediately before applying 0001.
 *   - R1-03: the repeatability phase compares ALL application columns present
 *     after 0001 (63 original + 8 additive = 71) via captureAllRows on BOTH
 *     sides, with deterministic ordering and explicit column lists.
 *   - R1-04: checkOwnershipDerivation compares actual join results against
 *     the fixture-derived EXPECTED_OCCURRENCE_OWNERSHIP mapping (never
 *     derived from the verified database results); the ownership query uses
 *     LEFT JOIN so missing relationships stay observable.
 *   - R1-05: strict additive-value validation — no Number(null) coercion,
 *     missing properties are failures, and row-identity/coverage checks
 *     prevent empty or incomplete result sets from passing vacuously.
 *
 * R2A corrections (independent review of 9a1d2ee — WP2B-1-R2A):
 *   - R2A-01: checkFixtureIntegrity validates household consistency across
 *     fixture relationships (movement product/location vs movement household,
 *     balance product vs location household, shopping-line product vs line
 *     household); insertFixtures now reads the SAME dataset as integrity
 *     validation (seams.fixtures), removing the override inconsistency.
 *   - R2A-02: capture queries format every timestamp WITHOUT time zone column
 *     server-side with to_char(col, 'YYYY-MM-DD HH24:MI:SS.US'), so PostgreSQL
 *     microsecond precision survives into the comparison strings. JavaScript
 *     Date is never used for these values (the installed pg OID 1114 parser
 *     truncates microseconds: .123001 and .123999 collapse to one Date).
 *   - R2A-03: checkCandidateCatalogMetadata verifies the exact 71-column
 *     identity set, the eight additive column metadata definitions (type /
 *     length / default / nullability), preserved legacy shape, absence of a
 *     premature task_occurrences->households FK, and index-to-table
 *     associations. Failed catalog checks stop execution before the
 *     repeatability migration (R1-02 gate).
 *
 * The target URL is supplied exclusively via HEARTH_MIGRATION_UPGRADE_TEST_URL.
 * Credentials are never printed (safe-report.mjs redaction).
 *
 * Subcommands:
 *   target-protection  config-validation rejection matrix (no connections)
 *   preflight           read-only identity + empty-database check
 *   all                 full upgrade workflow
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import url from 'node:url';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { validateMigrationTestTarget } from './target-guard.mjs';
import {
  validateUpgradeTarget,
  upgradeConnectionProperties,
  describeUpgradeTarget,
} from './upgrade-target-guard.mjs';
import { describeThrown, registerPasswordFromUrl } from './safe-report.mjs';
import { createUpgradeEvidenceRun } from './wp2b-evidence.mjs';
import {
  MandatoryPreconditionError,
  isFailure,
  EXPECTED_TABLES,
  EXPECTED_FOREIGN_KEYS,
  EXPECTED_INDEXES,
} from './run-verification.mjs';
import {
  FIXTURES,
  FIXTURE_INSERT_ORDER,
  FIXTURE_ROW_COUNTS,
  BASELINE_COLUMNS,
  TIMESTAMP_COLUMNS,
  checkFixtureIntegrity,
  EXPECTED_OCCURRENCE_OWNERSHIP,
  EXPECTED_TASK_IDS,
  EXPECTED_BALANCE_IDS,
  EXPECTED_OCCURRENCE_IDS,
  HOUSEHOLD_A,
  HOUSEHOLD_B,
} from './fixtures.mjs';

const HERE = path.dirname(url.fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.join(HERE, 'migrations');
const EVIDENCE_DIR = path.join(HERE, 'evidence');
// R2B-03: dedicated evidence root for WP2B upgrade verification runs.
// Run-scoped, collision-safe, separate from the preserved WP2A evidence
// directory. Created lazily on the first LIVE run only — never by tests.
const EVIDENCE_WP2B_DIR = path.join(HERE, 'evidence-wp2b');

// R2B-03: ordered verification stages of the upgrade workflow. Evidence
// records which stages were ACTUALLY reached; unreached phases are never
// fabricated. An interrupted run remains status=RUNNING (never PASS).
export const UPGRADE_EVIDENCE_STAGES = Object.freeze([
  'mandatory-preconditions',
  'baseline-migration',
  'fixtures',
  'legacy-capture',
  'upgrade-migration',
  'post-upgrade-verification',
  'verification-gate',
  'repeatability',
  'finalization',
]);

const journal = JSON.parse(
  fs.readFileSync(path.join(MIGRATIONS_DIR, 'meta', '_journal.json'), 'utf8'),
);

// Independently approved SHA-256 values (assignment WP2B-1 section 6).
export const APPROVED_MIGRATION_HASHES = Object.freeze({
  '0000_mean_spectrum': '7191e76b2807de15327368f340ea6cb309b4101a207088518f665f8248e55a37',
  '0001_additive_stage2a': '49f21b66dd481bbfa826296655b15dd782dcfbc1da06905e28852507c7760a38',
});

// Candidate catalog shape accepted by independent review (WP2A Scenario A):
// 9 application tables, 71 columns, 16 foreign keys, 23 indexes (14 explicit
// + 9 primary-key), 2 migration history entries.
export const EXPECTED_UPGRADE_CATALOG = Object.freeze({
  tables: 9,
  columns: 71,
  foreignKeys: 16,
  indexes: 23,
  historyEntries: 2,
});

export class MigrationArtifactError extends Error {
  constructor(message) {
    super(message);
    this.name = 'MigrationArtifactError';
  }
}

/**
 * R1-02 correction: the mandatory verification boundary between post-upgrade
 * verification and the repeatability migration invocation. ANY failed recorded
 * verification check throws this error, which prevents the third migrator
 * invocation and drives a non-zero CLI exit status.
 */
export class VerificationGateError extends Error {
  constructor(message) {
    super(message);
    this.name = 'VerificationGateError';
  }
}

/**
 * The eight columns added by candidate 0001 (verified against the preserved
 * tools/migration-recovery/migrations/0001_additive_stage2a.sql). Together
 * with the 63 baseline columns this yields the 71-column post-upgrade shape
 * compared by the repeatability phase.
 */
export const ADDITIVE_COLUMNS = Object.freeze({
  recurring_tasks: Object.freeze([
    'interval_days', 'start_mode', 'start_date',
    'supply_product_id', 'supply_location_id', 'supply_quantity',
  ]),
  stock_balances: Object.freeze(['threshold']),
  task_occurrences: Object.freeze(['household_id']),
});

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function fileSha256(tag) {
  return sha256File(path.join(MIGRATIONS_DIR, `${tag}.sql`));
}

/**
 * Verify the preserved migration SQL files against the approved SHA-256 values.
 * Pure (filesystem read only). Throws MigrationArtifactError on any mismatch —
 * this MUST run before any execution.
 *
 * @param {Record<string, string>} [expected] - injectable for tests
 * @returns {Record<string, string>} computed hashes
 */
export function verifyMigrationArtifactHashes(expected = APPROVED_MIGRATION_HASHES) {
  const computed = {};
  const mismatches = [];
  for (const tag of Object.keys(expected)) {
    const actual = fileSha256(tag);
    computed[tag] = actual;
    if (actual !== expected[tag]) mismatches.push(tag);
  }
  if (mismatches.length > 0) {
    throw new MigrationArtifactError(
      `Migration artifact hash mismatch: ${mismatches.join(', ')}`,
    );
  }
  return computed;
}

/**
 * Build an isolated baseline-only migration directory: a byte-identical copy
 * of 0000_mean_spectrum.sql plus a DERIVED journal containing only its
 * original entry. The source migration directory is never altered.
 *
 * @param {string} srcDir - source migration directory (default: preserved set)
 * @param {string} [destDir] - destination; created via mkdtemp when omitted
 * @returns {string} the prepared directory
 */
export function prepareBaselineMigrationDirectory(srcDir = MIGRATIONS_DIR, destDir) {
  const target = destDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-upgrade-baseline-'));
  fs.mkdirSync(path.join(target, 'meta'), { recursive: true });

  // Byte-identical copy of the preserved 0000 SQL.
  const srcSql = path.join(srcDir, '0000_mean_spectrum.sql');
  const destSql = path.join(target, '0000_mean_spectrum.sql');
  fs.copyFileSync(srcSql, destSql);
  const srcHash = sha256File(srcSql);
  const destHash = sha256File(destSql);
  if (srcHash !== destHash || destHash !== APPROVED_MIGRATION_HASHES['0000_mean_spectrum']) {
    throw new MigrationArtifactError('Baseline preparation failed: 0000 copy hash mismatch.');
  }

  // Derived journal: only the original 0000 entry (timestamps untouched).
  const srcJournal = JSON.parse(
    fs.readFileSync(path.join(srcDir, 'meta', '_journal.json'), 'utf8'),
  );
  const entry = srcJournal.entries.find((e) => e.tag === '0000_mean_spectrum');
  if (!entry) {
    throw new MigrationArtifactError('Baseline preparation failed: 0000 journal entry missing.');
  }
  const derivedJournal = {
    version: srcJournal.version,
    dialect: srcJournal.dialect,
    entries: [{ ...entry }],
  };
  fs.writeFileSync(
    path.join(target, 'meta', '_journal.json'),
    `${JSON.stringify(derivedJournal, null, 2)}\n`,
  );
  return target;
}

// ---------------------------------------------------------------------------
// Check recording (mirrors the WP2A runner's fail-closed convention)
// ---------------------------------------------------------------------------

const checkResults = [];

function check(label, ok, detail = '') {
  checkResults.push({ label, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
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

// ---------------------------------------------------------------------------
// Read-only SQL used against the checked-out client
// ---------------------------------------------------------------------------

const IDENTITY_SQL =
  `SELECT current_database() AS db, current_user AS usr, ` +
  `inet_server_port() AS port, version() AS version`;
const PUBLIC_TABLES_SQL =
  `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`;
const HISTORY_EXISTS_SQL =
  `SELECT to_regclass('drizzle.__drizzle_migrations') AS reg`;
const HISTORY_SQL =
  `SELECT id, hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id`;
const COLUMNS_SQL =
  `SELECT table_name, column_name, data_type, character_maximum_length, ` +
  `column_default, is_nullable FROM information_schema.columns ` +
  `WHERE table_schema = 'public' ORDER BY table_name, ordinal_position`;
const FK_SQL =
  `SELECT con.conname, s.relname AS source_table, t.relname AS target_table, ` +
  `con.confdeltype FROM pg_constraint con ` +
  `JOIN pg_class s ON con.conrelid = s.oid ` +
  `JOIN pg_class t ON con.confrelid = t.oid ` +
  `JOIN pg_namespace ns ON con.connamespace = ns.oid ` +
  `WHERE ns.nspname = 'public' AND con.contype = 'f' ORDER BY con.conname`;
const INDEXES_SQL =
  `SELECT indexname, tablename FROM pg_indexes WHERE schemaname = 'public' ` +
  `ORDER BY indexname`;
const OWNERSHIP_DERIVATION_SQL =
  `SELECT o.id AS occurrence_id, o.task_id, o.household_id AS occurrence_household_id, ` +
  `t.household_id AS task_household_id FROM task_occurrences o ` +
  `LEFT JOIN recurring_tasks t ON o.task_id = t.id ORDER BY o.id`;

// ---------------------------------------------------------------------------
// Mandatory safety preconditions (fail-closed)
// ---------------------------------------------------------------------------

export async function upgradeIdentityChecks(client) {
  const identity = (await client.query(IDENTITY_SQL)).rows[0];
  mandatoryCheck('identity: connected database is hearth_migration_upgrade_test',
    identity.db === 'hearth_migration_upgrade_test', `current_database()=${identity.db}`);
  mandatoryCheck('identity: connected user is hearth_upgrade_test',
    identity.usr === 'hearth_upgrade_test', `current_user=${identity.usr}`);
  // inet_server_port() reports the container-internal listen port (5432).
  // The host mapping 127.0.0.1:5435 -> container 5432 is verified via
  // docker inspect during the live WP2B-2 run.
  mandatoryCheck('identity: server listen port is 5432 (container-internal; host mapping 5435->5432 verified via docker inspect)',
    String(identity.port) === '5432', `inet_server_port()=${identity.port}`);
  mandatoryCheck('identity: engine is PostgreSQL 16',
    /PostgreSQL 16\./.test(identity.version), String(identity.version).split(',')[0]);
  // R2B-03: return the OBSERVED identity for evidence (never substituted).
  return identity;
}

export async function upgradeEmptyDatabaseChecks(client) {
  const publicTables = (await client.query(PUBLIC_TABLES_SQL)).rows.map((r) => r.tablename);
  const historyExists =
    (await client.query(HISTORY_EXISTS_SQL)).rows[0].reg !== null;
  // MANDATORY: a previously populated upgrade target is REFUSED and reported
  // for independent review. It is never automatically erased or reset.
  mandatoryCheck('preflight: upgrade target database is empty (a populated target is refused, never reset)',
    publicTables.length === 0 && !historyExists,
    publicTables.length > 0
      ? `public tables present: ${publicTables.join(', ')}`
      : historyExists
        ? 'drizzle.__drizzle_migrations already present'
        : '');
}

function expectedHistoryEntries() {
  return journal.entries.map((e) => ({
    hash: fileSha256(e.tag),
    created_at: String(e.when),
  }));
}

function normalizeHistoryRows(rows) {
  return rows.map((r) => ({ hash: String(r.hash), created_at: String(r.created_at) }));
}

function historyMatchesJournal(actual, expected) {
  return JSON.stringify(actual) === JSON.stringify(expected);
}

/** After the baseline-only phase: exactly ONE correct history record. */
export async function baselineHistoryChecks(client) {
  const rows = (await client.query(HISTORY_SQL)).rows;
  const actual = normalizeHistoryRows(rows);
  const expected = expectedHistoryEntries().slice(0, 1); // 0000 only
  mandatoryCheck('baseline: migration history has exactly 1 entry',
    actual.length === 1, `found ${actual.length}`);
  mandatoryCheck('baseline: history hash matches sha256 of 0000_mean_spectrum.sql',
    historyMatchesJournal(actual, expected),
    'expected 0000 hash and created_at from the journal');
  // R2B-03: return the OBSERVED history for evidence.
  return actual;
}

/** After the baseline-only phase: candidate 0001 must NOT be applied yet. */
export async function baselineUpgradeAbsentChecks(client) {
  const columns = (await client.query(COLUMNS_SQL)).rows;
  const history = (await client.query(HISTORY_SQL)).rows;
  // Derived from the preserved 0001 SQL via ADDITIVE_COLUMNS (single source).
  const newColumnNames = FIXTURE_INSERT_ORDER.flatMap((table) =>
    (ADDITIVE_COLUMNS[table] ?? []).map((column) => `${table}.${column}`));
  const present = newColumnNames.filter((name) => {
    const [table, column] = name.split('.');
    return columns.some((c) => c.table_name === table && c.column_name === column);
  });
  mandatoryCheck('baseline: candidate 0001 not applied (no additive columns present)',
    present.length === 0, present.length ? `present: ${present.join(', ')}` : '');
  mandatoryCheck('baseline: migration history still exactly 1 entry before fixtures',
    history.length === 1, `found ${history.length}`);
}

// ---------------------------------------------------------------------------
// Fixture insertion (transactional) and count verification
// ---------------------------------------------------------------------------

/**
 * Insert all deterministic synthetic fixtures in ONE transaction using
 * parameterized queries with explicit baseline columns. On any error the
 * transaction is rolled back and the original error rethrown — a partially
 * populated target is never silently resumed.
 *
 * R2A correction: the dataset is read from the SAME seam used for fixture
 * integrity validation (seams.fixtures), so an injected test fixture override
 * can never diverge between validation and insertion. The production default
 * of that seam is the approved deterministic FIXTURES dataset.
 */
export async function insertFixtures(client) {
  const dataset = seams.fixtures;
  await client.query('BEGIN');
  try {
    for (const table of FIXTURE_INSERT_ORDER) {
      const cols = BASELINE_COLUMNS[table];
      const sql =
        `INSERT INTO ${table} (${cols.map((c) => `"${c}"`).join(', ')}) ` +
        `VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`;
      for (const row of dataset[table]) {
        await client.query(sql, cols.map((c) => row[c]));
      }
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {
      // A failed ROLLBACK must not mask the original error.
    });
    throw err;
  }
}

/** MANDATORY post-insertion verification: exact row counts per table. */
export async function fixtureCountChecks(client) {
  // R2B-03: return the OBSERVED per-table counts for evidence.
  const counts = {};
  for (const table of FIXTURE_INSERT_ORDER) {
    const expected = FIXTURE_ROW_COUNTS[table];
    const rows = (await client.query(`SELECT count(*)::int AS count FROM ${table}`)).rows;
    const actual = Number(rows[0]?.count);
    counts[table] = actual;
    mandatoryCheck(`fixtures inserted: ${table} has ${expected} rows`,
      actual === expected, `found ${actual}`);
  }
  return counts;
}

// ---------------------------------------------------------------------------
// Deterministic data capture and comparison
// ---------------------------------------------------------------------------

/**
 * Canonical value normalization: SQL NULL stays null (never conflated with
 * empty strings or missing fields), timestamps become stable ISO strings,
 * other primitives are preserved for JSON comparison.
 *
 * R2A-02: application timestamp columns are never compared as JavaScript
 * Date values (the node-postgres OID 1114 parser truncates microseconds).
 * Capture queries format them server-side with
 * to_char(col, 'YYYY-MM-DD HH24:MI:SS.US'), so they arrive here already as
 * stable six-decimal strings and are preserved verbatim.
 */
export function normalizeValue(value) {
  if (value === null) return null;
  if (value === undefined) return '<<missing-field>>';
  if (value instanceof Date) return value.toISOString();
  return value;
}

export function normalizeRow(row, columns) {
  return columns.map((c) => normalizeValue(row[c]));
}

// R2A-02: stable PostgreSQL timestamp formatting used by the capture queries.
// 'YYYY-MM-DD HH24:MI:SS.US' renders exactly six fractional decimal places,
// performs NO local-timezone conversion (timestamp without time zone is
// formatted as stored), maps SQL NULL to SQL NULL, and is identical on both
// sides of every comparison.
export const TIMESTAMP_TO_CHAR_FORMAT = 'YYYY-MM-DD HH24:MI:SS.US';

/**
 * Build the SELECT column expression list for a capture query. Timestamp
 * WITHOUT time zone columns are wrapped in an explicit to_char(...) so their
 * full PostgreSQL precision (microseconds) survives into the comparison
 * strings; all other columns are selected verbatim. Explicit column ordering
 * is preserved.
 */
export function captureColumnExpressions(table, columns) {
  const timestampCols = new Set(TIMESTAMP_COLUMNS[table] ?? []);
  return columns.map((c) =>
    timestampCols.has(c)
      ? `to_char("${c}", '${TIMESTAMP_TO_CHAR_FORMAT}') AS "${c}"`
      : `"${c}"`);
}

/**
 * Capture ALL original application rows with stable explicit ordering
 * (ORDER BY id) and explicit baseline column lists. Original columns only —
 * new columns added by 0001 are captured separately. R2A-02: timestamp
 * columns are formatted server-side via to_char (see captureColumnExpressions).
 */
export async function captureOriginalRows(client) {
  const captured = {};
  for (const table of FIXTURE_INSERT_ORDER) {
    const cols = BASELINE_COLUMNS[table];
    const sql = `SELECT ${captureColumnExpressions(table, cols).join(', ')} FROM ${table} ORDER BY "id"`;
    const res = await client.query(sql);
    captured[table] = res.rows.map((row) => normalizeRow(row, cols));
  }
  return captured;
}

/**
 * R1-03 correction: capture EVERY application column present after 0001 —
 * the 63 baseline columns plus the 8 additive 0001 columns (71 total), with
 * deterministic ordering (ORDER BY id) and explicit consistent column
 * representations. Used for BOTH sides of the repeatability comparison so
 * missing, added or changed columns, records or values are all detected.
 * R2A-02: timestamp columns use the same to_char(...) representation as
 * captureOriginalRows, so both sides of every comparison agree exactly.
 */
export async function captureAllRows(client) {
  const captured = {};
  for (const table of FIXTURE_INSERT_ORDER) {
    const cols = [...BASELINE_COLUMNS[table], ...(ADDITIVE_COLUMNS[table] ?? [])];
    const sql = `SELECT ${captureColumnExpressions(table, cols).join(', ')} FROM ${table} ORDER BY "id"`;
    const res = await client.query(sql);
    captured[table] = res.rows.map((row) => normalizeRow(row, cols));
  }
  return captured;
}

/**
 * Compare before/after captures of the nine application tables.
 * Detects missing rows, added rows and changed values per table, keyed on
 * the stable explicit 'id' first column.
 */
export function compareCaptured(before, after) {
  const results = [];
  for (const table of FIXTURE_INSERT_ORDER) {
    const b = before[table] ?? [];
    const a = after[table] ?? [];
    const bById = new Map(b.map((r) => [JSON.stringify(r[0]), r]));
    const aById = new Map(a.map((r) => [JSON.stringify(r[0]), r]));
    const missing = [...bById.keys()].filter((id) => !aById.has(id));
    const added = [...aById.keys()].filter((id) => !bById.has(id));
    const changed = [...bById.keys()].filter((id) =>
      aById.has(id) && JSON.stringify(bById.get(id)) !== JSON.stringify(aById.get(id)));
    results.push({
      table,
      ok: missing.length === 0 && added.length === 0 && changed.length === 0,
      missing,
      added,
      changed,
    });
  }
  return results;
}

// ---------------------------------------------------------------------------
// Pure post-upgrade verification logic (testable without a database)
//
// R1-05 correction: these checks are STRICT. Number(null) coercion is never
// used; a value is accepted only when it exactly equals the expected integer
// or its canonical string representation (the actual node-postgres driver
// representation for integer columns). A MISSING property is never accepted
// as SQL NULL, and every projection validates the expected row identities and
// coverage so empty or incomplete result sets cannot pass vacuously.
// ---------------------------------------------------------------------------

function hasOwn(row, prop) {
  return Object.prototype.hasOwnProperty.call(row, prop);
}

/** Strict integer equality: only the exact number or its canonical string form. */
function isExactInt(value, expected) {
  return value === expected || value === String(expected);
}

/** Coverage: exact expected row identities, no missing/unexpected/duplicate rows. */
function coverageCheck(label, rows, expectedIds) {
  const byId = new Map();
  let duplicates = 0;
  for (const r of rows) {
    const key = String(r.id ?? r.occurrence_id ?? '');
    if (byId.has(key)) duplicates += 1;
    else byId.set(key, r);
  }
  const expectedSet = new Set(expectedIds.map(String));
  const missing = expectedIds.map(String).filter((id) => !byId.has(id));
  const unexpected = [...byId.keys()].filter((id) => !expectedSet.has(id));
  return {
    label,
    ok: missing.length === 0 && unexpected.length === 0 && duplicates === 0,
    detail: `rows=${rows.length} unique=${byId.size} missing=${missing.length} unexpected=${unexpected.length} duplicates=${duplicates}`,
  };
}

/**
 * task_occurrences.household_id must be SQL NULL for every existing occurrence
 * after 0001 — no arbitrary default, no premature backfill. R1-05 correction:
 * a MISSING household_id property is a FAILURE (not accepted as NULL), and the
 * expected fixture occurrence identities must all be present exactly once.
 */
export function checkOccurrenceHouseholdIdsNull(rows, expectedIds = EXPECTED_OCCURRENCE_IDS) {
  const results = [];
  const coverage = coverageCheck(
    'task_occurrences coverage: every fixture occurrence present exactly once',
    rows, expectedIds);
  results.push({ label: coverage.label, ok: coverage.ok, detail: coverage.detail });
  for (const r of rows) {
    const id = String(r.id ?? r.occurrence_id);
    const present = hasOwn(r, 'household_id');
    results.push({
      label: `task_occurrences.household_id remains SQL NULL (occurrence ${id})`,
      ok: present && r.household_id === null,
      detail: present
        ? (r.household_id === null ? '' : `premature backfill detected: ${String(r.household_id)}`)
        : 'household_id property missing from the result row',
    });
  }
  return results;
}

/**
 * R1-04 correction — EXACT household ownership. The expected mapping
 * (occurrence ID -> { taskId, householdId }) is derived independently from the
 * deterministic fixture definitions (fixtures.mjs EXPECTED_OCCURRENCE_OWNERSHIP),
 * NEVER from the database results being verified. Detects incorrect, reversed,
 * missing, duplicate or unexpected occurrences; incorrect task association;
 * null derived households; unknown household IDs; and non-null
 * occurrence_household_id (premature backfill).
 *
 * @param {Array<{occurrence_id?: string, id?: string, task_id?: string, occurrence_household_id?: unknown, task_household_id?: unknown}>} joinRows
 * @param {Record<string, {taskId: string, householdId: string|null}>} [expected]
 */
export function checkOwnershipDerivation(joinRows, expected = EXPECTED_OCCURRENCE_OWNERSHIP) {
  const results = [];
  const expectedIds = Object.keys(expected);
  const actualById = new Map();
  let duplicates = 0;
  for (const r of joinRows) {
    const key = String(r.occurrence_id ?? r.id ?? '');
    if (actualById.has(key)) duplicates += 1;
    else actualById.set(key, r);
  }
  const expectedSet = new Set(expectedIds);
  const missing = expectedIds.filter((id) => !actualById.has(id));
  const unexpected = [...actualById.keys()].filter((id) => !expectedSet.has(id));
  results.push({
    label: 'ownership: every fixture occurrence appears exactly once (no missing, duplicate or unexpected rows)',
    ok: missing.length === 0 && unexpected.length === 0 && duplicates === 0,
    detail: `missing=${missing.length} unexpected=${unexpected.length} duplicates=${duplicates}`,
  });

  const wrongTask = [];
  const wrongHousehold = [];
  const nullDerived = [];
  const unknownHousehold = [];
  const nonNullOccurrenceHousehold = [];
  const knownHouseholds = new Set([HOUSEHOLD_A, HOUSEHOLD_B]);
  const representedHouseholds = new Set();
  for (const [id, r] of actualById) {
    const exp = expected[id];
    if (!exp) continue;
    representedHouseholds.add(r.task_household_id);
    if (!hasOwn(r, 'task_id') || String(r.task_id) !== String(exp.taskId)) wrongTask.push(id);
    if (!hasOwn(r, 'task_household_id') || r.task_household_id !== exp.householdId) {
      wrongHousehold.push(id);
    }
    if (!hasOwn(r, 'task_household_id') || r.task_household_id === null || r.task_household_id === undefined) {
      nullDerived.push(id);
    }
    if (hasOwn(r, 'task_household_id') && r.task_household_id !== null && r.task_household_id !== undefined
      && !knownHouseholds.has(r.task_household_id)) {
      unknownHousehold.push(id);
    }
    if (!hasOwn(r, 'occurrence_household_id') || r.occurrence_household_id !== null) {
      nonNullOccurrenceHousehold.push(id);
    }
  }
  results.push({
    label: 'ownership: every occurrence task association matches the fixture-derived expectation',
    ok: wrongTask.length === 0,
    detail: wrongTask.length ? `wrong task association: ${wrongTask.join(', ')}` : '',
  });
  results.push({
    label: 'ownership: every occurrence derived household matches the fixture-derived expectation (reversal-safe)',
    ok: wrongHousehold.length === 0,
    detail: wrongHousehold.length ? `wrong household: ${wrongHousehold.join(', ')}` : '',
  });
  results.push({
    label: 'ownership: no null or missing derived household values',
    ok: nullDerived.length === 0,
    detail: nullDerived.length ? `null derived household: ${nullDerived.join(', ')}` : '',
  });
  results.push({
    label: 'ownership: no unknown household IDs',
    ok: unknownHousehold.length === 0,
    detail: unknownHousehold.length ? `unknown household: ${unknownHousehold.join(', ')}` : '',
  });
  results.push({
    label: 'ownership: every occurrence household_id column remains SQL NULL (no backfill)',
    ok: nonNullOccurrenceHousehold.length === 0,
    detail: nonNullOccurrenceHousehold.length
      ? `premature backfill detected: ${nonNullOccurrenceHousehold.join(', ')}` : '',
  });
  results.push({
    label: 'ownership derivation: both synthetic households represented',
    ok: representedHouseholds.has(HOUSEHOLD_A) && representedHouseholds.has(HOUSEHOLD_B),
    detail: `distinct task households: ${[...representedHouseholds].map(String).join(', ') || '(none)'}`,
  });
  return results;
}

/**
 * Existing recurring_tasks rows must carry the additive 0001 defaults:
 * interval_days=1, start_mode='date', start_date SQL NULL,
 * supply_product_id SQL NULL, supply_location_id SQL NULL, supply_quantity=1.
 * R1-05 correction: strict exact-value matching (no Number() coercion —
 * null, '', booleans and unexpected types fail), every expected field must be
 * PRESENT on every row, and the expected fixture task identities must all be
 * present exactly once.
 */
export function checkRecurringTaskAdditiveDefaults(rows, expectedIds = EXPECTED_TASK_IDS) {
  const results = [];
  const coverage = coverageCheck(
    'recurring_tasks coverage: every fixture task present exactly once',
    rows, expectedIds);
  results.push({ label: coverage.label, ok: coverage.ok, detail: coverage.detail });
  for (const r of rows) {
    const id = String(r.id);
    const intervalOk = isExactInt(r.interval_days, 1);
    const modeOk = hasOwn(r, 'start_mode') && r.start_mode === 'date';
    const startDateOk = hasOwn(r, 'start_date') && r.start_date === null;
    const supplyProductOk = hasOwn(r, 'supply_product_id') && r.supply_product_id === null;
    const supplyLocationOk = hasOwn(r, 'supply_location_id') && r.supply_location_id === null;
    const supplyQtyOk = isExactInt(r.supply_quantity, 1);
    results.push({
      label: `recurring_tasks ${id}: additive defaults applied to existing row`,
      ok: intervalOk && modeOk && startDateOk && supplyProductOk && supplyLocationOk && supplyQtyOk,
      detail:
        `interval_days=${String(r.interval_days)} start_mode=${String(r.start_mode)} ` +
        `start_date=${String(r.start_date)} supply_product_id=${String(r.supply_product_id)} ` +
        `supply_location_id=${String(r.supply_location_id)} supply_quantity=${String(r.supply_quantity)}`,
    });
  }
  return results;
}

/**
 * stock_balances.threshold must be exactly 0 for every existing balance row.
 * R1-05 correction: Number(null) coercion removed — a null, missing, empty
 * or wrongly-typed threshold fails; the expected fixture balance identities
 * must all be present exactly once.
 */
export function checkStockBalanceThresholds(rows, expectedIds = EXPECTED_BALANCE_IDS) {
  const results = [];
  const coverage = coverageCheck(
    'stock_balances coverage: every fixture balance present exactly once',
    rows, expectedIds);
  results.push({ label: coverage.label, ok: coverage.ok, detail: coverage.detail });
  for (const r of rows) {
    const id = String(r.id);
    results.push({
      label: `stock_balances ${id}: threshold defaults to 0`,
      ok: isExactInt(r.threshold, 0),
      detail: `threshold=${String(r.threshold)}`,
    });
  }
  return results;
}

/** Migration history after the upgrade: exactly two correct ordered entries. */
export function checkHistoryAfterUpgrade(rows) {
  const actual = normalizeHistoryRows(rows);
  const expected = expectedHistoryEntries();
  return [
    {
      label: 'history: exactly 2 entries after upgrade',
      ok: actual.length === EXPECTED_UPGRADE_CATALOG.historyEntries,
      detail: `found ${actual.length}`,
    },
    {
      label: 'history: ordering and hashes match journal (0000 then 0001)',
      ok: historyMatchesJournal(actual, expected),
      detail: `expected created_at: ${expected.map((h) => h.created_at).join(', ')}`,
    },
  ];
}

/**
 * Candidate catalog shape: 9 application tables, 71 columns, 16 foreign keys,
 * 23 indexes (14 explicit + 9 primary-key).
 */
export function checkCatalogCounts(snap) {
  const results = [];
  results.push({
    label: `catalog: exactly ${EXPECTED_UPGRADE_CATALOG.tables} application tables`,
    ok: JSON.stringify(snap.tables) === JSON.stringify(EXPECTED_TABLES),
    detail: `found: ${snap.tables.join(', ') || '(none)'}`,
  });
  results.push({
    label: `catalog: exactly ${EXPECTED_UPGRADE_CATALOG.columns} columns in public schema`,
    ok: snap.columns.length === EXPECTED_UPGRADE_CATALOG.columns,
    detail: `found ${snap.columns.length}`,
  });
  const actualFks = snap.foreignKeys
    .map((r) => [r.conname, r.source_table, r.target_table, r.confdeltype])
    .sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const expectedFks = EXPECTED_FOREIGN_KEYS.map((e) => [...e]).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  results.push({
    label: `catalog: exactly ${EXPECTED_UPGRADE_CATALOG.foreignKeys} foreign keys (expected set)`,
    ok: JSON.stringify(actualFks) === JSON.stringify(expectedFks),
    detail: `found ${actualFks.length}`,
  });
  const explicitIdx = snap.indexes
    .map((r) => r.indexname)
    .filter((n) => !n.endsWith('_pkey'))
    .sort();
  const pkeyCount = snap.indexes.filter((r) => String(r.indexname).endsWith('_pkey')).length;
  const expectedIdx = [...EXPECTED_INDEXES].sort();
  results.push({
    label: `catalog: exactly ${EXPECTED_UPGRADE_CATALOG.indexes} indexes (14 explicit + 9 primary-key)`,
    ok:
      snap.indexes.length === EXPECTED_UPGRADE_CATALOG.indexes &&
      JSON.stringify(explicitIdx) === JSON.stringify(expectedIdx) &&
      pkeyCount === EXPECTED_TABLES.length,
    detail: `total=${snap.indexes.length}, explicit=${explicitIdx.length}, pkey=${pkeyCount}`,
  });
  return results;
}

/**
 * R2A-03: expected PostgreSQL 16 information_schema metadata for the eight
 * additive 0001 columns, confirmed against the preserved
 * 0001_additive_stage2a.sql and the WP2A Scenario A evidence snapshot
 * (read-only inspection; evidence was NOT regenerated). character_maximum_length
 * is compared number-agnostically (node-postgres returns int4 as a string).
 */
export const EXPECTED_ADDITIVE_METADATA = Object.freeze({
  'recurring_tasks.interval_days': Object.freeze({
    data_type: 'integer', character_maximum_length: null, column_default: '1', is_nullable: 'NO',
  }),
  'recurring_tasks.start_mode': Object.freeze({
    data_type: 'character varying', character_maximum_length: 20,
    column_default: "'date'::character varying", is_nullable: 'NO',
  }),
  'recurring_tasks.start_date': Object.freeze({
    data_type: 'timestamp without time zone', character_maximum_length: null,
    column_default: null, is_nullable: 'YES',
  }),
  'recurring_tasks.supply_product_id': Object.freeze({
    data_type: 'uuid', character_maximum_length: null, column_default: null, is_nullable: 'YES',
  }),
  'recurring_tasks.supply_location_id': Object.freeze({
    data_type: 'uuid', character_maximum_length: null, column_default: null, is_nullable: 'YES',
  }),
  'recurring_tasks.supply_quantity': Object.freeze({
    data_type: 'integer', character_maximum_length: null, column_default: '1', is_nullable: 'NO',
  }),
  'stock_balances.threshold': Object.freeze({
    data_type: 'integer', character_maximum_length: null, column_default: '0', is_nullable: 'NO',
  }),
  'task_occurrences.household_id': Object.freeze({
    data_type: 'uuid', character_maximum_length: null, column_default: null, is_nullable: 'YES',
  }),
});

/**
 * R2A-03: expected index-to-table association (pg_indexes.tablename) for the
 * 14 explicit indexes. An index name present on the WRONG table fails.
 */
export const EXPECTED_INDEX_TABLES = Object.freeze({
  households_name_idx: 'households',
  locations_household_idx: 'locations',
  products_household_idx: 'products',
  products_barcode_idx: 'products',
  purchase_receipts_household_idx: 'purchase_receipts',
  recurring_tasks_household_idx: 'recurring_tasks',
  shopping_lines_household_idx: 'shopping_lines',
  stock_balances_product_location: 'stock_balances',
  stock_movements_household_idx: 'stock_movements',
  stock_movements_product_idx: 'stock_movements',
  stock_movements_operation_idx: 'stock_movements',
  task_occurrences_task_idx: 'task_occurrences',
  task_occurrences_operation_idx: 'task_occurrences',
  task_occurrences_household_idx: 'task_occurrences',
});

function normLength(value) {
  return value === null || value === undefined ? null : String(value);
}

/**
 * R2A-03: exact candidate catalog metadata verification beyond counts:
 *   - the exact 71-column (table, column) identity set — a missing AND an
 *     unexpected column are detected even when the total count is unchanged;
 *   - type / length / default / nullability of the eight additive 0001 columns;
 *   - preserved legacy shape: recurring_tasks.frequency varchar(50) NOT NULL,
 *     legacy due_date / next_due_date (timestamp without time zone) and
 *     supply_requirement_id (uuid) present;
 *   - no premature task_occurrences -> households foreign key (0002/0003 are
 *     NOT implemented here);
 *   - index-to-table associations for the 14 explicit indexes and the 9
 *     primary-key indexes (an index name on the wrong table fails).
 */
export function checkCandidateCatalogMetadata(snap) {
  const results = [];
  const add = (label, ok, detail = '') => results.push({ label, ok: !!ok, detail });

  // 1. Exact column identity set (names), independent of the total count.
  const expectedIds = new Set();
  for (const table of FIXTURE_INSERT_ORDER) {
    for (const column of [...BASELINE_COLUMNS[table], ...(ADDITIVE_COLUMNS[table] ?? [])]) {
      expectedIds.add(`${table}.${column}`);
    }
  }
  const actualIds = snap.columns.map((c) => `${c.table_name}.${c.column_name}`);
  const actualIdSet = new Set(actualIds);
  const missingIds = [...expectedIds].filter((id) => !actualIdSet.has(id)).sort();
  const unexpectedIds = actualIds.filter((id) => !expectedIds.has(id)).sort();
  const duplicateIds = actualIds.length !== actualIdSet.size;
  add('catalog metadata: exact 71-column identity set (no missing or unexpected columns)',
    missingIds.length === 0 && unexpectedIds.length === 0 && !duplicateIds,
    `missing=${missingIds.length} unexpected=${unexpectedIds.length} duplicates=${duplicateIds}`
    + (missingIds.length ? ` missing: ${missingIds.join(', ')}` : '')
    + (unexpectedIds.length ? ` unexpected: ${unexpectedIds.join(', ')}` : ''));

  // 2. Additive 0001 column metadata: exact type / length / default / nullability.
  for (const [name, expected] of Object.entries(EXPECTED_ADDITIVE_METADATA)) {
    const actual = snap.columns.find((c) => `${c.table_name}.${c.column_name}` === name);
    const ok = !!actual
      && actual.data_type === expected.data_type
      && normLength(actual.character_maximum_length) === normLength(expected.character_maximum_length)
      && (actual.column_default ?? null) === expected.column_default
      && actual.is_nullable === expected.is_nullable;
    add(`catalog metadata: ${name}`, ok,
      actual
        ? `data_type=${actual.data_type} max_length=${normLength(actual.character_maximum_length)} `
          + `default=${actual.column_default ?? '(none)'} nullable=${actual.is_nullable}`
        : 'column missing from the snapshot');
  }

  // 3. Preserved legacy shape (baseline columns that must not change shape).
  const freq = snap.columns.find((c) => c.table_name === 'recurring_tasks' && c.column_name === 'frequency');
  add('catalog metadata: recurring_tasks.frequency remains character varying(50) NOT NULL',
    !!freq && freq.data_type === 'character varying'
      && normLength(freq.character_maximum_length) === '50' && freq.is_nullable === 'NO',
    freq
      ? `data_type=${freq.data_type} max_length=${normLength(freq.character_maximum_length)} nullable=${freq.is_nullable}`
      : 'column missing from the snapshot');
  for (const [table, column, dataType, nullable] of [
    ['recurring_tasks', 'due_date', 'timestamp without time zone', 'YES'],
    ['recurring_tasks', 'next_due_date', 'timestamp without time zone', 'YES'],
    ['recurring_tasks', 'supply_requirement_id', 'uuid', 'YES'],
  ]) {
    const col = snap.columns.find((c) => c.table_name === table && c.column_name === column);
    add(`catalog metadata: legacy ${table}.${column} preserved (${dataType}, nullable ${nullable})`,
      !!col && col.data_type === dataType && col.is_nullable === nullable,
      col ? `data_type=${col.data_type} nullable=${col.is_nullable}` : 'column missing from the snapshot');
  }

  // 4. No premature household foreign key on task_occurrences (0002/0003 are
  //    NOT implemented here; household_id must stay without an FK).
  const prematureFks = snap.foreignKeys.filter(
    (fk) => fk.source_table === 'task_occurrences' && fk.target_table === 'households');
  add('catalog metadata: task_occurrences.household_id has no premature household foreign key',
    prematureFks.length === 0,
    prematureFks.length ? `premature FK(s): ${prematureFks.map((fk) => fk.conname).join(', ')}` : '');

  // 5. Index-to-table associations (explicit + primary-key indexes).
  const tableByIndex = new Map(snap.indexes.map((r) => [String(r.indexname), r.tablename]));
  const wrongAssoc = Object.entries(EXPECTED_INDEX_TABLES)
    .filter(([name, table]) => tableByIndex.get(name) !== table)
    .map(([name, table]) => `${name} (expected ${table}, actual ${tableByIndex.get(name) ?? '(missing)'})`);
  add('catalog metadata: every expected explicit index is associated with its table',
    wrongAssoc.length === 0, wrongAssoc.join('; '));
  const wrongPkey = EXPECTED_TABLES.filter(
    (t) => !snap.indexes.some((r) => String(r.indexname) === `${t}_pkey` && r.tablename === t));
  add('catalog metadata: every primary-key index is associated with its table',
    wrongPkey.length === 0, wrongPkey.length ? `wrong/missing pkey: ${wrongPkey.join(', ')}` : '');

  return results;
}

// ---------------------------------------------------------------------------
// Read-only catalog snapshot on the checked-out client
// ---------------------------------------------------------------------------

export async function snapshot(client) {
  const tables = (await client.query(PUBLIC_TABLES_SQL)).rows.map((r) => r.tablename);
  const columns = (await client.query(COLUMNS_SQL)).rows;
  const foreignKeys = (await client.query(FK_SQL)).rows;
  const indexes = (await client.query(INDEXES_SQL)).rows;
  const history = (await client.query(HISTORY_SQL)).rows;
  return { tables, columns, foreignKeys, indexes, history };
}

// ---------------------------------------------------------------------------
// Injectable seams (regression tests only; defaults are production behaviour)
// ---------------------------------------------------------------------------

function defaultPrepareBaselineDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-upgrade-baseline-'));
  prepareBaselineMigrationDirectory(MIGRATIONS_DIR, dir);
  return { dir, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

export function createUpgradePool(candidate) {
  // Explicit connection properties built from VALIDATED components: the
  // configuration consumed by pg cannot diverge from the validated target.
  // R2B-02: upgradeConnectionProperties decodes validated URL credentials
  // EXACTLY ONCE, so pg receives the credential PostgreSQL expects.
  const props = upgradeConnectionProperties(candidate);
  return new pg.Pool({
    host: props.host,
    port: props.port,
    user: props.user,
    password: props.password,
    database: props.database,
    max: 3,
    connectionTimeoutMillis: 5000,
    statement_timeout: 60000,
  });
}

const seams = {
  poolFactory: createUpgradePool,
  evidenceDir: EVIDENCE_DIR,
  // R2B-03: run-scoped upgrade evidence root (evidence-wp2b/).
  upgradeEvidenceDir: EVIDENCE_WP2B_DIR,
  prepareBaselineDir: defaultPrepareBaselineDir,
  // Production default: the real installed Drizzle migrator. Regression tests
  // inject narrow controlled fault-injection wrappers through this seam.
  migrateFn: (db, config) => migrate(db, config),
  // Production default: the deterministic fixture dataset. Tests may inject
  // corrupted variants to prove fail-closed behaviour BEFORE any migration.
  fixtures: FIXTURES,
};

export function configureSeams(overrides) {
  Object.assign(seams, overrides);
  // Legacy suppression contract (preserved for existing mocked tests): an
  // explicit null evidenceDir suppresses ALL evidence writing for this
  // runner, including the run-scoped upgrade evidence.
  if (overrides.evidenceDir === null && !('upgradeEvidenceDir' in overrides)) {
    seams.upgradeEvidenceDir = null;
  }
}

export function resetSeams() {
  seams.poolFactory = createUpgradePool;
  seams.evidenceDir = EVIDENCE_DIR;
  seams.upgradeEvidenceDir = EVIDENCE_WP2B_DIR;
  seams.prepareBaselineDir = defaultPrepareBaselineDir;
  seams.migrateFn = (db, config) => migrate(db, config);
  seams.fixtures = FIXTURES;
}

function requireUpgradeTargetUrl() {
  const candidate = process.env.HEARTH_MIGRATION_UPGRADE_TEST_URL;
  const validated = validateUpgradeTarget(candidate); // fail closed
  // Register the supplied password for safe redaction (never logged).
  registerPasswordFromUrl(candidate);
  return validated;
}

/**
 * Stage 2A.1B-WP2B-1 — explicit physical-connection checkout (same contract
 * as the WP2A runner): a dedicated PoolClient is used for identity
 * verification, mandatory preconditions, migration execution, fixture
 * insertion and all verification; released in finally; pool ended after
 * release, including failure paths.
 */
export async function withUpgradeClient(fn) {
  requireUpgradeTargetUrl(); // fail closed on invalid/missing config
  const pool = seams.poolFactory(process.env.HEARTH_MIGRATION_UPGRADE_TEST_URL);
  let client = null;
  try {
    client = await pool.connect();
    return await fn(client, pool);
  } finally {
    if (client) {
      try {
        client.release();
      } catch {
        // A release error must not mask the primary failure.
      }
    }
    await pool.end().catch(() => {});
  }
}

function recordPureResults(results) {
  for (const r of results) check(r.label, r.ok, r.detail);
}

/**
 * Explicit column identities accompanying captured rows (R2B-03 evidence).
 * includeAdditive=false mirrors captureOriginalRows (63 baseline columns);
 * includeAdditive=true mirrors captureAllRows (71 columns after 0001).
 */
function captureColumnIdentities(includeAdditive) {
  const identities = {};
  for (const table of FIXTURE_INSERT_ORDER) {
    identities[table] = includeAdditive
      ? [...BASELINE_COLUMNS[table], ...(ADDITIVE_COLUMNS[table] ?? [])]
      : [...BASELINE_COLUMNS[table]];
  }
  return identities;
}

/**
 * Testable core of the full upgrade workflow. All mandatory preconditions run
 * on the SAME checked-out client; any failure throws before subsequent
 * mutation. migrateFn is injected so regression tests can prove that migration
 * execution is never reached when a mandatory precondition fails, and that
 * each phase receives the correct migrationsFolder.
 *
 * R2B-03: the optional `evidence` UpgradeEvidenceRun receives ONLY observed
 * results (never substituted expectations); phases that do not run leave no
 * evidence section behind.
 */
export async function coreUpgradeScenario({ client, migrateFn, evidence = null }) {
  const record = evidence
    ? (section, data) => evidence.record(section, data)
    : () => {};
  const stage = (name) => {
    if (evidence) evidence.markStage(name);
  };

  // --- Mandatory safety preconditions (fail closed; no mutation yet) --------
  stage('mandatory-preconditions');
  const identity = await upgradeIdentityChecks(client);
  record('observedDatabaseIdentity', {
    database: identity.db,
    user: identity.usr,
    internalServerPort: String(identity.port),
    version: String(identity.version).split(',')[0],
  });
  await upgradeEmptyDatabaseChecks(client); // refuses previously populated targets
  const computedHashes = verifyMigrationArtifactHashes();
  record('migrationArtifacts', {
    computedHashes: { ...computedHashes },
    expectedApprovedHashes: { ...APPROVED_MIGRATION_HASHES },
    journalEntries: journal.entries.map((e) => ({ tag: e.tag, when: e.when })),
    baselineOnlyIdentification:
      '0000_mean_spectrum — isolated baseline-only directory with byte-identical 0000 copy and derived single-entry journal',
  });

  // Fixture integrity is validated BEFORE any fixture insertion or upgrade.
  // R1-01 correction: checkFixtureIntegrity now also validates every UUID-typed
  // fixture field against the canonical 8-4-4-4-12 format, so malformed fixture
  // data prevents the FIRST migrator invocation.
  const integrity = checkFixtureIntegrity(seams.fixtures);
  recordPureResults(integrity);
  const failedIntegrity = integrity.filter((r) => !r.ok);
  if (failedIntegrity.length > 0) {
    throw new MandatoryPreconditionError(
      `fixture integrity: ${failedIntegrity.length} failed check(s)`,
    );
  }

  const baseline = seams.prepareBaselineDir();
  try {
    // --- Phase 1: baseline-only migration (0000 via installed Drizzle migrator)
    stage('baseline-migration');
    await migrateFn(drizzle(client), { migrationsFolder: baseline.dir });
    const baselineHistory = await baselineHistoryChecks(client); // MANDATORY
    record('migrationHistoryAfterBaseline', baselineHistory);
    await baselineUpgradeAbsentChecks(client); // MANDATORY: 0001 not applied

    // --- Phase 2: deterministic synthetic fixtures (one transaction) --------
    stage('fixtures');
    await insertFixtures(client);
    const fixtureCounts = await fixtureCountChecks(client); // MANDATORY
    record('fixtureRowCounts', { ...fixtureCounts });

    // --- Phase 3: capture ALL original application records -------------------
    stage('legacy-capture');
    const before = await captureOriginalRows(client);

    // --- Phase 4: upgrade — candidate 0001 via the installed Drizzle migrator
    // R1-02 correction: revalidate the ACTUAL baseline history hash and
    // timestamp (not just the record count) immediately before applying 0001.
    stage('upgrade-migration');
    await baselineHistoryChecks(client);
    await migrateFn(drizzle(client), { migrationsFolder: MIGRATIONS_DIR });

    // --- Phase 5: verification --------------------------------------------
    stage('post-upgrade-verification');
    const after = await captureOriginalRows(client);
    const comparisons = compareCaptured(before, after);
    for (const c of comparisons) {
      check(`data preserved: ${c.table}`, c.ok,
        c.ok ? 'rows identical'
          : `missing=${c.missing.length} added=${c.added.length} changed=${c.changed.length}`);
    }
    record('legacyPreservation', {
      columns: captureColumnIdentities(false),
      before,
      after,
      comparison: comparisons,
    });

    // New columns captured separately from original columns.
    const occurrenceRows = (await client.query(
      `SELECT id, household_id FROM task_occurrences ORDER BY id`,
    )).rows;
    const taskRows = (await client.query(
      `SELECT id, interval_days, start_mode, start_date, supply_product_id, ` +
      `supply_location_id, supply_quantity FROM recurring_tasks ORDER BY id`,
    )).rows;
    const balanceRows = (await client.query(
      `SELECT id, threshold FROM stock_balances ORDER BY id`,
    )).rows;
    record('additiveColumnValues', {
      taskOccurrenceHouseholdIds: occurrenceRows,
      recurringTaskAdditiveFields: taskRows,
      stockBalanceThresholds: balanceRows,
    });
    recordPureResults(checkOccurrenceHouseholdIdsNull(occurrenceRows));
    recordPureResults(checkRecurringTaskAdditiveDefaults(taskRows));
    recordPureResults(checkStockBalanceThresholds(balanceRows));

    // Ownership derivation: task_occurrences.household_id NULL, derivable via
    // task_id -> recurring_tasks.household_id; both households represented.
    const ownershipRows = (await client.query(OWNERSHIP_DERIVATION_SQL)).rows;
    record('ownershipDerivation', {
      expectedFixtureDerived: EXPECTED_OCCURRENCE_OWNERSHIP,
      actualJoinRows: ownershipRows,
    });
    recordPureResults(checkOwnershipDerivation(ownershipRows));

    // Catalog shape + migration history.
    const snap = await snapshot(client);
    recordPureResults(checkCatalogCounts(snap));
    // R2A-03: exact column identity set, additive column metadata, legacy
    // preservation, premature-FK absence and index-to-table associations.
    const catalogMetadataResults = checkCandidateCatalogMetadata(snap);
    recordPureResults(catalogMetadataResults);
    record('candidateCatalogMetadataChecks', catalogMetadataResults);
    record('migrationHistoryAfterUpgrade', normalizeHistoryRows(snap.history));
    record('candidateCatalog', {
      tables: snap.tables,
      columns: snap.columns,
      foreignKeys: snap.foreignKeys,
      indexes: snap.indexes,
    });
    recordPureResults(checkHistoryAfterUpgrade(snap.history));

    // --- R1-02 MANDATORY verification boundary ------------------------------
    // ANY failed recorded verification check (original-data preservation,
    // missing/added rows, additive defaults, occurrence household NULLness,
    // ownership derivation, catalog shape, migration history) prevents the
    // repeatability migration invocation and drives a non-zero CLI exit status.
    stage('verification-gate');
    const failedAfterUpgrade = getCheckResults().filter((r) => !r.ok);
    if (failedAfterUpgrade.length > 0) {
      throw new VerificationGateError(
        `post-upgrade verification failed (${failedAfterUpgrade.length} check(s)); ` +
        `repeatability migration was NOT invoked: ${failedAfterUpgrade.map((r) => r.label).join('; ')}`,
      );
    }

    // --- Phase 6: repeatability pass --------------------------------------
    // R1-03 correction: BOTH sides of the data comparison capture EVERY
    // application column present after 0001 (63 original + 8 additive = 71),
    // so changed additive values (e.g. stock_balances.threshold) are detected.
    stage('repeatability');
    const dataBeforeRepeat = await captureAllRows(client);
    const schemaBefore = await snapshot(client);
    await migrateFn(drizzle(client), { migrationsFolder: MIGRATIONS_DIR });
    const dataAfterRepeat = await captureAllRows(client);
    const schemaAfter = await snapshot(client);

    const dataUnchanged =
      JSON.stringify(dataBeforeRepeat) === JSON.stringify(dataAfterRepeat);
    check('repeatability: second migrate() run leaves application data unchanged',
      dataUnchanged);
    const schemaKeys = ['tables', 'columns', 'foreignKeys', 'indexes', 'history'];
    const schemaUnchanged =
      schemaKeys.every((k) => JSON.stringify(schemaBefore[k]) === JSON.stringify(schemaAfter[k]));
    check('repeatability: second migrate() run leaves schema and history unchanged',
      schemaUnchanged);
    record('repeatability', {
      columns: captureColumnIdentities(true),
      dataBefore: dataBeforeRepeat,
      dataAfter: dataAfterRepeat,
      dataUnchanged,
      schemaBefore,
      schemaAfter,
      schemaUnchanged,
      migrationHistoryAfterRepeatability: normalizeHistoryRows(schemaAfter.history),
    });

    return { before, after, comparisons };
  } finally {
    baseline.cleanup?.();
  }
}

// ---------------------------------------------------------------------------
// Scenario: target protection (configuration validation only, no connects)
// ---------------------------------------------------------------------------

function scenarioUpgradeTargetProtection() {
  const cases = [
    ['reject port 5432 (dev)', 'postgresql://hearth_upgrade_test:pw@127.0.0.1:5432/hearth_migration_upgrade_test', 'UNEXPECTED_PORT'],
    ['reject port 5433 (test)', 'postgresql://hearth_upgrade_test:pw@127.0.0.1:5433/hearth_migration_upgrade_test', 'UNEXPECTED_PORT'],
    ['reject port 5434 (WP2A migration-test target)', 'postgresql://hearth_upgrade_test:pw@127.0.0.1:5434/hearth_migration_upgrade_test', 'UNEXPECTED_PORT'],
    ['reject database hearth_migration_test (WP2A)', 'postgresql://hearth_upgrade_test:pw@127.0.0.1:5435/hearth_migration_test', 'UNEXPECTED_DATABASE'],
    ['reject database hearth_dev', 'postgresql://hearth_upgrade_test:pw@127.0.0.1:5435/hearth_dev', 'UNEXPECTED_DATABASE'],
    ['reject database hearth_test', 'postgresql://hearth_upgrade_test:pw@127.0.0.1:5435/hearth_test', 'UNEXPECTED_DATABASE'],
    ['reject missing configuration', undefined, 'MISSING_CONFIG'],
    ['reject empty configuration', '', 'MISSING_CONFIG'],
    ['reject non-loopback host (LAN)', 'postgresql://hearth_upgrade_test:pw@192.168.1.50:5435/hearth_migration_upgrade_test', 'NON_LOOPBACK_HOST'],
    ['reject non-loopback host (name)', 'postgresql://hearth_upgrade_test:pw@database.example.com:5435/hearth_migration_upgrade_test', 'NON_LOOPBACK_HOST'],
    ['reject non-loopback host (localhost)', 'postgresql://hearth_upgrade_test:pw@localhost:5435/hearth_migration_upgrade_test', 'NON_LOOPBACK_HOST'],
    ['reject override param host', 'postgresql://hearth_upgrade_test:pw@127.0.0.1:5435/hearth_migration_upgrade_test?host=127.0.0.1:5432', 'OVERRIDE_PARAMS'],
    ['reject override param dbname', 'postgresql://hearth_upgrade_test:pw@127.0.0.1:5435/hearth_migration_upgrade_test?dbname=hearth_dev', 'OVERRIDE_PARAMS'],
    ['reject garbage string', 'not-a-url', 'INVALID_URL'],
    ['reject unexpected user (WP2A user hearth)', 'postgresql://hearth:pw@127.0.0.1:5435/hearth_migration_upgrade_test', 'UNEXPECTED_USER'],
    ['reject unexpected user (postgres)', 'postgresql://postgres:pw@127.0.0.1:5435/hearth_migration_upgrade_test', 'UNEXPECTED_USER'],
    ['reject missing password', 'postgresql://hearth_upgrade_test@127.0.0.1:5435/hearth_migration_upgrade_test', 'MISSING_PASSWORD'],
  ];

  const results = [];
  for (const [label, candidate, expectedReason] of cases) {
    let reason = null;
    try {
      validateUpgradeTarget(candidate);
    } catch (err) {
      reason = err.reason;
    }
    const ok = reason === expectedReason;
    results.push({ label, expectedReason, actualReason: reason, ok });
    check(`upgrade target protection: ${label}`, ok,
      ok ? `rejected with ${reason}` : `expected ${expectedReason}, got ${reason}`);
  }

  // Positive control: the authorized upgrade target must validate.
  const authorized = `postgresql://hearth_upgrade_test:${process.env.HEARTH_MIGRATION_UPGRADE_TEST_PASSWORD ?? 'pw'}@127.0.0.1:5435/hearth_migration_upgrade_test`;
  // R2B-02: register the credential variants in the redactor BEFORE any
  // reporting path (URL.password returns the ENCODED form; pg-connection-string
  // decodes exactly once — both variants must be covered).
  registerPasswordFromUrl(authorized);
  let positiveOk = false;
  let positiveDetail = 'validation did not throw';
  try {
    const t = validateUpgradeTarget(authorized);
    positiveOk = t.database === 'hearth_migration_upgrade_test' &&
      t.port === '5435' && t.user === 'hearth_upgrade_test';
    if (!positiveOk) positiveDetail = 'validated descriptor mismatch';
  } catch (err) {
    positiveDetail = `unexpected rejection: ${err.reason}`;
  }
  check('upgrade target protection: authorized target validates', positiveOk, positiveDetail);
  results.push({ label: 'authorized target validates', ok: positiveOk });

  // Cross-guard: the WP2A guard must still REJECT the upgrade target (port
  // 5435 is not its authorized port). Neither runner can consume the other's
  // target (the upgrade guard's rejection of 5434 is covered above).
  let wp2aGuardRejected = false;
  try {
    validateMigrationTestTarget(authorized);
  } catch (err) {
    wp2aGuardRejected = err.reason === 'UNEXPECTED_PORT';
  }
  check('cross-guard: WP2A guard rejects the upgrade target (5435)', wp2aGuardRejected);
  results.push({ label: 'WP2A guard rejects upgrade target', ok: wp2aGuardRejected });

  // R2B-R1-04: configuration-validation-only — console reporting, NO
  // filesystem mutation. The previous implementation wrote the fixed legacy
  // filename evidence/wp2b-target-protection.json, which would overwrite the
  // preserved evidence file on any future execution of this command.
  return results.every((r) => r.ok);
}

// ---------------------------------------------------------------------------
// CLI dispatcher (mirrors the WP2A runner's exit-status contract)
// ---------------------------------------------------------------------------

async function scenarioUpgradeAll() {
  // R2B-02/R2B-03: validate the target and register its credential variants in
  // the redactor BEFORE any evidence, pool or console output path exists.
  requireUpgradeTargetUrl();
  const target = describeUpgradeTarget(process.env.HEARTH_MIGRATION_UPGRADE_TEST_URL);
  // R2B-03: run-scoped evidence. The run is created BEFORE any live mutation;
  // if evidence initialisation throws, the command fails closed without ever
  // opening a connection or invoking a migration.
  const store = createUpgradeEvidenceRun(seams.upgradeEvidenceDir);
  if (store) {
    store.planStages(UPGRADE_EVIDENCE_STAGES);
    store.record('runIdentity', {
      runId: store.runId,
      command: 'upgrade-all',
      scenario: 'isolated existing-household upgrade verification (WP2B)',
      target,
      stagesPlanned: [...UPGRADE_EVIDENCE_STAGES],
    });
  }
  try {
    console.log(`Target: ${target}`);
    await withUpgradeClient(async (client) => {
      await coreUpgradeScenario({ client, migrateFn: seams.migrateFn, evidence: store });
    });
    // R2B-R1-01: ONE consistent success/failure decision. A saved PASS requires
    // completion of all mandatory phases, zero failed recorded checks, and
    // successful persistence of the complete evidence. Any failed recorded
    // verification check produces FAIL evidence and a non-zero command result —
    // the previous implementation finalized PASS unconditionally here, so a
    // failed repeatability comparison still saved a PASS record.
    const failed = checkResults.filter((r) => !r.ok);
    if (store) {
      if (failed.length === 0) {
        // PASS is finalized ONLY after every mandatory phase completed and no
        // recorded check failed. An interrupted run stays RUNNING (never PASS).
        store.markStage('finalization');
        store.finalizePass({ target, checks: getCheckResults() });
        console.log(`Evidence: ${store.runDir}${path.sep}evidence.json`);
      } else {
        // Every failed check at this point is a repeatability comparison: any
        // pre-repeatability failure throws VerificationGateError inside the
        // core scenario before this point. A failed repeatability stage is
        // NEVER marked successful merely because its function returned.
        store.finalizeFail({
          target,
          errorName: 'FailedRecordedChecks',
          reason: `${failed.length} recorded verification check(s) failed after the verification gate: ${failed.map((r) => r.label).join('; ')}`,
          checks: getCheckResults(),
        });
        console.log(`Evidence: ${store.runDir}${path.sep}evidence.json`);
      }
    }
    // Explicit success contract for the CLI dispatcher: only an explicit true
    // counts as success (isFailure predicate).
    return failed.length === 0;
  } catch (err) {
    if (store) {
      // Sanitized FAIL record; redaction is applied inside the store. The
      // collected verification checks are preserved (R2B-R1-01). A failure to
      // persist FAIL evidence must never mask the primary error.
      try {
        store.finalizeFail({
          target,
          errorName: err && err.name ? String(err.name) : typeof err,
          reason: describeThrown(err),
          checks: getCheckResults(),
        });
      } catch {
        // Intentionally ignored — the primary failure is re-thrown below.
      }
    }
    throw err;
  }
}

/**
 * Real CLI command dispatch. Returns the process exit status:
 *   0 — success; 1 — failure (throw/reject, explicit false, or failed
 *   recorded checks); 2 — invalid command.
 */
export async function executeUpgradeCommand(command = 'all') {
  let ok = true;
  try {
    switch (command) {
      case 'target-protection':
        ok = !isFailure(scenarioUpgradeTargetProtection());
        break;
      case 'preflight':
        await withUpgradeClient(async (client) => {
          await upgradeIdentityChecks(client);
          await upgradeEmptyDatabaseChecks(client);
        });
        break;
      case 'all':
        ok = await scenarioUpgradeAll();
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
  const exitCode = await executeUpgradeCommand(process.argv[2] ?? 'all');
  if (exitCode !== 0) process.exit(exitCode);
}

// Only run the CLI when this module is the entry point; regression tests import
// the exported cores without triggering main().
const invokedAsMain = process.argv[1] &&
  import.meta.url === url.pathToFileURL(process.argv[1]).href;
if (invokedAsMain) {
  main();
}