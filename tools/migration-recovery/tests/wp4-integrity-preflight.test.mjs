// WP4B-1A focused regression tests - Node built-ins only.
//
// Exercises the ACTUAL production modules:
//   tools/migration-recovery/wp4/integrity-target-guard.mjs
//   tools/migration-recovery/wp4/integrity-candidate.mjs
// against the ACTUAL approved WP4 assembly and the ACTUAL installed Drizzle
// migration reader. Negative tests operate exclusively on disposable temporary
// copies; approved repository files are never corrupted. No database, no
// Docker, no network, no real credentials (all credentials here are synthetic).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import {
  EXPECTED_INTEGRITY_TARGET,
  IntegrityTargetValidationError,
  validateIntegrityTarget,
  integrityConnectionProperties,
  describeIntegrityTarget,
} from '../wp4/integrity-target-guard.mjs';
import {
  IntegrityCandidateError,
  WP4_MIGRATIONS_DIR,
  APPROVED_SQL_FILENAMES,
  APPROVED_SQL_HASHES,
  APPROVED_SNAPSHOT_HASHES,
  APPROVED_JOURNAL,
  APPROVED_JOURNAL_ENTRIES,
  APPROVED_STATEMENT_COUNTS,
  APPROVED_TIMESTAMPS,
  APPROVED_SNAPSHOT_ROOT_PREV_ID,
  checkSnapshotIdChain,
  verifyIntegrityCandidate,
  withStagedMigrationPrefix,
} from '../wp4/integrity-candidate.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APPROVED_MIGRATIONS = path.resolve(HERE, '..', 'wp4', 'migrations');

const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const rd = (p) => fs.readFileSync(p);

// Synthetic credential material for tests only - never real credentials.
const SYNTH_PW = 'synthetic-test-pw-0123456789';

function canonicalUrl(overrides = {}) {
  const user = overrides.user !== undefined ? overrides.user : EXPECTED_INTEGRITY_TARGET.user;
  const pw = overrides.password !== undefined ? overrides.password : SYNTH_PW;
  const host = overrides.host !== undefined ? overrides.host : '127.0.0.1';
  const port = overrides.port !== undefined ? overrides.port : '5437';
  const db = overrides.database !== undefined ? overrides.database : 'hearth_migration_integrity_test';
  const scheme = overrides.scheme !== undefined ? overrides.scheme : 'postgresql';
  const tail = overrides.tail !== undefined ? overrides.tail : '';
  return `${scheme}://${user}:${pw}@${host}:${port}/${db}${tail}`;
}

function assertRejection(candidate, reason) {
  assert.throws(
    () => validateIntegrityTarget(candidate),
    (err) => {
      assert.ok(err instanceof IntegrityTargetValidationError);
      assert.equal(err.name, 'IntegrityTargetValidationError');
      assert.equal(err.reason, reason);
      return true;
    },
  );
}

async function captureRejection(promise) {
  try {
    const value = await promise;
    return { resolved: true, value };
  } catch (err) {
    return { resolved: false, err };
  }
}

function makeCorruptedCopy(t, mutate) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-wp4-preflight-test-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const dest = path.join(tmp, 'migrations');
  fs.cpSync(APPROVED_MIGRATIONS, dest, { recursive: true });
  mutate(dest);
  return dest;
}

function assertCandidateRejection(dir, reason) {
  assert.throws(
    () => verifyIntegrityCandidate({ migrationsDir: dir }),
    (err) => {
      assert.ok(err instanceof IntegrityCandidateError);
      assert.equal(err.name, 'IntegrityCandidateError');
      assert.equal(err.reason, reason);
      return true;
    },
  );
}

function makeTmpRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-wp4-preflight-tmp-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function mutateJournal(dir, fn) {
  const p = path.join(dir, 'meta', '_journal.json');
  const j = JSON.parse(fs.readFileSync(p, 'utf8'));
  fn(j);
  fs.writeFileSync(p, JSON.stringify(j, null, 2));
}

// ---------------------------------------------------------------------------
// Target guard - acceptance and credential handling
// ---------------------------------------------------------------------------

