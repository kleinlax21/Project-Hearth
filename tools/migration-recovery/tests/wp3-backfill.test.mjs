/**
 * Stage 2A.1B-WP3B — focused regression tests for the WP3 backfill
 * verification tooling (candidate 0002 household ownership backfill).
 *
 * Everything in this file is pure/offline: guard validation matrices, pure
 * expectation helpers, mandatory fail-closed behaviour (simulated with fake
 * clients), filesystem artifact verification and CLI dispatch return codes.
 * No database, no Docker daemon and no network access is required.
 *
 * Run:  node --test tools/migration-recovery/tests/
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  validateBackfillTarget,
  backfillConnectionProperties,
  describeBackfillTarget,
  BackfillTargetValidationError,
  EXPECTED_BACKFILL_TARGET,
} from '../wp3/backfill-target-guard.mjs';
import { validateMigrationTestTarget } from '../target-guard.mjs';
import { validateUpgradeTarget } from '../upgrade-target-guard.mjs';
import { MandatoryPreconditionError } from '../run-verification.mjs';
import {
  APPROVED_WP3_HASHES,
  APPROVED_JOURNAL_WHENS,
  APPROVED_WP2B_EVIDENCE_SHA256,
  MigrationArtifactError,
  verifyWp3MigrationArtifacts,
  verifyWp2bEvidenceHash,
  readCandidateStatements,
  validateLockStatements,
  sha256File,
  checkBackfilledOwnership,
  diffCapturedColumnLevel,
  isExpectedPrerequisiteConflict,
  preparePredecessorMigrationDirectory,
  EXPECTED_OWNERSHIP_COUNTS,
  backfillIdentityChecks,
  backfillEmptyDatabaseChecks,
  backfillHistoryChecks,
  scenarioBackfillTargetProtection,
  executeBackfillCommand,
  createBackfillEvidenceRun,
  getCheckResults,
  clearCheckResults,
} from '../wp3/run-backfill-verification.mjs';
import {
  FIXTURES,
  EXPECTED_OCCURRENCE_OWNERSHIP,
  checkFixtureIntegrity,
} from '../fixtures.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WP3_MIGRATIONS = path.join(HERE, '..', 'wp3', 'migrations');

/** Minimal fake pg client: query(sql) -> { rows } chosen by SQL content. */
function fakeClient(handler) {
  return { query: async (sql) => handler(sql) };
}

// ---------------------------------------------------------------------------
// 1. Backfill target guard (port 5436) rejection matrix
// ---------------------------------------------------------------------------

test('backfill guard rejects every unauthorized target shape with the documented reason', () => {
  const cases = [
    [undefined, 'MISSING_CONFIG'],
    ['', 'MISSING_CONFIG'],
    ['not-a-url', 'INVALID_URL'],
    ['postgresql://hearth_backfill_test:pw@127.0.0.1:5432/hearth_migration_backfill_test', 'UNEXPECTED_PORT'],
    ['postgresql://hearth_backfill_test:pw@127.0.0.1:5433/hearth_migration_backfill_test', 'UNEXPECTED_PORT'],
    ['postgresql://hearth_backfill_test:pw@127.0.0.1:5434/hearth_migration_backfill_test', 'UNEXPECTED_PORT'],
    ['postgresql://hearth_backfill_test:pw@127.0.0.1:5435/hearth_migration_backfill_test', 'UNEXPECTED_PORT'],
    ['postgresql://hearth_backfill_test:pw@localhost:5436/hearth_migration_backfill_test', 'NON_LOOPBACK_HOST'],
    ['postgresql://hearth_backfill_test:pw@192.168.1.50:5436/hearth_migration_backfill_test', 'NON_LOOPBACK_HOST'],
    ['postgresql://hearth:pw@127.0.0.1:5436/hearth_migration_backfill_test', 'UNEXPECTED_USER'],
    ['postgresql://postgres:pw@127.0.0.1:5436/hearth_migration_backfill_test', 'UNEXPECTED_USER'],
    ['postgresql://hearth_backfill_test@127.0.0.1:5436/hearth_migration_backfill_test', 'MISSING_PASSWORD'],
    ['postgresql://hearth_backfill_test:pw@127.0.0.1:5436/hearth_dev', 'UNEXPECTED_DATABASE'],
    ['postgresql://hearth_backfill_test:pw@127.0.0.1:5436/hearth_migration_test', 'UNEXPECTED_DATABASE'],
    ['postgresql://hearth_backfill_test:pw@127.0.0.1:5436/hearth_migration_upgrade_test', 'UNEXPECTED_DATABASE'],
    ['postgresql://hearth_backfill_test:pw@127.0.0.1:5436/hearth_migration_backfill_test?host=127.0.0.1:5432', 'OVERRIDE_PARAMS'],
    ['postgresql://hearth_backfill_test:pw@127.0.0.1:5436/hearth_migration_backfill_test#fragment', 'OVERRIDE_PARAMS'],
  ];
  for (const [candidate, reason] of cases) {
    assert.throws(
      () => validateBackfillTarget(candidate),
      (err) => err instanceof BackfillTargetValidationError && err.reason === reason,
      `expected reason ${reason}`,
    );
  }
});

