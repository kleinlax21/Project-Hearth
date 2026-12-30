/**
 * Stage 2A.1B-WP4A.1 — checkout reproducibility regression tests.
 *
 * Approved migration recovery workflows verify SHA-256 hashes calculated from
 * the ACTUAL bytes of the migration SQL and generated JSON metadata files.
 * With core.autocrlf=true and no attributes policy, Git's checkout filter
 * converts these text files to CRLF on checkout, changing the approved hashes
 * (defect WP4A.1-01). tools/migration-recovery/.gitattributes pins LF working
 * tree bytes for the three approved isolated migration assemblies.
 *
 * These tests guard the policy permanently:
 *   1. The protected set is exactly the 21 tracked files of the three
 *      approved assemblies (no silent broadening or shrinkage).
 *   2. Working-tree bytes are byte-identical to the raw committed Git blobs.
 *   3. Working-tree files contain LF only (no CRLF sequences).
 *   4. The four complete approved SHA-256 values match (no normalization).
 *   5. `git check-attr` reports text=set / eol=lf for all 21 protected files.
 *   6. Representative excluded paths (recovery workspace sources, evidence,
 *      active application migrations, application source) remain unspecified.
 *   7. Negative control: a deliberate CRLF conversion of a protected file
 *      WOULD fail the approved-hash and byte comparisons (the verification
 *      method detects the original defect).
 *
 * No database, no Docker, no migration execution. Node built-ins only.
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

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.join(HERE, '..', '..', '..');

const git = (...args) =>
  execFileSync('git', ['-C', REPO_ROOT, ...args], { maxBuffer: 64 * 1024 * 1024 });
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

// The complete protected set: three approved isolated migration assemblies.
const PROTECTED_PATHS = [
  'tools/migration-recovery/migrations/0000_mean_spectrum.sql',
  'tools/migration-recovery/migrations/0001_additive_stage2a.sql',
  'tools/migration-recovery/migrations/meta/0000_snapshot.json',
  'tools/migration-recovery/migrations/meta/0001_snapshot.json',
  'tools/migration-recovery/migrations/meta/_journal.json',
  'tools/migration-recovery/wp3/migrations/0000_mean_spectrum.sql',
  'tools/migration-recovery/wp3/migrations/0001_additive_stage2a.sql',
  'tools/migration-recovery/wp3/migrations/0002_backfill_task_occurrence_households.sql',
  'tools/migration-recovery/wp3/migrations/meta/0000_snapshot.json',
  'tools/migration-recovery/wp3/migrations/meta/0001_snapshot.json',
  'tools/migration-recovery/wp3/migrations/meta/0002_snapshot.json',
  'tools/migration-recovery/wp3/migrations/meta/_journal.json',
  'tools/migration-recovery/wp4/migrations/0000_mean_spectrum.sql',
  'tools/migration-recovery/wp4/migrations/0001_additive_stage2a.sql',
  'tools/migration-recovery/wp4/migrations/0002_backfill_task_occurrence_households.sql',
  'tools/migration-recovery/wp4/migrations/0003_occurrence_integrity.sql',
  'tools/migration-recovery/wp4/migrations/meta/0000_snapshot.json',
  'tools/migration-recovery/wp4/migrations/meta/0001_snapshot.json',
  'tools/migration-recovery/wp4/migrations/meta/0002_snapshot.json',
  'tools/migration-recovery/wp4/migrations/meta/0003_snapshot.json',
  'tools/migration-recovery/wp4/migrations/meta/_journal.json',
];

// Complete approved SHA-256 values (PROJECT_STATE.md / docs/tickets.md).
const APPROVED_HASHES = {
  '0000_mean_spectrum.sql':
    '7191e76b2807de15327368f340ea6cb309b4101a207088518f665f8248e55a37',
  '0001_additive_stage2a.sql':
    '49f21b66dd481bbfa826296655b15dd782dcfbc1da06905e28852507c7760a38',
  '0002_backfill_task_occurrence_households.sql':
    '10df8433367c2d67aa45202e120d76725541c845e154c5aa1135c6f457d73495',
  '0003_occurrence_integrity.sql':
    '7cc718b4db17715aa8fbdd469c0262ac7defb8dfd58efe5809c0746516e7f82b',
};

// Representative excluded paths that must retain unspecified attributes.
const EXCLUDED_CONTROL_PATHS = [
  'tools/migration-recovery/schema.ts',
  'tools/migration-recovery/run-verification.mjs',
  'tools/migration-recovery/run-upgrade-verification.mjs',
  'tools/migration-recovery/tests/wp3-candidate.test.mjs',
  'tools/migration-recovery/evidence/wp2a-scenario-d-target-protection.json',
  'packages/db/migrations/0000_mean_spectrum.sql',
  'packages/db/migrations/meta/_journal.json',
  'apps/api/src/routes.ts',
];
test('protected set is exactly the 21 tracked migration-assembly files', () => {
  const tracked = git(
    'ls-files', '--',
    'tools/migration-recovery/migrations',
    'tools/migration-recovery/wp3/migrations',
    'tools/migration-recovery/wp4/migrations'
  )
    .toString('utf8')
    .trim()
    .split(/\r?\n/)
    .sort();
  assert.deepEqual(tracked, [...PROTECTED_PATHS].sort());
});

test('working-tree bytes equal raw committed blob bytes for all 21 protected files', () => {
  for (const rel of PROTECTED_PATHS) {
    const wt = fs.readFileSync(path.join(REPO_ROOT, rel));
    const blob = git('cat-file', 'blob', 'HEAD:' + rel);
    assert.equal(Buffer.compare(wt, blob), 0, rel + ': working tree differs from committed blob');
  }
});

test('all 21 protected working-tree files contain LF only (no CRLF)', () => {
  for (const rel of PROTECTED_PATHS) {
    const buf = fs.readFileSync(path.join(REPO_ROOT, rel));
    assert.equal(
      (buf.toString('binary').match(/\r\n/g) || []).length, 0,
      rel + ': working-tree file contains CRLF sequences'
    );
  }
});

test('complete approved SHA-256 values match every assembly copy', () => {
  for (const rel of PROTECTED_PATHS) {
    const base = path.posix.basename(rel);
    const approved = APPROVED_HASHES[base];
    if (approved !== undefined) {
      assert.equal(sha256(fs.readFileSync(path.join(REPO_ROOT, rel))), approved, rel);
    }
  }
});

test('git check-attr reports text=set and eol=lf for all 21 protected files', () => {
  const out = git('check-attr', 'text', 'eol', '--', ...PROTECTED_PATHS)
    .toString('utf8')
    .trim()
    .split(/\r?\n/);
  const seen = new Map();
  for (const line of out) {
    const m = /^(.+): (text|eol): (\S+)$/.exec(line);
    assert.ok(m, 'unexpected check-attr line: ' + line);
    const [, file, attr, value] = m;
    if (!seen.has(file)) seen.set(file, {});
    seen.get(file)[attr] = value;
  }
  assert.equal(seen.size, PROTECTED_PATHS.length);
  for (const rel of PROTECTED_PATHS) {
    const attrs = seen.get(rel);
    assert.ok(attrs, rel + ': missing from check-attr output');
    assert.equal(attrs.text, 'set', rel + ': text attribute not set');
    assert.equal(attrs.eol, 'lf', rel + ': eol attribute not lf');
  }
});

test('representative excluded paths retain unspecified attributes', () => {
  const out = git('check-attr', 'text', 'eol', '--', ...EXCLUDED_CONTROL_PATHS)
    .toString('utf8')
    .trim()
    .split(/\r?\n/);
  assert.equal(out.length, EXCLUDED_CONTROL_PATHS.length * 2);
  for (const line of out) {
    assert.match(line, /: (text|eol): unspecified$/, 'unexpected attribute on excluded path: ' + line);
  }
});

test('negative control: deliberate CRLF conversion would fail the approved-hash check', () => {
  const rel = 'tools/migration-recovery/wp4/migrations/0003_occurrence_integrity.sql';
  const wt = fs.readFileSync(path.join(REPO_ROOT, rel));
  const crlf = Buffer.from(wt.toString('binary').replace(/\n/g, '\r\n'), 'binary');
  assert.notEqual(sha256(crlf), APPROVED_HASHES['0003_occurrence_integrity.sql']);
  assert.notEqual(Buffer.compare(crlf, git('cat-file', 'blob', 'HEAD:' + rel)), 0);
});