test('guard: expected target descriptor matches the approved identity and is frozen', () => {
  assert.equal(EXPECTED_INTEGRITY_TARGET.protocol, 'postgresql:');
  assert.equal(EXPECTED_INTEGRITY_TARGET.hostname, '127.0.0.1');
  assert.equal(EXPECTED_INTEGRITY_TARGET.port, '5437');
  assert.equal(EXPECTED_INTEGRITY_TARGET.database, 'hearth_migration_integrity_test');
  assert.equal(EXPECTED_INTEGRITY_TARGET.user, 'hearth_integrity_test');
  assert.ok(Object.isFrozen(EXPECTED_INTEGRITY_TARGET));
});

test('guard: accepts the canonical target with synthetic credentials', () => {
  const url = canonicalUrl();
  const d = validateIntegrityTarget(url);
  assert.equal(d.hostname, '127.0.0.1');
  assert.equal(d.port, '5437');
  assert.equal(d.database, 'hearth_migration_integrity_test');
  assert.equal(d.user, 'hearth_integrity_test');
  const described = describeIntegrityTarget(url);
  assert.equal(described, 'hearth_integrity_test@127.0.0.1:5437/hearth_migration_integrity_test');
  assert.ok(!described.includes(SYNTH_PW));
});

test('guard: validly percent-encoded passwords are decoded exactly once', () => {
  const cases = [
    ['p%40ss', 'p@ss'],
    ['p%41ss', 'pAss'],
    ['p%2541', 'p%41'], // single decode: %25 -> %, leaving %41 literal
    ['%25%34%31', '%41'], // single decode, not double
    ['p%C3%A4', 'p\u00e4'], // encoded non-ASCII decodes once
    [SYNTH_PW, SYNTH_PW],
  ];
  for (const [rawPw, expected] of cases) {
    const url = canonicalUrl({ password: rawPw });
    const props = integrityConnectionProperties(url);
    assert.equal(props.password, expected, `raw ${rawPw}`);
    assert.equal(props.host, '127.0.0.1');
    assert.equal(props.port, 5437);
    assert.equal(props.user, 'hearth_integrity_test');
    assert.equal(props.database, 'hearth_migration_integrity_test');
  }
});
// ---------------------------------------------------------------------------
// Target guard - fail-closed rejection matrix
// ---------------------------------------------------------------------------

const missingPortUrl = `postgresql://hearth_integrity_test:${SYNTH_PW}@127.0.0.1/hearth_migration_integrity_test`;
const noPathUrl = `postgresql://hearth_integrity_test:${SYNTH_PW}@127.0.0.1:5437`;
const emptyPathUrl = `postgresql://hearth_integrity_test:${SYNTH_PW}@127.0.0.1:5437/`;
const doubleAtUrl = 'postgresql://hearth_integrity_test:pa@ss@127.0.0.1:5437/hearth_migration_integrity_test';
const noAtUrl = 'postgresql://hearth_integrity_test@127.0.0.1:5437/hearth_migration_integrity_test';
const emptyPwUrl = 'postgresql://hearth_integrity_test:@127.0.0.1:5437/hearth_migration_integrity_test';
const dotSegmentUrl = 'postgresql://hearth_integrity_test:' + SYNTH_PW + '@127.0.0.1:5437/./hearth_migration_integrity_test';
const doubleSlashUrl = 'postgresql://hearth_integrity_test:' + SYNTH_PW + '@127.0.0.1:5437//hearth_migration_integrity_test';
const extraPathUrl = 'postgresql://hearth_integrity_test:' + SYNTH_PW + '@127.0.0.1:5437/hearth_migration_integrity_test/extra';
const singleSlashUrl = 'postgresql:/hearth_migration_integrity_test';
const postgresSchemeUrl = 'postgres://hearth_integrity_test:' + SYNTH_PW + '@127.0.0.1:5437/hearth_migration_integrity_test';

