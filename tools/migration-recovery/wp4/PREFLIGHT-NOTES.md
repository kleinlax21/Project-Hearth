# WP4B-1A Preflight Notes

Status: WP4B-1A-R1 COMPLETE (static/mock-only verification); WP4B-1B COMPLETE and WP4B-1B-R1 COMPLETE (mock-only, self-verified — see "WP4B-1B status" and "WP4B-1B-R1 status" below). WP4B-1A completed its initial implementation and independent Codex review (verdict: CORRECTION REQUIRED); the three findings (WP4B-1A-R1-01/-02/-03) were corrected in this revision (see "Independent review corrections" below). Phase boundaries (corrected): WP4B-1A = static target guard, candidate verification and staging; WP4B-1A-R1 = bounded independent-review corrections; WP4B-1B = verification runner, scenario implementation, catalog comparisons, evidence handling and mocked regression tests ONLY; WP4B-1B-R1 = bounded execution-safety corrections; WP4B-2 = separately authorized live PostgreSQL verification. WP4B-2 has NOT been started. No database was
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
  NUL_CREDENTIAL (added in WP4B-1A-R1-02), NONCANONICAL_INPUT. Error
  messages never reproduce the supplied input. WP4B-1A-R1-01: the public
  validation result contains ONLY { hostname, port, database, user } - the
  credential-bearing url field was removed, so JSON serialization of the
  result is credential-safe. WP4B-1A-R1-02: both public entry points share
  one internal parsing contract (decodeCredentialOnce): malformed
  percent-encoding and invalid-UTF-8 sequences are rejected, decoded NUL
  characters are rejected, decoding happens exactly once with no trimming,
  normalization or double-decode.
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

## Independent review corrections (WP4B-1A-R1, 2026-12-18)

Independent Codex review verdict on WP4B-1A: CORRECTION REQUIRED. All three
findings were reproduced at baseline (synthetic credentials only) before
correction and verified corrected afterwards:

- **WP4B-1A-R1-01 (credential exposure, HIGH):** `validateIntegrityTarget()`
  returned `url: candidate` (password-bearing). The `url` field is removed;
  the public result is now only { hostname, port, database, user }.
- **WP4B-1A-R1-02 (inconsistent credential validation, MEDIUM):**
  `validateIntegrityTarget` accepted `%FF` / `%C3%28` / `%00` while
  `integrityConnectionProperties` rejected the first two. Both entry points
  now share `decodeCredentialOnce()`: invalid-UTF-8 percent sequences are
  rejected (MALFORMED_CREDENTIAL_ENCODING), decoded NUL characters are
  rejected (NUL_CREDENTIAL), decoding happens exactly once, and the
  `%2500` -> literal `%00` decode-once control is preserved.
- **WP4B-1A-R1-03 (combined failure preservation, MEDIUM):**
  `withStagedMigrationPrefix()` discarded the cleanup error whenever the
  consumer also failed. Both failures are now preserved as
  `AggregateError([primary, cleanup])`; single failures propagate unchanged;
  falsy primary values (null/undefined/false/0/'') are preserved exactly.

New regression tests: 19 (suite total 302). The recovery suites remain
static/mock-only; no database is contacted by any test in this revision.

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

## WP4B-1B status (2026-12-18, mock-only)

WP4B-1B is COMPLETE as a mock-only work package (self-verified, NOT independently approved). It implements the verification runner (`run-integrity-verification.mjs`), occurrence-integrity scenarios A–L (`integrity-scenarios.mjs`), catalog-shape comparison (`integrity-catalog.mjs`), evidence handling and 25 mocked regression tests (`../tests/wp4-integrity-verification.test.mjs`). NO database was probed, bound or connected; NO live verification is claimed. Regression: recovery suite 327/327, WP4 integrity 5/5, both exit 0; approved migration SQL unchanged.

How the deferred decisions above were addressed in WP4B-1B (mocked):

1. Scenario H / FK identity — `classifyPgError` + `matchExpectedViolation` require the exact SQLSTATE AND composite-FK constraint identity (constraint name, table, column order); a bare 23503 is not sufficient evidence. The scenario H precondition was corrected to the fixture's actual TWO occurrences under `TASK.A_FILTER` (it had expected three).
2. Scenarios I/J unexpected outcomes — an unexpected outcome is recorded as a FAILURE and the scenario stage stops (fail-closed); observation alone never constitutes success (regression-tested via fault injection).
3. Catalog verification — `integrity-catalog.mjs` compares source-vs-target type/nullability/defaults, composite-FK column ordering, referential actions and backing unique indexes, not mere counts.
4. Live run order — the runner's `all` workflow applies the approved staged prefixes in order (0000 → 0001 → 0002 → full assembly) and captures the pre/post-integrity catalog around 0003; the LIVE run against a real target remains WP4B-2.
5. Live credential handling — deferred to WP4B-2 (the runner already redacts registered credentials in console/evidence; the live connection-properties path is not exercised by mock-only tests).
6. WP4B-2 docker-compose service + secret handle — deferred; nothing of that exists or was created here.

## WP4B-1B-R1 status (2026-12-18, mock-only)

WP4B-1B-R1 is COMPLETE as a bounded execution-safety correction (self-verified, NOT independently approved). The four findings were reproduced at baseline (mock-only) before correction and verified corrected afterwards:

