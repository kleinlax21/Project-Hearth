/**
 * Stage 2A.1B-WP4B-1A - WP4-specific static candidate verification and
 * migration prefix staging for the approved occurrence-integrity chain.
 *
 * Responsibilities (WP4B-1A scope only; no database, no Docker, no network):
 *
 *   1. verifyIntegrityCandidate() - verify the approved WP4 migration
 *      assembly (tools/migration-recovery/wp4/migrations/) against
 *      independently pinned expectations: exact SQL file set, complete
 *      approved SHA-256 values, journal version/dialect/entries (explicit
 *      strict values, NOT derived from the artifact being validated),
 *      pinned snapshot file hashes, snapshot id/prevId predecessor chain
 *      and the actual installed Drizzle migration reader
 *      (drizzle-orm/migrator readMigrationFiles).
 *
 *   2. withStagedMigrationPrefix() - produce the approved migration
 *      prefixes (0000 only; 0000-0001; 0000-0002) in an exclusively owned
 *      temporary directory. Staged SQL is copied byte-for-byte from the
 *      approved assembly; the temporary journal is derived from the
 *      approved journal using its original entries and metadata (no
 *      invented timestamps, IDs or tags). The staged prefix is validated
 *      with the installed reader BEFORE the caller consumes it, and the
 *      owned temporary directory is removed on every path (success, caller
 *      failure, staging/validation failure). Cleanup failure is never
 *      silent: it throws.
 *
 * Fail-closed contract (binding Codex clarification): every verification
 * function THROWS IntegrityCandidateError on any failed check and returns
 * only an explicit, complete success result. Callers must treat anything
 * other than the exact documented success shape as failure. The approved
 * isFailure() falsy contract is deliberately NOT relied on here.
 *
 * The actual installed reader interface (empirically confirmed): each entry
 * exposes { sql: string[], bps: boolean, folderMillis: number, hash: string }
 * where bps is the journal entry's breakpoints value (strict boolean true
 * for all approved migrations), folderMillis is the journal `when` value and
 * hash is the SHA-256 of the migration SQL file bytes.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert';
import { fileURLToPath } from 'node:url';
import { readMigrationFiles } from 'drizzle-orm/migrator';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** The approved WP4 migration assembly directory (read-only input). */
export const WP4_MIGRATIONS_DIR = path.join(HERE, 'migrations');

export class IntegrityCandidateError extends Error {
  constructor(reason, message) {
    super(message);
    this.name = 'IntegrityCandidateError';
    this.reason = reason;
  }
}

/** Exact approved migration filenames, in journal order. */
export const APPROVED_SQL_FILENAMES = Object.freeze([
  '0000_mean_spectrum.sql',
  '0001_additive_stage2a.sql',
  '0002_backfill_task_occurrence_households.sql',
  '0003_occurrence_integrity.sql',
]);

/** Complete approved SHA-256 values (independently established, not derived). */
export const APPROVED_SQL_HASHES = Object.freeze({
  '0000_mean_spectrum.sql':
    '7191e76b2807de15327368f340ea6cb309b4101a207088518f665f8248e55a37',
  '0001_additive_stage2a.sql':
    '49f21b66dd481bbfa826296655b15dd782dcfbc1da06905e28852507c7760a38',
  '0002_backfill_task_occurrence_households.sql':
    '10df8433367c2d67aa45202e120d76725541c845e154c5aa1135c6f457d73495',
  '0003_occurrence_integrity.sql':
    '1e5d7d8fad4c50b10fe84136b592f7c066a35dc692e1e22fc2dba478d4de3756',
});

/** Exact approved snapshot filenames, in journal order. */
export const APPROVED_SNAPSHOT_FILENAMES = Object.freeze([
  '0000_snapshot.json',
  '0001_snapshot.json',
  '0002_snapshot.json',
  '0003_snapshot.json',
]);

/**
 * Pinned approved snapshot SHA-256 values (binding Codex clarification:
 * pinning the file hashes is the simplest reliable protection - a
 * consistently rewritten chain of otherwise unique snapshot IDs cannot pass
 * merely because its internal predecessor relationships still agree).
 */
export const APPROVED_SNAPSHOT_HASHES = Object.freeze({
  '0000_snapshot.json':
    '5694f7a20627dda14d02bb8d2d4c9f7545f62340623af9985d1eb2f02da56363',
  '0001_snapshot.json':
    'fe9a6a086ae22024a0bd15fd8feb30f4d9dbf518e21cf968ba087bfaa57a86cb',
  '0002_snapshot.json':
    'c4c3080ad5cc1e8cb9eeb0918a5f1233814dcdc14ab4b9397947844b9f5c4b16',
  '0003_snapshot.json':
    '472554245795d7c2cf07182656bb5ec198024f63b35706edd13d24588f9b715f',
});