const GUARD_REJECTIONS = [
  // Protected existing Hearth targets (ports 5432-5436), canonical form.
  ['dev-target-5432', canonicalUrl({ port: '5432', database: 'hearth_dev', user: 'hearth' }), 'UNEXPECTED_PORT'],
  ['test-target-5433', canonicalUrl({ port: '5433', database: 'hearth_test', user: 'hearth' }), 'UNEXPECTED_PORT'],
  ['wp2a-target-5434', canonicalUrl({ port: '5434', database: 'hearth_migration_test', user: 'hearth_migration_test' }), 'UNEXPECTED_PORT'],
  ['wp2b-target-5435', canonicalUrl({ port: '5435', database: 'hearth_migration_upgrade_test', user: 'hearth_upgrade_test' }), 'UNEXPECTED_PORT'],
  ['wp3b-target-5436', canonicalUrl({ port: '5436', database: 'hearth_migration_backfill_test', user: 'hearth_backfill_test' }), 'UNEXPECTED_PORT'],
  ['adjacent-port-5438', canonicalUrl({ port: '5438' }), 'UNEXPECTED_PORT'],
  ['zero-padded-port', canonicalUrl({ port: '05437' }), 'UNEXPECTED_PORT'],
  ['empty-port', canonicalUrl({ port: '' }), 'UNEXPECTED_PORT'],
  ['missing-port', missingPortUrl, 'UNEXPECTED_PORT'],
  ['alpha-port', canonicalUrl({ port: 'abc' }), 'UNEXPECTED_PORT'],
  // Ambiguous authority.
  ['double-at', doubleAtUrl, 'AMBIGUOUS_AUTHORITY'],
  ['missing-password-component', noAtUrl, 'MISSING_PASSWORD'],
  ['empty-password', emptyPwUrl, 'MISSING_PASSWORD'],
  ['wrong-user', canonicalUrl({ user: 'hearth_integrity' }), 'UNEXPECTED_USER'],
  ['percent-encoded-user', canonicalUrl({ user: 'hearth%5Fintegrity%5Ftest' }), 'UNEXPECTED_USER'],
  // Host forms.
  ['localhost-host', canonicalUrl({ host: 'localhost' }), 'NON_LOOPBACK_HOST'],
  ['ipv6-loopback', canonicalUrl({ host: '[::1]' }), 'NON_LOOPBACK_HOST'],
  ['other-loopback-address', canonicalUrl({ host: '127.0.0.2' }), 'NON_LOOPBACK_HOST'],
  ['empty-host', canonicalUrl({ host: '' }), 'NON_LOOPBACK_HOST'],
  // Path / override params.
  ['no-path', noPathUrl, 'UNEXPECTED_DATABASE'],
  ['empty-path', emptyPathUrl, 'UNEXPECTED_DATABASE'],
  ['dot-segment-path', dotSegmentUrl, 'UNEXPECTED_DATABASE'],
  ['double-slash-path', doubleSlashUrl, 'UNEXPECTED_DATABASE'],
  ['extra-path-component', extraPathUrl, 'UNEXPECTED_DATABASE'],
  ['wrong-database', canonicalUrl({ database: 'hearth_dev' }), 'UNEXPECTED_DATABASE'],
  ['trailing-query', canonicalUrl({ tail: '?' }), 'OVERRIDE_PARAMS'],
  ['trailing-fragment', canonicalUrl({ tail: '#' }), 'OVERRIDE_PARAMS'],
  ['query-params', canonicalUrl({ tail: '?sslmode=require' }), 'OVERRIDE_PARAMS'],
  ['fragment-text', canonicalUrl({ tail: '#frag' }), 'OVERRIDE_PARAMS'],
  // Scheme forms.
  ['uppercase-scheme', canonicalUrl({ scheme: 'POSTGRESQL' }), 'UNSUPPORTED_PROTOCOL'],
  ['postgres-scheme', postgresSchemeUrl, 'UNSUPPORTED_PROTOCOL'],
  ['single-slash-scheme', singleSlashUrl, 'UNSUPPORTED_PROTOCOL'],
  ['no-scheme', 'not-a-url', 'INVALID_URL'],
  ['garbage', 'garbage', 'INVALID_URL'],
  // Raw whitespace / control characters (parser would erase these; raw check must reject).
  ['leading-space', ' ' + canonicalUrl(), 'RAW_WHITESPACE_OR_CONTROL'],
  ['trailing-space', canonicalUrl() + ' ', 'RAW_WHITESPACE_OR_CONTROL'],
  ['internal-space', canonicalUrl({ password: 'pa ss' }), 'RAW_WHITESPACE_OR_CONTROL'],
  ['tab-character', canonicalUrl({ password: 'pa\tss' }), 'RAW_WHITESPACE_OR_CONTROL'],
  ['newline-character', canonicalUrl({ password: 'pa\nss' }), 'RAW_WHITESPACE_OR_CONTROL'],
  ['nul-byte', canonicalUrl({ password: 'pa\u0000ss' }), 'RAW_WHITESPACE_OR_CONTROL'],
  ['delete-character', canonicalUrl({ password: 'pa\u007fss' }), 'RAW_WHITESPACE_OR_CONTROL'],
  // Malformed percent-encoding in credentials.
  ['percent-zz', canonicalUrl({ password: 'p%zzss' }), 'MALFORMED_CREDENTIAL_ENCODING'],
  ['trailing-percent', canonicalUrl({ password: 'p%' }), 'MALFORMED_CREDENTIAL_ENCODING'],
  ['single-hex-digit', canonicalUrl({ password: 'p%4' }), 'MALFORMED_CREDENTIAL_ENCODING'],
  // Noncanonical credential forms.
  ['literal-colon-password', canonicalUrl({ password: 'pa:ss' }), 'NONCANONICAL_CREDENTIAL'],
  ['non-ascii-password', canonicalUrl({ password: 'p\u00e4' }), 'NONCANONICAL_CREDENTIAL'],
];