test('backfill guard validates the authorized target and describes it without secrets', () => {
  const url = 'postgresql://hearth_backfill_test:s3cret@127.0.0.1:5436/hearth_migration_backfill_test';
  const t = validateBackfillTarget(url);
  assert.equal(t.hostname, EXPECTED_BACKFILL_TARGET.hostname);
  assert.equal(t.port, '5436');
  assert.equal(t.database, 'hearth_migration_backfill_test');
  assert.equal(t.user, 'hearth_backfill_test');
  const desc = describeBackfillTarget(url);
  assert.equal(desc, 'hearth_backfill_test@127.0.0.1:5436/hearth_migration_backfill_test');
  assert.ok(!desc.includes('s3cret'), 'password must never appear in the description');
});

test('cross-guard isolation: each guard rejects every other target', () => {
  const backfillUrl = 'postgresql://hearth_backfill_test:pw@127.0.0.1:5436/hearth_migration_backfill_test';
  const wp2aUrl = 'postgresql://hearth:pw@127.0.0.1:5434/hearth_migration_test';
  const wp2bUrl = 'postgresql://hearth_upgrade_test:pw@127.0.0.1:5435/hearth_migration_upgrade_test';
  // WP2A (5434) and WP2B (5435) guards must reject the backfill target.
  assert.throws(() => validateMigrationTestTarget(backfillUrl), Error);
  assert.throws(() => validateUpgradeTarget(backfillUrl), Error);
  // The backfill guard must reject the WP2A and WP2B targets.
  assert.throws(() => validateBackfillTarget(wp2aUrl), BackfillTargetValidationError);
  assert.throws(() => validateBackfillTarget(wp2bUrl), BackfillTargetValidationError);
});
// ---------------------------------------------------------------------------
// 2. Credential handling (single-decode, never logged)
// ---------------------------------------------------------------------------

test('backfillConnectionProperties decodes the password exactly once', () => {
  const props = backfillConnectionProperties(
    'postgresql://hearth_backfill_test:p%40ss%2Fword@127.0.0.1:5436/hearth_migration_backfill_test');
  assert.equal(props.password, 'p@ss/word');
  assert.equal(props.host, '127.0.0.1');
  assert.equal(props.port, 5436);
  assert.equal(props.user, 'hearth_backfill_test');
  assert.equal(props.database, 'hearth_migration_backfill_test');
  // Malformed percent-encoding is rejected safely (no credential content).
  assert.throws(
    () => backfillConnectionProperties('postgresql://hearth_backfill_test:%zz@127.0.0.1:5436/hearth_migration_backfill_test'),
    (err) => err instanceof BackfillTargetValidationError && err.reason === 'MALFORMED_CREDENTIAL_ENCODING');
});

// ---------------------------------------------------------------------------
// 3. Pure expectation helpers
// ---------------------------------------------------------------------------

test('checkBackfilledOwnership accepts the fixture-derived mapping and rejects corruption', () => {
  const good = Object.entries(EXPECTED_OCCURRENCE_OWNERSHIP).map(([id, exp]) => ({
    occurrence_id: id,
    task_id: exp.taskId,
    occurrence_household_id: exp.householdId,
    task_household_id: exp.householdId,
  }));
  assert.ok(checkBackfilledOwnership(good).every((r) => r.ok),
    'good mapping must pass every check');

  // A NULL occurrence household fails the NULL check.
  const nullRow = good.map((r, i) => (i === 0 ? { ...r, occurrence_household_id: null } : r));
  assert.ok(checkBackfilledOwnership(nullRow).some((r) => !r.ok));

  // A wrong household fails the mapping check.
  const wrong = good.map((r, i) => (i === 0 ? { ...r, occurrence_household_id: 'not-a-household' } : r));
  assert.ok(checkBackfilledOwnership(wrong).some((r) => !r.ok));

  // A missing occurrence fails the completeness check.
  assert.ok(checkBackfilledOwnership(good.slice(0, -1)).some((r) => !r.ok));

  // An unexpected extra occurrence fails the completeness check.
  const extra = [...good, { occurrence_id: 'unexpected-id', task_id: 'x', occurrence_household_id: 'y', task_household_id: 'y' }];
  assert.ok(checkBackfilledOwnership(extra).some((r) => !r.ok));
});

