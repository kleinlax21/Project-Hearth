/**
 * Stage 2A.1B-WP3A — focused candidate-artifact regression tests for the
 * isolated custom data-backfill migration 0002.
 *
 * These tests inspect the ACTUAL candidate files under
 * tools/migration-recovery/wp3/migrations/ and the ACTUAL installed Drizzle
 * reader (drizzle-orm/migrator readMigrationFiles). They do NOT imitate the
 * migration and do NOT contact any database or Docker daemon.
 *
 * Coverage:
 *   1. Approved WP2 predecessor integrity: the approved 0000/0001 SQL and
 *      snapshot SHA-256 hashes match the approved constants, and the WP3
 *      workspace copies are byte-identical to them. The WP2B live evidence
 *      hash matches when (and only when) the gitignored evidence file exists.
 *   2. Candidate journal ordering: exactly three entries, idx 0/1/2,
 *      strictly increasing `when`, tags pointing at existing SQL files, and
 *      the preserved 0000/0001 entries deep-equal the approved journal.
 *   3. The installed Drizzle migration reader loads the candidate chain in
 *      journal order with per-file SHA-256 hashes and journal `when` values.
 *   4. Snapshot predecessor relationships: 0002_snapshot.prevId chains to
 *      0001_snapshot.id; the 0002 snapshot is semantically identical to the
 *      0001 snapshot apart from id/prevId/_meta (data-only migration — no
 *      unintended structural schema difference).
 *   5. Candidate SQL static inspection: five statement-breakpoint-separated
 *      executable statements (WP3A-R1-01: two separate LOCK statements -
 *      PostgreSQL applies ONE lock mode per comma-separated table list -
 *      followed by the prerequisite, backfill and postcondition DO blocks),
 *      per-statement lock validation with a negative control rejecting the
 *      invalid mixed-mode comma-separated LOCK syntax, absence of schema
 *      mutations, DELETE/TRUNCATE/DROP/DDL, BEGIN/COMMIT, UUID literals
 *      (no fixture or placeholder identifiers), installed-reader statement
 *      count/order and the pinned file hash.
 *   6. A second file-based generation run against a TEMPORARY copy of the
 *      candidate chain reports "No schema changes, nothing to migrate" and
 *      creates no new artifacts (no pending structural migration). The
 *      approved WP2 directory is re-verified untouched afterwards.
 *
 * Run:  node --test tools/migration-recovery/tests/
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { readMigrationFiles } from 'drizzle-orm/migrator';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RECOVERY = path.join(HERE, '..');
const APPROVED_DIR = path.join(RECOVERY, 'migrations');
const WP3_DIR = path.join(RECOVERY, 'wp3');
const WP3_MIGRATIONS = path.join(WP3_DIR, 'migrations');
const REPO_ROOT = path.join(RECOVERY, '..', '..');
const KIT_BIN = path.join(REPO_ROOT, 'node_modules', 'drizzle-kit', 'bin.cjs');
const ISOLATED_SCHEMA = path.join(RECOVERY, 'schema.ts');

// Approved, Codex-reviewed artifact hashes (PROJECT_STATE.md / tickets).
const APPROVED_HASHES = {
  '0000_mean_spectrum.sql':
    '7191e76b2807de15327368f340ea6cb309b4101a207088518f665f8248e55a37',
  '0001_additive_stage2a.sql':
    '49f21b66dd481bbfa826296655b15dd782dcfbc1da06905e28852507c7760a38',
  'meta/0000_snapshot.json':
    '5694f7a20627dda14d02bb8d2d4c9f7545f62340623af9985d1eb2f02da56363',
  'meta/0001_snapshot.json':
    'fe9a6a086ae22024a0bd15fd8feb30f4d9dbf518e21cf968ba087bfaa57a86cb',
};
const APPROVED_WP2B_EVIDENCE_HASH =
  'edc2d65fff67c4019b4cc6e81e5ecb4e8d017ac3ac2deeb9e0811769bd8b485c';
const CANDIDATE_0002_TAG = '0002_backfill_task_occurrence_households';
// Corrected candidate hash (WP3A-R1-01: the invalid mixed-mode comma-
// separated LOCK statement was split into two valid statements).
// Historical record - original invalid-syntax candidate hash:
// 530575fb8309e11fcb112b7cb9ec9c2b93600c4699d03c67860db4692ea32a8e
const CANDIDATE_0002_HASH =
  '10df8433367c2d67aa45202e120d76725541c845e154c5aa1135c6f457d73495';

const sha256File = (p) =>
  crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));

// WP3A-R1-01: PostgreSQL 16 applies ONE lock mode to an entire
// comma-separated table list, so different lock modes require separate
// LOCK statements. Focused per-statement validation (exact form; NOT a
// general SQL parser - it does not prove the whole file is executable).
const LOCK_FORM = new RegExp('^LOCK TABLE "[a-z_]+" IN (?:SHARE MODE|SHARE ROW EXCLUSIVE MODE);$');
const NL = String.fromCharCode(10);
const stripCommentLines = (text) =>
  text.split(NL).filter((line) => !line.trimStart().startsWith('--')).join(NL).trim();

/**
 * Asserts a chunk carries exactly one valid single-table, single-mode
 * LOCK statement (after stripping explanatory comment lines).
 */