/**
 * Exact approved journal expectations, asserted explicitly (binding Codex
 * clarification): all four entries have version "7" and breakpoints true.
 * These literals are the authority; they are NOT derived from the artifact
 * being validated.
 */
export const APPROVED_JOURNAL_ENTRIES = Object.freeze([
  Object.freeze({ idx: 0, version: '7', when: 1797448172558, tag: '0000_mean_spectrum', breakpoints: true }),
  Object.freeze({ idx: 1, version: '7', when: 1797457735859, tag: '0001_additive_stage2a', breakpoints: true }),
  Object.freeze({ idx: 2, version: '7', when: 1797527721411, tag: '0002_backfill_task_occurrence_households', breakpoints: true }),
  Object.freeze({ idx: 3, version: '7', when: 1797602831958, tag: '0003_occurrence_integrity', breakpoints: true }),
]);

export const APPROVED_JOURNAL = Object.freeze({
  version: '7',
  dialect: 'postgresql',
  entries: APPROVED_JOURNAL_ENTRIES,
});

/** Approved reader statement counts by migration index (0000-0003). */
export const APPROVED_STATEMENT_COUNTS = Object.freeze([36, 11, 5, 4]);

/** Approved journal timestamps by migration index (0000-0003). */
export const APPROVED_TIMESTAMPS = Object.freeze([
  1797448172558,
  1797457735859,
  1797527721411,
  1797602831958,
]);

/**
 * The actual 0000 snapshot prevId is this zero-UUID STRING (binding Codex
 * clarification; it is not JSON null).
 */
export const APPROVED_SNAPSHOT_ROOT_PREV_ID = '00000000-0000-0000-0000-000000000000';

/** Exact approved meta directory file set. */
export const EXPECTED_META_FILENAMES = Object.freeze([
  ...APPROVED_SNAPSHOT_FILENAMES,
  '_journal.json',
]);

function fail(reason, message) {
  throw new IntegrityCandidateError(reason, message);
}

function fileSha256(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function assertDeepStrictEqual(actual, expected, reason, message) {
  try {
    assert.deepStrictEqual(actual, expected);
  } catch {
    fail(reason, message);
  }
}

/**
 * Validate a snapshot id/prevId predecessor chain (pure function; exported so
 * the chain logic is directly regression-tested with synthetic records).
 * Expected: records[0].prevId === APPROVED_SNAPSHOT_ROOT_PREV_ID and
 * records[i].prevId === records[i-1].id for i >= 1; all ids are unique
 * non-empty strings. Throws IntegrityCandidateError('SNAPSHOT_CHAIN').
 */
export function checkSnapshotIdChain(records) {
  if (!Array.isArray(records) || records.length === 0) {
    fail('SNAPSHOT_CHAIN', 'Snapshot chain records must be a non-empty array.');
  }
  const seen = new Set();
  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    if (!rec || typeof rec !== 'object') {
      fail('SNAPSHOT_CHAIN', `Snapshot chain record ${i} is not an object.`);
    }
    const { id, prevId } = rec;
    if (typeof id !== 'string' || id === '') {
      fail('SNAPSHOT_CHAIN', `Snapshot chain record ${i} has an invalid id.`);
    }
    if (seen.has(id)) {
      fail('SNAPSHOT_CHAIN', `Snapshot chain record ${i} duplicates an earlier snapshot id.`);
    }
    seen.add(id);
    const expectedPrevId = i === 0 ? APPROVED_SNAPSHOT_ROOT_PREV_ID : records[i - 1].id;
    if (prevId !== expectedPrevId) {
      fail('SNAPSHOT_CHAIN', `Snapshot chain record ${i} has an unexpected prevId.`);
    }
  }
}
/**
 * Verify the approved WP4 migration assembly at `options.migrationsDir`
 * (default: the approved tools/migration-recovery/wp4/migrations/).
 *
 * THROWS IntegrityCandidateError on any failed check; returns only the
 * explicit, complete success shape Object.freeze({ ok: true, migrationsDir,
 * checks }). Callers must treat anything else (including undefined, null,
 * partial results or thrown exceptions) as failure.
 *
 * Checks (all against independently pinned expectations, byte-safe
 * comparisons without content normalization):
 *   - exact migration directory and root file set (4 approved SQL + meta)
 *   - complete approved SHA-256 value of each SQL file
 *   - exact meta file set (4 approved snapshots + _journal.json)
 *   - journal version/dialect/entries deep-equal to the pinned constants
 *     (explicit strict values; all four breakpoints are strict boolean true)
 *   - pinned snapshot file hashes; snapshot id/prevId predecessor chain
 *     (root prevId is the zero-UUID string, not JSON null)
 *   - the actual installed Drizzle reader: 4 entries, per-entry hash,
 *     folderMillis, bps === true (strict boolean) and sql statement counts
 */
