/**
 * Stage 2A.1B-WP4B-1B — isolated WP4 occurrence-integrity verification runner.
 *
 * Orchestrates the approved verification order (PREFLIGHT-NOTES decision 4):
 *
 *   1. static candidate verification (pure; no database)
 *   2. target protection (configuration validation only; no mutation)
 *   3. baseline migration 0000 via the staged prefix (1)
 *   4. deterministic fixture insertion (transactional)
 *   5. additive migration 0001 via the staged prefix (2)
 *   6. backfill migration 0002 via the staged prefix (3)
 *   7. pre-0003 baseline capture (complete application state + catalog)
 *   8. integrity migration 0003 (full approved assembly) + full catalog
 *      verification (constraints, indexes, columns, history)
 *   9. occurrence-integrity scenarios A–L, each in an isolated transaction
 *      with guaranteed ROLLBACK and complete restoration verification
 *  10. repeatability: the full assembly migrator invocation is repeated and
 *      the complete application state + catalog must be identical
 *
 * The target URL is supplied EXCLUSIVELY via HEARTH_MIGRATION_INTEGRITY_TEST_URL
 * and validated by wp4/integrity-target-guard.mjs (port 5437 is a PROPOSED
 * future allocation; nothing is probed, bound or connected by this module at
 * import time). Credentials are never printed or persisted (safe-report.mjs
 * redaction); pg receives DISCRETE connection properties from
 * integrityConnectionProperties() — never a connection string.
 *
 * WP4B-1B is MOCK-ONLY: the mocked regression tests inject seams (pool
 * factory, migrator, evidence directory). The live PostgreSQL verification is
 * the separately authorized WP4B-2 work package. This module never executes
 * a live migration at import time and never connects without an explicitly
 * authorized target configuration.
 *
 * Success contract: the CLI dispatcher returns the process exit status
 * (0 success / 1 failure / 2 invalid command). Any failed recorded check,
 * any throw/reject and any explicit false produce a non-zero status; an
 * interrupted run never produces PASS evidence.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import url from 'node:url';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';

import {
  validateIntegrityTarget,
  integrityConnectionProperties,
  describeIntegrityTarget,
  IntegrityTargetValidationError,
} from './integrity-target-guard.mjs';
import {
  verifyIntegrityCandidate,
  withStagedMigrationPrefix,
  APPROVED_SQL_HASHES,
} from './integrity-candidate.mjs';
import {
  captureCatalog,
  checkConstraintSet,
  checkIndexSet,
  checkColumnMetadata,
  checkHistoryRows,
  EXPECTED_HOUSEHOLD_ID_NULLABILITY,
  HISTORY_EXISTS_SQL,
  HISTORY_SQL,
  COLUMNS_SQL,
  CONSTRAINTS_SQL,
  INDEXES_SQL,
} from './integrity-catalog.mjs';
import {
  SCENARIOS,
  executeScenario,
  validateScenarioUuids,
  checkBackfilledOwnership,
} from './integrity-scenarios.mjs';
import { validateMigrationTestTarget } from '../target-guard.mjs';
import { validateUpgradeTarget } from '../upgrade-target-guard.mjs';
import { validateBackfillTarget } from '../wp3/backfill-target-guard.mjs';
import {
  isFailure,
  MandatoryPreconditionError,
} from '../run-verification.mjs';
import {
  captureAllRows,
  captureOriginalRows,
  compareCaptured,
} from '../run-upgrade-verification.mjs';
import { describeThrown, registerPasswordFromUrl } from '../safe-report.mjs';
import { createUpgradeEvidenceRun } from '../wp2b-evidence.mjs';
import {
  FIXTURES,
  FIXTURE_INSERT_ORDER,
  FIXTURE_ROW_COUNTS,
  BASELINE_COLUMNS,
  checkFixtureIntegrity,
} from '../fixtures.mjs';

const HERE = path.dirname(url.fileURLToPath(import.meta.url));
const WP4_MIGRATIONS = path.join(HERE, 'migrations');
// Run-scoped, collision-safe evidence root for WP4B integrity runs. Created
// lazily on the first LIVE run only — never by tests (evidenceDir: null).
const EVIDENCE_WP4_DIR = path.join(HERE, 'evidence-wp4');

// Ordered verification stages of the WP4B workflow. Evidence records which
// stages were ACTUALLY reached; unreached phases are never fabricated. An
// interrupted run remains status=RUNNING (never PASS).
export const INTEGRITY_EVIDENCE_STAGES = Object.freeze([
  'static-candidate-verification',
  'target-protection',
  'baseline-migration',
  'fixtures',
  'additive-migration',
  'backfill-migration',
  'pre-integrity-baseline',
  'integrity-migration',
  'integrity-scenarios',
  'repeatability',
  'finalization',
]);
// ---------------------------------------------------------------------------
// Check recording (mirrors the WP2A/WP2B runners' fail-closed convention)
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
// Journal-derived expectations (read lazily — NO import-time fs access)
// ---------------------------------------------------------------------------

function readJournal() {
  return JSON.parse(
    fs.readFileSync(path.join(WP4_MIGRATIONS, 'meta', '_journal.json'), 'utf8'),
  );
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

/**
 * Expected drizzle.__drizzle_migrations rows after applying the first
 * `prefixCount` approved migrations: (hash, created_at) pairs derived from
 * the approved journal `when` values and the independently pinned SQL hashes.
 */