function assertLockStatement(chunkText, table, mode) {
  const statement = stripCommentLines(chunkText);
  assert.ok(LOCK_FORM.test(statement), 'not a valid single-table single-mode LOCK statement');
  assert.equal(statement, 'LOCK TABLE "' + table + '" IN ' + mode + ';');
}

const wp3Journal = readJson(path.join(WP3_MIGRATIONS, 'meta', '_journal.json'));
const approvedJournal = readJson(
  path.join(APPROVED_DIR, 'meta', '_journal.json')
);
const candidateSqlPath = path.join(WP3_MIGRATIONS, `${CANDIDATE_0002_TAG}.sql`);
const candidateSql = fs.readFileSync(candidateSqlPath, 'utf8');

// ---------------------------------------------------------------------------
// 1. Approved WP2 predecessor integrity
// ---------------------------------------------------------------------------

test('approved 0000/0001 SQL and snapshot hashes match the approved constants', () => {
  for (const [rel, expected] of Object.entries(APPROVED_HASHES)) {
    assert.equal(
      sha256File(path.join(APPROVED_DIR, rel)),
      expected,
      `approved artifact ${rel} hash mismatch`
    );
  }
});

test('WP2B live evidence hash matches when the gitignored evidence exists', () => {
  const evidencePath = path.join(
    RECOVERY,
    'evidence-wp2b',
    '2026-12-17T16-57-10-412Z-c15e489bd248',
    'evidence.json'
  );
  if (!fs.existsSync(evidencePath)) {
    // evidence-wp2b/ is gitignored and may legitimately be absent on a fresh
    // checkout; the invariant is non-modification, not existence.
    return;
  }
  assert.equal(sha256File(evidencePath), APPROVED_WP2B_EVIDENCE_HASH);
  assert.equal(readJson(evidencePath).status, 'PASS');
});

test('WP3 predecessor copies are byte-identical to the approved artifacts', () => {
  for (const rel of [
    '0000_mean_spectrum.sql',
    '0001_additive_stage2a.sql',
    'meta/0000_snapshot.json',
    'meta/0001_snapshot.json',
  ]) {
    const approved = fs.readFileSync(path.join(APPROVED_DIR, rel));
    const copy = fs.readFileSync(path.join(WP3_MIGRATIONS, rel));
    assert.ok(approved.equals(copy), `WP3 copy of ${rel} diverges from approved`);
  }
});

test('WP3 journal preserves the approved 0000/0001 entries and metadata', () => {
  assert.equal(wp3Journal.version, approvedJournal.version);
  assert.equal(wp3Journal.dialect, approvedJournal.dialect);
  assert.equal(wp3Journal.entries.length, 3);
  assert.deepEqual(wp3Journal.entries[0], approvedJournal.entries[0]);
  assert.deepEqual(wp3Journal.entries[1], approvedJournal.entries[1]);
});

// ---------------------------------------------------------------------------
// 2. Candidate journal ordering
// ---------------------------------------------------------------------------