for (const [label, url, reason] of GUARD_REJECTIONS) {
  test(`guard: rejects ${label}`, () => {
    assertRejection(url, reason);
    assert.equal(describeIntegrityTarget(url), `<invalid integrity target: ${reason}>`);
  });
}

const MISSING_CONFIG_CASES = [
  ['undefined', undefined],
  ['null', null],
  ['empty-string', ''],
  ['whitespace-only', '   '],
  ['number', 0],
  ['object', {}],
  ['array', []],
  ['boolean', true],
];

for (const [label, value] of MISSING_CONFIG_CASES) {
  test(`guard: rejects missing config (${label})`, () => {
    assertRejection(value, 'MISSING_CONFIG');
  });
}

test('guard: no fallback to environment or development configuration', () => {
  // The guard never reads process.env; a missing candidate must fail closed
  // even when a real DATABASE_URL exists in the environment.
  assertRejection(undefined, 'MISSING_CONFIG');
  assertRejection(null, 'MISSING_CONFIG');
  assertRejection('', 'MISSING_CONFIG');
});

test('guard: validation errors never reproduce credential material', () => {
  const secret = 'mock-only-marker';
  const cases = [
    canonicalUrl({ password: 'p%zz' + secret }),
    canonicalUrl({ password: 'pa:' + secret }),
    canonicalUrl({ user: 'wrong-' + secret, password: secret }),
    canonicalUrl({ password: secret + '\u0000' }),
  ];
  for (const url of cases) {
    let caught;
    try {
      validateIntegrityTarget(url);
      caught = undefined;
    } catch (err) {
      caught = err;
    }
    assert.ok(caught instanceof IntegrityTargetValidationError);
    assert.ok(!String(caught.message).includes(secret));
  }
});
// ---------------------------------------------------------------------------
// Candidate verification - approved assembly and installed reader
// ---------------------------------------------------------------------------

test('candidate: the approved WP4 assembly verifies against pinned expectations', () => {
  const result = verifyIntegrityCandidate();
  assert.equal(result.ok, true);
  assert.equal(result.migrationsDir, WP4_MIGRATIONS_DIR);
  assert.ok(Array.isArray(result.checks));
  assert.equal(result.checks.length, 8); // 4 sql hashes + 4 reader entries
  // Verification is deterministic and idempotent.
  const again = verifyIntegrityCandidate();
  assert.equal(again.ok, true);
  assert.deepEqual(again.checks, result.checks);
});

