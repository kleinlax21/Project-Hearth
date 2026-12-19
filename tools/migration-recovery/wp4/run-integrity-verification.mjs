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
  APPROVED_SNAPSHOT_HASHES,
  APPROVED_JOURNAL,
} from './integrity-candidate.mjs';
import {
  captureCatalog,
  checkConstraintSet,
  checkIndexSet,
  checkIndexLinkage,
  checkColumnMetadata,
  checkExactColumnSet,
  checkHistoryRows,
  checkApplicationTableSet,
  compareApplicationState,
  sameScalarValue,
  EXPECTED_HOUSEHOLD_ID_NULLABILITY,
  EXPECTED_PRIMARY_KEYS,
  EXPECTED_PKEY_INDEXES,
  EXPECTED_WP4_FOREIGN_KEYS,
  EXPECTED_WP4_UNIQUE_CONSTRAINTS,
  EXPECTED_WP4_INDEX_KEY_COLUMNS,
  EXPECTED_BASELINE_FOREIGN_KEYS,
  EXPECTED_STAGE0001_FOREIGN_KEYS,
  EXPECTED_BASELINE_EXPLICIT_INDEXES,
  EXPECTED_STAGE0001_EXPLICIT_INDEXES,
  EXPECTED_BASELINE_COLUMN_METADATA,
  EXPECTED_STAGE0001_COLUMN_METADATA,
  EXPECTED_STAGE0003_COLUMN_METADATA,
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
  ADDITIVE_COLUMNS,
} from '../run-upgrade-verification.mjs';
import { describeThrown, registerPasswordFromUrl } from '../safe-report.mjs';
import { createUpgradeEvidenceRun } from '../wp2b-evidence.mjs';
import {
  FIXTURES,
  FIXTURE_INSERT_ORDER,
  FIXTURE_ROW_COUNTS,
  BASELINE_COLUMNS,
  TIMESTAMP_COLUMNS,
  EXPECTED_OCCURRENCE_IDS,
  EXPECTED_OCCURRENCE_OWNERSHIP,
  checkFixtureIntegrity,
} from '../fixtures.mjs';

const HERE = path.dirname(url.fileURLToPath(import.meta.url));
const WP4_MIGRATIONS = path.join(HERE, 'migrations');
// Run-scoped, collision-safe evidence root for WP4B integrity runs — the
// approved location tools/migration-recovery/evidence-wp4/ (sibling of
// evidence-wp2b/evidence-wp3; R1-04 path correction: the initial
// implementation wrongly nested it under wp4/). Created lazily on the first
// LIVE run only — never by tests (evidenceDir: null).
export const EVIDENCE_WP4_DIR = path.join(HERE, '..', 'evidence-wp4');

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

// R1-01: the bounded shutdown window (ms) for withIntegrityClient. Shutdown
// can NEVER wait indefinitely on a client whose release() failed: pool.end()
// is raced against this window and a timeout is itself a cleanup failure.
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 5000;

const seamDefaults = Object.freeze({
  poolFactory: createIntegrityPool,
  evidenceDir: EVIDENCE_WP4_DIR,
  // Production default: the real installed Drizzle migrator. Regression tests
  // inject narrow controlled fault-injection wrappers through this seam.
  migrateFn: (db, config) => migrate(db, config),
  // Production default: the deterministic fixture dataset. Tests may inject
  // corrupted variants to prove fail-closed behaviour BEFORE any migration.
  fixtures: FIXTURES,
  // Production default: the real target-protection scenario. Tests may inject
  // a failing variant to prove the R1-01 gate blocks all subsequent operations.
  targetProtection: scenarioIntegrityTargetProtection,
  shutdownTimeoutMs: DEFAULT_SHUTDOWN_TIMEOUT_MS,
});

const seams = { ...seamDefaults };

export function configureSeams(overrides) {
  Object.assign(seams, overrides);
}

export function resetSeams() {
  Object.assign(seams, seamDefaults);
}

/**
 * R1-04: explicitly distinguish mock from live in the saved record. The honest
 * production signal is the pool factory: only the real pg pool factory (the
 * production default seam) can reach a live database.
 */
export function integrityExecutionMode() {
  return seams.poolFactory === seamDefaults.poolFactory ? 'LIVE' : 'MOCK';
}

/**
 * R1-01: candidate source identity for the evidence record — the independently
 * pinned SHA-256 values and journal identity of the approved WP4 candidate
 * assembly. These are observed pinned constants, never reconstructed from
 * verification outcomes.
 */
function candidateSourceIdentity() {
  return {
    migrationsDir: WP4_MIGRATIONS,
    sqlHashes: { ...APPROVED_SQL_HASHES },
    snapshotHashes: { ...APPROVED_SNAPSHOT_HASHES },
    journal: {
      version: APPROVED_JOURNAL.version,
      dialect: APPROVED_JOURNAL.dialect,
      entries: APPROVED_JOURNAL.entries.map((e) => ({
        idx: e.idx,
        tag: e.tag,
        when: e.when,
        breakpoints: e.breakpoints,
      })),
    },
  };
}

/**
 * R1-03/R1-04: sanitize thrown values for reporting, flattening nested
 * AggregateError entries so combined failures keep BOTH primary and secondary
 * identity while every component passes through safe-report redaction. Raw
 * database errors and credentials never reach recorded output.
 */
