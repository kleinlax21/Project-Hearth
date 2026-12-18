# WP4B-1A Preflight Notes

Status: WP4B-1A COMPLETE (static/mock-only verification). No database was
probed, bound, or connected in this work package. Port 5437 is a PROPOSED
future allocation; nothing is reserved or listening because of it.

## What was verified statically (no database involved)

- `wp4/integrity-target-guard.mjs` - fail-closed validation of the future
  WP4B-2 live target identity: hearth_integrity_test@127.0.0.1:5437 /
  hearth_migration_integrity_test via HEARTH_MIGRATION_INTEGRITY_TEST_URL.
  The raw input structure is validated BEFORE parsed components because the
  Node WHATWG URL parser erases zero-padded ports (":05437" -> "5437"),
  whitespace, control characters and trailing "?"/"#" delimiters. Rejection
  reason codes: MISSING_CONFIG, RAW_WHITESPACE_OR_CONTROL,
  UNSUPPORTED_PROTOCOL, INVALID_URL, AMBIGUOUS_AUTHORITY, MISSING_PASSWORD,
  UNEXPECTED_PORT, NON_LOOPBACK_HOST, UNEXPECTED_DATABASE, OVERRIDE_PARAMS,
  UNEXPECTED_USER, NONCANONICAL_CREDENTIAL, MALFORMED_CREDENTIAL_ENCODING,
  NONCANONICAL_INPUT. Error messages never reproduce the supplied input.
- `wp4/integrity-candidate.mjs` - verifyIntegrityCandidate() checks the
  approved four-file assembly against INDEPENDENTLY PINNED SHA-256 values
  (4 SQL + 4 snapshots), the exact journal structure (version "7",
  dialect "postgresql", four entries, strict ascending `when`, all four
  `breakpoints` strict boolean true), the snapshot id/prevId chain (root
  prevId is the zero-UUID STRING, not JSON null) and the actual installed
  Drizzle reader (sql.length 36/11/5/4; bps === true; folderMillis ===
  journal `when`; hash === SHA-256 of the SQL bytes). Everything THROWS on
  failure; only an explicit { ok: true, ... } success shape is returned.
- `withStagedMigrationPrefix()` - stages the approved prefixes (1 = 0000;
  2 = 0000-0001; 3 = 0000-0002) byte-for-byte in an exclusively owned
  temporary directory, validates the staged set with the installed reader,
  and guarantees cleanup on every path: success, caller throw, FALSY caller
  rejections (null/false/0/'' propagate exactly - failure is tracked with
  explicit flags, never truthiness), validation failure, and cleanup failure
  (STAGING_CLEANUP_FAILED throws; it can never silently yield success).

## Pinned empirical values (established 2026-12-18)

- SQL SHA-256 (full values in integrity-candidate.mjs): 0000 7191e76b...,
  0001 49f21b66..., 0002 10df8433..., 0003 1e5d7d8f...de3756.
- Journal: version "7", dialect "postgresql", `when` values 1797448172558 /
  1797457735859 / 1797527721411 / 1797602831958; all four entries have
  `breakpoints: true` (asserted literally, not derived).
- Installed reader (drizzle-orm/migrator readMigrationFiles): sql.length
  36/11/5/4; bps === true (strict boolean - Codex correction); folderMillis
  === journal `when`; hash === SHA-256 of the SQL file bytes.
- Snapshot chain: 0000.prevId = '00000000-0000-0000-0000-000000000000'
  (string, not null); 000N.prevId = id of 000(N-1); all ids unique.

## Deferred decisions for WP4B-1B / WP4B-2

1. Scenario H (FK violation): require SQLSTATE 23503 AND composite FK
   identity (constraint name, table, column order) in the violation
   classifier; a bare 23503 is not sufficient evidence.
2. Scenarios I/J (unexpected outcomes): an unexpected outcome is treated as
   FAILURE and escalates; observation alone never constitutes success.
3. Catalog verification must compare source vs target columns (type,
   nullability, defaults), composite FK column ordering, referential
   actions, constraint validity, and backing unique indexes - not mere
   counts.
4. Live run order: apply 0000 -> fixtures -> Stage 1 baseline capture ->
   0001 -> 0002 -> pre-0003 capture -> 0003.
5. The future live runner must pass the discrete connection properties from
   integrityConnectionProperties() to pg (never a connection string) and
   must never log or persist the password.
6. WP4B-2 will need its own docker-compose service (container
   hearth-migration-integrity-test, host port 5437 bound to localhost only)
   and a HEARTH_MIGRATION_INTEGRITY_TEST_URL secret handle; nothing of that
   exists yet.