test('candidate: installed Drizzle reader exposes the approved interface', () => {
  const migrations = readMigrationFiles({ migrationsFolder: APPROVED_MIGRATIONS });
  assert.ok(Array.isArray(migrations));
  assert.equal(migrations.length, 4);
  migrations.forEach((entry, i) => {
    const name = APPROVED_SQL_FILENAMES[i];
    assert.equal(entry.hash, APPROVED_SQL_HASHES[name], `${name} hash`);
    assert.equal(entry.folderMillis, APPROVED_TIMESTAMPS[i], `${name} folderMillis`);
    // Binding Codex clarification: bps is the journal breakpoints value - a
    // strict boolean true. undefined is NOT accepted.
    assert.equal(entry.bps, true, `${name} bps`);
    assert.equal(typeof entry.bps, 'boolean', `${name} bps type`);
    assert.ok(Array.isArray(entry.sql), `${name} sql array`);
    assert.equal(entry.sql.length, APPROVED_STATEMENT_COUNTS[i], `${name} statement count`);
    assert.ok(entry.sql.every((s) => typeof s === 'string'), `${name} statements are strings`);
  });
  // Strict chronological ascent.
  for (let i = 1; i < migrations.length; i++) {
    assert.ok(migrations[i].folderMillis > migrations[i - 1].folderMillis, 'strict ascent');
  }
  // Journal expectations are explicit literals, not derived from the artifact.
  const journal = JSON.parse(rd(path.join(APPROVED_MIGRATIONS, 'meta', '_journal.json'), 'utf8'));
  assert.equal(journal.version, '7');
  assert.equal(journal.dialect, 'postgresql');
  assert.deepEqual(journal.entries, APPROVED_JOURNAL_ENTRIES.map((e) => ({ ...e })));
  for (const entry of journal.entries) {
    assert.equal(entry.breakpoints, true);
    assert.equal(typeof entry.breakpoints, 'boolean');
  }
});

const CORRUPTION_CASES = [
  ['modified-0003-sql', (d) => fs.appendFileSync(path.join(d, '0003_occurrence_integrity.sql'), ' '), 'SQL_HASH_MISMATCH'],
  ['modified-0000-sql', (d) => { const p = path.join(d, '0000_mean_spectrum.sql'); fs.writeFileSync(p, rd(p).toString('utf8').replace('--', '--x')); }, 'SQL_HASH_MISMATCH'],
  ['missing-0001-sql', (d) => fs.rmSync(path.join(d, '0001_additive_stage2a.sql')), 'UNEXPECTED_SQL_SET'],
  ['extra-sql-file', (d) => fs.writeFileSync(path.join(d, '0004_extra.sql'), '-- x'), 'UNEXPECTED_SQL_SET'],
  ['renamed-0000-sql', (d) => fs.renameSync(path.join(d, '0000_mean_spectrum.sql'), path.join(d, '0000_wrong.sql')), 'UNEXPECTED_SQL_SET'],
  ['wrong-journal-tag', (d) => mutateJournal(d, (j) => { j.entries[2].tag = '0002_wrong'; }), 'JOURNAL_MISMATCH'],
  ['wrong-journal-idx', (d) => mutateJournal(d, (j) => { j.entries[1].idx = 5; }), 'JOURNAL_MISMATCH'],
  ['nonascending-journal-timestamps', (d) => mutateJournal(d, (j) => { const w = j.entries[0].when; j.entries[0].when = j.entries[1].when; j.entries[1].when = w; }), 'JOURNAL_MISMATCH'],
  ['false-journal-breakpoints', (d) => mutateJournal(d, (j) => { j.entries[2].breakpoints = false; }), 'JOURNAL_MISMATCH'],
  ['undefined-journal-breakpoints', (d) => mutateJournal(d, (j) => { delete j.entries[1].breakpoints; }), 'JOURNAL_MISMATCH'],
  ['wrong-journal-version', (d) => mutateJournal(d, (j) => { j.version = '5'; }), 'JOURNAL_MISMATCH'],
  ['wrong-journal-dialect', (d) => mutateJournal(d, (j) => { j.dialect = 'mysql'; }), 'JOURNAL_MISMATCH'],
  ['extra-journal-entry', (d) => mutateJournal(d, (j) => { j.entries.push({ ...j.entries[3] }); }), 'JOURNAL_MISMATCH'],
  ['invalid-journal-json', (d) => fs.writeFileSync(path.join(d, 'meta', '_journal.json'), 'not json'), 'JOURNAL_PARSE'],
  ['modified-snapshot', (d) => { const p = path.join(d, 'meta', '0002_snapshot.json'); fs.appendFileSync(p, ' '); }, 'SNAPSHOT_HASH_MISMATCH'],
  ['missing-snapshot', (d) => fs.rmSync(path.join(d, 'meta', '0001_snapshot.json')), 'UNEXPECTED_META_SET'],
  ['extra-meta-file', (d) => fs.writeFileSync(path.join(d, 'meta', 'extra.json'), '{}'), 'UNEXPECTED_META_SET'],
];