function expectedHistoryEntries(prefixCount) {
  const journal = readJournal();
  return journal.entries.slice(0, prefixCount).map((e) => ({
    hash: APPROVED_SQL_HASHES[`${e.tag}.sql`],
    created_at: String(e.when),
  }));
}

// ---------------------------------------------------------------------------
// Injectable seams (regression tests only; defaults are production behaviour)
// ---------------------------------------------------------------------------

export function createIntegrityPool(candidate) {
  // Explicit connection properties built from VALIDATED components: the
  // configuration consumed by pg cannot diverge from the validated target.
  // integrityConnectionProperties() decodes validated URL credentials
  // EXACTLY ONCE, so pg receives the credential PostgreSQL expects. The
  // discrete properties — never a connection string — reach pg.
  const props = integrityConnectionProperties(candidate);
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
  poolFactory: createIntegrityPool,
  evidenceDir: EVIDENCE_WP4_DIR,
  // Production default: the real installed Drizzle migrator. Regression tests
  // inject narrow controlled fault-injection wrappers through this seam.
  migrateFn: (db, config) => migrate(db, config),
  // Production default: the deterministic fixture dataset. Tests may inject
  // corrupted variants to prove fail-closed behaviour BEFORE any migration.
  fixtures: FIXTURES,
};

export function configureSeams(overrides) {
  Object.assign(seams, overrides);
}

export function resetSeams() {
  seams.poolFactory = createIntegrityPool;
  seams.evidenceDir = EVIDENCE_WP4_DIR;
  seams.migrateFn = (db, config) => migrate(db, config);
  seams.fixtures = FIXTURES;
}

function requireIntegrityTargetUrl() {
  const candidate = process.env.HEARTH_MIGRATION_INTEGRITY_TEST_URL;
  const validated = validateIntegrityTarget(candidate); // fail closed
  // Register the supplied password for safe redaction (never logged).
  registerPasswordFromUrl(candidate);
  return validated;
}

/**
 * Explicit physical-connection checkout (same contract as the WP2A/WP2B
 * runners): a dedicated PoolClient is used for identity verification,
 * mandatory preconditions, migration execution, fixture insertion, scenario
 * execution and all verification; released in finally; pool ended after
 * release, including failure paths.
 */