- **WP4B-1B-R1-01 (no implicit live action):** `executeIntegrityCommand()` defaulted to a live-capable `'all'` command and echoed arbitrary unknown input; the core recorded a false `targetProtectionOk` and continued. Corrected: the CLI requires exactly one supported explicit command (absent/empty/unknown/extra → usage + exit 2 BEFORE any config, evidence or pool access; arbitrary input is never echoed); connected paths run the REAL static candidate verification and target validation BEFORE evidence/pool creation; the core gates the real `targetProtectionOk` before any migration; per-run check results are cleared at the command boundary; the Docker-inspection claim was removed.
- **WP4B-1B-R1-02 (stop on first failed scenario):** `executeScenario` tracked exceptions by truthiness, so thrown falsy values could masquerade as success, and the core continued to repeatability after a failed scenario. Corrected: sentinel-based failure tracking; the core rejects failed/incomplete scenario results BEFORE any further client use, repeatability or PASS (exactly four migrator invocations on a scenario failure); structured expected/observed violation identity per scenario; substring matching removed from `matchExpectedViolation`.
- **WP4B-1B-R1-03 (resource cleanup):** `withIntegrityClient` swallowed release()/pool.end() failures and `insertIntegrityFixtures` swallowed the ROLLBACK error. Corrected: cleanup failures are never swallowed (combined failures throw `AggregateError([primary, ...cleanup])`); a bounded shutdown window guarantees shutdown cannot wait indefinitely; fixture ROLLBACK failures are preserved alongside the original error.
- **WP4B-1B-R1-04 (evidence integrity):** the evidence root was nested under the `wp4/` module directory instead of the approved `tools/migration-recovery/evidence-wp4/`; the evidence record lacked the mock/live distinction, candidate identity, structured violation identity and row-dump containment. Corrected: approved evidence root + matching single root `.gitignore` rule; MOCK/LIVE distinction in the saved record; pinned candidate source identity recorded; structured observed-vs-expected violation identity (observed values classified from the ACTUAL operation, never reconstructed from expectations); no full row dumps; failed FAIL finalization never silently swallowed.

New regression tests: 27 (suite total 354). Mock-only: NO live verification is claimed; no database was contacted by any test in this revision; R2-deferred items were NOT implemented.

## WP4B-1B-R1 follow-up (2026-12-18, mock-only)

Three follow-up defects (reproduced at baseline with a scratch script outside the repo) were corrected in one targeted repair each:

1. **Explicit scenario outcome contract:** every scenario fn A–L now returns an EXPLICIT validated outcome — `successOutcome` for A/I/J/K; `rejectionOutcome` with the observed identity classified from the value the ACTUAL operation threw for B–H/L. `executeScenario` validates the contract BEFORE any success can be recorded: missing, undefined, no-op, false, wrong-scenario-identity or incomplete observed outcomes are scenario failures (the previously detached no-op copy of scenario B could masquerade as success; it now fails). The runner enforces the A–L ordered/complete contract at the stage boundary — an incomplete or out-of-order execution can never reach repeatability or PASS.
2. **Retained observed violation identity:** successful expected rejections retain the OBSERVED identity (sqlstate/table/constraint/column) separately from the approved expectation — in individual saved evidence sections AND `scenarioSummary`; on identity mismatch the observed value is preserved via the `{ cause }` chain (mismatch is never disguised); only safe structured identity fields are persisted, never raw database messages.
3. **Compromised-client discard:** a client whose scenario or fixture ROLLBACK failed is marked compromised and explicitly DISCARDED via the supported pg `release(error)` behavior — never normal `release()`; no further SQL is issued on it. Dual failures preserve BOTH sanitized diagnostics (`scenarioError` + new `rollbackError`), including falsy operation failures.

New regression tests: 8 (suite total 362). Mock-only: NO live verification is claimed; no database was contacted by any test in this revision; R2-deferred items were NOT implemented.

## WP4B-2-D2 note (2026-12-30, offline)

Two candidate 0003 artifacts now exist in the record and must not be conflated. The FORMER candidate (base `4118493b`; committed `7865c5c5`) — 0003 SQL `1e5d7d8f…de3756` (651 bytes), 0003 snapshot `47255424…b715f` (28146 bytes) — is the candidate the preserved live evidence describes (defect WP4B-2-J-01: Scenario J household DELETE rejected by parent-side FK `occurrences_household_fk` on `task_occurrences`; SQLSTATE NOT_CAPTURED; trigger timing is a hypothesis). The D2 candidate (this work package; FIRST REVIEWED REPAIR ATTEMPT for WP4B-2-J-01, 0 prior repairs) corrects ONLY `occurrences_household_fk`'s delete action NO ACTION → CASCADE in the unpublished, isolated WP4 candidate: 0003 SQL `7cc718b4…e7f82b` (649 bytes), 0003 snapshot `08a45b5f…24c915` (28144 bytes). `_journal.json` remains `783b0d08…c5e2` unchanged; the composite FK `occurrences_task_household_fk` remains NO ACTION on both delete and update; ON UPDATE NO ACTION preserved. The "Pinned empirical values" SQL SHA-256 list above documents the FORMER candidate; the current D2 pins live in `integrity-candidate.mjs` and `tests/checkout-reproducibility.test.mjs`. Fresh-target candidate only — no journal change, no 0004, no application to any database, no production migration history rewritten. WP4B-2 remains BLOCKED pending independent review and a separately authorized fresh-target live verification.