for (const [label, mutate, reason] of CORRUPTION_CASES) {
  test(`candidate: rejects corrupted assembly (${label})`, (t) => {
    const dir = makeCorruptedCopy(t, mutate);
    assertCandidateRejection(dir, reason);
  });
}

test('candidate: missing or non-directory migration path fails closed', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-wp4-preflight-missing-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  assertCandidateRejection(path.join(tmp, 'no-such-dir'), 'MISSING_DIR');
  const filePath = path.join(tmp, 'afile');
  fs.writeFileSync(filePath, 'x');
  assertCandidateRejection(filePath, 'MISSING_DIR');
});

test('candidate: snapshot id chain validation (pure function)', () => {
  const good = [
    { id: 'id-0', prevId: APPROVED_SNAPSHOT_ROOT_PREV_ID },
    { id: 'id-1', prevId: 'id-0' },
    { id: 'id-2', prevId: 'id-1' },
  ];
  assert.doesNotThrow(() => checkSnapshotIdChain(good));

  const assertChainRejection = (records) => {
    assert.throws(
      () => checkSnapshotIdChain(records),
      (err) => {
        assert.ok(err instanceof IntegrityCandidateError);
        assert.equal(err.reason, 'SNAPSHOT_CHAIN');
        return true;
      },
    );
  };

  // The root prevId is the zero-UUID string, not null.
  assertChainRejection([{ id: 'id-0', prevId: null }]);
  assertChainRejection([{ id: 'id-0', prevId: undefined }]);
  // Broken intermediate link.
  assertChainRejection([
    { id: 'id-0', prevId: APPROVED_SNAPSHOT_ROOT_PREV_ID },
    { id: 'id-1', prevId: 'wrong-id' },
  ]);
  // Duplicate identity.
  assertChainRejection([
    { id: 'id-0', prevId: APPROVED_SNAPSHOT_ROOT_PREV_ID },
    { id: 'id-0', prevId: 'id-0' },
  ]);
  // Invalid identity forms.
  assertChainRejection([{ id: '', prevId: APPROVED_SNAPSHOT_ROOT_PREV_ID }]);
  assertChainRejection([{ prevId: APPROVED_SNAPSHOT_ROOT_PREV_ID }]);
  assertChainRejection([]);
  assertChainRejection('not-an-array');
  assertChainRejection([null]);
});
// ---------------------------------------------------------------------------
// Migration prefix staging lifecycle
// ---------------------------------------------------------------------------

test('staging: prefix 1 contains only the approved 0000, byte-identical, cleaned up', async (t) => {
  const tmpRoot = makeTmpRoot(t);
  let seenRoot = null;
  const result = await withStagedMigrationPrefix(1, async (stagedDir) => {
    seenRoot = path.dirname(stagedDir);
    assert.ok(fs.existsSync(stagedDir));
    assert.deepEqual(fs.readdirSync(stagedDir).sort(), ['0000_mean_spectrum.sql', 'meta']);
    // Byte-for-byte preservation of the approved SQL.
    assert.deepEqual(
      rd(path.join(stagedDir, '0000_mean_spectrum.sql')),
      rd(path.join(APPROVED_MIGRATIONS, '0000_mean_spectrum.sql')),
    );
    // The temporary journal derives from the original approved entries.
    const j = JSON.parse(rd(path.join(stagedDir, 'meta', '_journal.json'), 'utf8'));
    assert.deepEqual(j, { version: '7', dialect: 'postgresql', entries: [APPROVED_JOURNAL_ENTRIES[0]] });
    const mm = readMigrationFiles({ migrationsFolder: stagedDir });
    assert.equal(mm.length, 1);
    assert.equal(mm[0].hash, APPROVED_SQL_HASHES['0000_mean_spectrum.sql']);
    assert.equal(mm[0].folderMillis, APPROVED_TIMESTAMPS[0]);
    assert.equal(mm[0].bps, true);
    assert.equal(mm[0].sql.length, APPROVED_STATEMENT_COUNTS[0]);
    return 'consumed';
  }, { tmpRoot });
  assert.equal(result, 'consumed');
  // Cleanup after success.
  assert.ok(!fs.existsSync(seenRoot));
  assert.equal(fs.readdirSync(tmpRoot).length, 0);
});