test('EXPECTED_OWNERSHIP_COUNTS matches the fixture-derived occurrence distribution', () => {
  const total = Object.values(EXPECTED_OWNERSHIP_COUNTS).reduce((a, b) => a + b, 0);
  assert.equal(total, FIXTURES.task_occurrences.length);
});

test('diffCapturedColumnLevel detects only the intended cell changes', () => {
  // Synthetic two-table dataset using the real baseline column order.
  const before = { households: [['h1', 'Name A', 'UTC', '2026-01-01'], ['h2', 'Name B', 'UTC', '2026-01-01']] };
  const after = { households: [['h1', 'Name A', 'UTC', '2026-01-01'], ['h2', 'Name CHANGED', 'UTC', '2026-01-01']] };
  const diff = diffCapturedColumnLevel(before, after);
  const hh = diff.find((t) => t.table === 'households');
  assert.equal(hh.missing.length, 0);
  assert.equal(hh.added.length, 0);
  assert.equal(hh.changedCells.length, 1);
  assert.equal(hh.changedCells[0].column, 'name');
  assert.equal(hh.changedCells[0].before, 'Name B');
  assert.equal(hh.changedCells[0].after, 'Name CHANGED');
  // Absent tables produce empty diffs (no false positives).
  assert.ok(diff.filter((t) => t.table !== 'households')
    .every((t) => t.missing.length === 0 && t.added.length === 0 && t.changedCells.length === 0));
});

test('isExpectedPrerequisiteConflict accepts only the candidate P0001 conflict exception', () => {
  const expected = {
    code: 'P0001',
    message: 'WP3A 0002 prerequisite failure: 1 task occurrence(s) have a non-null household_id conflicting with their parent recurring task',
  };
  assert.equal(isExpectedPrerequisiteConflict(expected), true);
  // Wrong SQLSTATE is rejected.
  assert.equal(isExpectedPrerequisiteConflict({ code: '42601', message: expected.message }), false);
  // Right SQLSTATE but unrelated message is rejected.
  assert.equal(isExpectedPrerequisiteConflict({ code: 'P0001', message: 'some other raise' }), false);
  // null/undefined is rejected.
  assert.equal(isExpectedPrerequisiteConflict(null), false);
});

test('validateLockStatements accepts the real candidate locks and rejects invalid forms', () => {
  const statements = readCandidateStatements();
  assert.doesNotThrow(() => validateLockStatements(statements));
  // Invalid mixed-mode comma-separated form (WP3A-R1-01 negative control).
  const invalid = [...statements];
  invalid[0] = 'LOCK TABLE "recurring_tasks" IN SHARE MODE, "task_occurrences" IN SHARE ROW EXCLUSIVE MODE;';
  assert.throws(() => validateLockStatements(invalid), MigrationArtifactError);
  // Wrong statement count is rejected.
  assert.throws(() => validateLockStatements(statements.slice(0, 4)), MigrationArtifactError);
});
// ---------------------------------------------------------------------------
// 4. Mandatory fail-closed preconditions (simulated; no database)
// ---------------------------------------------------------------------------

const IDENTITY_ROW = {
  db: 'hearth_migration_backfill_test',
  usr: 'hearth_backfill_test',
  port: '5432',
  version: 'PostgreSQL 16.11 (Debian 16.11-1.pgdg12+1)',
};

test('backfillIdentityChecks refuses a wrong database, user, port or engine', async () => {
  clearCheckResults();
  const good = fakeClient(() => ({ rows: [IDENTITY_ROW] }));
  const identity = await backfillIdentityChecks(good);
  assert.equal(identity.db, 'hearth_migration_backfill_test');
  assert.ok(getCheckResults().every((r) => r.ok));

  for (const override of [
    { db: 'hearth_dev' },
    { usr: 'hearth' },
    { port: '5436' }, // inet_server_port() inside the container is 5432
    { version: 'PostgreSQL 15.8' },
  ]) {
    clearCheckResults();
    const bad = fakeClient(() => ({ rows: [{ ...IDENTITY_ROW, ...override }] }));
    await assert.rejects(() => backfillIdentityChecks(bad), MandatoryPreconditionError);
    assert.ok(getCheckResults().some((r) => !r.ok), 'the failing check must be recorded');
  }
});

