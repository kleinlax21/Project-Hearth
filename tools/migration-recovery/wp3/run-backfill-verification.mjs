#!/usr/bin/env node
/**
 * Stage 2A.1B-WP3B — Isolated household ownership backfill verification runner.
 *
 * Executes the authorized controlled verification of candidate custom migration
 * 0002 (task_occurrences.household_id DATA backfill only) against ONE new
 * isolated PostgreSQL 16 environment (127.0.0.1:5436,
 * hearth_migration_backfill_test, user hearth_backfill_test) defined by
 * docker-compose.migration-backfill-test.yml.
 *
 * Workflow (fail-closed at every stage):
 *   1. Fail-closed target validation (backfill-target-guard.mjs: port 5436
 *      ONLY; never falls back to DATABASE_URL / dev / test / WP2A / WP2B).
 *   2. Mandatory identity + empty-database preconditions (a previously
 *      populated target is REFUSED, never reset automatically).
 *   3. Approved migration artifact hash verification (0000/0001/0002 SQL,
 *      journal ordering, previous WP2B live evidence SHA-256).
 *   4. Predecessor phase: the installed Drizzle migrator applies 0000 + 0001
 *      only (byte-identical predecessor assembly + derived two-entry journal).
 *   5. Scenario A (empty occurrence dataset, rollback-controlled).
 *   6. Approved deterministic 39-record fixture insertion + integrity checks.
 *   7. Complete pre-backfill capture (71 columns, catalog, history).
 *   8. Scenarios B-F: the ACTUAL five candidate statements executed inside
 *      explicitly rollback-controlled transactions on the dedicated client,
 *      with transaction-local row-count bookkeeping (set_config(..., true)).
 *   9. Scenario G: PostgreSQL catalog constraint inspection (documented,
 *      never weakened).
 *  10. Concurrency: two independently validated physical connections; the two
 *      ACTUAL candidate lock statements; bounded lock_timeout with expected
 *      SQLSTATE 55P03 for attempted application writes.
 *  11. Verification gate: ANY failed recorded check prevents the permanent
 *      migration invocation (VerificationGateError).
 *  12. Permanent migration: the full approved WP3 directory through the
 *      installed Drizzle migrator; complete before/after data diff (the ONLY
 *      permitted differences are the five expected task_occurrences.household_id
 *      changes); catalog structural invariance.
 *  13. Repeatability: second migrator run applies nothing; data/schema/history
 *      unchanged.
 *
 * The target URL is supplied exclusively via HEARTH_MIGRATION_BACKFILL_TEST_URL.
 * Credentials are never printed (safe-report.mjs redaction).
 *
 * Subcommands:
 *   target-protection  config-validation rejection matrix (no connections)
 *   preflight           read-only identity + empty-database check
 *   all                 full backfill verification workflow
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
import { readMigrationFiles } from 'drizzle-orm/migrator';
import {
  EXPECTED_BACKFILL_TARGET,
  BackfillTargetValidationError,
  validateBackfillTarget,
  backfillConnectionProperties,
  describeBackfillTarget,
} from './backfill-target-guard.mjs';
import { validateUpgradeTarget } from '../upgrade-target-guard.mjs';
import { validateMigrationTestTarget } from '../target-guard.mjs';
import { describeThrown, registerPasswordFromUrl } from '../safe-report.mjs';
import { UpgradeEvidenceRun } from '../wp2b-evidence.mjs';
import {
  MandatoryPreconditionError,
  isFailure,
  EXPECTED_TABLES,
  EXPECTED_FOREIGN_KEYS,
  EXPECTED_INDEXES,
} from '../run-verification.mjs';
import {
  VerificationGateError,
  insertFixtures,
  captureOriginalRows,
  captureAllRows,
  compareCaptured,
  snapshot,
  checkCatalogCounts,
  checkCandidateCatalogMetadata,
  checkOwnershipDerivation,
  checkOccurrenceHouseholdIdsNull,
  checkRecurringTaskAdditiveDefaults,
  checkStockBalanceThresholds,
  ADDITIVE_COLUMNS,
  EXPECTED_UPGRADE_CATALOG,
} from '../run-upgrade-verification.mjs';
import {
  FIXTURES,
  FIXTURE_INSERT_ORDER,
  FIXTURE_ROW_COUNTS,
  BASELINE_COLUMNS,
  checkFixtureIntegrity,
  EXPECTED_OCCURRENCE_OWNERSHIP,
  EXPECTED_OCCURRENCE_IDS,
  EXPECTED_TASK_IDS,
  HOUSEHOLD_A,
  HOUSEHOLD_B,
  OCC,
  TASK,
} from '../fixtures.mjs';

const HERE = path.dirname(url.fileURLToPath(import.meta.url));
const RECOVERY = path.dirname(HERE);
const WP3_MIGRATIONS = path.join(HERE, 'migrations');
const APPROVED_WP2_MIGRATIONS = path.join(RECOVERY, 'migrations');
// Dedicated run-scoped evidence root for WP3B (never reuses the WP2B location).
const EVIDENCE_WP3_DIR = path.join(RECOVERY, 'evidence-wp3');
const WP2B_EVIDENCE_FILE = path.join(
  RECOVERY, 'evidence-wp2b', '2026-12-17T16-57-10-412Z-c15e489bd248', 'evidence.json');

export class MigrationArtifactError extends Error {
  constructor(message) {
    super(message);
    this.name = 'MigrationArtifactError';
  }
}

// Approved, Codex-reviewed artifact hashes (WP3A-R1 commit 222ce9a).
export const APPROVED_WP3_HASHES = Object.freeze({
  '0000_mean_spectrum':
    '7191e76b2807de15327368f340ea6cb309b4101a207088518f665f8248e55a37',
  '0001_additive_stage2a':
    '49f21b66dd481bbfa826296655b15dd782dcfbc1da06905e28852507c7760a38',
  '0002_backfill_task_occurrence_households':
    '10df8433367c2d67aa45202e120d76725541c845e154c5aa1135c6f457d73495',
});

export const APPROVED_JOURNAL_WHENS = Object.freeze({
  '0000_mean_spectrum': 1797448172558,
  '0001_additive_stage2a': 1797457735859,
  '0002_backfill_task_occurrence_households': 1797527721411,
});

export const APPROVED_WP2B_EVIDENCE_SHA256 =
  'edc2d65fff67c4019b4cc6e81e5ecb4e8d017ac3ac2deeb9e0811769bd8b485c';

const CANDIDATE_0002_TAG = '0002_backfill_task_occurrence_households';
// ---------------------------------------------------------------------------
// Check recording (mirrors the WP2 runner's fail-closed convention)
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

function recordPureResults(results) {
  for (const r of results) check(r.label, r.ok, r.detail);
}

// ---------------------------------------------------------------------------
// Approved artifact verification (filesystem read only; pure)
// ---------------------------------------------------------------------------

export function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function fileSha256(dir, tag) {
  return sha256File(path.join(dir, `${tag}.sql`));
}

/**
 * Verify the approved WP3 migration artifacts: the three SQL file hashes, the
 * journal ordering/timestamps and the byte-identical relationship between the
 * WP3 predecessor copies and the approved WP2 directory. Pure (filesystem only);
 * throws MigrationArtifactError on any mismatch — MUST run before execution.
 *
 * @param {Record<string, string>} [expectedHashes] - injectable for tests
 * @param {Record<string, number>} [expectedWhens] - injectable for tests
 * @returns {Record<string, string>} computed hashes
 */
export function verifyWp3MigrationArtifacts(
  expectedHashes = APPROVED_WP3_HASHES,
  expectedWhens = APPROVED_JOURNAL_WHENS,
) {
  const computed = {};
  const mismatches = [];
  for (const tag of Object.keys(expectedHashes)) {
    const actual = fileSha256(WP3_MIGRATIONS, tag);
    computed[tag] = actual;
    if (actual !== expectedHashes[tag]) mismatches.push(tag);
  }
  // The WP3 predecessor copies must be byte-identical to the approved WP2 set.
  for (const tag of ['0000_mean_spectrum', '0001_additive_stage2a']) {
    const wp2Hash = fileSha256(APPROVED_WP2_MIGRATIONS, tag);
    if (wp2Hash !== expectedHashes[tag]) {
      mismatches.push(`${tag} (approved WP2 directory)`);
    }
  }
  if (mismatches.length > 0) {
    throw new MigrationArtifactError(
      `Migration artifact hash mismatch: ${mismatches.join(', ')}`,
    );
  }

  // Journal ordering and timestamps.
  const journal = JSON.parse(
    fs.readFileSync(path.join(WP3_MIGRATIONS, 'meta', '_journal.json'), 'utf8'),
  );
  const entries = journal.entries ?? [];
  if (entries.length !== 3) {
    throw new MigrationArtifactError(
      `WP3 journal must contain exactly 3 entries; found ${entries.length}`,
    );
  }
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (entry.idx !== i) {
      throw new MigrationArtifactError(`Journal idx out of order at ${i}`);
    }
    if (entry.when !== expectedWhens[entry.tag]) {
      throw new MigrationArtifactError(
        `Journal timestamp mismatch for ${entry.tag}: ${entry.when}`,
      );
    }
    if (i > 0 && entry.when <= entries[i - 1].when) {
      throw new MigrationArtifactError('Journal `when` values are not strictly increasing');
    }
    if (!fs.existsSync(path.join(WP3_MIGRATIONS, `${entry.tag}.sql`))) {
      throw new MigrationArtifactError(`Journal tag ${entry.tag} has no SQL file`);
    }
  }
  return computed;
}