test('staging: prefixes 2 and 3 contain the correct approved sets', async (t) => {
  const tmpRoot = makeTmpRoot(t);
  for (const n of [2, 3]) {
    const expectedFiles = [...APPROVED_SQL_FILENAMES.slice(0, n), 'meta'].sort();
    const result = await withStagedMigrationPrefix(n, async (stagedDir) => {
      assert.deepEqual(fs.readdirSync(stagedDir).sort(), expectedFiles);
      for (let i = 0; i < n; i++) {
        assert.deepEqual(
          rd(path.join(stagedDir, APPROVED_SQL_FILENAMES[i])),
          rd(path.join(APPROVED_MIGRATIONS, APPROVED_SQL_FILENAMES[i])),
        );
      }
      const j = JSON.parse(rd(path.join(stagedDir, 'meta', '_journal.json'), 'utf8'));
      assert.deepEqual(j, { version: '7', dialect: 'postgresql', entries: APPROVED_JOURNAL_ENTRIES.slice(0, n).map((e) => ({ ...e })) });
      const mm = readMigrationFiles({ migrationsFolder: stagedDir });
      assert.equal(mm.length, n);
      mm.forEach((entry, i) => {
        assert.equal(entry.hash, APPROVED_SQL_HASHES[APPROVED_SQL_FILENAMES[i]]);
        assert.equal(entry.folderMillis, APPROVED_TIMESTAMPS[i]);
        assert.equal(entry.bps, true);
        assert.equal(entry.sql.length, APPROVED_STATEMENT_COUNTS[i]);
      });
      return n;
    }, { tmpRoot });
    assert.equal(result, n);
  }
  assert.equal(fs.readdirSync(tmpRoot).length, 0);
});

test('staging: caller throw propagates and the owned root is cleaned', async (t) => {
  const tmpRoot = makeTmpRoot(t);
  const sentinel = new Error('caller-sentinel');
  const r = await captureRejection(withStagedMigrationPrefix(2, async () => { throw sentinel; }, { tmpRoot }));
  assert.equal(r.resolved, false);
  assert.equal(r.err, sentinel);
  assert.equal(fs.readdirSync(tmpRoot).length, 0);
});

test('staging: falsy caller rejections propagate, never resolve silently', async (t) => {
  const tmpRoot = makeTmpRoot(t);
  for (const falsy of [null, false, 0, '']) {
    const r = await captureRejection(withStagedMigrationPrefix(1, async () => { throw falsy; }, { tmpRoot }));
    assert.equal(r.resolved, false);
    assert.equal(r.err, falsy);
    assert.equal(fs.readdirSync(tmpRoot).length, 0);
  }
});

test('staging: invalid prefix lengths fail closed without creating anything', async (t) => {
  const tmpRoot = makeTmpRoot(t);
  for (const n of [0, 4, -1, 1.5, '2', null, undefined, NaN]) {
    const r = await captureRejection(withStagedMigrationPrefix(n, async () => 'x', { tmpRoot }));
    assert.equal(r.resolved, false, `prefix ${String(n)}`);
    assert.ok(r.err instanceof IntegrityCandidateError);
    assert.equal(r.err.reason, 'INVALID_PREFIX_LENGTH');
    assert.equal(fs.readdirSync(tmpRoot).length, 0);
  }
});

test('staging: non-function consumer fails closed', async (t) => {
  const tmpRoot = makeTmpRoot(t);
  for (const bad of [undefined, null, 42, 'x', {}]) {
    const r = await captureRejection(withStagedMigrationPrefix(1, bad, { tmpRoot }));
    assert.equal(r.resolved, false);
    assert.ok(r.err instanceof IntegrityCandidateError);
    assert.equal(r.err.reason, 'INVALID_CONSUMER');
    assert.equal(fs.readdirSync(tmpRoot).length, 0);
  }
});