function describeErrorTree(value, depth = 0) {
  if (value instanceof AggregateError && Array.isArray(value.errors) && depth < 4) {
    return value.errors.map((e) => describeErrorTree(e, depth + 1)).join(' | ');
  }
  return describeThrown(value);
}

function describeErrorTreeList(values) {
  return values.map((v) => describeErrorTree(v)).join(' | ');
}

/**
 * R1-03: bounded pool shutdown — shutdown can never wait indefinitely on a
 * client whose release() failed. pool.end() is raced against the configured
 * shutdown window; a timeout is itself a cleanup failure.
 */
async function endPoolBounded(pool) {
  const timeoutMs = typeof seams.shutdownTimeoutMs === 'number' && seams.shutdownTimeoutMs > 0
    ? seams.shutdownTimeoutMs
    : DEFAULT_SHUTDOWN_TIMEOUT_MS;
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`pool shutdown did not complete within the bounded shutdown window (${timeoutMs}ms)`));
    }, timeoutMs);
  });
  let endPromise;
  try {
    endPromise = Promise.resolve().then(() => pool.end());
  } catch (err) {
    endPromise = Promise.reject(err);
  }
  // If the bounded window wins the race, a later end() settlement must never
  // surface as an unhandled rejection.
  endPromise.catch(() => {});
  try {
    await Promise.race([endPromise, timeout]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

function requireIntegrityTargetUrl() {
  const candidate = process.env.HEARTH_MIGRATION_INTEGRITY_TEST_URL;
  const validated = validateIntegrityTarget(candidate); // fail closed
  // Register the supplied password for safe redaction (never logged).
  registerPasswordFromUrl(candidate);
  return validated;
}

// Follow-up (WP4B-1B-R1): compromised-client marker. A failed ROLLBACK
// (scenario or fixture phase) leaves the checked-out client's transaction
// state uncertain; the marker records the failure that compromised it so
// withIntegrityClient explicitly DISCARDS the client with the supported pg
// release(error) behavior instead of returning it to the pool. No further SQL
// is issued on a compromised client — the stage contract stops at the first
// failed scenario / fixture failure.
const CLIENT_COMPROMISED = Symbol('hearth.wp4b.client-compromised');

function markClientCompromised(client, reason) {
  if (client !== null && typeof client === 'object') {
    client[CLIENT_COMPROMISED] = reason instanceof Error ? reason : new Error(describeThrown(reason));
  }
}

/**
 * Explicit physical-connection checkout (same contract as the WP2A/WP2B
 * runners): a dedicated PoolClient is used for identity verification,
 * mandatory preconditions, migration execution, fixture insertion, scenario
 * execution and all verification.
 *
 * R1-03: cleanup ALWAYS runs and cleanup failures are NEVER swallowed. A
 * failed client.release() or a rejecting pool.end() is preserved (combined
 * failures throw AggregateError([primary, ...cleanup])); combined failures can
 * never yield success. Shutdown cannot wait indefinitely on a client whose
 * release failed: pool.end() is raced against a bounded shutdown window.
 *
 * Follow-up (WP4B-1B-R1): a COMPROMISED client — one whose scenario or
 * fixture ROLLBACK failed — is explicitly DISCARDED with the supported pg
 * release(error) behavior, never normal release(). No further SQL is issued
 * on it.
 */
export async function withIntegrityClient(fn) {
  requireIntegrityTargetUrl(); // fail closed on invalid/missing config
  const pool = seams.poolFactory(process.env.HEARTH_MIGRATION_INTEGRITY_TEST_URL);
  let client = null;
  let primaryError;
  let hasPrimaryError = false;
  let result;
  try {
    client = await pool.connect();
    result = await fn(client, pool);
  } catch (err) {
    primaryError = err;
    hasPrimaryError = true;
  }
  // Cleanup always runs; every cleanup failure is collected, never swallowed.
  const cleanupErrors = [];
  if (client) {
    const compromised = client[CLIENT_COMPROMISED];
    try {
      if (compromised instanceof Error) {
        // Follow-up: a compromised client is explicitly DISCARDED with the
        // supported pg release(error) behavior — never normal release().
        client.release(compromised);
      } else {
        client.release();
      }
    } catch (err) {
      cleanupErrors.push(err);
    }
  }
  try {
    await endPoolBounded(pool);
  } catch (err) {
    cleanupErrors.push(err);
  }
  if (cleanupErrors.length > 0) {
    // Combined failures can never yield success: both the primary failure (if
    // any) and every cleanup failure are preserved.
    if (!hasPrimaryError && cleanupErrors.length === 1) throw cleanupErrors[0];
    const errors = hasPrimaryError ? [primaryError, ...cleanupErrors] : cleanupErrors;
    throw new AggregateError(errors, describeErrorTreeList(errors));
  }
  if (hasPrimaryError) throw primaryError;
  return result;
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
  // R1-01: this runner performs NO docker inspection and never claims to —
  // verifying the host mapping 127.0.0.1:5437 -> container 5432 belongs to
  // the separately authorized WP4B-2 live run.
  mandatoryCheck('identity: server listen port is 5432 (container-internal listen port; host mapping 5437->5432 is NOT inspected by this runner)',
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
// R2-02: exact per-stage staged catalog proof
//
// The SAME semantic comparison functions prove the catalog after EACH approved
// migration stage, with expectations derived ONLY from the approved migration
// SQL (never from verified rows):
//   after 0000 (baseline): 14 foreign keys + 9 primary keys + 0 unique
//     constraints, 13 explicit + 9 primary-key indexes, the exact 63-column
//     baseline information_schema metadata;
//   after 0001 (additive): 16 foreign keys + 9 PK + 0 unique, 14 explicit +
//     9 PK indexes, the exact 71-column metadata (household_id NULLable);
//   0002 (backfill) is DATA-ONLY: the catalog shape must be IDENTICAL before
//     and after the migration (JSON comparison, history excluded);
//   after 0003 (integrity): the complete approved WP4 set + the exact
//     71-column metadata with task_occurrences.household_id NOT NULL.
// Any failed mandatory staged check stops the run at the first failure.
// ---------------------------------------------------------------------------

const STAGE0000_CONSTRAINT_EXPECTATIONS = Object.freeze({
  foreignKeys: EXPECTED_BASELINE_FOREIGN_KEYS,
  uniqueConstraints: Object.freeze([]),
  primaryKeys: EXPECTED_PRIMARY_KEYS,
});
const STAGE0001_CONSTRAINT_EXPECTATIONS = Object.freeze({
  foreignKeys: EXPECTED_STAGE0001_FOREIGN_KEYS,
  uniqueConstraints: Object.freeze([]),
  primaryKeys: EXPECTED_PRIMARY_KEYS,
});
const STAGE0000_INDEX_EXPECTATIONS = Object.freeze({
  explicitIndexes: EXPECTED_BASELINE_EXPLICIT_INDEXES,
  pkeyIndexes: EXPECTED_PKEY_INDEXES,
  keyColumns: EXPECTED_WP4_INDEX_KEY_COLUMNS,
  supportingUniqueIndex: null,
});
const STAGE0001_INDEX_EXPECTATIONS = Object.freeze({
  explicitIndexes: EXPECTED_STAGE0001_EXPLICIT_INDEXES,
  pkeyIndexes: EXPECTED_PKEY_INDEXES,
  keyColumns: EXPECTED_WP4_INDEX_KEY_COLUMNS,
  supportingUniqueIndex: null,
});

// R2-01 (Codex CORRECTION REQUIRED on 6b2446f; corrected again after Codex
// review of c7992a3): the constraint <-> backing index LINKAGE (conindid ->
// index_oid) is now proven WITHIN THE SAME CAPTURE at every staged catalog
// proof. Server-generated OIDs are never pinned — the
// linkage is proven by MATCHING each approved PK/UQ constraint's conindid
// against the index_oid values captured in the same result set, requiring the
// resolved backing index to be on the constraint's source table, unique, valid,
// ready, with the exact approved ORDERED key columns (no INCLUDE positions, no
// expression keys). Every approved FK carries a NON-ZERO conindid identifying
// the backing index of its REFERENCED key: it must match the referenced PK/UQ
// constraint's conindid and resolve, by OID, to that key's backing index in
// the same capture (zero/null FK conindid is rejected — no fallback).
const STAGE0000_LINKAGE_EXPECTATIONS = Object.freeze({
  foreignKeys: EXPECTED_BASELINE_FOREIGN_KEYS,
  uniqueConstraints: Object.freeze([]),
  primaryKeys: EXPECTED_PRIMARY_KEYS,
});
const STAGE0001_LINKAGE_EXPECTATIONS = Object.freeze({
  foreignKeys: EXPECTED_STAGE0001_FOREIGN_KEYS,
  uniqueConstraints: Object.freeze([]),
  primaryKeys: EXPECTED_PRIMARY_KEYS,
});
const STAGE0003_LINKAGE_EXPECTATIONS = Object.freeze({
  foreignKeys: EXPECTED_WP4_FOREIGN_KEYS,
  uniqueConstraints: EXPECTED_WP4_UNIQUE_CONSTRAINTS,
  primaryKeys: EXPECTED_PRIMARY_KEYS,
});

function recordStagedResults(results, scope) {
  for (const r of results) check(`${scope}: ${r.label}`, r.ok, r.detail);
  return results.every((r) => r.ok);
}

/**
 * R2-02: MANDATORY staged catalog proof after 0000 (baseline) — exactly the
 * 14 baseline foreign keys, 9 primary keys, 0 unique constraints, 13 explicit
 * + 9 primary-key indexes (ordered key columns, no INCLUDE positions) and the
 * exact 63-column baseline information_schema metadata.
 */
export async function integrityStage0000CatalogChecks(client) {
  const catalog = await captureCatalog(client);

  const constraintResults = checkConstraintSet(catalog.constraints, STAGE0000_CONSTRAINT_EXPECTATIONS);
  mandatoryCheck('stage-0000 catalog: complete staged constraint set (14 FK + 9 PK + 0 UQ)',
    recordStagedResults(constraintResults, 'stage-0000 catalog'));

  const indexResults = checkIndexSet(catalog.indexes, STAGE0000_INDEX_EXPECTATIONS);
  mandatoryCheck('stage-0000 catalog: complete staged index set (13 explicit + 9 PK)',
    recordStagedResults(indexResults, 'stage-0000 catalog'));

  // R2-01: constraint <-> backing-index linkage WITHIN THE SAME CAPTURE.
  const linkageResults = checkIndexLinkage(catalog.constraints, catalog.indexes, STAGE0000_LINKAGE_EXPECTATIONS);
  mandatoryCheck('stage-0000 catalog: constraint <-> backing-index linkage within the same capture',
    recordStagedResults(linkageResults, 'stage-0000 catalog'));

  // R2-01: the exact application table set at this stage.
  const tableResults = checkApplicationTableSet(catalog.tables);
  mandatoryCheck('stage-0000 catalog: exact application table set',
    recordStagedResults(tableResults, 'stage-0000 catalog'));

  const columnResults = checkExactColumnSet(catalog.columns, EXPECTED_BASELINE_COLUMN_METADATA);
  mandatoryCheck('stage-0000 catalog: exact 63-column baseline metadata',
    recordStagedResults(columnResults, 'stage-0000 catalog'));
}

/**
 * R2-02: MANDATORY staged catalog proof after 0001 (additive) — exactly the
 * 16 foreign keys (14 baseline + 2 additive), 9 PK, 0 unique constraints,
 * 14 explicit + 9 PK indexes and the exact 71-column metadata with
 * task_occurrences.household_id NULLable.
 */
export async function integrityStage0001CatalogChecks(client) {
  const catalog = await captureCatalog(client);

  const constraintResults = checkConstraintSet(catalog.constraints, STAGE0001_CONSTRAINT_EXPECTATIONS);
  mandatoryCheck('stage-0001 catalog: complete staged constraint set (16 FK + 9 PK + 0 UQ)',
    recordStagedResults(constraintResults, 'stage-0001 catalog'));

  const indexResults = checkIndexSet(catalog.indexes, STAGE0001_INDEX_EXPECTATIONS);
  mandatoryCheck('stage-0001 catalog: complete staged index set (14 explicit + 9 PK)',
    recordStagedResults(indexResults, 'stage-0001 catalog'));

  // R2-01: constraint <-> backing-index linkage WITHIN THE SAME CAPTURE.
  const linkageResults = checkIndexLinkage(catalog.constraints, catalog.indexes, STAGE0001_LINKAGE_EXPECTATIONS);
  mandatoryCheck('stage-0001 catalog: constraint <-> backing-index linkage within the same capture',
    recordStagedResults(linkageResults, 'stage-0001 catalog'));

  // R2-01: the exact application table set at this stage.
  const tableResults = checkApplicationTableSet(catalog.tables);
  mandatoryCheck('stage-0001 catalog: exact application table set',
    recordStagedResults(tableResults, 'stage-0001 catalog'));

  const columnResults = checkExactColumnSet(catalog.columns, EXPECTED_STAGE0001_COLUMN_METADATA);
  mandatoryCheck('stage-0001 catalog: exact 71-column additive metadata',
    recordStagedResults(columnResults, 'stage-0001 catalog'));
}

/**
 * R2-02: 0002 is DATA-ONLY — the catalog shape (tables, columns, constraints,
 * indexes; history excluded because the history table legitimately gains the
 * 0002 entry) must be IDENTICAL before and after the backfill migration.
 * MANDATORY: any catalog change during 0002 stops the run.
 */
export function integrityStage0002CatalogUnchangedChecks(before, after) {
  const shape = (catalog) => JSON.stringify({
    tables: catalog.tables,
    columns: catalog.columns,
    constraints: catalog.constraints,
    indexes: catalog.indexes,
  });
  const identical = shape(before) === shape(after);
  check('stage-0002 catalog: data-only migration leaves the catalog shape identical', identical);
  mandatoryCheck('stage-0002 catalog: data-only migration leaves the catalog shape identical', identical);
}
// ---------------------------------------------------------------------------
// R2-02 (Codex CORRECTION REQUIRED on 6b2446f): deterministic expected
// application state at each transition.
//
// The previous verification compared before/after captures TO EACH OTHER — a
// self-consistent comparison that passed even when the STORED data diverged
// from the deterministic fixtures (independently reproduced faults 3–6: a
// mutated fixture value, a changed additive value, a premature ownership and a
// changed additive value after the backfill all flowed silently into the
// preservation comparisons). Each transition is now verified against an
// expectation built INDEPENDENTLY of the captured rows:
//   * before 0001 (fixtures stage): every stored value equals the
//     deterministic fixture dataset (all 63 baseline columns, nine tables);
//   * after 0001: every stored field equals the expanded expectation — the 63
//     baseline columns plus the eight additive 0001 columns at their pinned
//     driver-side defaults, task_occurrences.household_id NULL for all five
//     fixture occurrences (premature ownership is rejected here);
//   * after 0002: the complete 71-field state equals the post-0001 state
//     EXCEPT the five approved ownership assignments (household_id NULL ->
//     fixture-derived parent household) by occurrence ID.
// ---------------------------------------------------------------------------

/**
 * The driver-side representation of the eight additive 0001 column defaults,
 * pinned from the approved 0001_additive_stage2a.sql defaults — NOT derived
 * from verified rows. The installed node-postgres driver returns integer
 * columns as strings, so the pinned values use the canonical string form
 * ('1', '0'); sameScalarValue accepts the exact canonical representation only
 * (no numeric coercion).
 */
export const EXPECTED_ADDITIVE_DRIVER_VALUES = Object.freeze({
  recurring_tasks: Object.freeze({
    interval_days: '1',
    start_mode: 'date',
    start_date: null,
    supply_product_id: null,
    supply_location_id: null,
    supply_quantity: '1',
  }),
  stock_balances: Object.freeze({ threshold: '0' }),
  task_occurrences: Object.freeze({ household_id: null }),
});

/**
 * Render a fixture timestamp to the exact to_char 'YYYY-MM-DD HH24:MI:SS.US'
 * representation used by the capture queries: six fractional decimal places,
 * no timezone conversion, SQL NULL preserved (R2A-02).
 */
function renderCapturedTimestamp(value) {
  if (value === null || value === undefined) return null;
  const m = String(value).match(/^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})(?:\.(\d+))?$/);
  if (!m) return String(value);
  const frac = (m[2] ?? '').padEnd(6, '0').slice(0, 6);
  return `${m[1]}.${frac}`;
}

/**
 * The deterministic expected BASELINE state (63 columns) of the nine
 * application tables, built ONLY from the given fixture dataset. Timestamp
 * columns carry the capture's to_char representation.
 */
export function expectedBaselineState(fixtures) {
  const out = {};
  for (const table of FIXTURE_INSERT_ORDER) {
    const cols = BASELINE_COLUMNS[table];
    const timestampCols = new Set(TIMESTAMP_COLUMNS[table] ?? []);
    out[table] = (fixtures[table] ?? []).map((row) => cols.map((c) => {
      const value = row[c] ?? null;
      return timestampCols.has(c) ? renderCapturedTimestamp(value) : value;
    }));
  }
  return out;
}

/**
 * Ownership mapping (occurrence ID -> fixture-derived parent household ID)
 * built ONLY from the given fixture dataset — mirrors the authoritative
 * parent-task derivation of the 0002 backfill, never derived from captured
 * rows.
 */
export function ownershipFromFixtures(fixtures) {
  const out = {};
  for (const o of fixtures.task_occurrences ?? []) {
    const task = (fixtures.recurring_tasks ?? []).find(
      (t) => String(t.id) === String(o.task_id),
    );
    out[String(o.id)] = task ? task.household_id ?? null : null;
  }
  return out;
}

/**
 * The deterministic expected EXPANDED state (all 71 fields) after 0001: the
 * 63 baseline columns from the fixture dataset plus the eight additive 0001
 * columns at their pinned driver-side defaults. When `ownershipByOccurrenceId`
 * is provided, task_occurrences.household_id carries that (backfilled)
 * ownership instead of NULL.
 */
export function expectedExpandedState(fixtures, ownershipByOccurrenceId = null) {
  const out = {};
  for (const table of FIXTURE_INSERT_ORDER) {
    const cols = [...BASELINE_COLUMNS[table], ...(ADDITIVE_COLUMNS[table] ?? [])];
    const timestampCols = new Set(TIMESTAMP_COLUMNS[table] ?? []);
    const additiveDefs = EXPECTED_ADDITIVE_DRIVER_VALUES[table] ?? {};
    out[table] = (fixtures[table] ?? []).map((row) => cols.map((c) => {
      if (table === 'task_occurrences' && c === 'household_id') {
        return ownershipByOccurrenceId === null
          ? null
          : ownershipByOccurrenceId[String(row.id)] ?? null;
      }
      if (Object.prototype.hasOwnProperty.call(additiveDefs, c)) return additiveDefs[c];
      const value = row[c] ?? null;
      return timestampCols.has(c) ? renderCapturedTimestamp(value) : value;
    }));
  }
  return out;
}

/**
 * R2-02: MANDATORY pre-0001 data proof — every stored baseline value equals
 * the deterministic fixture dataset (all 63 baseline columns, nine tables).
 * A corrupted stored value can no longer flow silently into the preservation
 * comparisons (independently reproduced fault 3).
 */
export async function integrityFixtureStateChecks(client) {
  const captured = await captureOriginalRows(client);
  const expected = expectedBaselineState(seams.fixtures);
  const comparisons = compareApplicationState(expected, captured);
  for (const c of comparisons) {
    check(`fixture state: ${c.table} stored values match the deterministic fixtures`, c.ok,
      c.ok ? '' : `missing=${c.missing.length} added=${c.added.length} changed=${c.changed.length}`);
  }
  mandatoryCheck('fixture state: all nine application tables match the deterministic fixtures (63 baseline columns)',
    comparisons.every((c) => c.ok));
}

/**
 * R2-02: MANDATORY post-0001 data proof — every stored field (all 71) equals
 * the deterministic expanded expectation, INCLUDING the eight additive defaults
 * and the five NULL task_occurrences ownerships. Detects premature ownership
 * (independently reproduced fault 5) and changed additive values (fault 4)
 * BEFORE 0002 runs. Returns the captured 71-column state for the 0002
 * transition comparison.
 */
export async function integrityExpandedStateChecks(client) {
  const captured = await captureAllRows(client);
  const expected = expectedExpandedState(seams.fixtures);
  const comparisons = compareApplicationState(expected, captured);
  for (const c of comparisons) {
    check(`additive transition: ${c.table} all 71 fields match the deterministic expectation after 0001`, c.ok,
      c.ok ? '' : `missing=${c.missing.length} added=${c.added.length} changed=${c.changed.length}`);
  }
  mandatoryCheck('additive transition: all nine application tables match the deterministic 71-field expectation after 0001',
    comparisons.every((c) => c.ok));
  return captured;
}

/**
 * R2-02: MANDATORY post-0002 data proof — the complete 71-column state must
 * be identical to the post-0001 capture EXCEPT the five approved ownership
 * assignments (task_occurrences.household_id NULL -> fixture-derived parent
 * household) by occurrence ID. Detects unapproved value changes during the
 * backfill transition (independently reproduced fault 6) and verifies each
 * approved assignment exactly.
 */
export async function integrityBackfillTransitionChecks(client, beforeFull) {
  const afterFull = await captureAllRows(client);
  const approvedChanged = Object.freeze({ task_occurrences: [...EXPECTED_OCCURRENCE_IDS] });
  const comparisons = compareApplicationState(beforeFull, afterFull, null, approvedChanged);
  for (const c of comparisons) {
    check(`backfill transition: ${c.table} identical to the post-0001 state except the approved ownership assignments`, c.ok,
      c.ok ? '' : `missing=${c.missing.length} added=${c.added.length} changed=${c.changed.length}`);
  }
  const ownershipProblems = approvedOwnershipAssignmentProblems(beforeFull, afterFull);
  check('backfill transition: the five approved ownership assignments are exactly household_id NULL -> fixture-derived parent',
    ownershipProblems.length === 0, ownershipProblems.join('; '));
  mandatoryCheck('backfill transition: 0002 changed ONLY the five approved ownership assignments',
    comparisons.every((c) => c.ok) && ownershipProblems.length === 0);
}

/**
 * Per-occurrence verification of the five approved 0002 assignments: the
 * ownership was NULL before the backfill, equals the fixture-derived parent
 * household after it, and every OTHER column of the five rows is unchanged.
 * Identities only — raw rows are never serialized into diagnostics.
 */
function approvedOwnershipAssignmentProblems(beforeFull, afterFull) {
  const problems = [];
  const beforeById = new Map((beforeFull.task_occurrences ?? []).map((r) => [String(r[0]), r]));
  const afterById = new Map((afterFull.task_occurrences ?? []).map((r) => [String(r[0]), r]));
  // household_id is the FIRST additive column: its index equals the baseline
  // column count (captureAllRows appends the additive columns after the
  // baseline ones).
  const hhIndex = BASELINE_COLUMNS.task_occurrences.length;
  for (const id of EXPECTED_OCCURRENCE_IDS) {
    const key = String(id);
    const before = beforeById.get(key);
    const after = afterById.get(key);
    if (!before || !after) {
      problems.push(`${key}: occurrence missing across the 0002 transition`);
      continue;
    }
    const expectedHH = EXPECTED_OCCURRENCE_OWNERSHIP[key]?.householdId ?? null;
    if (!sameScalarValue(before[hhIndex], null)) {
      problems.push(`${key}: ownership was already resolved before 0002`);
    }
    if (!sameScalarValue(after[hhIndex], expectedHH)) {
      problems.push(`${key}: post-backfill ownership does not match the fixture-derived parent`);
    }
    for (let i = 0; i < before.length; i += 1) {
      if (i === hhIndex) continue;
      if (!sameScalarValue(before[i], after[i])) {
        problems.push(`${key}: column position ${i} changed outside the approved ownership assignment`);
        break;
      }
    }
  }
  return problems;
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
    // R1-03: a failed ROLLBACK is preserved alongside the original error —
    // never swallowed. Combined failures throw AggregateError([original,
    // rollback]); a successful ROLLBACK rethrows the original unchanged.
    let rollbackError;
    let hasRollbackError = false;
    try {
      await client.query('ROLLBACK');
    } catch (rollbackErr) {
      rollbackError = rollbackErr;
      hasRollbackError = true;
    }
    if (hasRollbackError) {
      // Follow-up: a failed fixture ROLLBACK compromises the checked-out
      // client — mark it for explicit discard (no further SQL on it).
      markClientCompromised(client, rollbackError);
      throw new AggregateError([err, rollbackError], describeErrorTreeList([err, rollbackError]));
    }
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

  // R2-01: constraint <-> backing-index linkage WITHIN THE SAME CAPTURE
  // (every FK conindid is non-zero and identifies the backing index of its
  // referenced key; every PK/UQ conindid resolves to its own approved
  // backing index inside this single capture).
  const linkageResults = checkIndexLinkage(catalog.constraints, catalog.indexes, STAGE0003_LINKAGE_EXPECTATIONS);
  for (const r of linkageResults) check(`post-0003 catalog: ${r.label}`, r.ok, r.detail);
  mandatoryCheck('post-0003 catalog: constraint <-> backing-index linkage within the same capture',
    linkageResults.every((r) => r.ok));

  // R2-01: the exact application table set at this stage.
  const tableResults = checkApplicationTableSet(catalog.tables);
  for (const r of tableResults) check(`post-0003 catalog: ${r.label}`, r.ok, r.detail);
  mandatoryCheck('post-0003 catalog: exact application table set',
    tableResults.every((r) => r.ok));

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

  // R2-02: the EXACT 71-column information_schema metadata after 0003 —
  // task_occurrences.household_id is NOT NULL at this stage (no missing, extra
  // or changed columns anywhere in the catalog).
  const exactColumnResults = checkExactColumnSet(catalog.columns, EXPECTED_STAGE0003_COLUMN_METADATA);
  for (const r of exactColumnResults) check(`post-0003 catalog: ${r.label}`, r.ok, r.detail);
  mandatoryCheck('post-0003 catalog: exact 71-column metadata with NOT NULL ownership',
    exactColumnResults.every((r) => r.ok));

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
        observedViolation: result.observedViolation,
        expectedViolation: result.expectedViolation,
        rollbackFailed: result.rollbackFailed,
        rollbackError: result.rollbackError,
        restoration: result.restoration,
        restorationError: result.restorationError,
      });
    }
    if (result.rollbackFailed) {
      // Follow-up: a failed ROLLBACK compromises the checked-out client —
      // mark it for explicit discard; no further SQL is issued on it.
      markClientCompromised(client, new Error(
        `scenario ${result.id}: ROLLBACK failed — client compromised and discarded`,
      ));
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

/**
 * R1-04: observed per-table row counts for the evidence record — the saved
 * record never persists full application-row dumps.
 */
function rowCountByTable(captured) {
  const out = {};
  for (const table of FIXTURE_INSERT_ORDER) {
    const rows = captured?.[table];
    out[table] = Array.isArray(rows) ? rows.length : 0;
  }
  return out;
}

/**
 * R1-04: observed ownership summary for the evidence record — counts derived
 * from the OBSERVED rows, never full row dumps and never reconstructed from
 * expectations.
 */
function ownershipSummary(rows) {
  const byHousehold = {};
  let nullOwnership = 0;
  for (const r of rows ?? []) {
    const hh = r.household_id === null || r.household_id === undefined ? null : String(r.household_id);
    if (hh === null) nullOwnership += 1;
    else byHousehold[hh] = (byHousehold[hh] ?? 0) + 1;
  }
  return {
    rowCount: Array.isArray(rows) ? rows.length : 0,
    byHousehold,
    nullOwnershipCount: nullOwnership,
  };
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
      false, describeErrorTree(err));
  }
  mandatoryCheck('static: WP4 candidate assembly verifies against pinned hashes',
    candidateResult !== null && candidateResult.ok === true);
  record('staticCandidateVerification', {
    ok: candidateResult !== null && candidateResult.ok === true,
    checkCount: Array.isArray(candidateResult?.checks) ? candidateResult.checks.length : 0,
    checks: Array.isArray(candidateResult?.checks) ? [...candidateResult.checks] : [],
    candidateSource: candidateSourceIdentity(),
    executionMode: integrityExecutionMode(),
  });
  mandatoryPureResults(validateScenarioUuids(), 'scenario uuid preconditions');
  mandatoryPureResults(checkFixtureIntegrity(seams.fixtures), 'fixture integrity preconditions');

  // --- Stage 2: target protection (configuration validation only) ----------
  stage('target-protection');
  const targetProtectionOk = seams.targetProtection();
  record('targetProtection', { ok: !!targetProtectionOk, executionMode: integrityExecutionMode() });
  // R1-01: a false/incomplete target-protection outcome GATES the run before
  // any migration, fixture or scenario operation — the core never records a
  // false targetProtectionOk and continues.
  mandatoryCheck('target-protection: the target-protection scenario completed successfully',
    targetProtectionOk === true);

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
  // R2-02: exact staged catalog proof after 0000 (14 FK / 9 PK / 0 UQ /
  // 13 explicit indexes / exact 63-column metadata). MANDATORY.
  await integrityStage0000CatalogChecks(client);

  // --- Stage 4: deterministic fixtures (transactional) ---------------------
  stage('fixtures');
  await insertIntegrityFixtures(client);
  const fixtureCounts = await integrityFixtureCountChecks(client);
  record('fixtureCounts', fixtureCounts);
  // R2-02: MANDATORY pre-0001 data proof — every stored value must equal the
  // deterministic fixture dataset (all 63 baseline columns). A corrupted stored
  // value can no longer flow silently into the preservation comparisons.
  await integrityFixtureStateChecks(client);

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
  // R2-02: MANDATORY post-0001 data proof — all 71 fields vs the deterministic
  // expanded expectation (additive defaults + five NULL ownerships). Detects
  // premature ownership and changed additive values BEFORE 0002 runs.
  const afterAdditiveFullRows = await integrityExpandedStateChecks(client);
  // R2-02: exact staged catalog proof after 0001 (16 FK / 9 PK / 0 UQ /
  // 14 explicit indexes / exact 71-column metadata). MANDATORY.
  await integrityStage0001CatalogChecks(client);

  // --- Stage 6: backfill migration 0002 (staged prefix 3) ------------------
  stage('backfill-migration');
  // R2-02: 0002 is DATA-ONLY — capture the catalog shape before and after and
  // require identity (history excluded: it legitimately gains the 0002 entry).
  const catalogBeforeBackfill = await captureCatalog(client);
  await withStagedMigrationPrefix(3, async (dir) => {
    await migrateFn(drizzle(client), { migrationsFolder: dir });
  });
  const catalogAfterBackfill = await captureCatalog(client);
  integrityStage0002CatalogUnchangedChecks(catalogBeforeBackfill, catalogAfterBackfill);
  await integrityHistoryChecks(client, 3, 'after backfill');
  // R2-02: MANDATORY post-0002 data proof — the complete 71-field state must
  // equal the post-0001 state EXCEPT the five approved ownership assignments
  // (household_id NULL -> fixture-derived parent) by occurrence ID.
  await integrityBackfillTransitionChecks(client, afterAdditiveFullRows);
  const ownershipRows = await integrityBackfillOwnershipChecks(client);
  // R1-04: persist the observed ownership SUMMARY, never full row dumps.
  record('backfillOwnership', ownershipSummary(ownershipRows));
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
  // R1-04: persist observed per-table row counts, NEVER full row dumps.
  record('preIntegrityApplicationState', {
    tables: [...FIXTURE_INSERT_ORDER],
    rowCountByTable: rowCountByTable(preIntegrityRows),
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
    observedViolation: r.observedViolation,
    expectedViolation: r.expectedViolation,
    rollbackFailed: r.rollbackFailed,
    rollbackError: r.rollbackError,
    restorationOk: r.restoration ? r.restoration.ok : null,
  })));
  // R1-02: failed, incomplete or compromised scenario results are rejected
  // BEFORE any further client use, repeatability or PASS. A compromised
  // client is discarded here — no further SQL is issued on it.
  // Follow-up: the scenario outcome contract is enforced at this boundary —
  // exactly the approved scenarios A–L, once each, IN ORDER, every result
  // explicitly successful. An incomplete or out-of-order execution can never
  // reach repeatability or PASS.
  const failedScenario = scenarioResults.find((r) => !r.ok || r.rollbackFailed);
  const executedIds = scenarioResults.map((r) => r.id);
  const approvedIds = SCENARIOS.map((s) => s.id);
  const contractComplete = scenarioResults.length === approvedIds.length
    && executedIds.every((id, index) => id === approvedIds[index]);
  if (!contractComplete) {
    throw new MandatoryPreconditionError(
      `scenario stage incomplete or out of order: executed [${executedIds.join(', ')}], approved [${approvedIds.join(', ')}]`,
    );
  }
  if (failedScenario) {
    throw new MandatoryPreconditionError(
      `scenario stage stopped at scenario ${failedScenario.id}: no further client use, repeatability or PASS`,
    );
  }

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
  // R1-04: explicit observed repeatability summary in the saved record.
  record('repeatability', {
    dataIdenticalByTable: Object.fromEntries(repeatability.map((p) => [p.table, p.ok])),
    catalogIdentical: catalogBeforeJson === catalogAfterJson,
  });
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
      // R1-04: the saved record explicitly distinguishes mock from live.
      executionMode: integrityExecutionMode(),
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
    // Sanitized FAIL record; redaction is applied inside the store. The
    // collected verification checks are preserved. R1-04: a failed FAIL
    // finalization is NEVER silently swallowed — the combined failure
    // propagates so the command fails closed.
    let finalizeError;
    let hasFinalizeError = false;
    if (store) {
      try {
        store.finalizeFail({
          target,
          errorName: err && err.name ? String(err.name) : typeof err,
          reason: describeErrorTree(err),
          checks: getCheckResults(),
        });
      } catch (e2) {
        finalizeError = e2;
        hasFinalizeError = true;
      }
    }
    if (hasFinalizeError) {
      throw new AggregateError([err, finalizeError], describeErrorTreeList([err, finalizeError]));
    }
    throw err;
  }
}