/**
 * Verify the preserved WP2B live evidence SHA-256. Throws when the evidence is
 * missing or does not match the approved hash (fail closed before live runs).
 */
export function verifyWp2bEvidenceHash(evidencePath = WP2B_EVIDENCE_FILE) {
  if (!fs.existsSync(evidencePath)) {
    throw new MigrationArtifactError(
      `Approved WP2B live evidence is missing: ${evidencePath}`,
    );
  }
  const actual = sha256File(evidencePath);
  if (actual !== APPROVED_WP2B_EVIDENCE_SHA256) {
    throw new MigrationArtifactError(
      `WP2B live evidence hash mismatch: expected ${APPROVED_WP2B_EVIDENCE_SHA256}, got ${actual}`,
    );
  }
  return actual;
}
/**
 * Read the ACTUAL five approved candidate SQL statements through the INSTALLED
 * Drizzle migration reader and verify the candidate hash before returning them.
 * The statements are never rewritten or substituted.
 *
 * @param {string} [migrationsFolder] - injectable for tests
 * @param {string} [expectedHash] - injectable for tests
 * @returns {string[]} the five candidate statements, in journal order
 */
export function readCandidateStatements(
  migrationsFolder = WP3_MIGRATIONS,
  expectedHash = APPROVED_WP3_HASHES[CANDIDATE_0002_TAG],
) {
  const migrations = readMigrationFiles({ migrationsFolder });
  if (migrations.length !== 3) {
    throw new MigrationArtifactError(
      `Expected 3 migrations in the WP3 chain; reader found ${migrations.length}`,
    );
  }
  const candidate = migrations.find((m) => m.hash === expectedHash);
  if (!candidate) {
    throw new MigrationArtifactError(
      `Installed reader did not expose the candidate 0002 with approved hash ${expectedHash}`,
    );
  }
  const statements = candidate.sql;
  if (!Array.isArray(statements) || statements.length !== 5) {
    throw new MigrationArtifactError(
      `Candidate 0002 must expose exactly 5 statements; found ${statements?.length ?? 'none'}`,
    );
  }
  return statements.map((s) => s);
}

const LOCK_FORM = new RegExp(
  '^LOCK TABLE "[a-z_]+" IN (?:SHARE MODE|SHARE ROW EXCLUSIVE MODE);$',
);

/**
 * Strip explanatory comment-only lines (the candidate file documents its lock
 * statements with leading `--` comments; PostgreSQL ignores them, and the
 * validation must focus on the executable form).
 */
function stripCommentLines(text) {
  return String(text)
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('--'))
    .join('\n')
    .trim();
}

/**
 * Validate that the two candidate lock statements carry the documented
 * single-table single-mode form, in the documented order. Pure; throws
 * MigrationArtifactError otherwise.
 */