test('staging: corrupted source fails closed before any temporary directory is created', async (t) => {
  const tmpRoot = makeTmpRoot(t);
  const corruptSrc = makeCorruptedCopy(t, (d) => fs.appendFileSync(path.join(d, '0003_occurrence_integrity.sql'), ' '));
  let fnCalled = false;
  const r = await captureRejection(
    withStagedMigrationPrefix(1, async () => { fnCalled = true; }, { sourceDir: corruptSrc, tmpRoot }),
  );
  assert.equal(r.resolved, false);
  assert.ok(r.err instanceof IntegrityCandidateError);
  assert.equal(r.err.reason, 'SQL_HASH_MISMATCH');
  assert.equal(fnCalled, false);
  assert.equal(fs.readdirSync(tmpRoot).length, 0);
});

test('staging: missing tmpRoot parent fails closed', async () => {
  const missing = path.join(os.tmpdir(), 'hearth-wp4-no-such-root-' + process.pid);
  const r = await captureRejection(withStagedMigrationPrefix(1, async () => 'x', { tmpRoot: missing }));
  assert.equal(r.resolved, false);
  assert.ok(r.err instanceof Error);
  assert.equal(fs.existsSync(missing), false);
});

test('staging: asynchronous consumers are awaited and cleanup follows completion', async (t) => {
  const tmpRoot = makeTmpRoot(t);
  const events = [];
  let seenRoot = null;
  const result = await withStagedMigrationPrefix(3, async (stagedDir) => {
    events.push('fn-start');
    seenRoot = path.dirname(stagedDir);
    assert.ok(fs.existsSync(stagedDir));
    await new Promise((resolve) => setTimeout(resolve, 20));
    events.push('fn-end');
    return fs.readdirSync(stagedDir).length;
  }, { tmpRoot });
  events.push('after');
  assert.deepEqual(events, ['fn-start', 'fn-end', 'after']);
  assert.equal(result, 4); // 3 staged SQL files + meta
  assert.ok(!fs.existsSync(seenRoot));
  assert.equal(fs.readdirSync(tmpRoot).length, 0);
});

test('staging: unrelated adjacent directories are never removed', async (t) => {
  const tmpRoot = makeTmpRoot(t);
  const adjacent = path.join(tmpRoot, 'keep-me');
  fs.mkdirSync(adjacent);
  fs.writeFileSync(path.join(adjacent, 'sentinel.txt'), 'do-not-remove');
  await withStagedMigrationPrefix(1, async () => 'x', { tmpRoot });
  assert.equal(fs.readFileSync(path.join(adjacent, 'sentinel.txt'), 'utf8'), 'do-not-remove');
  assert.deepEqual(fs.readdirSync(tmpRoot).sort(), ['keep-me']);
});

test('staging: default source and default tmpRoot work end to end', async () => {
  let seenRoot = null;
  const result = await withStagedMigrationPrefix(2, async (stagedDir) => {
    seenRoot = path.dirname(stagedDir);
    const mm = readMigrationFiles({ migrationsFolder: stagedDir });
    return mm.length;
  });
  assert.equal(result, 2);
  assert.ok(!fs.existsSync(seenRoot));
});

// ---------------------------------------------------------------------------
// Preservation of approved artifacts
// ---------------------------------------------------------------------------

test('preservation: approved assembly is unmodified after all tests', () => {
  for (const name of APPROVED_SQL_FILENAMES) {
    assert.equal(sha256(rd(path.join(APPROVED_MIGRATIONS, name))), APPROVED_SQL_HASHES[name], name);
  }
  for (const name of Object.keys(APPROVED_SNAPSHOT_HASHES)) {
    assert.equal(
      sha256(rd(path.join(APPROVED_MIGRATIONS, 'meta', name))),
      APPROVED_SNAPSHOT_HASHES[name],
      name,
    );
  }
  const result = verifyIntegrityCandidate();
  assert.equal(result.ok, true);
});