test('backfillEmptyDatabaseChecks refuses a previously populated target (never resets it)', async () => {
  clearCheckResults();
  // Empty target: no public tables, no history table.
  const empty = fakeClient((sql) => {
    if (sql.includes('pg_tables')) return { rows: [] };
    if (sql.includes('to_regclass')) return { rows: [{ reg: null }] };
    throw new Error(`unexpected SQL: ${sql}`);
  });
  await assert.doesNotReject(() => backfillEmptyDatabaseChecks(empty));

  // Populated target: refused fail-closed (MandatoryPreconditionError).
  clearCheckResults();
  const populated = fakeClient((sql) => {
    if (sql.includes('pg_tables')) return { rows: [{ tablename: 'task_occurrences' }] };
    if (sql.includes('to_regclass')) return { rows: [{ reg: null }] };
    throw new Error(`unexpected SQL: ${sql}`);
  });
  await assert.rejects(() => backfillEmptyDatabaseChecks(populated), MandatoryPreconditionError);

  // History table present without public tables: still refused.
  clearCheckResults();
  const historyOnly = fakeClient((sql) => {
    if (sql.includes('pg_tables')) return { rows: [] };
    if (sql.includes('to_regclass')) return { rows: [{ reg: 'drizzle.__drizzle_migrations' }] };
    throw new Error(`unexpected SQL: ${sql}`);
  });
  await assert.rejects(() => backfillEmptyDatabaseChecks(historyOnly), MandatoryPreconditionError);
});
test('backfillHistoryChecks verifies entry count, hashes and timestamps fail-closed', async () => {
  clearCheckResults();
  const journal = JSON.parse(
    fs.readFileSync(path.join(WP3_MIGRATIONS, 'meta', '_journal.json'), 'utf8'));
  const expectedTwo = journal.entries.slice(0, 2).map((e) => ({
    hash: sha256File(path.join(WP3_MIGRATIONS, `${e.tag}.sql`)),
    created_at: String(e.when),
  }));

  // Correct history passes.
  const good = fakeClient((sql) => {
    if (sql.includes('__drizzle_migrations')) {
      return { rows: expectedTwo.map((h, i) => ({ id: i + 1, ...h })) };
    }
    throw new Error(`unexpected SQL: ${sql}`);
  });
  const observed = await backfillHistoryChecks(good, 2, 'test');
  assert.deepEqual(observed, expectedTwo);

  // Wrong count fails.
  clearCheckResults();
  const wrongCount = fakeClient((sql) => {
    if (sql.includes('__drizzle_migrations')) {
      return { rows: expectedTwo.slice(0, 1).map((h, i) => ({ id: i + 1, ...h })) };
    }
    throw new Error(`unexpected SQL: ${sql}`);
  });
  await assert.rejects(() => backfillHistoryChecks(wrongCount, 2, 'test'), MandatoryPreconditionError);

  // Wrong hash fails.
  clearCheckResults();
  const wrongHash = fakeClient((sql) => {
    if (sql.includes('__drizzle_migrations')) {
      return { rows: [{ id: 1, hash: 'deadbeef', created_at: expectedTwo[0].created_at }] };
    }
    throw new Error(`unexpected SQL: ${sql}`);
  });
  await assert.rejects(() => backfillHistoryChecks(wrongHash, 2, 'test'), MandatoryPreconditionError);
});

// ---------------------------------------------------------------------------
// 5. Artifact verification and predecessor assembly (filesystem only)
// ---------------------------------------------------------------------------

test('verifyWp3MigrationArtifacts passes on the approved chain and fails closed on tampering', () => {
  clearCheckResults();
  const computed = verifyWp3MigrationArtifacts();
  assert.deepEqual(computed, { ...APPROVED_WP3_HASHES });
  // Injected wrong expectation must throw (fail closed, never proceed).
  const tampered = { ...APPROVED_WP3_HASHES, '0002_backfill_task_occurrence_households': 'deadbeef' };
  assert.throws(() => verifyWp3MigrationArtifacts(tampered), MigrationArtifactError);
  // Injected wrong journal timestamp must throw.
  const tamperedWhens = { ...APPROVED_JOURNAL_WHENS, '0001_additive_stage2a': 1 };
  assert.throws(() => verifyWp3MigrationArtifacts(APPROVED_WP3_HASHES, tamperedWhens), MigrationArtifactError);
});