test('candidate journal has idx 0/1/2 with strictly increasing when and valid tags', () => {
  const entries = wp3Journal.entries;
  assert.deepEqual(entries.map((e) => e.idx), [0, 1, 2]);
  for (let i = 1; i < entries.length; i++) {
    assert.ok(
      entries[i].when > entries[i - 1].when,
      `journal when not strictly increasing at ${i}`
    );
  }
  assert.equal(entries[2].tag, CANDIDATE_0002_TAG);
  assert.equal(entries[2].version, '7');
  assert.equal(entries[2].breakpoints, true);
  for (const entry of entries) {
    assert.ok(
      fs.existsSync(path.join(WP3_MIGRATIONS, `${entry.tag}.sql`)),
      `journal tag ${entry.tag} has no SQL file`
    );
  }
});

// ---------------------------------------------------------------------------
// 3. Installed Drizzle reader loads the candidate chain
// ---------------------------------------------------------------------------

test('installed readMigrationFiles loads the candidate chain in journal order', () => {
  const migrations = readMigrationFiles({ migrationsFolder: WP3_MIGRATIONS });
  assert.equal(migrations.length, 3);
  const expectedHashes = [
    APPROVED_HASHES['0000_mean_spectrum.sql'],
    APPROVED_HASHES['0001_additive_stage2a.sql'],
    CANDIDATE_0002_HASH,
  ];
  migrations.forEach((m, i) => {
    assert.equal(m.hash, expectedHashes[i], `migration ${i} hash mismatch`);
    assert.equal(m.folderMillis, wp3Journal.entries[i].when);
    assert.ok(m.sql.length >= 1);
    assert.ok(m.sql.every((s) => typeof s === 'string'));
  });
  for (let i = 1; i < migrations.length; i++) {
    assert.ok(migrations[i].folderMillis > migrations[i - 1].folderMillis);
  }
  // The candidate file's own SHA-256 matches the pinned regression constant.
  assert.equal(sha256File(candidateSqlPath), CANDIDATE_0002_HASH);
  // WP3A-R1-01: the installed reader exposes FIVE executable statements
  // for the candidate, in order: two separate LOCK statements (one table,
  // one mode each) then the prerequisite, backfill and postcondition DO
  // blocks. Statements after the first carry leading whitespace (R3 note).
  const candidateStatements = migrations[2].sql;
  assert.equal(candidateStatements.length, 5, 'candidate must expose five statements');
  assertLockStatement(candidateStatements[0], 'recurring_tasks', 'SHARE MODE');
  assertLockStatement(candidateStatements[1], 'task_occurrences', 'SHARE ROW EXCLUSIVE MODE');
  for (const i of [2, 3, 4]) {
    assert.ok(candidateStatements[i].trimStart().startsWith('DO $$'), 'statement ' + i + ' must open a DO block');
  }
});

// ---------------------------------------------------------------------------
// 4. Snapshot predecessor relationships and data-only equivalence
// ---------------------------------------------------------------------------

function deepEqual(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  }
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => k in b && deepEqual(a[k], b[k]));
}

test('0002 snapshot chains to 0001 and is semantically identical (data-only)', () => {
  const s1 = readJson(path.join(WP3_MIGRATIONS, 'meta', '0001_snapshot.json'));
  const s2 = readJson(path.join(WP3_MIGRATIONS, 'meta', '0002_snapshot.json'));
  assert.equal(s2.prevId, s1.id, '0002 snapshot prevId must chain to 0001 id');
  assert.notEqual(s2.id, s1.id);
  assert.equal(s2.version, '7');
  // A data-only custom migration introduces no structural schema difference.
  assert.ok(deepEqual(s1.tables, s2.tables), 'tables section diverges');
  assert.ok(deepEqual(s1.enums, s2.enums));
  assert.ok(deepEqual(s1.schemas, s2.schemas));
  assert.ok(deepEqual(s1.views, s2.views));
  assert.ok(deepEqual(s1.sequences, s2.sequences));
  assert.ok(deepEqual(s1.roles, s2.roles));
  assert.ok(deepEqual(s1.policies, s2.policies));
});

// ---------------------------------------------------------------------------
// 5. Candidate SQL static inspection
// ---------------------------------------------------------------------------

const UUID_LITERAL = /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/;