export function validateLockStatements(statements) {
  if (!Array.isArray(statements) || statements.length !== 5) {
    throw new MigrationArtifactError('Candidate statements must number exactly five');
  }
  const expected = [
    ['recurring_tasks', 'SHARE MODE'],
    ['task_occurrences', 'SHARE ROW EXCLUSIVE MODE'],
  ];
  for (let i = 0; i < 2; i += 1) {
    const executable = stripCommentLines(statements[i]);
    if (!LOCK_FORM.test(executable)) {
      throw new MigrationArtifactError(
        `Lock statement ${i + 1} does not match the documented single-table single-mode form`,
      );
    }
    if (!executable.includes(`"${expected[i][0]}"`) || !executable.includes(expected[i][1])) {
      throw new MigrationArtifactError(
        `Lock statement ${i + 1} targets the wrong table or mode`,
      );
    }
  }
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
const OWNERSHIP_SQL =
  `SELECT o.id AS occurrence_id, o.task_id, o.household_id AS occurrence_household_id, ` +
  `t.household_id AS task_household_id FROM task_occurrences o ` +
  `LEFT JOIN recurring_tasks t ON o.task_id = t.id ORDER BY o.id`;
const BOOKKEEPING_SQL =
  `SELECT nullif(current_setting('hearth.wp3a_0002.pre_populated', true), '') AS pre_populated, ` +
  `nullif(current_setting('hearth.wp3a_0002.updated', true), '') AS updated`;
const SCENARIO_G_FK_SQL =
  `SELECT con.conname, s.relname AS source_table, t.relname AS target_table ` +
  `FROM pg_constraint con ` +
  `JOIN pg_class s ON con.conrelid = s.oid ` +
  `JOIN pg_class t ON con.confrelid = t.oid ` +
  `JOIN pg_namespace ns ON con.connamespace = ns.oid ` +
  `WHERE ns.nspname = 'public' AND con.contype = 'f' ` +
  `AND ((s.relname = 'task_occurrences' AND t.relname = 'recurring_tasks') ` +
  `  OR (s.relname = 'recurring_tasks' AND t.relname = 'households')) ` +
  `ORDER BY con.conname`;
const SCENARIO_G_NULLABILITY_SQL =
  `SELECT column_name, is_nullable FROM information_schema.columns ` +
  `WHERE table_schema = 'public' AND table_name = 'recurring_tasks' ` +
  `AND column_name = 'household_id'`;
// ---------------------------------------------------------------------------
// Mandatory safety preconditions (fail-closed)
// ---------------------------------------------------------------------------

export async function backfillIdentityChecks(client) {
  const identity = (await client.query(IDENTITY_SQL)).rows[0];
  mandatoryCheck('identity: connected database is hearth_migration_backfill_test',
    identity.db === 'hearth_migration_backfill_test', `current_database()=${identity.db}`);
  mandatoryCheck('identity: connected user is hearth_backfill_test',
    identity.usr === 'hearth_backfill_test', `current_user=${identity.usr}`);
  // inet_server_port() reports the container-internal listen port (5432).
  // The host mapping 127.0.0.1:5436 -> container 5432 is verified via
  // filtered docker inspection during the live WP3B run.
  mandatoryCheck('identity: server listen port is 5432 (container-internal; host mapping 5436->5432 verified via docker inspect)',
    String(identity.port) === '5432', `inet_server_port()=${identity.port}`);
  mandatoryCheck('identity: engine is PostgreSQL 16',
    /PostgreSQL 16\./.test(identity.version), String(identity.version).split(',')[0]);
  // Return the OBSERVED identity for evidence (never substituted).
  return identity;
}

export async function backfillEmptyDatabaseChecks(client) {
  const publicTables = (await client.query(PUBLIC_TABLES_SQL)).rows.map((r) => r.tablename);
  const historyExists =
    (await client.query(HISTORY_EXISTS_SQL)).rows[0].reg !== null;
  // MANDATORY: a previously populated backfill target is REFUSED and reported
  // for independent review. It is never automatically erased or reset.
  mandatoryCheck('preflight: backfill target database is empty (a populated target is refused, never reset)',
    publicTables.length === 0 && !historyExists,
    publicTables.length > 0
      ? `public tables present: ${publicTables.join(', ')}`
      : historyExists
        ? 'drizzle.__drizzle_migrations already present'
        : '');
}

function expectedHistoryEntries(count) {
  const journal = JSON.parse(
    fs.readFileSync(path.join(WP3_MIGRATIONS, 'meta', '_journal.json'), 'utf8'),
  );
  return journal.entries.slice(0, count).map((e) => ({
    hash: fileSha256(WP3_MIGRATIONS, e.tag),
    created_at: String(e.when),
  }));
}

function normalizeHistoryRows(rows) {
  return rows.map((r) => ({ hash: String(r.hash), created_at: String(r.created_at) }));
}

function historyMatchesExpected(actual, expected) {
  return JSON.stringify(actual) === JSON.stringify(expected);
}

/**
 * MANDATORY history verification: exactly `expectedCount` entries whose hashes
 * and created_at values match the first `expectedCount` journal entries.
 * Returns the OBSERVED normalized history for evidence.
 */
export async function backfillHistoryChecks(client, expectedCount, stageLabel) {
  const rows = (await client.query(HISTORY_SQL)).rows;
  const actual = normalizeHistoryRows(rows);
  const expected = expectedHistoryEntries(expectedCount);
  mandatoryCheck(`history: exactly ${expectedCount} entr${expectedCount === 1 ? 'y' : 'ies'} after ${stageLabel}`,
    actual.length === expectedCount, `found ${actual.length}`);
  mandatoryCheck(`history: hashes and timestamps match the approved journal (${stageLabel})`,
    historyMatchesExpected(actual, expected),
    `expected created_at: ${expected.map((h) => h.created_at).join(', ')}`);
  return actual;
}

// ---------------------------------------------------------------------------
// Predecessor-only migration assembly (0000 + 0001, byte-identical)
// ---------------------------------------------------------------------------

/**
 * Build an isolated predecessor migration directory: byte-identical copies of
 * 0000_mean_spectrum.sql and 0001_additive_stage2a.sql plus a DERIVED journal
 * containing only their original two entries. The approved WP3 directory is
 * never altered. Candidate 0002 is NOT included (applied only in the permanent
 * phase, from the approved directory itself).
 *
 * @param {string} [destDir] - destination; created via mkdtemp when omitted
 * @returns {string} the prepared directory
 */
export function preparePredecessorMigrationDirectory(destDir) {
  const target = destDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-wp3-predecessor-'));
  fs.mkdirSync(path.join(target, 'meta'), { recursive: true });

  for (const tag of ['0000_mean_spectrum', '0001_additive_stage2a']) {
    const srcSql = path.join(WP3_MIGRATIONS, `${tag}.sql`);
    const destSql = path.join(target, `${tag}.sql`);
    fs.copyFileSync(srcSql, destSql);
    const srcHash = sha256File(srcSql);
    const destHash = sha256File(destSql);
    if (srcHash !== destHash || destHash !== APPROVED_WP3_HASHES[tag]) {
      throw new MigrationArtifactError(`Predecessor preparation failed: ${tag} copy hash mismatch.`);
    }
  }

  // Derived journal: only the first two entries (timestamps untouched).
  const srcJournal = JSON.parse(
    fs.readFileSync(path.join(WP3_MIGRATIONS, 'meta', '_journal.json'), 'utf8'),
  );
  if (srcJournal.entries.length !== 3) {
    throw new MigrationArtifactError('Predecessor preparation failed: unexpected journal shape.');
  }
  const derivedJournal = {
    version: srcJournal.version,
    dialect: srcJournal.dialect,
    entries: [{ ...srcJournal.entries[0] }, { ...srcJournal.entries[1] }],
  };
  fs.writeFileSync(
    path.join(target, 'meta', '_journal.json'),
    `${JSON.stringify(derivedJournal, null, 2)}\n`,
  );
  return target;
}
// ---------------------------------------------------------------------------
// Pure expectation helpers (fixture-derived; never from database results)
// ---------------------------------------------------------------------------

/** Expected per-household occurrence counts derived ONLY from the fixtures. */
export const EXPECTED_OWNERSHIP_COUNTS = Object.freeze({
  [HOUSEHOLD_A]: Object.values(EXPECTED_OCCURRENCE_OWNERSHIP)
    .filter((e) => e.householdId === HOUSEHOLD_A).length,
  [HOUSEHOLD_B]: Object.values(EXPECTED_OCCURRENCE_OWNERSHIP)
    .filter((e) => e.householdId === HOUSEHOLD_B).length,
});

/**
 * Verify the POST-backfill ownership mapping: every expected occurrence is
 * present exactly once with occurrence_household_id EQUAL to the fixture-derived
 * authoritative household, and the per-household counts match the fixture
 * expectation. Pure; returns { label, ok, detail } results.
 */
export function checkBackfilledOwnership(rows, expected = EXPECTED_OCCURRENCE_OWNERSHIP) {
  const results = [];
  const expectedIds = Object.keys(expected);
  const actualById = new Map();
  let duplicates = 0;
  for (const r of rows) {
    const key = String(r.occurrence_id ?? r.id ?? '');
    if (actualById.has(key)) duplicates += 1;
    else actualById.set(key, r);
  }
  const expectedSet = new Set(expectedIds);
  const missing = expectedIds.filter((id) => !actualById.has(id));
  const unexpected = [...actualById.keys()].filter((id) => !expectedSet.has(id));
  results.push({
    label: 'backfilled ownership: every fixture occurrence appears exactly once',
    ok: missing.length === 0 && unexpected.length === 0 && duplicates === 0,
    detail: `missing=${missing.length} unexpected=${unexpected.length} duplicates=${duplicates}`,
  });

  const wrong = [];
  const stillNull = [];
  const counts = new Map();
  for (const [id, r] of actualById) {
    const exp = expected[id];
    if (!exp) continue;
    if (!Object.prototype.hasOwnProperty.call(r, 'occurrence_household_id')) {
      wrong.push(`${id} (household_id property missing)`);
      continue;
    }
    if (r.occurrence_household_id === null || r.occurrence_household_id === undefined) {
      stillNull.push(id);
      continue;
    }
    if (r.occurrence_household_id !== exp.householdId) wrong.push(id);
    counts.set(r.occurrence_household_id, (counts.get(r.occurrence_household_id) ?? 0) + 1);
  }
  results.push({
    label: 'backfilled ownership: every occurrence household matches the fixture-derived authoritative household',
    ok: wrong.length === 0,
    detail: wrong.length ? `wrong: ${wrong.join(', ')}` : '',
  });
  results.push({
    label: 'backfilled ownership: no occurrence household remains SQL NULL',
    ok: stillNull.length === 0,
    detail: stillNull.length ? `still NULL: ${stillNull.join(', ')}` : '',
  });
  for (const [household, expectedCount] of Object.entries(EXPECTED_OWNERSHIP_COUNTS)) {
    const actualCount = counts.get(household) ?? 0;
    results.push({
      label: `backfilled ownership: ${expectedCount} occurrence(s) assigned to household ${household}`,
      ok: actualCount === expectedCount,
      detail: `expected ${expectedCount}, found ${actualCount}`,
    });
  }
  return results;
}
/**
 * Column-level before/after diff of captured application rows, keyed on the
 * stable 'id' first column. Detects missing rows, added rows, changed cells
 * (per column) and reports them per table. Pure.
 */
export function diffCapturedColumnLevel(before, after) {
  const perTable = [];
  for (const table of FIXTURE_INSERT_ORDER) {
    const b = before[table] ?? [];
    const a = after[table] ?? [];
    const cols = [...BASELINE_COLUMNS[table], ...(ADDITIVE_COLUMNS[table] ?? [])];
    const bById = new Map(b.map((r) => [String(r[0]), r]));
    const aById = new Map(a.map((r) => [String(r[0]), r]));
    const missing = [...bById.keys()].filter((id) => !aById.has(id));
    const added = [...aById.keys()].filter((id) => !bById.has(id));
    const changedCells = [];
    for (const [id, bRow] of bById) {
      const aRow = aById.get(id);
      if (!aRow) continue;
      for (let i = 0; i < cols.length; i += 1) {
        if (JSON.stringify(bRow[i] ?? null) !== JSON.stringify(aRow[i] ?? null)) {
          changedCells.push({ id, column: cols[i], before: bRow[i] ?? null, after: aRow[i] ?? null });
        }
      }
    }
    perTable.push({ table, missing, added, changedCells });
  }
  return perTable;
}

// ---------------------------------------------------------------------------
// Rollback-controlled candidate execution helpers
// ---------------------------------------------------------------------------

/**
 * Execute the ACTUAL five candidate statements inside ONE explicitly controlled
 * transaction on the dedicated client, then ALWAYS roll it back. An optional
 * `beforeStatements` hook performs scenario-specific temporary modifications
 * INSIDE the transaction (never committed). An optional `afterStatements`
 * hook observes the in-transaction state (row-count bookkeeping, ownership).
 *
 * Returns { observation, error }. `error` is set (and the transaction rolled
 * back) when the candidate SQL raised; the error is returned rather than
 * thrown so scenarios can classify the expected application exception.
 */
export async function runCandidateStatementsRolledBack(client, statements, hooks = {}) {
  await client.query('BEGIN');
  let error = null;
  let observation = null;
  try {
    if (hooks.beforeStatements) await hooks.beforeStatements(client);
    for (const stmt of statements) {
      await client.query(stmt);
    }
    if (hooks.afterStatements) observation = await hooks.afterStatements(client);
  } catch (err) {
    error = err;
  }
  // Every scenario rolls back: temporary modifications can never persist.
  await client.query('ROLLBACK');
  return { observation, error };
}

async function readTransactionBookkeeping(client) {
  const rows = (await client.query(BOOKKEEPING_SQL)).rows[0];
  return {
    pre_populated: rows?.pre_populated ?? null,
    updated: rows?.updated ?? null,
  };
}

async function readOccurrenceOwnership(client) {
  return (await client.query(OWNERSHIP_SQL)).rows;
}

/**
 * Classify the expected application-specific prerequisite exception (Scenario E):
 * PostgreSQL RAISE EXCEPTION yields SQLSTATE P0001 and the candidate's own
 * message. Any other error (syntax, connection, unrelated SQL) is NOT accepted.
 */
export function isExpectedPrerequisiteConflict(err) {
  return !!err && err.code === 'P0001'
    && /WP3A 0002 prerequisite failure/.test(String(err.message))
    && /conflicting/.test(String(err.message));
}
// ---------------------------------------------------------------------------
// Rollback-controlled scenarios (the ACTUAL candidate SQL, never rewritten)
// ---------------------------------------------------------------------------

async function temporarilySetOwnership(client, assignments) {
  for (const [occurrenceId, householdId] of assignments) {
    await client.query(
      `UPDATE task_occurrences SET household_id = $1 WHERE id = $2`,
      [householdId, occurrenceId],
    );
  }
}

/**
 * MANDATORY baseline-restoration verification after every rollback scenario:
 * the complete 71-column application dataset must equal the pre-scenario
 * baseline and the migration history must still hold exactly two entries.
 */
export async function verifyBaselineRestored(client, baselineData, label) {
  const after = await captureAllRows(client);
  const identical = JSON.stringify(baselineData) === JSON.stringify(after);
  check(`baseline restoration (${label}): complete application dataset identical`, identical);
  const history = (await client.query(HISTORY_SQL)).rows;
  check(`baseline restoration (${label}): migration history still exactly 2 entries`,
    history.length === 2, `found ${history.length}`);
}

/**
 * SCENARIO A — Empty occurrence dataset. Executed immediately after the
 * predecessor migration and BEFORE fixture insertion. The candidate must
 * complete successfully, change zero occurrences and leave the two-entry
 * history untouched. Rollback restores the pre-scenario state.
 */
export async function scenarioAEmptyDataset(client, statements, { record } = {}) {
  const countBefore = (await client.query(`SELECT count(*)::int AS c FROM task_occurrences`)).rows[0].c;
  const { observation, error } = await runCandidateStatementsRolledBack(client, statements, {
    afterStatements: readTransactionBookkeeping,
  });
  check('scenario A: candidate SQL completes successfully against the empty occurrence table',
    !error, error ? describeThrown(error) : '');
  check('scenario A: zero occurrences changed (transaction-local updated=0, pre_populated=0)',
    observation?.updated === '0' && observation?.pre_populated === '0',
    observation ? `updated=${observation.updated} pre_populated=${observation.pre_populated}` : 'no observation');
  const countAfter = (await client.query(`SELECT count(*)::int AS c FROM task_occurrences`)).rows[0].c;
  check('scenario A: occurrence count unchanged (still empty; no fixture records deleted to manufacture emptiness)',
    countBefore === 0 && countAfter === 0, `before=${countBefore} after=${countAfter}`);
  // Scenario A runs before fixture insertion: the pre-scenario state is the
  // empty schema, so restoration is verified by the explicit count check above
  // plus the two-entry history verification below.
  await backfillHistoryChecks(client, 2, 'scenario A');
  record?.('scenarioA', {
    expectation: 'success; zero occurrences changed; history unchanged; rollback restores state',
    observedError: error ? describeThrown(error) : null,
    observedBookkeeping: observation ?? null,
    occurrencesBefore: countBefore,
    occurrencesAfter: countAfter,
  });
}
/**
 * SCENARIO B — All five occurrences unresolved (populated synthetic baseline).
 * The candidate must assign exactly five ownership values with the expected
 * three/two household distribution; rollback restores the five NULL values.
 */
export async function scenarioBAllUnresolved(client, statements, { baselineData, record } = {}) {
  const { observation, error } = await runCandidateStatementsRolledBack(client, statements, {
    afterStatements: async (c) => ({
      ...(await readTransactionBookkeeping(c)),
      ownership: await readOccurrenceOwnership(c),
    }),
  });
  check('scenario B: candidate SQL completes successfully', !error, error ? describeThrown(error) : '');
  check('scenario B: exactly five occurrences acquired ownership (transaction-local updated=5)',
    observation?.updated === '5', observation ? `updated=${observation.updated}` : 'no observation');
  check('scenario B: pre-update populated count was zero (transaction-local pre_populated=0)',
    observation?.pre_populated === '0', observation ? `pre_populated=${observation.pre_populated}` : 'no observation');
  recordPureResults(checkBackfilledOwnership(observation?.ownership ?? []));
  await verifyBaselineRestored(client, baselineData, 'scenario B');
  await backfillHistoryChecks(client, 2, 'scenario B');
  record?.('scenarioB', {
    expectation: 'five occurrences acquire ownership; three/two household distribution; rollback restores NULL values',
    observedError: error ? describeThrown(error) : null,
    observedBookkeeping: observation
      ? { pre_populated: observation.pre_populated, updated: observation.updated }
      : null,
    observedInTransactionOwnership: observation?.ownership ?? null,
  });
}

/**
 * SCENARIO C — Mixed existing ownership. Inside the rollback-controlled
 * transaction a subset of occurrences is prepopulated with their correct
 * authoritative ownership (both households); only unresolved occurrences may
 * be updated by the candidate.
 */
export async function scenarioCMixedOwnership(client, statements, { baselineData, record } = {}) {
  // Correct authoritative ownership for a two-household subset.
  const prepopulated = [
    [OCC.A_FILTER_DONE, HOUSEHOLD_A],
    [OCC.B_FILTER_DONE, HOUSEHOLD_B],
  ];
  const { observation, error } = await runCandidateStatementsRolledBack(client, statements, {
    beforeStatements: (c) => temporarilySetOwnership(c, prepopulated),
    afterStatements: async (c) => ({
      ...(await readTransactionBookkeeping(c)),
      ownership: await readOccurrenceOwnership(c),
    }),
  });
  check('scenario C: candidate SQL completes successfully', !error, error ? describeThrown(error) : '');
  check('scenario C: only the three unresolved occurrences were updated (transaction-local updated=3)',
    observation?.updated === '3', observation ? `updated=${observation.updated}` : 'no observation');
  check('scenario C: pre-existing matching ownership counted, not rewritten (transaction-local pre_populated=2)',
    observation?.pre_populated === '2', observation ? `pre_populated=${observation.pre_populated}` : 'no observation');
  recordPureResults(checkBackfilledOwnership(observation?.ownership ?? []));
  await verifyBaselineRestored(client, baselineData, 'scenario C');
  await backfillHistoryChecks(client, 2, 'scenario C');
  record?.('scenarioC', {
    expectation: 'only unresolved occurrences updated; existing matching ownership unchanged; all five completed',
    observedError: error ? describeThrown(error) : null,
    prepopulatedInsideTransaction: prepopulated.map(([id, hh]) => ({ occurrence: id, household: hh })),
    observedBookkeeping: observation
      ? { pre_populated: observation.pre_populated, updated: observation.updated }
      : null,
    observedInTransactionOwnership: observation?.ownership ?? null,
  });
}
/**
 * SCENARIO D — All occurrences already correct. Zero backfill updates must
 * occur; already-correct rows are not rewritten.
 */
export async function scenarioDAllCorrect(client, statements, { baselineData, record } = {}) {
  const correctAssignments = Object.entries(EXPECTED_OCCURRENCE_OWNERSHIP)
    .map(([occurrenceId, exp]) => [occurrenceId, exp.householdId]);
  const { observation, error } = await runCandidateStatementsRolledBack(client, statements, {
    beforeStatements: (c) => temporarilySetOwnership(c, correctAssignments),
    afterStatements: async (c) => ({
      ...(await readTransactionBookkeeping(c)),
      ownership: await readOccurrenceOwnership(c),
    }),
  });
  check('scenario D: candidate SQL completes successfully', !error, error ? describeThrown(error) : '');
  check('scenario D: zero backfill updates (transaction-local updated=0)',
    observation?.updated === '0', observation ? `updated=${observation.updated}` : 'no observation');
  check('scenario D: pre-update populated count is five (transaction-local pre_populated=5)',
    observation?.pre_populated === '5', observation ? `pre_populated=${observation.pre_populated}` : 'no observation');
  recordPureResults(checkBackfilledOwnership(observation?.ownership ?? []));
  await verifyBaselineRestored(client, baselineData, 'scenario D');
  await backfillHistoryChecks(client, 2, 'scenario D');
  record?.('scenarioD', {
    expectation: 'zero backfill updates; no unnecessary rewrite of already-correct rows',
    observedError: error ? describeThrown(error) : null,
    observedBookkeeping: observation
      ? { pre_populated: observation.pre_populated, updated: observation.updated }
      : null,
    observedInTransactionOwnership: observation?.ownership ?? null,
  });
}

/**
 * SCENARIO E — Conflicting non-null ownership. One synthetic occurrence is
 * temporarily assigned the OPPOSITE existing synthetic household inside the
 * rollback-controlled transaction. The prerequisite block must raise the
 * specific ownership-conflict exception (SQLSTATE P0001); the conflicting
 * value is never silently repaired; history remains at two entries.
 */
export async function scenarioEConflictingOwnership(client, statements, { baselineData, record } = {}) {
  // OCC.B_FILTER_DONE's parent task belongs to Household B; assign it the
  // opposite existing household (A) — a conflict that must abort the migration.
  const conflict = [[OCC.B_FILTER_DONE, HOUSEHOLD_A]];
  const { observation, error } = await runCandidateStatementsRolledBack(client, statements, {
    beforeStatements: (c) => temporarilySetOwnership(c, conflict),
    afterStatements: readTransactionBookkeeping,
  });
  check('scenario E: the prerequisite block raises the specific ownership-conflict exception',
    isExpectedPrerequisiteConflict(error),
    error ? `${error.code ?? '(no code)'}: ${describeThrown(error)}` : 'no error raised (conflict NOT detected)');
  check('scenario E: no bookkeeping observation escapes the aborted transaction',
    observation === null, observation ? JSON.stringify(observation) : '');
  await verifyBaselineRestored(client, baselineData, 'scenario E');
  await backfillHistoryChecks(client, 2, 'scenario E');
  record?.('scenarioE', {
    expectation: 'prerequisite block raises SQLSTATE P0001 ownership-conflict exception; no silent repair; history stays at two entries',
    conflictAssignment: conflict.map(([id, hh]) => ({ occurrence: id, household: hh })),
    observedErrorCode: error?.code ?? null,
    observedErrorMessage: error ? describeThrown(error) : null,
    expectedExceptionClassifiedCorrectly: isExpectedPrerequisiteConflict(error),
  });
}
/**
 * SCENARIO F — Rollback after successful update. Demonstrates that actual
 * ownership modifications are transactional: the candidate succeeds inside the
 * controlled transaction, ownership values change INSIDE it, and the explicit
 * rollback restores the complete original dataset. The candidate SQL is never
 * modified to simulate failure.
 */
export async function scenarioFRollbackAfterUpdate(client, statements, { baselineData, record } = {}) {
  const { observation, error } = await runCandidateStatementsRolledBack(client, statements, {
    afterStatements: async (c) => ({
      ...(await readTransactionBookkeeping(c)),
      ownership: await readOccurrenceOwnership(c),
    }),
  });
  check('scenario F: candidate SQL completes successfully inside the controlled transaction',
    !error, error ? describeThrown(error) : '');
  check('scenario F: ownership values changed inside the transaction (updated=5)',
    observation?.updated === '5', observation ? `updated=${observation.updated}` : 'no observation');
  recordPureResults(checkBackfilledOwnership(observation?.ownership ?? []));
  // The helper ALWAYS rolls back; verify the complete original dataset is back.
  await verifyBaselineRestored(client, baselineData, 'scenario F');
  await backfillHistoryChecks(client, 2, 'scenario F');
  record?.('scenarioF', {
    expectation: 'ownership changes are transactional; explicit rollback restores the complete original dataset',
    observedError: error ? describeThrown(error) : null,
    observedBookkeeping: observation
      ? { pre_populated: observation.pre_populated, updated: observation.updated }
      : null,
    observedInTransactionOwnership: observation?.ownership ?? null,
  });
}

/**
 * SCENARIO G — Existing prerequisite constraints (read-only catalog
 * inspection). Documents which impossible fixture states the preserved
 * PostgreSQL constraints prevent. Constraints are NEVER disabled, removed or
 * weakened to manufacture orphan records.
 */
export async function scenarioGConstraints(client, { record } = {}) {
  const fks = (await client.query(SCENARIO_G_FK_SQL)).rows;
  const occTaskFks = fks.filter((r) => r.source_table === 'task_occurrences' && r.target_table === 'recurring_tasks');
  const taskHhFks = fks.filter((r) => r.source_table === 'recurring_tasks' && r.target_table === 'households');
  check('scenario G: task_occurrences.task_id -> recurring_tasks foreign key exists (prevents orphan occurrences)',
    occTaskFks.length === 1, `found ${occTaskFks.length}: ${occTaskFks.map((r) => r.conname).join(', ') || '(none)'}`);
  check('scenario G: recurring_tasks.household_id -> households foreign key exists (prevents missing authoritative households)',
    taskHhFks.length === 1, `found ${taskHhFks.length}: ${taskHhFks.map((r) => r.conname).join(', ') || '(none)'}`);
  const nullability = (await client.query(SCENARIO_G_NULLABILITY_SQL)).rows[0];
  check('scenario G: recurring_tasks.household_id is NOT NULL (prevents NULL authoritative households)',
    nullability?.is_nullable === 'NO', `is_nullable=${nullability?.is_nullable ?? '(missing)'}`);
  const observations = {
    documented: [
      'Orphan task occurrences (task_id referencing a missing recurring task) are PREVENTED by the task_occurrences -> recurring_tasks foreign key.',
      'A NULL authoritative recurring_tasks.household_id is PREVENTED by the recurring_tasks.household_id NOT NULL constraint.',
      'An authoritative household_id that does not exist in households is PREVENTED by the recurring_tasks -> households foreign key.',
      'The conflicting non-null occurrence household state (scenario E) remains independently reachable until WP4: task_occurrences.household_id is nullable and unconstrained in this stage.',
    ],
    observedForeignKeys: fks,
    observedHouseholdIdNullability: nullability ?? null,
    note: 'No constraint was disabled, removed or weakened; impossible states are documented, not manufactured.',
  };
  record?.('scenarioG', observations);
  return observations;
}
// ---------------------------------------------------------------------------
// Concurrency and lock verification (two independently validated connections)
// ---------------------------------------------------------------------------

/**
 * Concurrency/lock exercise against the authorized 5436 target ONLY:
 *   A. Connection A begins a transaction and executes the TWO ACTUAL approved
 *      candidate lock statements in their documented order.
 *   B. Connection B (independently identity-validated) demonstrates ordinary
 *      reads remain possible, and that attempted writes to recurring_tasks and
 *      task_occurrences cannot proceed while the locks are held. A bounded
 *      PostgreSQL lock_timeout with expected SQLSTATE 55P03 is the accepted
 *      demonstration; an unrelated SQL failure is NOT a successful lock test.
 * Locks are released through rollback; both connections are restored/released;
 * the complete baseline must remain unchanged.
 */
export async function coreConcurrencyLocks({ clientA, clientB, statements, record } = {}) {
  validateLockStatements(statements);
  const lockRecurring = statements[0];
  const lockOccurrences = statements[1];

  // Independent identity validation of BOTH physical connections (mandatory).
  const identityA = await backfillIdentityChecks(clientA);
  const identityB = await backfillIdentityChecks(clientB);
  const observations = {
    connectionAIdentity: { database: identityA.db, user: identityA.usr, internalServerPort: String(identityA.port) },
    connectionBIdentity: { database: identityB.db, user: identityB.usr, internalServerPort: String(identityB.port) },
  };

  try {
    // --- Connection A: hold the two actual candidate locks in documented order.
    await clientA.query('BEGIN');
    await clientA.query(lockRecurring);
    await clientA.query(lockOccurrences);
    observations.locksHeld = {
      statements: ['recurring_tasks SHARE MODE', 'task_occurrences SHARE ROW EXCLUSIVE MODE'],
    };

    // --- Connection B: ordinary reads remain possible.
    await clientB.query('BEGIN');
    await clientB.query(`SET LOCAL lock_timeout = '3s'`);
    const readRows = (await clientB.query(`SELECT count(*)::int AS c FROM recurring_tasks`)).rows[0];
    check('concurrency: ordinary reads on connection B remain possible while the locks are held',
      readRows && Number(readRows.c) === 3, `count=${readRows?.c}`);
    observations.readWhileLocked = { recurringTasksCount: readRows?.c ?? null };

    // --- Connection B: attempted write to recurring_tasks cannot proceed.
    let recurringWriteError = null;
    try {
      await clientB.query(
        `UPDATE recurring_tasks SET name = name WHERE id = $1`, [TASK.A_FILTER]);
    } catch (err) {
      recurringWriteError = err;
    }
    check('concurrency: write to recurring_tasks blocked while the SHARE lock is held (SQLSTATE 55P03)',
      recurringWriteError?.code === '55P03',
      recurringWriteError ? `code=${recurringWriteError.code}` : 'write unexpectedly succeeded (NO lock wait observed)');
    observations.recurringTasksWriteAttempt = {
      sqlState: recurringWriteError?.code ?? null,
      message: recurringWriteError ? describeThrown(recurringWriteError) : null,
    };
    // The failed statement aborted B's transaction; roll back before reuse.
    await clientB.query('ROLLBACK');

    // --- Connection B: attempted write to task_occurrences cannot proceed.
    let occurrencesWriteError = null;
    await clientB.query('BEGIN');
    await clientB.query(`SET LOCAL lock_timeout = '3s'`);
    try {
      await clientB.query(
        `UPDATE task_occurrences SET due_date = due_date WHERE id = $1`, [OCC.A_FILTER_DONE]);
    } catch (err) {
      occurrencesWriteError = err;
    }
    check('concurrency: write to task_occurrences blocked while the SHARE ROW EXCLUSIVE lock is held (SQLSTATE 55P03)',
      occurrencesWriteError?.code === '55P03',
      occurrencesWriteError ? `code=${occurrencesWriteError.code}` : 'write unexpectedly succeeded (NO lock wait observed)');
    observations.taskOccurrencesWriteAttempt = {
      sqlState: occurrencesWriteError?.code ?? null,
      message: occurrencesWriteError ? describeThrown(occurrencesWriteError) : null,
    };
    await clientB.query('ROLLBACK');
  } finally {
    // Release the locks through rollback; safely release connection A.
    await clientA.query('ROLLBACK').catch(() => {});
    observations.locksReleasedViaRollback = true;
  }

  // Both connections restored: B can read again and the baseline is unchanged.
  const readAfter = (await clientB.query(`SELECT count(*)::int AS c FROM task_occurrences`)).rows[0];
  check('concurrency: connection B restored after lock release (reads succeed)',
    readAfter && Number(readAfter.c) === 5, `count=${readAfter?.c}`);
  observations.readAfterRelease = { taskOccurrencesCount: readAfter?.c ?? null };
  record?.('concurrency', observations);
  return observations;
}
// ---------------------------------------------------------------------------
// Core orchestration (injected client/migrateFn; testable without a database)
// ---------------------------------------------------------------------------

async function backfillFixtureCountChecks(client) {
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

/**
 * Preparation phase: mandatory preconditions, predecessor-only migration
 * (0000 + 0001 via the installed Drizzle migrator), Scenario A (empty
 * dataset), fixture insertion, complete pre-backfill capture, scenarios B-F,
 * and Scenario G constraint documentation. ALL candidate execution happens in
 * rollback-controlled transactions on the dedicated client.
 */
export async function coreBackfillPreparation({ client, migrateFn, evidence = null }) {
  const record = evidence ? (section, data) => evidence.record(section, data) : () => {};
  const stage = (name) => { if (evidence) evidence.markStage(name); };

  // --- Mandatory safety preconditions (fail closed; no mutation yet) --------
  stage('mandatory-preconditions');
  const identity = await backfillIdentityChecks(client);
  record('observedDatabaseIdentity', {
    database: identity.db,
    user: identity.usr,
    internalServerPort: String(identity.port),
    version: String(identity.version).split(',')[0],
  });
  await backfillEmptyDatabaseChecks(client); // refuses previously populated targets
  const computedHashes = verifyWp3MigrationArtifacts();
  const wp2bEvidenceHash = verifyWp2bEvidenceHash();
  record('migrationArtifacts', {
    computedHashes: { ...computedHashes },
    expectedApprovedHashes: { ...APPROVED_WP3_HASHES },
    journalWhens: { ...APPROVED_JOURNAL_WHENS },
    wp2bEvidenceSha256: wp2bEvidenceHash,
  });

  // Fixture integrity is validated BEFORE any fixture insertion or migration.
  const integrity = checkFixtureIntegrity(FIXTURES);
  recordPureResults(integrity);
  const failedIntegrity = integrity.filter((r) => !r.ok);
  if (failedIntegrity.length > 0) {
    throw new MandatoryPreconditionError(
      `fixture integrity: ${failedIntegrity.length} failed check(s)`,
    );
  }

  const statements = readCandidateStatements();
  validateLockStatements(statements);
  record('candidateStatements', {
    count: statements.length,
    candidateHash: APPROVED_WP3_HASHES[CANDIDATE_0002_TAG],
    lockStatementForms: [statements[0].trim(), statements[1].trim()],
  });
  // --- Predecessor phase: 0000 + 0001 ONLY via the installed migrator ------
  stage('predecessor-migration');
  const predecessor = preparePredecessorMigrationDirectory();
  try {
    await migrateFn(drizzle(client), { migrationsFolder: predecessor });
    const historyAfterPredecessor = await backfillHistoryChecks(client, 2, 'predecessor migration');
    record('migrationHistoryAfterPredecessor', historyAfterPredecessor);

    // Catalog shape after the predecessor chain (0001 applied).
    const snapAfterPredecessor = await snapshot(client);
    recordPureResults(checkCatalogCounts(snapAfterPredecessor));
    // Includes: 71-column identity set, additive column metadata, legacy shape,
    // absence of a premature task_occurrences -> households FK, index tables.
    recordPureResults(checkCandidateCatalogMetadata(snapAfterPredecessor));
    record('catalogAfterPredecessor', {
      tables: snapAfterPredecessor.tables,
      columnCount: snapAfterPredecessor.columns.length,
      foreignKeys: snapAfterPredecessor.foreignKeys,
      indexCount: snapAfterPredecessor.indexes.length,
    });

    // --- Scenario A: empty occurrence dataset (before fixture insertion) ----
    stage('scenario-a-empty-dataset');
    await scenarioAEmptyDataset(client, statements, { record });
  } finally {
    fs.rmSync(predecessor, { recursive: true, force: true });
  }

  // --- Approved deterministic fixture insertion + count verification --------
  stage('fixtures');
  await insertFixtures(client);
  const fixtureCounts = await backfillFixtureCountChecks(client);
  record('fixtureRowCounts', { ...fixtureCounts, total: Object.values(fixtureCounts).reduce((a, b) => a + b, 0) });

  // --- Complete pre-backfill capture --------------------------------------
  stage('baseline-capture');
  const baselineData = await captureAllRows(client);
  record('baselineCapture', {
    columns: Object.fromEntries(FIXTURE_INSERT_ORDER.map((t) =>
      [t, [...BASELINE_COLUMNS[t], ...(ADDITIVE_COLUMNS[t] ?? [])]])),
    data: baselineData,
  });
  const ownershipRows = (await client.query(OWNERSHIP_SQL)).rows;
  record('preBackfillOwnershipDerivation', {
    expectedFixtureDerived: EXPECTED_OCCURRENCE_OWNERSHIP,
    actualJoinRows: ownershipRows,
  });
  recordPureResults(checkOwnershipDerivation(ownershipRows));
  const occurrenceRows = (await client.query(
    `SELECT id, household_id FROM task_occurrences ORDER BY id`)).rows;
  recordPureResults(checkOccurrenceHouseholdIdsNull(occurrenceRows));
  const taskRows = (await client.query(
    `SELECT id, interval_days, start_mode, start_date, supply_product_id, ` +
    `supply_location_id, supply_quantity FROM recurring_tasks ORDER BY id`)).rows;
  recordPureResults(checkRecurringTaskAdditiveDefaults(taskRows));
  const balanceRows = (await client.query(
    `SELECT id, threshold FROM stock_balances ORDER BY id`)).rows;
  recordPureResults(checkStockBalanceThresholds(balanceRows));

  // --- Scenarios B-F: the ACTUAL candidate SQL, rollback-controlled ---------
  stage('scenarios-b-to-f');
  await scenarioBAllUnresolved(client, statements, { baselineData, record });
  await scenarioCMixedOwnership(client, statements, { baselineData, record });
  await scenarioDAllCorrect(client, statements, { baselineData, record });
  await scenarioEConflictingOwnership(client, statements, { baselineData, record });
  await scenarioFRollbackAfterUpdate(client, statements, { baselineData, record });

  // --- Scenario G: prerequisite constraint documentation --------------------
  stage('scenario-g-constraints');
  await scenarioGConstraints(client, { record });

  return { baselineData };
}
/**
 * Permanent phase: reconfirm preconditions, apply the FULL approved WP3
 * migration directory through the installed Drizzle migrator (the authorized
 * permanent application of 0002), verify history/ownership/data/catalog, then
 * run the repeatability pass. Migration history records are never inserted or
 * edited manually.
 */
export async function corePermanentMigration({ client, migrateFn, baselineData, evidence = null }) {
  const record = evidence ? (section, data) => evidence.record(section, data) : () => {};
  const stage = (name) => { if (evidence) evidence.markStage(name); };

  stage('permanent-migration');
  // --- Reconfirm preconditions immediately before the permanent application --
  const historyBefore = await backfillHistoryChecks(client, 2, 'permanent migration preconditions');
  record('migrationHistoryBeforePermanent', historyBefore);
  await backfillFixtureCountChecks(client);
  const ownershipBefore = (await client.query(OWNERSHIP_SQL)).rows;
  recordPureResults(checkOwnershipDerivation(ownershipBefore)); // all occurrence ownership NULL pre-backfill
  const snapBefore = await snapshot(client);
  recordPureResults(checkCatalogCounts(snapBefore));
  recordPureResults(checkCandidateCatalogMetadata(snapBefore));

  // --- The authorized permanent application of 0002 --------------------------
  await migrateFn(drizzle(client), { migrationsFolder: WP3_MIGRATIONS });

  // --- Verification -------------------------------------------------------
  const historyAfter = await backfillHistoryChecks(client, 3, 'permanent migration');
  record('migrationHistoryAfterPermanent', historyAfter);

  const ownershipAfter = (await client.query(OWNERSHIP_SQL)).rows;
  record('postBackfillOwnershipMapping', {
    expectedFixtureDerived: EXPECTED_OCCURRENCE_OWNERSHIP,
    expectedCounts: EXPECTED_OWNERSHIP_COUNTS,
    actualJoinRows: ownershipAfter,
  });
  recordPureResults(checkBackfilledOwnership(ownershipAfter));
  // (The pre-backfill NULLness check is intentionally not reused here; the
  // post-backfill mapping is verified by checkBackfilledOwnership above.)

  const after = await captureAllRows(client);
  const diff = diffCapturedColumnLevel(baselineData, after);
  record('permanentMigrationDataDiff', {
    columns: Object.fromEntries(FIXTURE_INSERT_ORDER.map((t) =>
      [t, [...BASELINE_COLUMNS[t], ...(ADDITIVE_COLUMNS[t] ?? [])]])),
    perTable: diff,
  });
  for (const t of diff) {
    if (t.table === 'task_occurrences') {
      const expectedIds = Object.keys(EXPECTED_OCCURRENCE_OWNERSHIP);
      const ok = t.missing.length === 0 && t.added.length === 0
        && t.changedCells.length === expectedIds.length
        && t.changedCells.every((c) => c.column === 'household_id' && c.before === null
          && String(c.after) === EXPECTED_OCCURRENCE_OWNERSHIP[c.id]?.householdId)
        && new Set(t.changedCells.map((c) => c.id)).size === expectedIds.length
        && expectedIds.every((id) => t.changedCells.some((c) => c.id === id));
      check('permanent migration: the ONLY data differences are the five expected task_occurrences.household_id assignments',
        ok,
        `missing=${t.missing.length} added=${t.added.length} changedCells=${t.changedCells.length}`
        + (t.changedCells.length ? ` columns=${[...new Set(t.changedCells.map((c) => c.column))].join(',')}` : ''));
    } else {
      check(`permanent migration: ${t.table} data completely unchanged`,
        t.missing.length === 0 && t.added.length === 0 && t.changedCells.length === 0,
        `missing=${t.missing.length} added=${t.added.length} changedCells=${t.changedCells.length}`);
    }
  }

  // Catalog metadata remains structurally unchanged (data-only migration).
  const snapAfter = await snapshot(client);
  const structuralKeys = ['tables', 'columns', 'foreignKeys', 'indexes'];
  const structuralUnchanged = structuralKeys.every(
    (k) => JSON.stringify(snapBefore[k]) === JSON.stringify(snapAfter[k]));
  check('permanent migration: catalog metadata structurally unchanged (data-only migration)',
    structuralUnchanged);
  record('catalogAfterPermanent', {
    tables: snapAfter.tables,
    columnCount: snapAfter.columns.length,
    foreignKeyCount: snapAfter.foreignKeys.length,
    indexCount: snapAfter.indexes.length,
    structuralUnchanged,
  });

  // --- Repeatability: the installed migrator applies nothing further ---------
  stage('repeatability');
  const dataBeforeRepeat = await captureAllRows(client);
  const schemaBeforeRepeat = await snapshot(client);
  await migrateFn(drizzle(client), { migrationsFolder: WP3_MIGRATIONS });
  const dataAfterRepeat = await captureAllRows(client);
  const schemaAfterRepeat = await snapshot(client);

  const dataUnchanged = JSON.stringify(dataBeforeRepeat) === JSON.stringify(dataAfterRepeat);
  check('repeatability: second migrate() run leaves application data unchanged', dataUnchanged);
  const schemaKeys = ['tables', 'columns', 'foreignKeys', 'indexes', 'history'];
  const schemaUnchanged = schemaKeys.every(
    (k) => JSON.stringify(schemaBeforeRepeat[k]) === JSON.stringify(schemaAfterRepeat[k]));
  check('repeatability: second migrate() run leaves schema and history unchanged (exactly 3 entries)',
    schemaUnchanged && normalizeHistoryRows(schemaAfterRepeat.history).length === 3);
  record('repeatability', {
    dataBefore: dataBeforeRepeat,
    dataAfter: dataAfterRepeat,
    dataUnchanged,
    schemaUnchanged,
    migrationHistoryAfterRepeatability: normalizeHistoryRows(schemaAfterRepeat.history),
  });
}
// ---------------------------------------------------------------------------
// Run-scoped WP3 evidence (reuses the approved evidence store)
// ---------------------------------------------------------------------------

export const BACKFILL_EVIDENCE_STAGES = Object.freeze([
  'mandatory-preconditions',
  'predecessor-migration',
  'scenario-a-empty-dataset',
  'fixtures',
  'baseline-capture',
  'scenarios-b-to-f',
  'scenario-g-constraints',
  'concurrency-locks',
  'permanent-migration',
  'repeatability',
  'finalization',
]);

/** WP3 evidence run: same collision-safe lifecycle as the approved store. */
class Wp3EvidenceRun extends UpgradeEvidenceRun {
  constructor(rootDir, runId) {
    super(rootDir, runId);
    this.payload.command = 'wp3-backfill-all';
  }

  static create(rootDir) {
    let lastError = null;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const runId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomBytes(6).toString('hex')}`;
      try {
        return new Wp3EvidenceRun(rootDir, runId);
      } catch (err) {
        if (err && err.code === 'EEXIST') {
          lastError = err;
          continue;
        }
        throw err;
      }
    }
    throw lastError;
  }
}

export function createBackfillEvidenceRun(rootDir) {
  if (!rootDir) return null;
  return Wp3EvidenceRun.create(rootDir);
}

// ---------------------------------------------------------------------------
// Injectable seams (regression tests only; defaults are production behaviour)
// ---------------------------------------------------------------------------

export function createBackfillPool(candidate) {
  // Explicit connection properties built from VALIDATED components: the
  // configuration consumed by pg cannot diverge from the validated target.
  const props = backfillConnectionProperties(candidate);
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

export function createConcurrencyPool(candidate) {
  const props = backfillConnectionProperties(candidate);
  return new pg.Pool({
    host: props.host,
    port: props.port,
    user: props.user,
    password: props.password,
    database: props.database,
    max: 2,
    connectionTimeoutMillis: 5000,
    statement_timeout: 30000,
  });
}

const seams = {
  poolFactory: createBackfillPool,
  concurrencyPoolFactory: createConcurrencyPool,
  evidenceDir: EVIDENCE_WP3_DIR,
  migrateFn: (db, config) => migrate(db, config),
};

export function configureSeams(overrides) {
  Object.assign(seams, overrides);
}

export function resetSeams() {
  seams.poolFactory = createBackfillPool;
  seams.concurrencyPoolFactory = createConcurrencyPool;
  seams.evidenceDir = EVIDENCE_WP3_DIR;
  seams.migrateFn = (db, config) => migrate(db, config);
}

function requireBackfillTargetUrl() {
  const candidate = process.env.HEARTH_MIGRATION_BACKFILL_TEST_URL;
  const validated = validateBackfillTarget(candidate); // fail closed
  // Register the supplied password for safe redaction (never logged).
  registerPasswordFromUrl(candidate);
  return validated;
}

/**
 * Explicit physical-connection checkout (same contract as the WP2 runners):
 * a dedicated PoolClient for the whole mutating workflow; released in finally;
 * pool ended after release, including failure paths.
 */
export async function withBackfillClient(fn) {
  requireBackfillTargetUrl(); // fail closed on invalid/missing config
  const pool = seams.poolFactory(process.env.HEARTH_MIGRATION_BACKFILL_TEST_URL);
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
// ---------------------------------------------------------------------------
// Scenario: target protection (configuration validation only, no connects)
// ---------------------------------------------------------------------------

export function scenarioBackfillTargetProtection() {
  const cases = [
    ['reject port 5432 (dev)', 'postgresql://hearth_backfill_test:pw@127.0.0.1:5432/hearth_migration_backfill_test', 'UNEXPECTED_PORT'],
    ['reject port 5433 (test)', 'postgresql://hearth_backfill_test:pw@127.0.0.1:5433/hearth_migration_backfill_test', 'UNEXPECTED_PORT'],
    ['reject port 5434 (WP2A migration-test target)', 'postgresql://hearth_backfill_test:pw@127.0.0.1:5434/hearth_migration_backfill_test', 'UNEXPECTED_PORT'],
    ['reject port 5435 (WP2B upgrade target)', 'postgresql://hearth_backfill_test:pw@127.0.0.1:5435/hearth_migration_backfill_test', 'UNEXPECTED_PORT'],
    ['reject database hearth_migration_upgrade_test (WP2B)', 'postgresql://hearth_backfill_test:pw@127.0.0.1:5436/hearth_migration_upgrade_test', 'UNEXPECTED_DATABASE'],
    ['reject database hearth_migration_test (WP2A)', 'postgresql://hearth_backfill_test:pw@127.0.0.1:5436/hearth_migration_test', 'UNEXPECTED_DATABASE'],
    ['reject database hearth_dev', 'postgresql://hearth_backfill_test:pw@127.0.0.1:5436/hearth_dev', 'UNEXPECTED_DATABASE'],
    ['reject database hearth_test', 'postgresql://hearth_backfill_test:pw@127.0.0.1:5436/hearth_test', 'UNEXPECTED_DATABASE'],
    ['reject missing configuration', undefined, 'MISSING_CONFIG'],
    ['reject empty configuration', '', 'MISSING_CONFIG'],
    ['reject non-loopback host (LAN)', 'postgresql://hearth_backfill_test:pw@192.168.1.50:5436/hearth_migration_backfill_test', 'NON_LOOPBACK_HOST'],
    ['reject non-loopback host (name)', 'postgresql://hearth_backfill_test:pw@database.example.com:5436/hearth_migration_backfill_test', 'NON_LOOPBACK_HOST'],
    ['reject non-loopback host (localhost)', 'postgresql://hearth_backfill_test:pw@localhost:5436/hearth_migration_backfill_test', 'NON_LOOPBACK_HOST'],
    ['reject override param host', 'postgresql://hearth_backfill_test:pw@127.0.0.1:5436/hearth_migration_backfill_test?host=127.0.0.1:5432', 'OVERRIDE_PARAMS'],
    ['reject override param dbname', 'postgresql://hearth_backfill_test:pw@127.0.0.1:5436/hearth_migration_backfill_test?dbname=hearth_dev', 'OVERRIDE_PARAMS'],
    ['reject fragment', 'postgresql://hearth_backfill_test:pw@127.0.0.1:5436/hearth_migration_backfill_test#fragment', 'OVERRIDE_PARAMS'],
    ['reject garbage string', 'not-a-url', 'INVALID_URL'],
    ['reject unexpected user (WP2A user hearth)', 'postgresql://hearth:pw@127.0.0.1:5436/hearth_migration_backfill_test', 'UNEXPECTED_USER'],
    ['reject unexpected user (WP2B user)', 'postgresql://hearth_upgrade_test:pw@127.0.0.1:5436/hearth_migration_backfill_test', 'UNEXPECTED_USER'],
    ['reject unexpected user (postgres)', 'postgresql://postgres:pw@127.0.0.1:5436/hearth_migration_backfill_test', 'UNEXPECTED_USER'],
    ['reject missing password', 'postgresql://hearth_backfill_test@127.0.0.1:5436/hearth_migration_backfill_test', 'MISSING_PASSWORD'],
  ];

  const results = [];
  for (const [label, candidate, expectedReason] of cases) {
    let reason = null;
    try {
      validateBackfillTarget(candidate);
    } catch (err) {
      reason = err.reason;
    }
    const ok = reason === expectedReason;
    results.push({ label, expectedReason, actualReason: reason, ok });
    check(`backfill target protection: ${label}`, ok,
      ok ? `rejected with ${reason}` : `expected ${expectedReason}, got ${reason}`);
  }
  // Positive control: the authorized backfill target must validate.
  const authorized = `postgresql://hearth_backfill_test:${process.env.HEARTH_MIGRATION_BACKFILL_TEST_PASSWORD ?? 'pw'}@127.0.0.1:5436/hearth_migration_backfill_test`;
  registerPasswordFromUrl(authorized);
  let positiveOk = false;
  let positiveDetail = 'validation did not throw';
  try {
    const t = validateBackfillTarget(authorized);
    positiveOk = t.database === 'hearth_migration_backfill_test' &&
      t.port === '5436' && t.user === 'hearth_backfill_test';
    if (!positiveOk) positiveDetail = 'validated descriptor mismatch';
  } catch (err) {
    positiveDetail = `unexpected rejection: ${err.reason}`;
  }
  check('backfill target protection: authorized target validates', positiveOk, positiveDetail);
  results.push({ label: 'authorized target validates', ok: positiveOk });

  // Cross-guard: the WP2A (5434) and WP2B (5435) guards must still REJECT the
  // backfill target. Neither runner can consume another's target.
  let wp2aGuardRejected = false;
  try {
    validateMigrationTestTarget(authorized);
  } catch (err) {
    wp2aGuardRejected = err.reason === 'UNEXPECTED_PORT';
  }
  check('cross-guard: WP2A guard rejects the backfill target (5436)', wp2aGuardRejected);
  results.push({ label: 'WP2A guard rejects backfill target', ok: wp2aGuardRejected });

  let wp2bGuardRejected = false;
  try {
    validateUpgradeTarget(authorized);
  } catch (err) {
    wp2bGuardRejected = err.reason === 'UNEXPECTED_PORT';
  }
  check('cross-guard: WP2B guard rejects the backfill target (5436)', wp2bGuardRejected);
  results.push({ label: 'WP2B guard rejects backfill target', ok: wp2bGuardRejected });

  // Cross-guard: the backfill guard rejects the WP2B and WP2A targets.
  let rejectsWp2b = false;
  try {
    validateBackfillTarget('postgresql://hearth_upgrade_test:pw@127.0.0.1:5435/hearth_migration_upgrade_test');
  } catch (err) {
    rejectsWp2b = err.reason === 'UNEXPECTED_USER' || err.reason === 'UNEXPECTED_PORT';
  }
  check('cross-guard: backfill guard rejects the WP2B upgrade target', rejectsWp2b);
  results.push({ label: 'backfill guard rejects WP2B target', ok: rejectsWp2b });

  let rejectsWp2a = false;
  try {
    validateBackfillTarget('postgresql://hearth:pw@127.0.0.1:5434/hearth_migration_test');
  } catch (err) {
    rejectsWp2a = ['UNEXPECTED_USER', 'UNEXPECTED_PORT', 'UNEXPECTED_DATABASE'].includes(err.reason);
  }
  check('cross-guard: backfill guard rejects the WP2A migration-test target', rejectsWp2a);
  results.push({ label: 'backfill guard rejects WP2A target', ok: rejectsWp2a });

  return results.every((r) => r.ok);
}
// ---------------------------------------------------------------------------
// Full workflow orchestration + CLI dispatcher
// ---------------------------------------------------------------------------

async function scenarioBackfillAll() {
  // Validate the target and register its credential variants in the redactor
  // BEFORE any evidence, pool or console output path exists.
  requireBackfillTargetUrl();
  const target = describeBackfillTarget(process.env.HEARTH_MIGRATION_BACKFILL_TEST_URL);
  // Run-scoped evidence. The run is created BEFORE any live mutation; if
  // evidence initialisation throws, the command fails closed without ever
  // opening a connection or invoking a migration.
  const store = createBackfillEvidenceRun(seams.evidenceDir);
  if (store) {
    store.planStages(BACKFILL_EVIDENCE_STAGES);
    store.record('runIdentity', {
      runId: store.runId,
      command: 'wp3-backfill-all',
      scenario: 'isolated household ownership backfill verification (WP3B)',
      target,
      stagesPlanned: [...BACKFILL_EVIDENCE_STAGES],
    });
  }
  try {
    console.log(`Target: ${target}`);
    await withBackfillClient(async (mainClient, mainPool) => {
      // Phase 1: preparation (preconditions, predecessor migration, scenarios
      // A-G). All candidate execution is rollback-controlled.
      const { baselineData } = await coreBackfillPreparation({
        client: mainClient,
        migrateFn: seams.migrateFn,
        evidence: store,
      });

      // Phase 2: concurrency/lock verification on two dedicated physical
      // connections (bounded lock timeouts; locks released via rollback).
      if (store) store.markStage('concurrency-locks');
      const concurrencyPool = seams.concurrencyPoolFactory(
        process.env.HEARTH_MIGRATION_BACKFILL_TEST_URL);
      let clientA = null;
      let clientB = null;
      try {
        clientA = await concurrencyPool.connect();
        clientB = await concurrencyPool.connect();
        await coreConcurrencyLocks({
          clientA,
          clientB,
          statements: readCandidateStatements(),
          record: store ? (section, data) => store.record(section, data) : undefined,
        });
      } finally {
        if (clientA) { try { clientA.release(); } catch { /* primary failure wins */ } }
        if (clientB) { try { clientB.release(); } catch { /* primary failure wins */ } }
        await concurrencyPool.end().catch(() => {});
      }

      // R1-02-style MANDATORY verification boundary: ANY failed recorded check
      // prevents the permanent migration invocation and drives a non-zero exit.
      const failedBeforePermanent = getCheckResults().filter((r) => !r.ok);
      if (failedBeforePermanent.length > 0) {
        throw new VerificationGateError(
          `pre-permanent verification failed (${failedBeforePermanent.length} check(s)); ` +
          `the permanent migration was NOT invoked: ${failedBeforePermanent.map((r) => r.label).join('; ')}`,
        );
      }

      // Phase 3: the authorized permanent application of 0002 + repeatability.
      await corePermanentMigration({
        client: mainClient,
        migrateFn: seams.migrateFn,
        baselineData,
        evidence: store,
      });
    });
    // ONE consistent success/failure decision (mirrors the WP2B contract).
    const failed = checkResults.filter((r) => !r.ok);
    if (store) {
      if (failed.length === 0) {
        store.markStage('finalization');
        store.finalizePass({ target, checks: getCheckResults() });
        console.log(`Evidence: ${store.runDir}${path.sep}evidence.json`);
      } else {
        store.finalizeFail({
          target,
          errorName: 'FailedRecordedChecks',
          reason: `${failed.length} recorded verification check(s) failed: ${failed.map((r) => r.label).join('; ')}`,
          checks: getCheckResults(),
        });
        console.log(`Evidence: ${store.runDir}${path.sep}evidence.json`);
      }
    }
    return failed.length === 0;
  } catch (err) {
    if (store) {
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
export async function executeBackfillCommand(command = 'all') {
  let ok = true;
  try {
    switch (command) {
      case 'target-protection':
        ok = !isFailure(scenarioBackfillTargetProtection());
        break;
      case 'preflight':
        await withBackfillClient(async (client) => {
          await backfillIdentityChecks(client);
          await backfillEmptyDatabaseChecks(client);
        });
        break;
      case 'all':
        ok = await scenarioBackfillAll();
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
  const exitCode = await executeBackfillCommand(process.argv[2] ?? 'all');
  if (exitCode !== 0) process.exit(exitCode);
}

// Only run the CLI when this module is the entry point; regression tests import
// the exported cores without triggering main().
const invokedAsMain = process.argv[1] &&
  import.meta.url === url.pathToFileURL(process.argv[1]).href;
if (invokedAsMain) {
  main();
}