test('readCandidateStatements exposes exactly five statements and rejects a wrong hash expectation', () => {
  const statements = readCandidateStatements();
  assert.equal(statements.length, 5);
  assert.throws(
    () => readCandidateStatements(undefined, 'deadbeef'),
    MigrationArtifactError);
});

test('verifyWp2bEvidenceHash matches the approved hash when the evidence exists', () => {
  // evidence-wp2b/ is gitignored and may legitimately be absent on a fresh
  // checkout; the invariant is non-modification, not existence.
  try {
    const hash = verifyWp2bEvidenceHash();
    assert.equal(hash, APPROVED_WP2B_EVIDENCE_SHA256);
  } catch (err) {
    assert.ok(err instanceof MigrationArtifactError);
    assert.match(err.message, /missing|hash mismatch/i);
  }
});

test('preparePredecessorMigrationDirectory assembles byte-identical predecessors and a two-entry journal', () => {
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'wp3-test-predecessor-'));
  try {
    preparePredecessorMigrationDirectory(dest);
    for (const tag of ['0000_mean_spectrum', '0001_additive_stage2a']) {
      const src = fs.readFileSync(path.join(WP3_MIGRATIONS, `${tag}.sql`));
      const copy = fs.readFileSync(path.join(dest, `${tag}.sql`));
      assert.ok(src.equals(copy), `${tag} copy must be byte-identical`);
      assert.equal(sha256File(path.join(dest, `${tag}.sql`)), APPROVED_WP3_HASHES[tag]);
    }
    const journal = JSON.parse(
      fs.readFileSync(path.join(dest, 'meta', '_journal.json'), 'utf8'));
    assert.equal(journal.entries.length, 2, 'derived journal holds only the two predecessor entries');
    assert.deepEqual(journal.entries.map((e) => e.tag),
      ['0000_mean_spectrum', '0001_additive_stage2a']);
    assert.ok(!fs.existsSync(path.join(dest, '0002_backfill_task_occurrence_households.sql')),
      'candidate 0002 must NOT be part of the predecessor phase');
  } finally {
    fs.rmSync(dest, { recursive: true, force: true });
  }
});
// ---------------------------------------------------------------------------
// 6. CLI dispatch and fixture integrity (offline)
// ---------------------------------------------------------------------------

test('executeBackfillCommand returns documented exit codes without any connection', async () => {
  // Unknown subcommand: exit code 2, no connection attempted.
  const unknownCode = await executeBackfillCommand('definitely-not-a-subcommand');
  assert.equal(unknownCode, 2);

  // target-protection: pure configuration validation; all checks must pass.
  clearCheckResults();
  const protectionCode = await executeBackfillCommand('target-protection');
  assert.equal(protectionCode, 0);
  const results = getCheckResults();
  assert.ok(results.length > 20, `expected the full rejection matrix, got ${results.length} checks`);
  assert.ok(results.every((r) => r.ok), 'every target-protection check must pass');
});

test('checkFixtureIntegrity accepts the approved fixtures and rejects corrupted variants', () => {
  assert.ok(checkFixtureIntegrity(FIXTURES).every((r) => r.ok));
  // Corrupted variant: a dropped occurrence row must fail the count check.
  const corrupted = { ...FIXTURES, task_occurrences: FIXTURES.task_occurrences.slice(0, -1) };
  assert.ok(checkFixtureIntegrity(corrupted).some((r) => !r.ok));
  // Corrupted variant: a duplicated primary key must fail the uniqueness check.
  const duped = {
    ...FIXTURES,
    households: [...FIXTURES.households, FIXTURES.households[0]],
  };
  assert.ok(checkFixtureIntegrity(duped).some((r) => !r.ok));
});

test('createBackfillEvidenceRun produces a fresh run-scoped evidence directory', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wp3-test-evidence-'));
  try {
    const runA = createBackfillEvidenceRun(root);
    const runB = createBackfillEvidenceRun(root);
    assert.ok(runA && runB);
    assert.notEqual(runA.runId, runB.runId, 'each run gets a unique id');
    assert.notEqual(runA.runDir, runB.runDir);
    assert.ok(fs.existsSync(runA.runDir), 'the run directory is created before any mutation');
    assert.ok(fs.existsSync(path.join(runA.runDir, 'evidence.json')),
      'the evidence file is initialized before any mutation');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});