test('candidate 0002 SQL is nonempty, pinned-hash and chunks on breakpoints', () => {
  assert.ok(candidateSql.trim().length > 0);
  const chunks = candidateSql.split('--> statement-breakpoint');
  assert.equal(chunks.length, 5, 'expected five breakpoint-separated statements');
  assertLockStatement(chunks[0], 'recurring_tasks', 'SHARE MODE');
  assertLockStatement(chunks[1], 'task_occurrences', 'SHARE ROW EXCLUSIVE MODE');
  // NOTE: readMigrationFiles/breakpoint splitting leaves leading whitespace on
  // every statement after the first — the same behaviour recorded in R3.
  assert.match(chunks[2], /^\s*DO \$\$/);
  assert.match(chunks[3], /^\s*DO \$\$/);
  assert.match(chunks[4], /^\s*DO \$\$/);
});

test('candidate SQL contains prerequisite, update and postcondition failure handling', () => {
  const chunks = candidateSql.split('--> statement-breakpoint');
  // Prerequisites: four distinct abort conditions.
  assert.match(chunks[2], /RAISE EXCEPTION 'WP3A 0002 prerequisite failure: % task occurrence\(s\) reference a missing recurring task'/);
  assert.match(chunks[2], /RAISE EXCEPTION 'WP3A 0002 prerequisite failure: % task occurrence\(s\) reference a recurring task with a NULL household_id'/);
  assert.match(chunks[2], /RAISE EXCEPTION 'WP3A 0002 prerequisite failure: % task occurrence\(s\) derive a household_id that does not exist in households'/);
  assert.match(chunks[2], /RAISE EXCEPTION 'WP3A 0002 prerequisite failure: % task occurrence\(s\) have a non-null household_id conflicting/);
  assert.match(chunks[2], /IS DISTINCT FROM/);
  // Backfill: only NULL ownership is updated, derived exclusively from the parent.
  assert.match(chunks[3], /UPDATE "task_occurrences" o\s+SET "household_id" = t\."household_id"\s+FROM "recurring_tasks" t\s+WHERE o\."household_id" IS NULL\s+AND o\."task_id" = t\."id"\s+AND t\."household_id" IS NOT NULL;/);
  assert.match(chunks[3], /GET DIAGNOSTICS v_updated = ROW_COUNT;/);
  assert.match(chunks[3], /set_config\('hearth\.wp3a_0002\.pre_populated'/);
  // Postconditions: explicit abort handling incl. the count identity.
  assert.match(chunks[4], /RAISE EXCEPTION 'WP3A 0002 postcondition failure: % task occurrence\(s\) still have a NULL household_id'/);
  assert.match(chunks[4], /RAISE EXCEPTION 'WP3A 0002 postcondition failure: % task occurrence\(s\) have a household_id that differs from their parent recurring task'/);
  assert.match(chunks[4], /RAISE EXCEPTION 'WP3A 0002 postcondition failure: % task occurrence\(s\) reference a missing recurring task'/);
  assert.match(chunks[4], /RAISE EXCEPTION 'WP3A 0002 postcondition failure: % recurring task\(s\) have a NULL or non-existent household_id'/);
  assert.match(chunks[4], /v_post_populated <> v_pre_populated \+ v_updated/);
});

test('candidate SQL contains no schema mutation, DDL, transactions or identifier literals', () => {
  const forbidden = [
    [/ALTER\s+TABLE/i, 'ALTER TABLE'],
    [/\bDROP\b/i, 'DROP'],
    [/\bTRUNCATE\b/i, 'TRUNCATE'],
    [/\bDELETE\s+FROM\b/i, 'DELETE FROM'],
    [/\bCREATE\s+(TABLE|INDEX|SCHEMA|VIEW|CONSTRAINT)\b/i, 'CREATE DDL'],
    [/\bADD\s+CONSTRAINT\b/i, 'ADD CONSTRAINT'],
    [/SET\s+DEFAULT/i, 'SET DEFAULT'],
    [/^\s*BEGIN\s*;/m, 'BEGIN statement'],
    [/^\s*COMMIT\s*;/m, 'COMMIT statement'],
    [/00000000-0000-0000-0000-000000000000/, 'zero UUID'],
    [UUID_LITERAL, 'any UUID literal (fixture/placeholder identifier)'],
  ];
  for (const [pattern, label] of forbidden) {
    assert.ok(!pattern.test(candidateSql), `candidate SQL must not contain ${label}`);
  }
});

// ---------------------------------------------------------------------------
// 6. Second file-based generation run: no pending structural migration
// ---------------------------------------------------------------------------

test('second generation run reports no schema changes and creates no artifacts', () => {
  // Drizzle Kit resolves --out against its discovered project root; an
  // absolute out path outside the repo gets path-joined under the repo root
  // and fails (the ENOENT is swallowed by prepareAndMigratePg: exit 0 with
  // the error only on stderr). Verified empirically: a temp directory inside
  // the repo root with a relative --out resolves correctly and writes nothing.
  const tempRoot = fs.mkdtempSync(path.join(REPO_ROOT, 'wp3-gen-tmp-'));
  try {
    const tempMigrations = path.join(tempRoot, 'migrations');
    fs.cpSync(WP3_MIGRATIONS, tempMigrations, { recursive: true });
    const before = fs
      .readdirSync(tempMigrations, { recursive: true })
      .map(String)
      .sort();
    const stdout = execFileSync(
      process.execPath,
      [
        KIT_BIN,
        'generate',
        '--dialect',
        'postgresql',
        // Drizzle Kit resolves schema paths through glob matching; Windows
        // backslashes would be treated as escape characters.
        '--schema',
        ISOLATED_SCHEMA.replace(/\\/g, '/'),
        '--out',
        './migrations',
        '--name',
        'pending_check',
      ],
      { encoding: 'utf8', cwd: tempRoot, stdio: ['ignore', 'pipe', 'pipe'] }
    );
    assert.match(stdout, /No schema changes, nothing to migrate/);
    const after = fs
      .readdirSync(tempMigrations, { recursive: true })
      .map(String)
      .sort();
    assert.deepEqual(after, before, 'generation run created new artifacts');
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('approved WP2 migration directory is untouched by candidate operations', () => {
  for (const [rel, expected] of Object.entries(APPROVED_HASHES)) {
    assert.equal(sha256File(path.join(APPROVED_DIR, rel)), expected);
  }
  assert.deepEqual(
    readJson(path.join(APPROVED_DIR, 'meta', '_journal.json')),
    approvedJournal
  );
});

// ---------------------------------------------------------------------------
// 7. WP3A-R1-01 lock statement validation (added after independent review)
// ---------------------------------------------------------------------------

test('lock statements are individually valid single-table single-mode statements', () => {
  const chunks = candidateSql.split('--> statement-breakpoint');
  assert.equal(chunks.length, 5);
  // Chunk 0 carries the header explanatory comments before the first
  // executable statement; assertLockStatement strips comment-only lines
  // and requires the exact single-statement form.
  assertLockStatement(chunks[0], 'recurring_tasks', 'SHARE MODE');
  assertLockStatement(chunks[1], 'task_occurrences', 'SHARE ROW EXCLUSIVE MODE');
  // Acquisition order preserved; both locks precede the three DO blocks.
  assert.ok(chunks[0].includes('"recurring_tasks"'));
  assert.ok(chunks[1].includes('"task_occurrences"'));
  for (const i of [2, 3, 4]) {
    assert.ok(chunks[i].trimStart().startsWith('DO $$'), 'chunk ' + i + ' must open a DO block');
  }
});

test('negative: mixed-mode comma-separated LOCK syntax fails corrected validation', () => {
  // WP3A-R1-01 independent-review baseline (invalid PostgreSQL 16
  // syntax, retained as a negative control): one statement, two tables,
  // two different lock modes. PostgreSQL allows a comma-separated table
  // list with ONE lock mode for the whole list; different modes require
  // separate LOCK statements.
  const invalidCombined =
    'LOCK TABLE "recurring_tasks" IN SHARE MODE, "task_occurrences" IN SHARE ROW EXCLUSIVE MODE;';
  // The corrected validation (LOCK_FORM: exactly one table, one mode,
  // terminated) rejects the invalid combined form...
  assert.ok(!LOCK_FORM.test(invalidCombined));
  assert.throws(() => assertLockStatement(invalidCombined, 'recurring_tasks', 'SHARE MODE'));
  // ...and the corrected candidate no longer contains it.
  assert.ok(!candidateSql.includes(invalidCombined));
  // Each corrected lock statement is individually terminated with exactly
  // one semicolon.
  const chunks = candidateSql.split('--> statement-breakpoint');
  for (const idx of [0, 1]) {
    const executable = idx === 0 ? stripCommentLines(chunks[idx]) : chunks[idx].trim();
    assert.ok(executable.endsWith(';'));
    assert.equal(executable.split(';').length, 2, 'exactly one statement terminator');
  }
});
