// WP4A static regression test — Node built-ins only, no external dependencies.
// Run from wp4/: node --test integrity.test.mjs
// Set WP3_DIR if the wp3 package is not at ../wp3.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import crypto from 'node:crypto';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WP4 = HERE;
const WP3 = process.env.WP3_DIR ? path.resolve(process.env.WP3_DIR) : path.resolve(HERE, '..', 'wp3');
const rd = (p) => readFileSync(p);
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const norm = (s) => s.replace(/"public"\./g, '').replace(/\s+/g, ' ').trim();

const SQL_HASHES = {
  '0000_mean_spectrum.sql': '7191e76b2807de15327368f340ea6cb309b4101a207088518f665f8248e55a37',
  '0001_additive_stage2a.sql': '49f21b66dd481bbfa826296655b15dd782dcfbc1da06905e28852507c7760a38',
  '0002_backfill_task_occurrence_households.sql': '10df8433367c2d67aa45202e120d76725541c845e154c5aa1135c6f457d73495',
};

test('prior migrations are byte-identical to wp3 and match pinned hashes', () => {
  for (const [f, h] of Object.entries(SQL_HASHES)) {
    const a = rd(path.join(WP4, 'migrations', f));
    assert.deepEqual(a, rd(path.join(WP3, 'migrations', f)), f);
    assert.equal(sha256(a), h, f);
  }
});

test('prior snapshots are byte-identical to wp3', () => {
  for (const f of ['0000_snapshot.json', '0001_snapshot.json', '0002_snapshot.json']) {
    assert.deepEqual(rd(path.join(WP4, 'migrations', 'meta', f)), rd(path.join(WP3, 'migrations', 'meta', f)), f);
  }
});

test('journal order, idx and prevId chain', () => {
  const j = JSON.parse(rd(path.join(WP4, 'migrations', 'meta', '_journal.json')));
  assert.equal(j.entries.length, 4);
  j.entries.forEach((e, i) => {
    assert.equal(e.idx, i);
    if ('prevId' in e) assert.equal(e.prevId, i === 0 ? null : i - 1);
  });
  // The generated journal tag mirrors its SQL filename stem (wp3 convention).
  // The generated journal is authoritative and is preserved as generated; the
  // earlier 'occurrence_integrity' expectation was wrong, not the journal.
  assert.equal(j.entries[3].tag, '0003_occurrence_integrity');
  assert.deepEqual(
    j.entries.map((e) => e.tag),
    ['0000_mean_spectrum', '0001_additive_stage2a', '0002_backfill_task_occurrence_households', '0003_occurrence_integrity'],
  );
  // Ascending timestamps: journal order must be chronological.
  for (let i = 1; i < j.entries.length; i++) {
    assert.ok(j.entries[i].when > j.entries[i - 1].when, 'journal when must strictly ascend at idx ' + i);
  }
  const wp3j = JSON.parse(rd(path.join(WP3, 'migrations', 'meta', '_journal.json')));
  assert.deepEqual(j.entries.slice(0, 3), wp3j.entries);
});

test('0003 snapshot equals 0002 apart from the intended additions', () => {
  const s2 = JSON.parse(rd(path.join(WP3, 'migrations', 'meta', '0002_snapshot.json')));
  const s3 = JSON.parse(rd(path.join(WP4, 'migrations', 'meta', '0003_snapshot.json')));
  // Snapshot chain: each snapshot's prevId is its predecessor's id.
  const s0 = JSON.parse(rd(path.join(WP4, 'migrations', 'meta', '0000_snapshot.json')));
  const s1 = JSON.parse(rd(path.join(WP4, 'migrations', 'meta', '0001_snapshot.json')));
  assert.equal(s0.prevId, '00000000-0000-0000-0000-000000000000');
  assert.equal(s1.prevId, s0.id);
  assert.equal(s2.prevId, s1.id);
  assert.equal(s3.prevId, s2.id);

  // Assertions use the fields Drizzle Kit 0.31.11 actually generates.
  const rt = s3.tables['public.recurring_tasks'];
  const uq = rt.uniqueConstraints['recurring_tasks_id_household_uq'];
  assert.ok(uq);
  assert.deepEqual(Object.keys(uq).sort(), ['columns', 'name', 'nullsNotDistinct']);
  assert.equal(uq.name, 'recurring_tasks_id_household_uq');
  assert.deepEqual(uq.columns, ['id', 'household_id']);
  assert.equal(uq.nullsNotDistinct, false);
  assert.deepEqual(Object.keys(rt.uniqueConstraints), ['recurring_tasks_id_household_uq']);

  const to = s3.tables['public.task_occurrences'];
  assert.equal(to.columns['household_id'].notNull, true);
  assert.deepEqual(to.foreignKeys['occurrences_household_fk'], {
    name: 'occurrences_household_fk',
    tableFrom: 'task_occurrences',
    tableTo: 'households',
    columnsFrom: ['household_id'],
    columnsTo: ['id'],
    onDelete: 'cascade',
    onUpdate: 'no action',
  });
  assert.deepEqual(to.foreignKeys['occurrences_task_household_fk'], {
    name: 'occurrences_task_household_fk',
    tableFrom: 'task_occurrences',
    tableTo: 'recurring_tasks',
    columnsFrom: ['task_id', 'household_id'],
    columnsTo: ['id', 'household_id'],
    onDelete: 'no action',
    onUpdate: 'no action',
  });
  // WP4B-2-D2: the direct FK's DELETE is the ONE intended cascade; the
  // composite FK and the preserved cascade FKs are unchanged.
  assert.equal(to.foreignKeys['task_occurrences_task_id_recurring_tasks_id_fk'].onDelete, 'cascade');
  assert.equal(rt.foreignKeys['recurring_tasks_household_id_households_id_fk'].onDelete, 'cascade');
  delete rt.uniqueConstraints['recurring_tasks_id_household_uq'];
  delete to.foreignKeys['occurrences_household_fk'];
  delete to.foreignKeys['occurrences_task_household_fk'];
  to.columns['household_id'].notNull = false;
  assert.deepEqual(s3.tables, s2.tables);
});