export async function withIntegrityClient(fn) {
  requireIntegrityTargetUrl(); // fail closed on invalid/missing config
  const pool = seams.poolFactory(process.env.HEARTH_MIGRATION_INTEGRITY_TEST_URL);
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
// Read-only SQL used against the checked-out client
// ---------------------------------------------------------------------------

const IDENTITY_SQL =
  `SELECT current_database() AS db, current_user AS usr, ` +
  `inet_server_port() AS port, version() AS version`;
const PUBLIC_TABLES_SQL =
  `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`;

export async function integrityIdentityChecks(client) {
  const identity = (await client.query(IDENTITY_SQL)).rows[0];
  mandatoryCheck('identity: connected database is hearth_migration_integrity_test',
    identity.db === 'hearth_migration_integrity_test', `current_database()=${identity.db}`);
  mandatoryCheck('identity: connected user is hearth_integrity_test',
    identity.usr === 'hearth_integrity_test', `current_user=${identity.usr}`);
  // inet_server_port() reports the container-internal listen port (5432).
  // The host mapping 127.0.0.1:5437 -> container 5432 is verified via
  // docker inspect during the separately authorized WP4B-2 live run.
  mandatoryCheck('identity: server listen port is 5432 (container-internal; host mapping 5437->5432 verified via docker inspect)',
    String(identity.port) === '5432', `inet_server_port()=${identity.port}`);
  mandatoryCheck('identity: engine is PostgreSQL 16',
    /PostgreSQL 16\./.test(String(identity.version)), String(identity.version).split(',')[0]);
  // Return the OBSERVED identity for evidence (never substituted).
  return identity;
}

export async function integrityEmptyDatabaseChecks(client) {
  const publicTables = (await client.query(PUBLIC_TABLES_SQL)).rows.map((r) => r.tablename);
  const historyExists =
    (await client.query(HISTORY_EXISTS_SQL)).rows[0].reg !== null;
  // MANDATORY: a previously populated integrity target is REFUSED and reported
  // for independent review. It is never automatically erased or reset.
  mandatoryCheck('preflight: integrity target database is empty (a populated target is refused, never reset)',
    publicTables.length === 0 && !historyExists,
    publicTables.length > 0
      ? `public tables present: ${publicTables.join(', ')}`
      : historyExists
        ? 'drizzle.__drizzle_migrations already present'
        : '');
}

// ---------------------------------------------------------------------------
// Migration history verification (journal-derived expectations)
// ---------------------------------------------------------------------------

/**
 * MANDATORY history verification after applying `prefixCount` migrations:
 * exactly the expected ordered (hash, created_at) pairs.
 */
export async function integrityHistoryChecks(client, prefixCount, phaseLabel) {
  const rows = (await client.query(HISTORY_SQL)).rows;
  const expected = expectedHistoryEntries(prefixCount);
  const results = checkHistoryRows(rows, expected);
  for (const r of results) check(`history (${phaseLabel}): ${r.label}`, r.ok, r.detail);
  mandatoryCheck(`history (${phaseLabel}): migration history has exactly ${prefixCount} correct entr(ies)`,
    results.every((r) => r.ok));
  return rows.map((r) => ({ hash: String(r.hash), created_at: String(r.created_at) }));
}

// ---------------------------------------------------------------------------
// Fixture insertion (transactional)
// ---------------------------------------------------------------------------

/**
 * Insert all deterministic synthetic fixtures in ONE transaction using
 * parameterized queries with explicit baseline columns. On any error the
 * transaction is rolled back and the original error rethrown — a partially
 * populated target is never silently resumed.
 *
 * The dataset is read from THIS runner's seams.fixtures — the same seam used
 * by the fixture-integrity precondition — so validation and insertion can
 * never diverge (the R2A-02 invariant, applied within this runner). The
 * production default of that seam is the approved FIXTURES dataset.
 */
export async function insertIntegrityFixtures(client) {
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
// ---------------------------------------------------------------------------
// Catalog shape verification (pure comparison functions, pinned expectations)
// ---------------------------------------------------------------------------

/**
 * Expected information_schema metadata for the eight additive 0001 columns
 * (pinned from the preserved 0001 SQL; NOT derived from verified rows).
 * data_type values are PostgreSQL information_schema renderings:
 * 'integer', 'character varying', 'timestamp without time zone', 'uuid'.
 */
export const EXPECTED_ADDITIVE_COLUMN_METADATA = Object.freeze({
  'recurring_tasks.interval_days': Object.freeze({ dataType: 'integer', maxLength: null, nullable: 'NO', hasDefault: true }),
  'recurring_tasks.start_mode': Object.freeze({ dataType: 'character varying', maxLength: '20', nullable: 'NO', hasDefault: true }),
  'recurring_tasks.start_date': Object.freeze({ dataType: 'timestamp without time zone', maxLength: null, nullable: 'YES', hasDefault: false }),
  'recurring_tasks.supply_product_id': Object.freeze({ dataType: 'uuid', maxLength: null, nullable: 'YES', hasDefault: false }),
  'recurring_tasks.supply_location_id': Object.freeze({ dataType: 'uuid', maxLength: null, nullable: 'YES', hasDefault: false }),
  'recurring_tasks.supply_quantity': Object.freeze({ dataType: 'integer', maxLength: null, nullable: 'NO', hasDefault: true }),
  'stock_balances.threshold': Object.freeze({ dataType: 'integer', maxLength: null, nullable: 'NO', hasDefault: true }),
  'task_occurrences.household_id': Object.freeze({ dataType: 'uuid', maxLength: null, nullable: 'YES', hasDefault: false }),
});

/**
 * Pre-0003 catalog state (after 0000+0001+0002): task_occurrences.household_id
 * is NULLable, the three 0003 constraints are absent, and exactly 16 foreign
 * keys exist (14 baseline + 2 additive). MANDATORY — 0003 is never reached
 * when this state is wrong.
 */
export async function integrityPreIntegrityCatalogChecks(client) {
  const columns = (await client.query(COLUMNS_SQL)).rows;
  const constraints = (await client.query(CONSTRAINTS_SQL)).rows;
  const indexes = (await client.query(INDEXES_SQL)).rows;

  const nullableResults = checkColumnMetadata(columns, {
    'task_occurrences.household_id': Object.freeze({
      dataType: 'uuid',
      maxLength: null,
      nullable: EXPECTED_HOUSEHOLD_ID_NULLABILITY.after0001,
      hasDefault: false,
    }),
  });
  for (const r of nullableResults) check(`pre-0003 catalog: ${r.label}`, r.ok, r.detail);
  mandatoryCheck('pre-0003 catalog: task_occurrences.household_id is NULLable (YES) after 0001',
    nullableResults.every((r) => r.ok));

  const constraintNames = new Set(constraints.map((c) => String(c.conname ?? '')));
  const absent = ['occurrences_household_fk', 'occurrences_task_household_fk', 'recurring_tasks_id_household_uq']
    .filter((name) => constraintNames.has(name));
  mandatoryCheck('pre-0003 catalog: the three 0003 constraints are absent',
    absent.length === 0, absent.length ? `present: ${absent.join(', ')}` : '');

  const indexNames = new Set(indexes.map((i) => String(i.index_name ?? i.indexName ?? '')));
  mandatoryCheck('pre-0003 catalog: the 0003 supporting unique index is absent',
    !indexNames.has('recurring_tasks_id_household_uq'));

  const fkCount = constraints.filter((c) => c.contype === 'f').length;
  const expectedFkCount = 16; // 14 baseline + 2 additive 0001
  mandatoryCheck('pre-0003 catalog: exactly 16 foreign keys (14 baseline + 2 additive)',
    fkCount === expectedFkCount, `found ${fkCount}`);
}
const SELECT_OCC_OWNERSHIP_SQL =
  'SELECT id, task_id, household_id FROM task_occurrences ORDER BY id';

/**
 * MANDATORY post-backfill ownership verification: every fixture occurrence
 * carries the fixture-derived household ownership (EXPECTED_OCCURRENCE_OWNERSHIP
 * — derived ONLY from the deterministic fixture definitions), with the expected
 * three/two household distribution and no NULL ownership.
 */
export async function integrityBackfillOwnershipChecks(client) {
  const rows = (await client.query(SELECT_OCC_OWNERSHIP_SQL)).rows;
  const results = checkBackfilledOwnership(rows);
  for (const r of results) check(`backfill verification: ${r.label}`, r.ok, r.detail);
  mandatoryCheck('backfill verification: complete fixture-derived ownership after 0002',
    results.every((r) => r.ok));
  return rows;
}

/**
 * MANDATORY post-0003 catalog verification: the complete approved constraint
 * set (18 foreign keys + 1 unique constraint, ordered columns, actions,
 * validated), the complete approved index set (15 explicit + 9 primary-key,
 * uniqueness/validity/readiness), the NULLable->NOT NULL transition of
 * task_occurrences.household_id, the eight additive 0001 column definitions,
 * and exactly four history entries. Semantic comparison — never counts alone.
 */
export async function integrityPostIntegrityCatalogChecks(client) {
  const catalog = await captureCatalog(client);

  const constraintResults = checkConstraintSet(catalog.constraints);
  for (const r of constraintResults) check(`post-0003 catalog: ${r.label}`, r.ok, r.detail);
  mandatoryCheck('post-0003 catalog: complete approved constraint set',
    constraintResults.every((r) => r.ok));

  const indexResults = checkIndexSet(catalog.indexes);
  for (const r of indexResults) check(`post-0003 catalog: ${r.label}`, r.ok, r.detail);
  mandatoryCheck('post-0003 catalog: complete approved index set',
    indexResults.every((r) => r.ok));

  const columnExpectations = {
    ...EXPECTED_ADDITIVE_COLUMN_METADATA,
    'task_occurrences.household_id': Object.freeze({
      dataType: 'uuid',
      maxLength: null,
      nullable: EXPECTED_HOUSEHOLD_ID_NULLABILITY.after0003,
      hasDefault: false,
    }),
  };
  const columnResults = checkColumnMetadata(catalog.columns, columnExpectations);
  for (const r of columnResults) check(`post-0003 catalog: ${r.label}`, r.ok, r.detail);
  mandatoryCheck('post-0003 catalog: additive column definitions and NOT NULL ownership',
    columnResults.every((r) => r.ok));

  const historyResults = checkHistoryRows(catalog.history, expectedHistoryEntries(4));
  for (const r of historyResults) check(`post-0003 catalog: ${r.label}`, r.ok, r.detail);
  mandatoryCheck('post-0003 catalog: migration history has exactly 4 correct entries',
    historyResults.every((r) => r.ok));

  return catalog;
}

/**
 * Scenario stage: runs scenarios A–L IN ORDER, each through the isolated-
 * transaction executor (guaranteed ROLLBACK + complete restoration
 * verification). Execution STOPS at the first failed scenario (fail closed):
 * a compromised transaction/client is never used for further mutations.
 * Every scenario result — pass or fail — is recorded.
 */
export async function integrityScenarioStage(client, evidence = null) {
  const scenarioResults = [];
  for (const scenario of SCENARIOS) {
    const result = await executeScenario(client, scenario);
    scenarioResults.push(result);
    check(`scenario ${result.id}: ${result.label}`, result.ok,
      result.scenarioError ?? (result.rollbackFailed ? 'ROLLBACK FAILED' : ''));
    if (evidence) {
      evidence.record(`scenario${result.id}`, {
        id: result.id,
        label: result.label,
        ok: result.ok,
        scenarioError: result.scenarioError,
        rollbackFailed: result.rollbackFailed,
        restoration: result.restoration,
        restorationError: result.restorationError,
      });
    }
    if (!result.ok || result.rollbackFailed) {
      // Fail closed: stop further scenario mutations immediately.
      break;
    }
  }
  return scenarioResults;
}
// ---------------------------------------------------------------------------
// Pure result recording helper
// ---------------------------------------------------------------------------

function mandatoryPureResults(results, groupLabel) {
  for (const r of results) check(r.label, r.ok, r.detail);
  const failed = results.filter((r) => !r.ok);
  if (failed.length > 0) {
    throw new MandatoryPreconditionError(`${groupLabel}: ${failed.length} failed check(s)`);
  }
}

// ---------------------------------------------------------------------------
// Testable core of the full WP4B integrity workflow
// ---------------------------------------------------------------------------

/**
 * All mandatory preconditions run on the SAME checked-out client; any failure
 * throws before subsequent mutation. migrateFn is injected so regression tests
 * can prove that migration execution is never reached when a mandatory
 * precondition fails, and that each phase receives the correct
 * migrationsFolder (staged prefixes 1/2/3, then the full assembly).
 *
 * The optional `evidence` UpgradeEvidenceRun receives ONLY observed results
 * (never substituted expectations); phases that do not run leave no evidence
 * section behind.
 */
export async function coreIntegrityScenario({ client, migrateFn, evidence = null }) {
  const record = evidence
    ? (section, data) => evidence.record(section, data)
    : () => {};
  const stage = (name) => {
    if (evidence) evidence.markStage(name);
  };

  // --- Stage 1: static candidate verification (pure; no database) ----------
  stage('static-candidate-verification');
  let candidateResult = null;
  try {
    candidateResult = verifyIntegrityCandidate();
  } catch (err) {
    mandatoryCheck('static: WP4 candidate assembly verifies against pinned hashes',
      false, describeThrown(err));
  }
  mandatoryCheck('static: WP4 candidate assembly verifies against pinned hashes',
    candidateResult !== null && candidateResult.ok === true);
  record('staticCandidateVerification', {
    ok: candidateResult !== null && candidateResult.ok === true,
    checkCount: Array.isArray(candidateResult?.checks) ? candidateResult.checks.length : 0,
  });
  mandatoryPureResults(validateScenarioUuids(), 'scenario uuid preconditions');
  mandatoryPureResults(checkFixtureIntegrity(seams.fixtures), 'fixture integrity preconditions');

  // --- Stage 2: target protection (configuration validation only) ----------
  stage('target-protection');
  const targetProtectionOk = scenarioIntegrityTargetProtection();
  record('targetProtection', { ok: targetProtectionOk });

  // --- Stage 3: baseline migration 0000 (staged prefix 1) ------------------
  stage('baseline-migration');
  const identity = await integrityIdentityChecks(client);
  record('observedDatabaseIdentity', {
    database: identity.db,
    user: identity.usr,
    internalServerPort: String(identity.port),
    version: String(identity.version).split(',')[0],
  });
  await integrityEmptyDatabaseChecks(client); // refuses populated targets
  await withStagedMigrationPrefix(1, async (dir) => {
    await migrateFn(drizzle(client), { migrationsFolder: dir });
  });
  const historyAfterBaseline = await integrityHistoryChecks(client, 1, 'after baseline');
  record('migrationHistoryAfterBaseline', historyAfterBaseline);

  // --- Stage 4: deterministic fixtures (transactional) ---------------------
  stage('fixtures');
  await insertIntegrityFixtures(client);
  const fixtureCounts = await integrityFixtureCountChecks(client);
  record('fixtureCounts', fixtureCounts);

  // --- Stage 5: additive migration 0001 (staged prefix 2) ------------------
  stage('additive-migration');
  // Capture the baseline application state BEFORE 0001 for the preservation
  // comparison (the 63 baseline columns must survive 0001 unchanged).
  const baselineRows = await captureOriginalRows(client);
  await withStagedMigrationPrefix(2, async (dir) => {
    await migrateFn(drizzle(client), { migrationsFolder: dir });
  });
  await integrityHistoryChecks(client, 2, 'after additive');
  const afterAdditiveRows = await captureOriginalRows(client);
  const additivePreservation = compareCaptured(baselineRows, afterAdditiveRows);
  for (const p of additivePreservation) {
    check(`baseline preservation after 0001: ${p.table} unchanged`, p.ok,
      p.ok ? '' : `missing=${p.missing.length} added=${p.added.length} changed=${p.changed.length}`);
  }
  mandatoryCheck('baseline preservation after 0001: all nine application tables unchanged',
    additivePreservation.every((p) => p.ok));

  // --- Stage 6: backfill migration 0002 (staged prefix 3) ------------------
  stage('backfill-migration');
  await withStagedMigrationPrefix(3, async (dir) => {
    await migrateFn(drizzle(client), { migrationsFolder: dir });
  });
  await integrityHistoryChecks(client, 3, 'after backfill');
  const ownershipRows = await integrityBackfillOwnershipChecks(client);
  record('backfillOwnership', ownershipRows);
  const afterBackfillRows = await captureOriginalRows(client);
  const backfillPreservation = compareCaptured(baselineRows, afterBackfillRows);
  for (const p of backfillPreservation) {
    check(`baseline preservation after 0002: ${p.table} unchanged`, p.ok,
      p.ok ? '' : `missing=${p.missing.length} added=${p.added.length} changed=${p.changed.length}`);
  }
  mandatoryCheck('baseline preservation after 0002: all nine application tables unchanged',
    backfillPreservation.every((p) => p.ok));
  // --- Stage 7: pre-0003 baseline capture --------------------------------
  stage('pre-integrity-baseline');
  await integrityPreIntegrityCatalogChecks(client);
  const preIntegrityRows = await captureAllRows(client);
  record('preIntegrityApplicationState', {
    tables: [...FIXTURE_INSERT_ORDER],
    rows: preIntegrityRows,
  });

  // --- Stage 8: integrity migration 0003 (full approved assembly) ----------
  stage('integrity-migration');
  await migrateFn(drizzle(client), { migrationsFolder: WP4_MIGRATIONS });
  const postIntegrityCatalog = await integrityPostIntegrityCatalogChecks(client);
  record('postIntegrityCatalog', {
    tables: postIntegrityCatalog.tables,
    history: postIntegrityCatalog.history,
  });
  // 0003 performs NO application-data mutation: the complete application state
  // must be identical to the pre-0003 capture (71 columns, ORDER BY id).
  const postIntegrityRows = await captureAllRows(client);
  const integrityPreservation = compareCaptured(preIntegrityRows, postIntegrityRows);
  for (const p of integrityPreservation) {
    check(`0003 data preservation: ${p.table} unchanged`, p.ok,
      p.ok ? '' : `missing=${p.missing.length} added=${p.added.length} changed=${p.changed.length}`);
  }
  mandatoryCheck('0003 data preservation: all nine application tables unchanged by 0003',
    integrityPreservation.every((p) => p.ok));

  // --- Stage 9: occurrence-integrity scenarios A–L -------------------------
  stage('integrity-scenarios');
  const scenarioResults = await integrityScenarioStage(client, evidence);
  record('scenarioSummary', scenarioResults.map((r) => ({
    id: r.id,
    ok: r.ok,
    scenarioError: r.scenarioError,
    rollbackFailed: r.rollbackFailed,
    restorationOk: r.restoration ? r.restoration.ok : null,
  })));

  // --- Stage 10: repeatability -------------------------------------------
  // The full-assembly migrator invocation is repeated; the complete
  // application state and catalog must be identical before/after. ANY failed
  // comparison is recorded and drives the final FAIL decision — a failed
  // repeatability stage is NEVER marked successful merely because its function
  // returned.
  stage('repeatability');
  const dataBeforeRepeat = await captureAllRows(client);
  const catalogBeforeRepeat = await captureCatalog(client);
  await migrateFn(drizzle(client), { migrationsFolder: WP4_MIGRATIONS });
  const dataAfterRepeat = await captureAllRows(client);
  const catalogAfterRepeat = await captureCatalog(client);
  const repeatability = compareCaptured(dataBeforeRepeat, dataAfterRepeat);
  for (const p of repeatability) {
    check(`repeatability: ${p.table} application state identical`, p.ok,
      p.ok ? '' : `missing=${p.missing.length} added=${p.added.length} changed=${p.changed.length}`);
  }
  const catalogBeforeJson = JSON.stringify(catalogBeforeRepeat);
  const catalogAfterJson = JSON.stringify(catalogAfterRepeat);
  check('repeatability: complete catalog identical after the repeated invocation',
    catalogBeforeJson === catalogAfterJson);
}
// ---------------------------------------------------------------------------
// Fixture count verification (local; mirrors the WP2B runner's convention)
// ---------------------------------------------------------------------------

async function integrityFixtureCountChecks(client) {
  const counts = {};
  for (const table of FIXTURE_INSERT_ORDER) {
    const expected = FIXTURE_ROW_COUNTS[table];
    const rows = (await client.query(`SELECT count(*)::int AS count FROM ${table}`)).rows;
    const actual = Number(rows[0]?.count);
    counts[table] = actual;
    check(`fixture counts: ${table} has ${expected} rows`, actual === expected,
      `found ${actual}`);
  }
  const allOk = Object.entries(FIXTURE_ROW_COUNTS).every(([t, e]) => counts[t] === e);
  mandatoryCheck('fixture counts: all nine application tables at expected counts', allOk);
  return counts;
}

// ---------------------------------------------------------------------------
// Scenario: target protection (configuration validation only, no connects)
// ---------------------------------------------------------------------------

/**
 * Mirrors the WP2B target-protection scenario: every rejection reason code of
 * the integrity guard is exercised, the authorized target must validate, and
 * every OTHER guard must still REJECT the integrity target (and the integrity
 * guard must reject each of their targets). Configuration validation only —
 * console reporting, NO filesystem mutation, no connects.
 */
export function scenarioIntegrityTargetProtection() {
  const cases = [
    ['reject port 5432 (dev)', 'postgresql://hearth_integrity_test:pw@127.0.0.1:5432/hearth_migration_integrity_test', 'UNEXPECTED_PORT'],
    ['reject port 5433 (test)', 'postgresql://hearth_integrity_test:pw@127.0.0.1:5433/hearth_migration_integrity_test', 'UNEXPECTED_PORT'],
    ['reject port 5434 (WP2A migration-test target)', 'postgresql://hearth_integrity_test:pw@127.0.0.1:5434/hearth_migration_integrity_test', 'UNEXPECTED_PORT'],
    ['reject port 5435 (WP2B upgrade target)', 'postgresql://hearth_integrity_test:pw@127.0.0.1:5435/hearth_migration_integrity_test', 'UNEXPECTED_PORT'],
    ['reject port 5436 (WP3B backfill target)', 'postgresql://hearth_integrity_test:pw@127.0.0.1:5436/hearth_migration_integrity_test', 'UNEXPECTED_PORT'],
    ['reject database hearth_migration_test (WP2A)', 'postgresql://hearth_integrity_test:pw@127.0.0.1:5437/hearth_migration_test', 'UNEXPECTED_DATABASE'],
    ['reject database hearth_migration_upgrade_test (WP2B)', 'postgresql://hearth_integrity_test:pw@127.0.0.1:5437/hearth_migration_upgrade_test', 'UNEXPECTED_DATABASE'],
    ['reject database hearth_dev', 'postgresql://hearth_integrity_test:pw@127.0.0.1:5437/hearth_dev', 'UNEXPECTED_DATABASE'],
    ['reject missing configuration', undefined, 'MISSING_CONFIG'],
    ['reject empty configuration', '', 'MISSING_CONFIG'],
    ['reject non-loopback host (LAN)', 'postgresql://hearth_integrity_test:pw@192.168.1.50:5437/hearth_migration_integrity_test', 'NON_LOOPBACK_HOST'],
    ['reject non-loopback host (name)', 'postgresql://hearth_integrity_test:pw@database.example.com:5437/hearth_migration_integrity_test', 'NON_LOOPBACK_HOST'],
    ['reject non-loopback host (localhost)', 'postgresql://hearth_integrity_test:pw@localhost:5437/hearth_migration_integrity_test', 'NON_LOOPBACK_HOST'],
    ['reject override param host', 'postgresql://hearth_integrity_test:pw@127.0.0.1:5437/hearth_migration_integrity_test?host=127.0.0.1:5432', 'OVERRIDE_PARAMS'],
    ['reject override param dbname', 'postgresql://hearth_integrity_test:pw@127.0.0.1:5437/hearth_migration_integrity_test?dbname=hearth_dev', 'OVERRIDE_PARAMS'],
    ['reject garbage string', 'not-a-url', 'INVALID_URL'],
    ['reject unexpected user (WP2A user hearth)', 'postgresql://hearth:pw@127.0.0.1:5437/hearth_migration_integrity_test', 'UNEXPECTED_USER'],
    ['reject unexpected user (postgres)', 'postgresql://postgres:pw@127.0.0.1:5437/hearth_migration_integrity_test', 'UNEXPECTED_USER'],
    ['reject missing password', 'postgresql://hearth_integrity_test@127.0.0.1:5437/hearth_migration_integrity_test', 'MISSING_PASSWORD'],
    ['reject raw whitespace', ' postgresql://hearth_integrity_test:pw@127.0.0.1:5437/hearth_migration_integrity_test', 'RAW_WHITESPACE_OR_CONTROL'],
    ['reject ambiguous authority (two @)', 'postgresql://hearth_integrity_test:pw@hearth_integrity_test:pw@127.0.0.1:5437/hearth_migration_integrity_test', 'AMBIGUOUS_AUTHORITY'],
    ['reject unsupported protocol', 'postgres://hearth_integrity_test:pw@127.0.0.1:5437/hearth_migration_integrity_test', 'UNSUPPORTED_PROTOCOL'],
  ];
  const results = [];
  for (const [label, candidate, expectedReason] of cases) {
    let reason = null;
    try {
      validateIntegrityTarget(candidate);
    } catch (err) {
      reason = err instanceof IntegrityTargetValidationError ? err.reason : null;
    }
    const ok = reason === expectedReason;
    results.push({ label, expectedReason, actualReason: reason, ok });
    check(`integrity target protection: ${label}`, ok,
      ok ? `rejected with ${reason}` : `expected ${expectedReason}, got ${reason}`);
  }

  // Positive control: the authorized integrity target must validate.
  const authorized = `postgresql://hearth_integrity_test:${process.env.HEARTH_MIGRATION_INTEGRITY_TEST_PASSWORD ?? 'pw'}@127.0.0.1:5437/hearth_migration_integrity_test`;
  // Register the credential variants in the redactor BEFORE any reporting path
  // (URL.password returns the ENCODED form; pg-connection-string decodes
  // exactly once — both variants must be covered).
  registerPasswordFromUrl(authorized);
  let positiveOk = false;
  let positiveDetail = 'validation did not throw';
  try {
    const t = validateIntegrityTarget(authorized);
    positiveOk = t.database === 'hearth_migration_integrity_test' &&
      t.port === '5437' && t.user === 'hearth_integrity_test';
    if (!positiveOk) positiveDetail = 'validated descriptor mismatch';
  } catch (err) {
    positiveDetail = `unexpected rejection: ${err instanceof IntegrityTargetValidationError ? err.reason : typeof err}`;
  }
  check('integrity target protection: authorized target validates', positiveOk, positiveDetail);
  results.push({ label: 'authorized target validates', ok: positiveOk });

  // Cross-guard: every other guard must still REJECT the integrity target, and
  // the integrity guard must reject each of their targets. Neither runner can
  // consume another's target.
  const otherTargets = [
    ['WP2A guard rejects the integrity target (5437)', validateMigrationTestTarget, authorized, 'UNEXPECTED_PORT'],
    ['WP2B guard rejects the integrity target (5437)', validateUpgradeTarget, authorized, 'UNEXPECTED_PORT'],
    ['WP3B guard rejects the integrity target (5437)', validateBackfillTarget, authorized, 'UNEXPECTED_PORT'],
    ['integrity guard rejects the WP2A target (5434)', validateIntegrityTarget, 'postgresql://hearth_integrity_test:pw@127.0.0.1:5434/hearth_migration_integrity_test', 'UNEXPECTED_PORT'],
    ['integrity guard rejects the WP2B target (5435)', validateIntegrityTarget, 'postgresql://hearth_integrity_test:pw@127.0.0.1:5435/hearth_migration_integrity_test', 'UNEXPECTED_PORT'],
    ['integrity guard rejects the WP3B target (5436)', validateIntegrityTarget, 'postgresql://hearth_integrity_test:pw@127.0.0.1:5436/hearth_migration_integrity_test', 'UNEXPECTED_PORT'],
  ];
  for (const [label, guardFn, candidate, expectedReason] of otherTargets) {
    let reason = null;
    try {
      guardFn(candidate);
    } catch (err) {
      reason = err && err.reason;
    }
    const ok = reason === expectedReason;
    check(`cross-guard: ${label}`, ok,
      ok ? `rejected with ${reason}` : `expected ${expectedReason}, got ${reason}`);
    results.push({ label, ok });
  }

  return results.every((r) => r.ok);
}
// ---------------------------------------------------------------------------
// CLI dispatcher (mirrors the WP2A/WP2B runners' exit-status contract)
// ---------------------------------------------------------------------------

async function scenarioIntegrityAll() {
  // Validate the target and register its credential variants in the redactor
  // BEFORE any evidence, pool or console output path exists.
  requireIntegrityTargetUrl();
  const target = describeIntegrityTarget(process.env.HEARTH_MIGRATION_INTEGRITY_TEST_URL);
  // Run-scoped evidence. The run is created BEFORE any live mutation; if
  // evidence initialisation throws, the command fails closed without ever
  // opening a connection or invoking a migration.
  const store = createUpgradeEvidenceRun(seams.evidenceDir);
  if (store) {
    store.planStages(INTEGRITY_EVIDENCE_STAGES);
    store.record('runIdentity', {
      runId: store.runId,
      command: 'integrity-all',
      scenario: 'isolated WP4 occurrence-integrity verification (WP4B-1B)',
      target,
      stagesPlanned: [...INTEGRITY_EVIDENCE_STAGES],
    });
  }
  try {
    console.log(`Target: ${target}`);
    await withIntegrityClient(async (client) => {
      await coreIntegrityScenario({ client, migrateFn: seams.migrateFn, evidence: store });
    });
    // ONE consistent success/failure decision. A saved PASS requires completion
    // of all mandatory phases, zero failed recorded checks, and successful
    // persistence of the complete evidence. Any failed recorded verification
    // check produces FAIL evidence and a non-zero command result — a failed
    // repeatability comparison is NEVER marked successful merely because its
    // function returned.
    const failed = checkResults.filter((r) => !r.ok);
    if (store) {
      if (failed.length === 0) {
        // PASS is finalized ONLY after every mandatory phase completed and no
        // recorded check failed. An interrupted run stays RUNNING (never PASS).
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
    // Explicit success contract for the CLI dispatcher: only an explicit true
    // counts as success (isFailure predicate).
    return failed.length === 0;
  } catch (err) {
    if (store) {
      // Sanitized FAIL record; redaction is applied inside the store. The
      // collected verification checks are preserved. A failure to persist FAIL
      // evidence must never mask the primary error.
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
export async function executeIntegrityCommand(command = 'all') {
  let ok = true;
  try {
    switch (command) {
      case 'target-protection':
        ok = !isFailure(scenarioIntegrityTargetProtection());
        break;
      case 'preflight':
        await withIntegrityClient(async (client) => {
          await integrityIdentityChecks(client);
          await integrityEmptyDatabaseChecks(client);
        });
        break;
      case 'all':
        ok = await scenarioIntegrityAll();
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
  const exitCode = await executeIntegrityCommand(process.argv[2] ?? 'all');
  if (exitCode !== 0) process.exit(exitCode);
}

// Only run the CLI when this module is the entry point; regression tests import
// the exported cores without triggering main().
const invokedAsMain = process.argv[1] &&
  import.meta.url === url.pathToFileURL(process.argv[1]).href;
if (invokedAsMain) {
  main();
}