/**
 * R1-01: exactly one supported explicit command is required. There is NO
 * implicit default command — an absent, empty or unknown command (and any
 * extra CLI argument) is rejected with usage and exit 2 BEFORE any config,
 * evidence or pool access. Arbitrary input is never echoed.
 */
export const SUPPORTED_INTEGRITY_COMMANDS = Object.freeze(['target-protection', 'preflight', 'all']);

function usageText() {
  return [
    'Usage: node run-integrity-verification.mjs <command>',
    'Commands (exactly one is required):',
    '  target-protection  offline rejection matrix (config validation only; no connections)',
    '  preflight           read-only identity + empty-database checks (requires target configuration)',
    '  all                 full WP4 occurrence-integrity verification (requires target configuration)',
  ].join('\n');
}

/**
 * Real CLI command dispatch. Returns the process exit status:
 *   0 — success; 1 — failure (throw/reject, explicit false, or failed
 *   recorded checks); 2 — invalid/absent/extra command.
 *
 * R1-01: the command is validated FIRST; connected paths run the real static
 * candidate verification and target validation BEFORE any evidence directory
 * or pool is created. Per-run check results are cleared at the command
 * boundary so a run can never inherit a previous run's record.
 */
export async function executeIntegrityCommand(command) {
  // Validate the command before ANY config, evidence or pool access. The
  // usage message is fixed text — arbitrary input is never echoed.
  clearCheckResults();
  if (typeof command !== 'string' || !SUPPORTED_INTEGRITY_COMMANDS.includes(command)) {
    console.error(usageText());
    return 2;
  }
  let ok = true;
  try {
    if (command === 'target-protection') {
      ok = !isFailure(scenarioIntegrityTargetProtection());
    } else {
      // Connected paths: the REAL static candidate verification and target
      // validation run BEFORE any evidence directory or pool is created.
      // Missing or incomplete required checks fail closed here.
      verifyIntegrityCandidate();
      requireIntegrityTargetUrl();
      if (command === 'preflight') {
        await withIntegrityClient(async (client) => {
          await integrityIdentityChecks(client);
          await integrityEmptyDatabaseChecks(client);
        });
      } else {
        ok = await scenarioIntegrityAll();
      }
    }
  } catch (err) {
    console.error(`FAIL-CLOSE: ${describeErrorTree(err)}`);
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
  const argv = process.argv.slice(2);
  // R1-01: exactly one supported explicit command; absent, empty, unknown
  // commands and extra arguments are rejected with usage and exit 2 BEFORE
  // any config, evidence or pool access.
  if (argv.length !== 1 || !SUPPORTED_INTEGRITY_COMMANDS.includes(argv[0])) {
    console.error(usageText());
    process.exit(2);
  }
  const exitCode = await executeIntegrityCommand(argv[0]);
  if (exitCode !== 0) process.exit(exitCode);
}

// Only run the CLI when this module is the entry point; regression tests import
// the exported cores without triggering main().
const invokedAsMain = process.argv[1] &&
  import.meta.url === url.pathToFileURL(process.argv[1]).href;
if (invokedAsMain) {
  main();
}