test('0003 SQL is exactly the four intended statements, unique before composite FK', () => {
  const files = readdirSync(path.join(WP4, 'migrations')).filter((f) => /^0003_.*\.sql$/.test(f));
  assert.equal(files.length, 1);
  const raw = readFileSync(path.join(WP4, 'migrations', files[0]), 'utf8');
  assert.ok(!/\bdrop\b/i.test(raw), 'no destructive statements');
  // WP4B-2-D2: the blanket no-cascade assertion is replaced by an equally
  // strict check — exactly ONE cascade in 0003, on the direct FK's DELETE.
  assert.equal((raw.match(/cascade/gi) ?? []).length, 1, 'exactly one cascade introduced (direct FK DELETE only)');
  // Split on the actual generated breakpoint markers, not on ';'. The file is
  // four statements separated by three markers - assert both counts.
  const parts = raw.split('--> statement-breakpoint').map((s) => s.trim()).filter(Boolean);
  assert.equal(parts.length, 4, 'four SQL statements');
  assert.equal((raw.match(/--> statement-breakpoint/g) || []).length, 3, 'three statement-breakpoint markers');
  // Exact statements in the corrected order 4, 1, 2, 3 (defect WP4A-R1-01).
  const exact = parts.map((s) => s.replace(/;$/, ''));
  assert.deepEqual(exact, [
    'ALTER TABLE "recurring_tasks" ADD CONSTRAINT "recurring_tasks_id_household_uq" UNIQUE("id","household_id")',
    'ALTER TABLE "task_occurrences" ALTER COLUMN "household_id" SET NOT NULL',
    'ALTER TABLE "task_occurrences" ADD CONSTRAINT "occurrences_household_fk" FOREIGN KEY ("household_id") REFERENCES "public"."households"("id") ON DELETE cascade ON UPDATE no action',
    'ALTER TABLE "task_occurrences" ADD CONSTRAINT "occurrences_task_household_fk" FOREIGN KEY ("task_id","household_id") REFERENCES "public"."recurring_tasks"("id","household_id") ON DELETE no action ON UPDATE no action',
  ]);
  const stmts = parts.map((s) => norm(s.replace(/;$/, '')));
  assert.equal(stmts.length, 4);
  const iUq = stmts.findIndex((s) => s.includes('recurring_tasks_id_household_uq'));
  const iH = stmts.findIndex((s) => s.includes('occurrences_household_fk'));
  const iC = stmts.findIndex((s) => s.includes('occurrences_task_household_fk'));
  const iNn = stmts.findIndex((s) => /set not null/i.test(s));
  for (const i of [iUq, iH, iC, iNn]) assert.ok(i >= 0, 'missing expected statement');
  assert.ok(iUq < iC, 'unique must precede the composite FK');
  assert.match(stmts[iUq], /^ALTER TABLE "?recurring_tasks"? ADD CONSTRAINT "?recurring_tasks_id_household_uq"? UNIQUE/i);
  // WP4A-R1-02: the former regex mandated a space after UNIQUE that Drizzle
  // Kit 0.31.11 does not emit; whitespace is now optional.
  assert.match(stmts[iUq], /UNIQUE\s*\(\s*"?id"?\s*,\s*"?household_id"?\s*\)/i);
  assert.match(stmts[iH], /FOREIGN KEY \(?"?household_id"?\) REFERENCES .*households/i);
  assert.match(stmts[iH], /ON DELETE cascade ON UPDATE no action/i);
  assert.match(stmts[iC], /FOREIGN KEY \(?"?task_id"?, ?"?household_id"?\) REFERENCES .*recurring_tasks/i);
  assert.match(stmts[iC], /ON DELETE no action ON UPDATE no action/i);
  assert.match(stmts[iNn], /^ALTER TABLE "?task_occurrences"? ALTER COLUMN "?household_id"? SET NOT NULL/i);
});

test('the isolated schema declares the same occurrence FK actions (WP4B-2-D2)', () => {
  const schema = readFileSync(path.join(WP4, 'schema.ts'), 'utf8');
  // Direct FK: ON DELETE cascade, ON UPDATE no action (the reviewed J remedy).
  const direct = schema.match(/foreignKey\(\{ name: 'occurrences_household_fk'[^\n]*/);
  assert.ok(direct, 'occurrences_household_fk declaration present');
  assert.match(direct[0], /\.onDelete\('cascade'\)\.onUpdate\('no action'\)/);
  // Composite FK: NO ACTION on both delete and update — unchanged.
  const composite = schema.match(/foreignKey\(\{ name: 'occurrences_task_household_fk'[^\n]*/);
  assert.ok(composite, 'occurrences_task_household_fk declaration present');
  assert.match(composite[0], /\.onDelete\('no action'\)\.onUpdate\('no action'\)/);
});