export function verifyIntegrityCandidate(options = {}) {
  const migrationsDir =
    options.migrationsDir !== undefined && options.migrationsDir !== null
      ? path.resolve(options.migrationsDir)
      : WP4_MIGRATIONS_DIR;
  const checks = [];

  if (!fs.existsSync(migrationsDir) || !fs.statSync(migrationsDir).isDirectory()) {
    fail('MISSING_DIR', 'Migration directory does not exist or is not a directory.');
  }

  // Exact root file set: the four approved SQL files plus the meta directory.
  const expectedRoot = [...APPROVED_SQL_FILENAMES, 'meta'].sort();
  const rootEntries = fs.readdirSync(migrationsDir).sort();
  assertDeepStrictEqual(
    rootEntries,
    expectedRoot,
    'UNEXPECTED_SQL_SET',
    'Migration directory root file set does not match the approved assembly exactly.',
  );

  // Complete approved SHA-256 values (byte-safe; no normalization).
  for (const name of APPROVED_SQL_FILENAMES) {
    const actual = fileSha256(path.join(migrationsDir, name));
    if (actual !== APPROVED_SQL_HASHES[name]) {
      fail('SQL_HASH_MISMATCH', `Migration file ${name} does not match its approved SHA-256 value.`);
    }
    checks.push(`sql-hash:${name}`);
  }

  // Exact meta file set.
  const metaDir = path.join(migrationsDir, 'meta');
  const expectedMeta = [...EXPECTED_META_FILENAMES].sort();
  const metaEntries = fs.readdirSync(metaDir).sort();
  assertDeepStrictEqual(
    metaEntries,
    expectedMeta,
    'UNEXPECTED_META_SET',
    'Migration meta directory file set does not match the approved assembly exactly.',
  );

  // Journal: exact pinned structure (version, dialect, entries, idx,
  // timestamps, tags, strict boolean breakpoints).
  let journal;
  try {
    journal = JSON.parse(fs.readFileSync(path.join(metaDir, '_journal.json'), 'utf8'));
  } catch {
    fail('JOURNAL_PARSE', 'Migration journal is not valid JSON.');
  }
  assertDeepStrictEqual(
    journal,
    APPROVED_JOURNAL,
    'JOURNAL_MISMATCH',
    'Migration journal does not match the approved journal expectations exactly.',
  );

  // Snapshots: pinned file hashes, then the id/prevId predecessor chain.
  const snapshotRecords = [];
  for (const name of APPROVED_SNAPSHOT_FILENAMES) {
    const filePath = path.join(metaDir, name);
    const actual = fileSha256(filePath);
    if (actual !== APPROVED_SNAPSHOT_HASHES[name]) {
      fail('SNAPSHOT_HASH_MISMATCH', `Snapshot file ${name} does not match its pinned SHA-256 value.`);
    }
    let snap;
    try {
      snap = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch {
      fail('SNAPSHOT_PARSE', `Snapshot file ${name} is not valid JSON.`);
    }
    if (!snap || typeof snap !== 'object') {
      fail('SNAPSHOT_PARSE', `Snapshot file ${name} did not parse to an object.`);
    }
    snapshotRecords.push({ id: snap.id, prevId: snap.prevId });
  }
  checkSnapshotIdChain(snapshotRecords);

  // The actual installed Drizzle migration reader.
  const migrations = readMigrationFiles({ migrationsFolder: migrationsDir });
  if (!Array.isArray(migrations) || migrations.length !== APPROVED_SQL_FILENAMES.length) {
    fail('READER_COUNT', 'Installed Drizzle reader did not return the approved four migrations.');
  }
  for (let i = 0; i < migrations.length; i++) {
    const entry = migrations[i];
    const name = APPROVED_SQL_FILENAMES[i];
    if (!entry || typeof entry !== 'object') {
      fail('READER_ENTRY', `Reader entry ${i} is not an object.`);
    }
    if (entry.hash !== APPROVED_SQL_HASHES[name]) {
      fail('READER_ENTRY', `Reader entry ${i} (${name}) hash does not match the approved SHA-256 value.`);
    }
    if (entry.folderMillis !== APPROVED_TIMESTAMPS[i]) {
      fail('READER_ENTRY', `Reader entry ${i} (${name}) folderMillis does not match the approved timestamp.`);
    }
    // Binding Codex clarification: bps is the journal breakpoints value -
    // a strict boolean true. undefined is NOT accepted and the assertion is
    // not weakened.
    if (entry.bps !== true) {
      fail('READER_ENTRY', `Reader entry ${i} (${name}) bps is not the strict boolean true.`);
    }
    if (
      !Array.isArray(entry.sql) ||
      entry.sql.length !== APPROVED_STATEMENT_COUNTS[i] ||
      !entry.sql.every((s) => typeof s === 'string')
    ) {
      fail('READER_ENTRY', `Reader entry ${i} (${name}) sql statement set does not match the approved count.`);
    }
    checks.push(`reader:${name}`);
  }

  return Object.freeze({
    ok: true,
    migrationsDir,
    checks: Object.freeze(checks),
  });
}

function createStagedPrefix(sourceDir, stagedDir, prefixLength) {
  fs.mkdirSync(path.join(stagedDir, 'meta'), { recursive: true });
  for (let i = 0; i < prefixLength; i++) {
    const name = APPROVED_SQL_FILENAMES[i];
    // Byte-for-byte copy from the approved assembly.
    fs.copyFileSync(path.join(sourceDir, name), path.join(stagedDir, name));
  }
  // Temporary journal derived from the approved journal's ORIGINAL entries
  // only; no invented timestamps, IDs or migration tags.
  const journal = JSON.parse(
    fs.readFileSync(path.join(sourceDir, 'meta', '_journal.json'), 'utf8'),
  );
  const stagedJournal = {
    version: journal.version,
    dialect: journal.dialect,
    entries: journal.entries.slice(0, prefixLength),
  };
  fs.writeFileSync(
    path.join(stagedDir, 'meta', '_journal.json'),
    JSON.stringify(stagedJournal, null, 2),
  );
}

function validateStagedPrefix(stagedDir, prefixLength) {
  const expectedRoot = [...APPROVED_SQL_FILENAMES.slice(0, prefixLength), 'meta'].sort();
  const rootEntries = fs.readdirSync(stagedDir).sort();
  assertDeepStrictEqual(
    rootEntries,
    expectedRoot,
    'STAGED_UNEXPECTED_SET',
    'Staged prefix root file set does not match the expected prefix exactly.',
  );

  for (let i = 0; i < prefixLength; i++) {
    const name = APPROVED_SQL_FILENAMES[i];
    const actual = fileSha256(path.join(stagedDir, name));
    if (actual !== APPROVED_SQL_HASHES[name]) {
      fail('STAGED_SQL_HASH_MISMATCH', `Staged file ${name} is not byte-identical to the approved migration.`);
    }
  }

  const metaEntries = fs.readdirSync(path.join(stagedDir, 'meta')).sort();
  assertDeepStrictEqual(
    metaEntries,
    ['_journal.json'],
    'STAGED_UNEXPECTED_META',
    'Staged prefix meta directory must contain only _journal.json.',
  );

  let journal;
  try {
    journal = JSON.parse(fs.readFileSync(path.join(stagedDir, 'meta', '_journal.json'), 'utf8'));
  } catch {
    fail('STAGED_JOURNAL_PARSE', 'Staged prefix journal is not valid JSON.');
  }
  const expectedJournal = {
    version: APPROVED_JOURNAL.version,
    dialect: APPROVED_JOURNAL.dialect,
    entries: APPROVED_JOURNAL_ENTRIES.slice(0, prefixLength),
  };
  assertDeepStrictEqual(
    journal,
    expectedJournal,
    'STAGED_JOURNAL_MISMATCH',
    'Staged prefix journal does not match the approved journal entries exactly.',
  );

  const migrations = readMigrationFiles({ migrationsFolder: stagedDir });
  if (!Array.isArray(migrations) || migrations.length !== prefixLength) {
    fail('STAGED_READER_COUNT', 'Installed Drizzle reader did not return the expected prefix length.');
  }
  for (let i = 0; i < migrations.length; i++) {
    const entry = migrations[i];
    const name = APPROVED_SQL_FILENAMES[i];
    if (
      !entry ||
      entry.hash !== APPROVED_SQL_HASHES[name] ||
      entry.folderMillis !== APPROVED_TIMESTAMPS[i] ||
      entry.bps !== true ||
      !Array.isArray(entry.sql) ||
      entry.sql.length !== APPROVED_STATEMENT_COUNTS[i]
    ) {
      fail('STAGED_READER_ENTRY', `Staged reader entry ${i} (${name}) does not match approved expectations.`);
    }
  }
}

function cleanupStagedRoot(root) {
  // Removes ONLY the exclusively owned temporary root created by
  // withStagedMigrationPrefix(); never a caller-supplied or unrelated path.
  fs.rmSync(root, { recursive: true, force: true });
  if (fs.existsSync(root)) {
    fail('STAGING_CLEANUP_FAILED', 'Staged migration directory could not be removed; refusing to report success.');
  }
}

/**
 * Stage an approved migration prefix (1 = 0000 only; 2 = 0000-0001;
 * 3 = 0000-0002) in an exclusively owned temporary directory, validate it
 * with the installed Drizzle reader, then hand it to the asynchronous
 * callback `fn(stagedDir)` and guarantee cleanup on EVERY path:
 *
 *   - after successful completion of fn
 *   - after a rejected or thrown fn (including falsy rejections such as
 *     null/false/0/'' - exception occurrence is tracked independently of
 *     the value)
 *   - after staging or staged-validation failure (the callback is never
 *     invoked)
 *   - an unsuccessful cleanup throws (STAGING_CLEANUP_FAILED); it can
 *     never silently yield a success result
 *   - WP4B-1A-R1-03: a simultaneous consumer failure AND cleanup failure
 *     surfaces as an AggregateError preserving BOTH (errors[0] = primary,
 *     errors[1] = cleanup, including falsy primary values); a single
 *     failure propagates unchanged
 *
 * The source assembly is fully verified (verifyIntegrityCandidate) BEFORE
 * any temporary directory is created, so a corrupted source fails closed
 * without touching the filesystem.
 *
 * @param {number} prefixLength - 1, 2 or 3
 * @param {(stagedDir: string) => any} fn - asynchronous consumer
 * @param {{ sourceDir?: string, tmpRoot?: string }} [options]
 * @returns {Promise<any>} whatever fn resolves with
 */
export async function withStagedMigrationPrefix(prefixLength, fn, options = {}) {
  if (!Number.isInteger(prefixLength) || prefixLength < 1 || prefixLength > 3) {
    fail(
      'INVALID_PREFIX_LENGTH',
      'prefixLength must be an integer 1-3 (approved prefixes: 0000; 0000-0001; 0000-0002).',
    );
  }
  if (typeof fn !== 'function') {
    fail('INVALID_CONSUMER', 'withStagedMigrationPrefix requires a callback function.');
  }
  const sourceDir =
    options.sourceDir !== undefined && options.sourceDir !== null
      ? path.resolve(options.sourceDir)
      : WP4_MIGRATIONS_DIR;
  const tmpRoot =
    options.tmpRoot !== undefined && options.tmpRoot !== null
      ? path.resolve(options.tmpRoot)
      : os.tmpdir();

  // Fail closed: only stage from a verified approved assembly.
  verifyIntegrityCandidate({ migrationsDir: sourceDir });

  // Exclusively owned temporary root (created here; removed here only).
  const root = fs.mkdtempSync(path.join(tmpRoot, 'hearth-wp4-staging-'));
  // Falsy rejection values (null, false, 0, '') must propagate exactly, so
  // failure is tracked with explicit flags, never by truthiness;
  let primaryFailed = false;
  let primaryError;
  let result;
  try {
    const stagedDir = path.join(root, 'migrations');
    createStagedPrefix(sourceDir, stagedDir, prefixLength);
    validateStagedPrefix(stagedDir, prefixLength);
    result = await fn(stagedDir);
  } catch (err) {
    primaryFailed = true;
    primaryError = err;
  }
  let cleanupFailed = false;
  let cleanupError;
  try {
    cleanupStagedRoot(root);
  } catch (err) {
    cleanupFailed = true;
    cleanupError = err;
  }
  // WP4B-1A-R1-03: preserve BOTH failures when they occur simultaneously
  // (AggregateError, errors[0] = primary, errors[1] = cleanup). Falsy
  // primary values (null/undefined/false/0/'') are preserved exactly as
  // array elements; a combined failure can never yield success. A single
  // failure propagates unchanged.
  if (primaryFailed && cleanupFailed) {
    throw new AggregateError(
      [primaryError, cleanupError],
      'Staged migration consumer failure occurred simultaneously with owned-temporary-directory cleanup failure; both failures are preserved (errors[0] = primary consumer failure, errors[1] = cleanup failure).',
    );
  }
  if (primaryFailed) throw primaryError;
  if (cleanupFailed) throw cleanupError;
  return result;
}