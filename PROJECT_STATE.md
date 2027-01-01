# Project State — Hearth

## Paused on 2027-01-01

**Stage 2A is paused at WP4B-2.** The isolated migration candidate passed offline review. Its effect on a live database remains unverified. The application still uses its prior migrations.

- On the original PostgreSQL 16.16 run, Scenario J's household deletion failed on `occurrences_household_fk`. Rollback restored the application state. K, L and repeatability did not run.
- BASE-01 (`7865c5c5`, attempt 1) fixed the import test so it detects changes to existing evidence as well as creation of a new evidence directory. D2 (`05256a14`, attempt 1 for WP4B-2-J-01) changes only the direct household FK's delete action to CASCADE in candidate 0003. The composite FK retains NO ACTION.
- Independent review confirmed the two candidate file changes and reran 390 recovery and 6 static tests. All passed. All 20 local evidence files retained their contents and modification times.

### First session back

1. Check the working tree and review the [WP4 candidate notes](tools/migration-recovery/wp4/README.md). Preserve the original populated target and its evidence. Never apply the revised 0003 to that target.
2. Prepare WP4B-2-D3 for separate owner approval. Use a fresh isolated PostgreSQL 16 target with verified identity and an empty database. Keep the existing guards. Verify the complete migration chain, scenarios A through L, rollback, state restoration and repeatability. If J fails again, stop and return the evidence for review before any further repair.
3. Only after live verification and independent review, plan WP5 integration. Then return to the first household workflow in [the backlog](docs/tickets.md).

## Earlier status before the pause

- **Branch:** `stage-2a-maintenance-inventory`
- **Most recent verified commit:** `81b42e5` — WP4A occurrence integrity constraints — **APPROVED by Codex independent review**; Stage 2A.1B-WP4A.1 (checkout reproducibility) committed at `f910a3a` (self-verified); Stage 2A.1B-WP4B-1A (integrity target guard + static candidate verification + prefix staging) committed on top (see Work Log)
- **Previous baseline (Stage 1):** `77c8528` — docs: mark Stage 1 complete with verified results
- **Approved WP1 baseline:** `a350068` — passed independent static review
- **Current ticket:** Stage 2A.1B-WP4B-1B-R1 — execution-safety corrections for the WP4B-1B integrity verification runner (findings WP4B-1B-R1-01…R1-04): **COMPLETE (self-verified; mock-only)** — WP4B-1B-R1-01: no implicit live action (strict single-command CLI contract; absent/empty/unknown/extra arguments rejected with usage and exit 2 BEFORE any config/evidence/pool access; connected paths run the REAL static candidate verification + target validation before evidence/pool creation; the core gates the real `targetProtectionOk`; per-run check results cleared at the command boundary; Docker-inspection claim removed); WP4B-1B-R1-02: stop on the first failed/incomplete A–L scenario result (sentinel failure tracking — thrown null/undefined/false/0/'' count as failures; exactly four migrator invocations on a scenario failure; structured expected/observed violation identity; substring matching removed from `matchExpectedViolation`); WP4B-1B-R1-03: cleanup failures never swallowed (`withIntegrityClient` preserves primary + cleanup as `AggregateError([primary, ...cleanup])`; bounded shutdown window; `insertIntegrityFixtures` preserves a failed ROLLBACK alongside the original error); WP4B-1B-R1-04: evidence integrity (approved `tools/migration-recovery/evidence-wp4/` root + matching single root `.gitignore` rule; MOCK/LIVE distinction in the saved record; pinned candidate identity + SHA-256 hashes recorded; structured observed-vs-expected violation identity never reconstructed from expectations; no full row dumps; failed FAIL finalization never silently swallowed); 27 new focused tests; suite 354/354, WP4 integrity 5/5, exit 0 both; no live database contacted, no Docker, port 5437 NOT probed or bound; R2-deferred items NOT implemented. Follow-up WP4B-1B-R1-FU (explicit scenario outcome contract, retained observed violation identity, compromised-client discard) COMPLETE (self-verified; mock-only) — suite 362/362, WP4 integrity 5/5, exit 0 both. Round 2 WP4B-1B-R1-FU2 (Codex independent review of `8a0e8e4`: explicit operation-rejection attribution + safe phase diagnostics) COMPLETE (self-verified; mock-only) — suite 365/365, WP4 integrity 5/5, exit 0 both. Round 3 WP4B-1B-R2 (WP4 occurrence-integrity tooling: R2-01 catalog fidelity, R2-02 exact per-stage staged catalog proof, R2-03 row-level in-transaction scenario proof) COMPLETE (self-verified; mock-only; awaiting independent review) — suite 370/370, WP4 integrity 5/5, exit 0 both. Prior status: WP4B-1B complete (self-verified; mock-only); WP4B-1A-R1 complete (self-verified); WP4A.1 complete at `f910a3a`; WP4A **APPROVED by Codex independent review at `81b42e5`**; WP4B-2 (separately authorized live PostgreSQL verification) requires separate authorization and was NOT started. Round 4 WP4B-1B-R2-FU2 (Codex review of `f93e98e` — PostgreSQL 16 FK `conindid` semantics corrected: the FK `conindid` must be NON-ZERO and resolve, in the same capture, to the referenced key's backing index by OID; mock corrected identically; 5 new regressions incl. table-driven full-run FK conindid fault injections) COMPLETE (self-verified; mock-only; awaiting independent review) — suite 378/378, WP4 integrity 5/5, exit 0 both. Round 5 WP4B-1B-R2-FU3 (WP4B-1B-R2 coverage closure: six parameterized stored-data regression cases appended verbatim — changed fixture, wrong additive default, premature ownership, backfill changed interval, task cascade changed product, household cascade changed product; Codex independently accepted the FK linkage correction from `fc9679b` for mock-only use) COMPLETE (self-verified; mock-only; integrated review pending) — suite 384/384, WP4 integrity 5/5, 0 fail, 0 skipped, exit 0 both.
- **Previous update:** 2026-12-30

## Work Log

| Date | Ticket | Status | Notes |
|---|---|---|---|
| 2026-12-16 | Stage 0 | Verified | Read-only preflight complete |
| 2026-12-16 | T001-T008 | Verified | Stage 1 complete — all gates passed |
| 2026-12-16 | Stage 2A.0 | **Complete** | Recovery and checkpoint — two commits preserved |
| 2026-12-16 | Stage 2A.1A | **Complete** | Database isolation and config tests — this assignment |
| 2026-12-16 | Stage 2A.1B | **Complete** | Policy updates (assignment restrictions, SESSION HEALTH removal); migration repair and tests — interrupted for handoff |
| 2026-12-16 | Stage 2A.1B-WP1 | **Complete (candidate only)** | Isolated additive migration generation under Option C — candidate 0001 generated in `tools/migration-recovery/`; NO database execution; pending independent review |
| 2026-12-16 | Stage 2A.1B-WP2A | **Verified, pending independent review** | Isolated database verification against disposable `hearth-migration-test` (127.0.0.1:5434): Scenario D target protection 14/14 PASS; Scenario A fresh install 24/24 PASS; Scenario C repeatability 8/8 PASS |
| 2026-12-16 | Stage 2A.1B-WP2A-R1 | **Complete, pending independent review** | Fail-closed control-flow correction in verification runner; 15 mocked regression tests (node:test) — all pass; no database contacted |
| 2026-12-16 | Stage 2A.1B-WP2A-R2 | **Complete — accepted by independent review** | Dedicated PoolClient checkout for mutating scenarios (identity/preconditions/migration/inspection on one connection; pool ended after release); `runCombined` honors explicit false; 23 mocked regression tests — all pass; no database contacted |
| 2026-12-16 | Stage 2A.1B-WP2A-R3 | **Complete, pending independent review** | CLI exit-status correction (R3-01) + falsy thrown/rejected handling (R3-02); `executeCommand` dispatch extraction; 45 mocked regression tests — all pass; mock-only, no database contacted |
| 2026-12-17 | Stage 2A.1B-WP2B-1 | **Complete, pending independent review** | Isolated existing-household upgrade verification workflow prepared (mock-only): upgrade-target-guard (5435), deterministic two-household fixtures, upgrade runner with mandatory preconditions + baseline/upgrade/repeatability phases, safe-report redaction applied to WP2A runner; 73 mocked regression tests — all pass; no database contacted, no Docker commands |
| 2026-12-17 | Stage 2A.1B-WP2B-1-R1 | **Complete — APPROVED by Codex independent review (commit `9c187b9`)** | Five independently identified defects (R1-01…R1-05) corrected in the mock-only upgrade tooling: canonical fixture UUIDs + integrity checks, `VerificationGateError` mandatory stop before the repeatability migration, complete 71-column repeatability capture, reversal-safe LEFT JOIN ownership derivation with fixture-only expectations, strict additive-default verification with coverage enforcement; 96 mocked regression tests — all pass; no database contacted, no Docker commands |
| 2026-12-17 | Stage 2A.1B-WP2B-1-R2A | **Complete, pending independent review** | Three additional independent-review findings corrected (mock-only): R2A-01 household fixture consistency checks + `insertFixtures`/integrity seam consistency; R2A-02 lossless PostgreSQL timestamp capture via server-side `to_char(col, 'YYYY-MM-DD HH24:MI:SS.US')` (application-record precision — NOT journal timestamps); R2A-03 candidate catalog metadata verification (71-column identity set, additive column metadata, legacy shape, premature-FK absence, index-to-table associations); 113 mocked regression tests — all pass; no database contacted, no Docker commands |
| 2026-12-17 | Stage 2A.1B-WP2B-1-R2B / R2B-R1 | **Complete — R2B-R1 APPROVED by Codex independent review of `251ccc2`** | Credential protection, run-scoped evidence, evidence finalization and serialization integrity; 151 mocked regression tests — all pass; Codex confirmed the controlled live workflow and approved progression to WP2B-2 |
| 2026-12-17 | Stage 2A.1B-WP2B-2 | **Complete — live verification PASS, pending independent review** | LIVE isolated upgrade verification executed ONCE against the authorized `hearth-migration-upgrade-test` target (127.0.0.1:5435): preflight 5/5; `all` 134 checks passed, 0 failed, exit 0; evidence saved `evidence-wp2b/2026-12-17T16-57-10-412Z-c15e489bd248/evidence.json` (PASS); post-run regression 151/151 with evidence hashes unchanged; container and database preserved for review |
| 2026-12-17 | Stage 2A.1B-WP3A | **Complete — candidate prepared, statically verified, pending independent review** | Isolated candidate custom migration 0002 (`task_occurrences.household_id` data backfill only) generated via `generate --custom` in `tools/migration-recovery/wp3/`; 4 breakpoint-separated statements (table locks; prerequisite gates; NULL-only backfill; postcondition gates); no BEGIN/COMMIT (single Drizzle migrator transaction); 163/163 regression tests; no live database contacted, no Docker commands |
| 2026-12-17 | Stage 2A.1B-WP3A-R1 | **Complete — locking syntax corrected, awaiting independent re-review** | Codex independently reviewed `d32148e`: WP3A partially accepted; one blocking defect WP3A-R1-01 (invalid mixed-mode comma-separated `LOCK TABLE` — PostgreSQL applies ONE lock mode per comma-separated table list). Corrected candidate SQL to five breakpoint-separated statements (two separate locks preserving acquisition order; prerequisite; backfill; postcondition); SQL-only change — journal/snapshots/predecessors/active app files untouched; candidate hash `530575fb…32a8e` → `10df8433…73495`; focused 14/14, complete suite 165/165 PASS exit 0; no live database contacted, no Docker commands |
| 2026-12-17 | Stage 2A.1B-WP3B | **Complete — live verification PASS, pending independent review** | LIVE isolated backfill verification executed ONCE against the authorized `hearth-migration-backfill-test` (127.0.0.1:5436): target protection 26/26; `all` 247 checks passed, 0 failed, exit 0; scenarios A–G exactly as specified (A 0; B 5; C 3/2; D 0/5; E P0001; F rollback restored; G constraints documented); concurrency locks SQLSTATE 55P03; permanent 0002 application; repeatability no-op; evidence `evidence-wp3/2026-12-17T19-57-46-314Z-af449649bf32/evidence.json` (PASS); post-run suite 184/184; container and database preserved for review |
| 2026-12-18 | Stage 2A.1B-WP4A | **Complete — APPROVED by Codex independent review at `81b42e5`** | Isolated `tools/migration-recovery/wp4/` workspace (base WP3B `1e732e1`); generated `0003_occurrence_integrity` via Drizzle Kit 0.31.11 and manually reordered to 4,1,2,3 (defect WP4A-R1-01); latent test defect WP4A-R1-02 corrected; WP4 integrity 5/5, recovery suite 184/184; no live database contacted, no Docker commands |
| 2026-12-18 | Stage 2A.1B-WP4A.1 | **Complete (self-verified)** | Migration recovery checkout reproducibility (defect WP4A.1-01): system `core.autocrlf=true` checkout conversion alters approved SHA-256 hashes; scoped `tools/migration-recovery/.gitattributes` pins `text eol=lf` for the 21 approved artifacts; baseline reproduced pre-fix (21/21 wt==blob, 21/21 filtered-differ); fixture matrix 0/21 mismatch with policy under autocrlf true/false/input, negative control reproduces the failure without it; 191/191 suite (184 preserved + 7 new), WP4 integrity 5/5; no live database contacted, no Docker commands |
| 2026-12-18 | Stage 2A.1B-WP4B-1A | **Complete (self-verified; static/mock-only)** | Fail-closed integrity target guard for the future WP4B-2 identity (port 5437 proposed — nothing probed or bound), static WP4 candidate verification against independently pinned SHA-256/journal/snapshot-chain/installed-reader expectations (all four `breakpoints` strict boolean `true`; `bps === true`), owned-temp migration-prefix staging (1/2/3) with cleanup guaranteed on every path incl. falsy rejections (explicit flags, never truthiness); 92 new focused tests; suite 283/283, WP4 integrity 5/5; no live database contacted, no Docker commands; WP4B-1B/WP4B-2 require separate authorization |
| 2026-12-18 | Stage 2A.1B-WP4B-1A-R1 | **Complete (self-verified; static/mock-only)** | Independent Codex review of WP4B-1A: CORRECTION REQUIRED — three findings corrected: R1-01 (HIGH) credential exposure via the serialized validation result (`url` field removed; result now carries only approved nonsecret identity properties); R1-02 (MEDIUM) inconsistent credential validation — one shared parsing contract now used by both public entry points (invalid-UTF-8 percent sequences rejected, decoded NUL rejected via new `NUL_CREDENTIAL` reason code, decode exactly once, `%2500` → literal `%00` control preserved); R1-03 (MEDIUM) combined failure preservation — `withStagedMigrationPrefix()` throws `AggregateError([primary, cleanup])` on simultaneous failures, falsy primaries preserved exactly; 19 new focused tests; suite 302/302, WP4 integrity 5/5, exit 0 both; no live database contacted, no Docker commands |
| 2026-12-18 | Stage 2A.1B-WP4B-1B-R1 | **Complete (self-verified; mock-only)** | Independent-review execution-safety corrections for the WP4B-1B integrity runner: R1-01 no implicit live action (strict single-command CLI contract, exit 2 before any config/evidence/pool access; connected paths run real static candidate verification + target validation before pool creation; core gates the real `targetProtectionOk`; per-run results cleared at the command boundary; Docker-inspection claim removed); R1-02 stop on first failed scenario (sentinel failure tracking; exactly four migrator invocations on a scenario failure; structured expected/observed violation identity; substring matching removed); R1-03 cleanup failures never swallowed (`AggregateError([primary, ...cleanup])`, bounded shutdown window, fixture ROLLBACK failure preserved); R1-04 evidence integrity (approved `tools/migration-recovery/evidence-wp4/` root + matching single root `.gitignore` rule; MOCK/LIVE distinction; pinned candidate identity; no full row dumps; failed FAIL finalization never swallowed); 27 new focused tests; suite 354/354, WP4 integrity 5/5, exit 0 both; no live database contacted, no Docker commands; R2-deferred items NOT implemented |
| 2026-12-18 | Stage 2A.1B-WP4B-1B-R1-FU | **Complete (self-verified; mock-only)** | WP4B-1B-R1 follow-up — three defects closed: (1) explicit scenario outcome contract — every scenario fn A–L returns a validated outcome (`successOutcome` A/I/J/K; `rejectionOutcome` with observed identity classified from the actual operation B–H/L); `executeScenario` rejects missing/undefined/no-op/false/wrong-scenario/incomplete outcomes before success; the runner enforces the A–L ordered/complete contract at the stage boundary (incomplete or out-of-order execution can never reach repeatability or PASS); (2) observed violation identity retained for successful expected rejections — individual saved sections AND `scenarioSummary`, observed kept separate from expected, mismatch preserved via the cause chain, only safe structured fields persisted (sqlstate/table/constraint/column, never raw messages); (3) compromised-client discard — a client whose scenario or fixture ROLLBACK failed is marked compromised and discarded via `release(error)`, never normal `release()`; no further SQL on it; dual failures preserve both diagnostics (`scenarioError` + new `rollbackError`) including falsy operation failures; 8 new focused tests; suite 362/362, WP4 integrity 5/5, exit 0 both; no live database contacted, no Docker commands; R2-deferred items NOT implemented |
| 2026-12-18 | Stage 2A.1B-WP4B-1B-R1-FU2 | **Complete (self-verified; mock-only; awaiting independent review)** | Codex independently reviewed `8a0e8e4` (WP4B-1B-R1-FU): the three FU defects passed, but three full-run probes misreported what happened — a synthetic setup error thrown at B's BEGIN (or L's first valid INSERT) was classified as the scenario's observed violation although the intended operation never ran, and a falsy rejection at B's operation was misreported as "unexpected success" while the raw ROLLBACK message leaked into saved evidence. One bounded correction: attribution is now EXPLICIT — only an operation rejection TAGGED by the scenario fn (caught at the intended operation, including mismatches) contributes `observedViolation`; BEGIN, setup/precondition, outcome-validation and ROLLBACK failures keep it null; B–H/L use explicit throw detection (never truthiness), distinguishing resolved operations from null/undefined/false/0/'' rejections; `scenarioError`/`rollbackError`/`restorationError` are controlled phase-specific diagnostics — raw driver messages are never persisted or printed; genuine alternative and mismatched identities preserved; 3 new probe regression tests + two existing assertions updated to the corrected semantics; suite 365/365, WP4 integrity 5/5, exit 0 both; no live database contacted, no Docker commands |
| 2026-12-18 | Stage 2A.1B-WP4B-1B-R2 | **Complete (self-verified; mock-only; awaiting independent review)** | WP4 occurrence-integrity tooling: R2-01 catalog fidelity (`integrity-catalog.mjs` models the PostgreSQL 16 catalog faithfully — constraint capture projects conindid-linked primary keys with ordered key columns via explicit `::text[]` casts, index capture projects the exact key-column order; new pinned staged expectations derived only from approved migration SQL: 9 primary keys, 14 baseline + 16 stage-0001 foreign keys, 13 baseline + 14 stage-0001 explicit indexes, 24 ordered index key-column projections, 63-column baseline + 8 additive-default + two 71-column per-stage metadata sets; new parameterized `checkExactColumnSet`); R2-02 exact per-stage staged catalog proof (the runner proves the exact catalog after EACH migration stage — after 0000: 14 FK + 9 PK + 0 UQ, 13 explicit + 9 PK indexes, exact 63-column metadata; after 0001: 16 FK + 9 PK + 0 UQ, 14 explicit + 9 PK indexes, exact 71-column metadata with household_id NULL-able; 0002 data-only: identical catalog shape before/after; after 0003: the complete approved set with NOT NULL ownership; the mock emulates the staged catalog (FK 14→16→18, indexes 13→14→15) so every proof is exercised); R2-03 row-level in-transaction scenario proof (scenarios I/J/L observe controlled and fixture rows BY IDENTITY — not just counts — proving the intended DELETE removes exactly the controlled row and every surviving fixture row is still present, plus L proves a valid INSERT is observable in-transaction before the intended invalid statement); 5 new non-vacuous fault probes (extra column, wrong key order, wrong default rendering, missing constraint, extra constraint → each fails the intended stage-0000 checkpoint with exit 1; repeatability catalog drift → exactly one failed repeatability check, exit 1; silently discarded L INSERT → scenario L row-level failure; same-count cascade corruption → scenario I row-level failure; healthy mock control passes with all staged proofs recorded); suite 370/370, WP4 integrity 5/5, exit 0 both; no live database contacted, no Docker commands |
| 2026-12-18 | Stage 2A.1B-WP4B-1B-R2-FU | **Complete (self-verified; mock-only; awaiting independent review)** | Fault-injection regression tests proving the three Codex-flagged WP4B-1B-R2 false passes are now detected: R2-01 wrong-conindid → `stage-000X catalog: constraint <-> backing-index linkage` mandatory checkpoint fails (exit 1); R2-02 mutated stored fixture value → `fixture state:` mandatory checkpoint fails (exit 1), proving the deterministic application-data comparison shared by the R2-02 transition checkpoints (dedicated additive/backfill-transition injections remain a follow-up); R2-03 same-count cascade corruption → scenario I row-level in-transaction proof fails (exit 1); 3 new tests; suite 373/373, WP4 integrity 5/5, exit 0 both; no live database contacted, no Docker commands |
| 2026-12-18 | Stage 2A.1B-WP4B-1B-R2-FU2 | **Complete (self-verified; mock-only; awaiting independent review)** | Codex reviewed `f93e98e` (WP4B-1B-R2-FU) and requested a correction: the production verifier AND the mock required FK `conindid` to be 0/null and rejected every nonzero value — inverted from actual PostgreSQL 16 semantics, where `pg_constraint.conindid` for an 'f' row identifies the backing index of the REFERENCED key (an FK does not create its own child index). One bounded correction: the FK linkage check now requires each FK's NON-ZERO `conindid` to resolve, within the same capture, to the expected referenced PK/UQ backing index by OID — validating target relation, approved ordered target columns (exact key arity, no INCLUDE/expression keys), unique/valid/ready backing index, and the validated referenced constraint carrying the SAME conindid; no null/zero fallback. Mock corrected identically (single-column FK → `<target>_pkey`; composite occurrence FK → `recurring_tasks_id_household_uq` backing index). Baseline reproduced pre-fix (347/373 pass, exit 1, stage-0000 linkage checkpoint with 14 FK issues on realistic nonzero mock conindids). 5 new regressions: FK conindid null/zero/dangling/wrong-index (composite FK → `recurring_tasks_pkey`; single-column FK → two-column UQ index; wrong table) rejected + correct target accepted; independent `households_pkey.indisunique`/`indisready` fidelity flips rejected; installed-pg type-parser probe (OID 1003 raw string vs OID 1009 real array, pg 8.23.1); static `CONSTRAINTS_SQL`/`INDEXES_SQL` shape checks; table-driven full-run FK conindid fault injections through the real `executeIntegrityCommand('all')` — null/zero/dangling → stage-0000 linkage checkpoint (history stops at 1), composite wrong index → post-0003 linkage checkpoint (history stops at 4), healthy control exit 0. Suite 378/378, WP4 integrity 5/5, exit 0 both; no live database contacted, no Docker commands |
| 2026-12-18 | Stage 2A.1B-WP4B-1B-R2-FU3 | **Complete (self-verified; mock-only; integrated review pending)** | WP4B-1B-R2 coverage closure (Codex independently accepted the FK linkage correction from `fc9679b` for mock-only use): six parameterized stored-data regression cases appended verbatim to `wp4-integrity-verification.test.mjs` (no helper duplication, no omitted cases) — changed fixture (history 1 → `fixture state: products`), wrong additive default (history 2 → `additive transition: stock_balances`), premature ownership (history 2 → `additive transition: task_occurrences`), backfill changed interval (history 3 → `backfill transition: recurring_tasks`), task cascade changed product (history 4 → scenario I), household cascade changed product (history 4 → scenario J). Each wraps the mock client query to mutate stored data after the triggering query and before the runner reads it; asserts injection fired, exit 1, first failed check label starts with the intended checkpoint, history stops at the intended stage, FAIL evidence without a repeatability section, no scenarioA for history<4, and for I/J the last scenarioSummary entry (id, ok=false, restorationOk=true). Suite 384/384, WP4 integrity 5/5, 0 fail, 0 skipped, exit 0 both; mock-only — no live CLI/DB/Docker/ports/network/credentials; no production changes |
| 2026-12-30 | Stage 2A.1B-WP4B-2-BASE-01 | **Complete (self-verified; mock-only; offline) — reviewed attempt 1 applied** | Codex reviewed the D2 baseline discrepancy and ruled: the prior assumption that the preserved `evidence-wp4/` live root must be ABSENT was wrong; the import-purity probe must establish that importing the real runner leaves the evidence state UNCHANGED, including when the root already exists (a boolean exists-before/after check would miss writes inside an existing directory). Distinct defect WP4B-2-BASE-01 (separate from WP4B-2-J-01): the unconditional absence assertion at `wp4-integrity-verification.test.mjs:953` fails deterministically against the preserved live root — offline baseline 383/384 pass, 1 fail, exit 1 (reproduced 3× with native exit sentinels); WP4 static 5/5 exit 0. Reproduction: authorized offline recovery suite at base `4118493b`. BASE-01 attempt count: 0 repairs before this reviewed attempt 1; outcome: REVIEWED FIX VERIFIED offline — focused name-pattern run 2/2 exit 0 (both targeted cases ran), full recovery suite 385/385 (384 retained + 1 new), WP4 static 5/5, all exit 0 with 0 failed/cancelled/skipped/todo; evidence SHA-256 re-verified unchanged. WP4B-2-J-01 remains at 0 repairs until the original D2 remedy is attempted. Offline only; no live verification claimed; WP4B-2 remains BLOCKED — CODEX REVIEW. BASE-01 commit: `7865c5c57514b31578b18a3fb05a8fd13ecf314e` (parent `4118493be0aa3e87c8e04391d34bfb45b7b99286`); scoped diff limited to PROJECT_STATE.md, docs/tickets.md and the test file — no migration artifacts, pins, runner, catalog, schema, guards or scenarios touched |
| 2026-12-30 | Stage 2A.1B-WP4B-2-D2 | **Complete (self-verified; offline; mock-only) — awaiting independent review** | WP4B-2-J-01 D2 — first reviewed repair attempt (0 prior repairs), Codex-authorized offline. Hypothesis (unchanged): parent-side FK rejection of the controlled household DELETE (trigger timing hypothesis); D1 attribution accepted by Codex. Corrected pre-edit baseline (Orchestrator amendment: BASE-01 added one test): full recovery 385/385 exit 0, WP4 static 5/5 exit 0, evidence SHA-256 unchanged. Bounded plan: correct ONLY `occurrences_household_fk`'s delete action NO ACTION → CASCADE in the unpublished isolated candidate 0003 (SQL + snapshot + schema.ts + catalog deleteRule + two pins + one checkout-reproducibility literal); update `enforceHouseholdDelete` (direct occurrence cascade; obsolete residual rejection removed); add required coverage (exactly-one-cascade static assertion, isolated schema actions, former-bytes negative controls via single inverse substitution on temp copies, FK action drift injections, rejected household DELETE fail-closed, successful mock J); one scoped commit; stop at the manual handoff. No live verification, no Docker, no DB access, no runner invocation. Outcome: REVIEWED FIX VERIFIED offline (pre-commit) — byte-exact D2 hashes confirmed (0003 SQL 649 B `7cc718b4…e7f82b`; 0003 snapshot 28144 B `08a45b5f…24c915`; `_journal.json` unchanged `783b0d08…c5e2`; the other 19 protected assembly files byte-identical to base; LF-only); WP4 static 6/6 exit 0 (5 retained + 1 new schema-action test); focused pair (preflight + verification) 199/199 exit 0; evidence SHA-256 unchanged; post-commit full baselines recorded in the manual handoff report — not claimed here |

## Policy Updates

| Date | Update | Details |
|---|---|---|
| 2026-12-16 | Standing escalation policy | Added "Debugging and independent review" section to AGENTS.md; added "Session Start Protocol" to .clinerules/hearth.md; updated Hearth-Master-Directive.md to reference AGENTS.md policy |
| 2026-12-16 | Context management policy | Added persistent context management policy to AGENTS.md (see below) |

## Stage 2A Implementation Inventory

### Committed Checkpoint: `c4d6fd7`

**16 files changed, 1053 insertions, 112 deletions**

### Database Layer

| File | Changes | Purpose |
|---|---|---|
| `packages/db/src/schema.ts` | Added `threshold` to stockBalances; added `recurringTasks` table with intervalDays, startMode, startDate, supplyProductId, supplyLocationId, supplyQuantity; added `taskOccurrences` table with household_id FK | Schema for maintenance tasks and stock thresholds |
| `packages/db/src/seed.ts` | Changed filter category from 'HVAC' to 'Home Maintenance'; added two seeded recurring tasks (filter + vacuum) | Seed data for Stage 2A workflows |
| `packages/db/migrations/0001_thick_captain_flint.sql` | New migration: threshold column, recurring task fields, task_occurrences household_id, FKs, indexes | Migration for Stage 2A schema changes |
| `packages/db/migrations/meta/_journal.json` | Updated migration journal | Metadata sync |

### API Layer

| File | Changes | Purpose |
|---|---|---|
| `apps/api/src/routes.ts` | Added `completeOccurrence` (transactional: complete + deduct stock + create next occurrence); `createTask`; `tasks` list; `today` overview with metrics; household selection via `getActiveHousehold` | Core Stage 2A business logic |
| `apps/api/src/routes.stage2a.test.ts` | New file (92 lines): 5 tests — task list, today metrics, completion with stock deduction, idempotency, vacuum no-stock deduction, task creation | Stage 2A automated tests |
| `apps/api/src/routes.test.ts` | Updated category assertion from 'HVAC' to 'Home Maintenance' | Sync with seed data change |

### Shared Layer

| File | Changes | Purpose |
|---|---|---|
| `packages/shared/src/schemas.ts` | Added `threshold` field to StockBalanceSchema | Runtime validation alignment |
| `packages/shared/src/types.ts` | Updated types to match schema changes | Type alignment |

### Frontend Layer

| File | Changes | Purpose |
|---|---|---|
| `apps/web/src/App.tsx` | Added useParams, TodayPage import, Today route, dark theme toggle, maintenance status badge | Navigation + dark theme support |
| `apps/web/src/pages/TodayPage.tsx` | New page (155 lines): today's tasks, overdue, inventory health, maintenance health | Stage 2A touch workflow |
| `apps/web/src/pages/InventoryPage.tsx` | Added threshold display, low-stock indicator, category filter | Enhanced inventory view |
| `apps/web/src/app.css` | Added dark theme variables, maintenance/low-stock styles, threshold display | Dark theme + visual indicators |
| `apps/web/src/index.css` | Minor CSS updates | Base style adjustments |
| `apps/web/index.html` | Added `color-scheme: dark` | Dark mode support |
| `apps/web/vite.config.ts` | Minor config update | Build alignment |

### Completed Functionality

1. **Recurring task model** — Schema, migration, seed data, API CRUD
2. **Task completion with stock deduction** — Transactional: complete occurrence → deduct stock → create next occurrence
3. **Vacuuming without supply** — Tasks without supplyProductId produce no stock movement
4. **Idempotency** — operation_id uniqueness on stock_movements prevents duplicate deductions
5. **Today overview API** — Returns todayDue, overdue, inventoryHealth%, maintenanceHealth%
6. **Today page** — Mobile UI showing today's tasks, overdue items, health metrics
7. **Inventory enhancements** — Threshold display, low-stock indicator, category filter
8. **Dark theme** — Full dark mode support with warm neutral + sage accent palette
9. **Task creation API** — POST /api/tasks for ad-hoc maintenance tasks

### Partially Implemented / Needs Verification

1. **Shopping list workflow** — Schema and API not yet implemented (planned for 2A.3)
2. **Purchase receipt** — Not implemented (planned for 2A.3)
3. **Stock reconciliation UI** — Insufficient stock error returned from API but no UI flow yet
4. **Month-end / leap day recurrence** — Logic present but not tested

## Independent Review Findings (Pending Investigation)

1. **Database isolation:** FIXED in Stage 2A.1A — centralized `dbConfig.ts` with `NODE_ENV=test` enforcement. Tests no longer fall back to dev DB.

2. **Migration timestamp ordering:** The new migration `0001_thick_captain_flint.sql` timestamp may precede the previous migration timestamp in `_journal.json`, potentially preventing correct upgrade execution. This needs verification against `0000_mean_spectrum.sql`.

3. **Household selection:** `getActiveHousehold()` uses `.limit(1)` which returns the first available household. There is no explicit server-side household selection mechanism (e.g., session token, header-based selection). This is acceptable for single-household dev but will need addressing for multi-household support.

## Known Errors and Failed Approaches

- **drizzle-orm version compatibility:** drizzle-orm 0.45.4 aligned; earlier attempts with 0.41.0 failed on references() FK constraints; 0.38.0 failed on `.neq()` partial index syntax.
- **Node.js v26 ESM resolution (resolved):** The earlier Vite/Vitest dependency failure was caused by an incomplete dependency installation (missing tinyglobby ESM file), not Node.js v26 itself. A clean installation resolved the issue. API tests pass on Node.js v26. Web build works.

## Outstanding Architectural Concerns

1. **Balance derivation:** The `today` endpoint calculates inventoryHealthPct by comparing quantity > threshold, but the architecture directive requires deriving balances from signed movements, not cached columns. The current `stock_balances.quantity` is a cached column that gets updated on movements. This is a known shortcut that should be reconciled.
2. **Household boundary enforcement:** The `getActiveHousehold()` shortcut bypasses proper household scoping. All queries should be explicitly household-filtered via session context.
3. **Migration journal integrity:** The 0001 migration's position in the journal needs verification before deployment to ensure correct sequential execution.
4. **TS18046 pre-existing error (Stage 2A.2):** `apps/api/src/routes.ts:233` — `'req.params' is of type 'unknown'`. This predates the current assignment and is recorded as a separate ticket. Do not expand Stage 2A.1A into maintenance route implementation.

## Recommended Next Actions

1. **2A.1A** — Database isolation and config tests — **COMPLETE**
2. **2A.1A-R1** — Independent review corrections — **COMPLETE**
3. **2A.1B** — Verify migration journal integrity (0001 vs 0000 timestamp ordering)
4. **2A.2** — Add maintenance scheduling tests (month-end, leap day edge cases) + fix TS18046
5. **2A.3** — Implement shopping list and purchase receipt workflows
6. **2A.4** — Complete dashboard category filtering and reconciliation UI
7. **2A.5** — Dark theme QA on mobile devices
8. **2A.6** — End-to-end verification of the complete maintenance workflow

## Blockers

- **Stage 2A.1B:** **WP2B-2 LIVE UPGRADE VERIFICATION COMPLETE — approved by Codex independent review (approval communicated by Robert, 2026-12-17).** Codex approved `251ccc2` (R2B-R1) and authorized the controlled live workflow. Executed exclusively against the authorized disposable target `hearth-migration-upgrade-test` (127.0.0.1:5435, `hearth_migration_upgrade_test`, user `hearth_upgrade_test`, fresh anonymous volume): preflight 5/5; `all` 134 checks passed, 0 failed, exit 0, evidence saved PASS; post-run regression 151/151 with evidence hashes unchanged; protected targets 5432/5433/5434 untouched. Known deferred limitation: single-character passwords can redact ordinary matching characters in recorded string values (observation A); this run used a 64-hex-character password and independently verified the persisted hashes. Earlier handoff below retains original attempt history. WP3A was partially accepted by Codex independent review of `d32148e`; the single blocking finding WP3A-R1-01 (invalid mixed-mode comma-separated LOCK syntax) is corrected in WP3A-R1 (five-statement candidate, 165/165 tests, SQL-only change) and awaits independent re-review. WP3B live verification was subsequently authorized and completed (247 checks passed, 0 failed, evidence PASS — see the Stage 2A.1B-WP3B section below): the target is now populated by design and the runner's fail-closed empty-database precondition correctly refuses any re-run (populated targets are never reset); WP4 remains pending separate authorization.
- **Stage 2A.1B-WP4B-2** remains blocked on a separately authorized fresh-target live run. BASE-01 and D2 passed independent offline review on 2027-01-01. See the pause checkpoint above and the work log for both attempt histories.
- **Stage 2A.1C:** Active household selection uses arbitrary first record — needs explicit server-side selection
- **Web tests:** No test files yet for the frontend. Could add Vitest tests for InventoryList error/retry behavior.

## Deferred Work

- Stage 3: Galaxy, offline use and reminders
- Stage 4: Future Features (deferred)

## Failed Approaches

- **drizzle-kit migrate/push:** Failed due to version mismatch between installed drizzle-orm and drizzle-kit. Error: "please install required packages: 'drizzle-orm'".
- **Direct references() with drizzle-orm 0.41.0:** Failed with `TypeError: ref2 is not a function` during `extractTablesRelationalConfig`.
- **Downgrading to drizzle-orm 0.38.0:** Failed with `TypeError: t.barcode.neq is not a function` on `.where()` clause for partial index.
- **Removing all FK constraints:** Worked for schema parsing but weakens database integrity. Not acceptable.
- **Chasing @vitest/pretty-format → rollup → fdir → tinyglobby:** Each missing package revealed another. Root cause is Node.js v26 ESM resolution incompatibility with vitest/vite transitive deps.

## Temporary Files (should not be committed)

- `npm_install.log` — npm debug output
- `api_stderr.log` — API stderr (stale)
- `api_stdout.log` — API stdout (stale)
- `api2_stderr.log` — API stderr (stale)
- `api2_stdout.log` — API stdout (stale)

---

## Stage 2A.1B Handoff Report

### 1. Original Assignment and Objectives

Stage 2A.1B: Database Migration Integrity and Verification. Objectives:
- Verify Git state and migration journal integrity
- Fix migration 0001 timestamp ordering defect (earlier than 0000)
- Generate missing 0001 snapshot
- Create disposable PostgreSQL for migration testing
- Run scenarios A-E (fresh install, upgrade, repeatability, target protection, schema consistency)
- Strengthen database identity verification
- Update AGENTS.md: add assignment restrictions, remove SESSION HEALTH

### 2. Work Successfully Completed

- Policy updates to AGENTS.md: Added "Explicit Assignment Restrictions" section; removed "Session Health Reporting" section (40 lines removed, 7 lines added)
- Migration timestamp fix: Updated _journal.json entry for 0001 from 1765891200000 to 1797448200000
- Git state verified: Branch stage-2a-maintenance-inventory, HEAD at 20d3702
- Disposable Docker container created: hearth-migration-test on port 127.0.0.1:5434
- Existing databases confirmed preserved: hearth-postgres-dev (5432), hearth-postgres-test (5433)

### 3. Files Created, Modified, Deleted

Modified (unstaged):
- AGENTS.md - Removed SESSION HEALTH, added Assignment Restrictions
- packages/db/migrations/meta/_journal.json - Fixed 0001 timestamp

Created (untracked):
- docker-compose.migration-test.yml - Disposable PostgreSQL 16 container

No files deleted.

### 4. Git Commits and Outstanding Changes

Last committed: 20d3702 - fix(stage2a): independent review corrections

Uncommitted (unstaged):
- AGENTS.md - policy updates
- packages/db/migrations/meta/_journal.json - timestamp fix

Untracked:
- docker-compose.migration-test.yml

### 5. Exact Errors Encountered

1. PowerShell && syntax error - fixed by using ;
2. Missing 0001_snapshot.json - confirmed by filesystem listing
3. drizzle-kit generate interactive prompt - requires TTY for column conflict resolution
4. Piped input to drizzle-kit generate - rejected with "Interactive prompts require a TTY terminal"

### 6. Approaches Attempted and Outcomes

- Read-only inspection of migration files/journal/schema: SUCCESS - confirmed timestamp defect and missing snapshot
- Fix _journal.json timestamp: SUCCESS - updated to 1797448200000
- docker compose up for disposable DB: SUCCESS - container running, healthy
- drizzle-kit generate (non-interactive): FAILED - requires TTY for column conflict resolution
- Piped input to drizzle-kit generate: FAILED - explicitly rejects non-TTY stdin

### 7. What Was Being Attempted Before Cancellation

Attempting to generate the missing 0001_snapshot.json using drizzle-kit generate. The tool requires an interactive TTY prompt to resolve column origin conflicts (whether interval_days was created new or renamed from due_date/next_due_date).

### 8. Why Manual Snapshot Creation Was Considered

The supported approach (drizzle-kit generate) requires an interactive terminal. Manual snapshot creation was considered as a fallback but the assignment explicitly prohibits generating or manually constructing migration snapshots.

### 9. Existing Docker Containers and Temporary Resources

Pre-existing (not created this session):
- hearth-postgres-dev - hearth_dev on port 5432
- hearth-postgres-test - hearth_test on port 5433

Created this session:
- hearth-migration-test - hearth_migration_test on port 127.0.0.1:5434 (should be stopped and removed)

### 10. Database Records, Schemas, Migration History Modified

None. No database writes were executed. No migrations applied. No existing database records modified.

### 11. Confirmed Findings vs. Unverified Assumptions

Confirmed:
- 0001 timestamp (1765891200000) is earlier than 0000 (1797448172558) - defect confirmed
- 0001_snapshot.json is absent from migrations/meta/ - confirmed by filesystem listing
- 0001_thick_captain_flint.sql contains ALTER TABLE for threshold, recurring task fields, task_occurrences household_id, FKs, indexes
- 0000_mean_spectrum.sql contains full CREATE TABLE DDL for all Stage 1 tables
- Drizzle ORM: 0.45.4, Drizzle Kit: 0.31.11
- Branch HEAD is 20d3702 on stage-2a-maintenance-inventory

Unverified (NOT RUN):
- Whether 0001 has been applied to existing databases
- Whether 0000 has been applied to existing databases
- Migration scenarios A-E (tests not executed)
- Whether the timestamp fix is sufficient without the snapshot
- validateDatabaseTarget vs verifyDatabaseTarget distinction (strengthening not implemented)

### 12. Outstanding Work and Recommended Next Steps

1. Run drizzle-kit generate in an interactive terminal to produce 0001_snapshot.json. Select "create column" (option 0) for interval_days.
2. Verify the generated snapshot matches schema.ts and 0001_thick_captain_flint.sql.
3. Stop and remove disposable container: docker compose -f docker-compose.migration-test.yml down
4. Commit migration repair (journal fix + snapshot) together.
5. Run migration test scenarios A-E against disposable container (port 5434).
6. Strengthen validateDatabaseTarget to verify actual PostgreSQL current_database()/current_user identity.
7. Commit policy updates to AGENTS.md.
8. Mark Stage 2A.1B complete after migration tests pass.

---

## Stage 2A.1B-WP1 — Isolated Additive Migration Generation (Option C)

**Date:** 2026-12-16 · **Branch:** `stage-2a-maintenance-inventory` · **Base HEAD:** `20d3702`
**Scope:** Isolated generation of candidate migration 0001 only. **No database was contacted; no migrations were executed.**

### Independent review correction (recorded per assignment)

- **Correction:** A previous report claimed `--custom` was absent from the
  installed Drizzle Kit tooling. An independent reviewer demonstrated that
  `node node_modules/drizzle-kit/bin.cjs generate --help` on the installed
  0.31.11 explicitly lists `--custom` ("Prepare empty migration file for custom
  SQL"). This session re-verified the same help output locally and confirmed
  package version 0.31.11. The correction is accepted and recorded.
- **Lesson recorded:** When assessing CLI capabilities, check the installed
  executable's `--help` output before concluding functionality is unavailable.
- The supported `--custom` mechanism will be used for the future 0002 data
  backfill migration. No backfill migration was created in this assignment.

### What was built

Isolated recovery workspace `tools/migration-recovery/` (own Drizzle config,
intermediate schema, migration output dir, baseline-only journal, README):

- `migrations/0000_mean_spectrum.sql` and `migrations/meta/0000_snapshot.json`
  are byte-for-byte copies of the preserved Stage 1 baseline.
- `migrations/meta/_journal.json` contains only the original 0000 entry;
  Drizzle Kit appended the candidate 0001 entry (when=1797457735859, after
  baseline when=1797448172558 — ordering correct).
- The manually authored `packages/db/migrations/0001_thick_captain_flint.sql`
  was **excluded** from the generation baseline. Active application
  migration files and schema were not modified.

### Baseline hash verification (SHA-256)

| File | Hash (original = copy) |
|---|---|
| `0000_mean_spectrum.sql` | `7191E76B2807DE15327368F340EA6CB309B4101A207088518F665F8248E55A37` |
| `0000_snapshot.json` | `5694F7A20627DDA14D02BB8D2D4C9F7545F62340623AF9985D1EB2F02DA56363` |

### Generation command and result

```powershell
# run from tools/migration-recovery/
node ..\..\node_modules\drizzle-kit\bin.cjs generate --config drizzle.config.ts --name additive_stage2a
```

- Candidate migration: `tools/migration-recovery/migrations/0001_additive_stage2a.sql`
- Candidate snapshot: `tools/migration-recovery/migrations/meta/0001_snapshot.json`
- No interactive prompts occurred (the earlier column-origin ambiguity does not
  arise because the intermediate schema preserves the baseline legacy columns).

### Candidate 0001 content (all additive; statically inspected)

1. `recurring_tasks` ADD COLUMN: `interval_days` integer DEFAULT 1 NOT NULL,
   `start_mode` varchar(20) DEFAULT 'date' NOT NULL, `start_date` timestamp,
   `supply_product_id` uuid, `supply_location_id` uuid, `supply_quantity`
   integer DEFAULT 1 NOT NULL.
2. `recurring_tasks` ADD CONSTRAINT `recurring_tasks_supply_product_fk`
   (→ products.id, ON DELETE set null) and `recurring_tasks_supply_location_fk`
   (→ locations.id, ON DELETE set null).
3. `stock_balances` ADD COLUMN `threshold` integer DEFAULT 0 NOT NULL.
4. `task_occurrences` ADD COLUMN `household_id` uuid — **nullable, no default**
   (transitional state for the 0002 backfill; no placeholder/zero-UUID value).
5. `CREATE INDEX task_occurrences_household_idx`.

Inspection confirmed: no DROP TABLE/COLUMN, no renames, no narrowing, no
timestamp conversions, no constraint removals, no data replacement. Baseline
columns `recurring_tasks.due_date`, `next_due_date`, `supply_requirement_id`
and `frequency varchar(50)` are preserved untouched.

### Second generation run

`No schema changes, nothing to migrate` — no additional artifacts created.
Idempotency confirmed.

### Schema drift observations (recorded, NOT corrected — out of scope)

Comparing the isolated intermediate schema against the active app schema
`packages/db/src/schema.ts` surfaced three pre-existing drifts in the active
schema that should be reconciled in a later, authorized assignment:

1. Active schema declares `recurring_tasks.frequency` as varchar(20); baseline
   DB column is varchar(50). Assignment directs preserving varchar(50).
2. Active schema omits the baseline self-FK `locations_parent_id_fk`
   (present in 0000 snapshot). Generating from the active schema alone would
   emit a DROP CONSTRAINT for it; the isolated schema declares it explicitly.
3. Active schema declares `task_occurrences.household_id` NOT NULL; the
   candidate keeps it nullable until the 0002 backfill.

### Outstanding uncertainties

- Whether the candidate 0001 executes cleanly on a real PostgreSQL 16 database
  (NOT RUN — no database execution authorized in this assignment).
- Whether the `task_occurrences.household_id` FK should be added in 0001 or
  deferred to 0003; it was deferred here as the conservative reading of "do
  not enforce final household ownership constraints before the backfill".
- Reconciliation path for the three active-schema drifts above.
- Active migration journal timestamp fix remains uncommitted by instruction.

---

## Stage 2A.1B-WP2A — Isolated Database Verification (Scenarios D, A, C)

**Date:** 2026-12-16 · **Branch:** `stage-2a-maintenance-inventory` · **Base HEAD:** `a350068` (approved WP1 baseline)
**Scope:** Verification only. No 0002/0003 generated; no candidate 0000/0001 artifacts modified; no active application schema/migrations touched; no dependencies changed.

### Authorized target and isolation evidence

- Container `hearth-migration-test` (postgres:16-alpine), healthy; port binding `127.0.0.1:5434->5432/tcp` verified via `docker inspect`.
- Storage: anonymous Docker volume (`/var/lib/postgresql/data`), isolated from `hearth-postgres-dev` (5432) and `hearth-postgres-test` (5433); neither was contacted, inspected via SQL, modified, stopped or removed.
- Read-only pre-migration identity query confirmed `current_database()=hearth_migration_test`, `current_user=hearth`, engine PostgreSQL 16.16.
- Pre-assignment database state confirmed EMPTY (no public tables, no `drizzle.__drizzle_migrations`). No reset was performed at any point.

### Tooling created (tools/migration-recovery/)

- `target-guard.mjs` — fail-closed configuration validator (loopback-only host, port 5434, exact database/user, no query params). Validation only; never connects.
- `run-verification.mjs` — runner with subcommands `target-protection` (D), `preflight`, `migrate` (A), `assert-fresh`, `repeat` (C), `inspect`, `all`. Target supplied exclusively via `HEARTH_MIGRATION_TEST_URL`; fails closed on missing/invalid config.
- Evidence JSON written to `tools/migration-recovery/evidence/` (regenerable; not committed).

### Results

| Scenario | Result | Evidence |
|---|---|---|
| D — target protection | **PASS 14/14** | 13 rejection cases (5432, 5433, hearth_dev, hearth_test, missing, empty, non-loopback ×2, override params ×2, garbage, wrong user, missing password) + positive control; config validation only, no connections attempted |
| A — fresh installation | **PASS 24/24** | 9 tables; 2 history entries, correct order, hashes = sha256 of SQL files; 16 FKs (14 baseline intact + 2 candidate SET NULL); 14 explicit indexes; candidate columns/types/defaults/nullability verified; `task_occurrences.household_id` nullable, no default; `frequency` varchar(50); legacy columns preserved; `locations_parent_id_fk` present |
| C — repeatability | **PASS 8/8** | Second `migrate()` run: no errors, history unchanged (2 rows), tables/columns/constraints/indexes identical before vs after |

Migration history (cross-checked via read-only psql):
`1 | 7191e76b…e55a37 | 1797448172558` (0000_mean_spectrum — matches WP1 SHA-256 record),
`2 | 49f21b66…c7760a38 | 1797457735859` (0001_additive_stage2a).

### Runner defects found and fixed during verification (one targeted fix each)

1. FK catalog query used an invalid table alias (`c.confdeltype` vs alias `con`) — fixed; the first attempt's `migrate()` execution itself succeeded, assertions re-run read-only via `assert-fresh`.
2. Identity check asserted `inet_server_port()=5434`; that function reports the container-internal listen port (5432) — check corrected; host mapping 5434→5432 verified via `docker inspect`.

### Status

WP2A **verified, pending independent review**. WP2B (upgrade with existing household data) and remaining scenarios NOT RUN, pending authorized assignment. Disposable container left running and healthy for subsequent authorized verification.

---

## Stage 2A.1B-WP2A-R1 — Verification Runner Fail-Closed Correction

**Date:** 2026-12-16 · **Branch:** `stage-2a-maintenance-inventory` · **Base HEAD:** `cba6c50`
**Scope:** Control-flow correction in `tools/migration-recovery/run-verification.mjs` plus mocked regression tests. **No database was contacted; no Docker container was started, stopped or modified; no real migration was executed.**

### Root cause (independent review finding)

`check()` recorded failed assertions without preventing subsequent database mutations: `preflight()` could return true after failed identity assertions; Scenario A used a separate pool for preflight vs migration execution; Scenario C recorded a failed history precondition but still proceeded to `migrate()`; the combined `all` command continued after an earlier scenario failed.

### Corrective changes

- Two check classes are now distinguished: **mandatory safety preconditions** (`mandatoryCheck` → throws `MandatoryPreconditionError`, immediately preventing mutation) vs **post-execution verification assertions** (`check`, collected for reporting and non-zero exit).
- Identity assertions (database name, user, server port, PostgreSQL major version) are mandatory and run on the **same pool** that executes the migration (single `withPool` per scenario).
- Nonempty database blocks fresh installation (mandatory throw).
- Scenario C precondition is now mandatory and stronger: exactly 2 history entries **with correct ordering and correct sha256 hashes** (previously only row count, collected).
- Combined `all` execution uses `runCombined()`, which stops after any failed scenario (throw or recorded failure).
- Runner cores (`coreScenarioA`, `coreScenarioC`, `runCombined`) accept injected pool/migrateFn for testing; `main()` only runs when invoked directly.
- `withPool` releases the pool in `finally` on failure paths.
- Existing strict URL target validation (`target-guard.mjs`) preserved unchanged.

### Regression tests

`tools/migration-recovery/tests/run-verification.test.mjs` — Node built-in test framework (`node --test tools/migration-recovery/tests/`), mocked connections and migration execution only. **15/15 PASS**: incorrect database name, incorrect user, incorrect server port, incorrect PostgreSQL version, existing tables, existing history (fresh-install blockers); missing/incorrect-hash/incorrect-order repeatability history; incorrect identity for repeatability; combined execution stopping after a throwing scenario and after a failed-checks scenario; combined completion when all pass; happy-path migration execution for both scenarios (migration proven to run exactly once with valid preconditions and never when preconditions fail).

### Verification of CLI behavior after correction

- `target-protection`: 14/14 checks PASS, exit 0 (unchanged).
- `preflight` with a port-5432 target: rejected at configuration validation (FAIL-CLOSE), exit 1, no connection attempted.

### Status

WP2A-R1 **complete, pending independent review**. WP2B remains pending authorized assignment.

---

## Stage 2A.1B-WP2A-R2 — Physical Connection Consistency + Combined Failure Handling

**Date:** 2026-12-16 · **Branch:** `stage-2a-maintenance-inventory` · **Base HEAD:** `4b4d924`
**Scope:** Two independent-review deficiencies in `tools/migration-recovery/run-verification.mjs`. **No live database connections; no Docker commands; no real migrations; no evidence content changes (see deviation note).**

### Deficiency 1 — physical connection consistency

Sharing a `pg.Pool` does not guarantee connection identity (`pool.query` may dispatch to any pooled connection). Corrected with explicit checkout: new `withClient()` acquires a dedicated `PoolClient` via `pool.connect()`; identity verification, mandatory preconditions, migration execution (`drizzle(client)`) and catalog inspection all use that same client; the client is released in `finally` and the pool is shut down after client release, including failure paths. Applied to mutating scenarios A and C (`coreScenarioA`/`coreScenarioC` now take `client`, not `pool`). `max: 1` was NOT substituted. `withClient` accepts an injectable pool factory so tests exercise the real connection-management code with mocks.

### Deficiency 2 — combined execution failure handling

`runCombined` previously ignored step return values. It now stops immediately when a step throws, returns/resolves to explicit `false`, or records failed verification checks. Successful steps returning `undefined` remain fully supported.

### Regression tests

Existing 15 tests preserved (adapted to the `client` injection API); 8 added — same-checked-out-client wiring (identity/preconditions/migration on one client, no pool-level dispatch), migration execution does not receive the pool, client released exactly once on success, client released exactly once on failure, pool shutdown after client release, explicit false stops combined execution, `Promise.resolve(false)` stops combined execution, undefined returns supported. **23/23 PASS** (`node --test tools/migration-recovery/tests/`), exit 0.

### Deviation note

A CLI sanity check (`target-protection`, config-validation only) regenerated the untracked `tools/migration-recovery/evidence/wp2a-scenario-d-target-protection.json` with a new `generatedAt`; verification content is semantically identical (14/14 ok). Scenario A/C evidence files untouched.

### Status

WP2A-R2 **complete, accepted by independent review** (review of `8dc5663` also accepted the WP2A migration results). WP2B remains pending authorized assignment.

---

## Stage 2A.1B-WP2A-R3 — CLI Exit Status + Falsy Rejection Handling

**Date:** 2026-12-16 · **Branch:** `stage-2a-maintenance-inventory` · **Base HEAD:** `8dc5663`
**Scope:** Two defects independently reproduced by Codex review of `8dc5663`. **MOCK-ONLY assignment: no live database connections of any kind; no Docker commands; no real migrations; no evidence files regenerated or modified; target guard untouched.**

### Independent review outcome for base commit

- Codex executed the existing 23 regression tests: all passed.
- The R2 dedicated physical-client checkout and explicit-false handling were **accepted**.
- Previously accepted WP2A migration results (Scenarios D/A/C) **remain accepted**.
- Two newly identified defects were independently reproduced and required correction (below). Prior attempt history is preserved unchanged.

### R3-01 — standalone command success incorrectly reported failure

- **Reproduction (Codex, with mocked PostgreSQL access and suppressed evidence):** `node run-verification.mjs migrate` → "29 checks passed, 0 failed. RESULT: FAIL", exit 1; `repeat` → "14 checks passed, 0 failed. RESULT: FAIL", exit 1.
- **Baseline observed locally:** the new dispatch tests could not load against the unfixed runner (`does not provide an export named 'configureSeams'`), confirming no testable dispatch boundary existed; the defect is visible in the pre-fix source (`ok = await scenarioA()` while the scenario resolves to `undefined` on success, then a falsy final decision).
- **Root cause:** standalone dispatch assigned the scenario's *return value* (`undefined` on success) to `ok`; the final decision treats falsy as failure.
- **Correction:** command dispatch extracted to exported `executeCommand(command)` returning the process exit status (0 success / 1 failure / 2 invalid command); `main()` is now a thin wrapper that exits with that status. A single explicit success contract (`isFailure()`: only an explicit `false` return is a failure; `undefined`/`true` succeed) is used by both standalone dispatch and `runCombined`. Non-zero behavior preserved for explicit false, failed recorded checks, throws/rejects, mandatory precondition failures and invalid commands.

### R3-02 — combined execution did not stop on falsy thrown/rejected values

- **Reproduction (Codex):** `runCombined([['reject', () => Promise.reject(null)], ['later', () => {}]])` executed `later` and returned `true`.
- **Baseline observed locally:** 10 new tests (rejected and thrown × null/undefined/false/0/'') failed against the unfixed runner with `true !== false`.
- **Root cause:** `runCombined` stored the caught value and tested its truthiness (`let threw = null; ... if (threw)`), so falsy thrown/rejected values were indistinguishable from "no exception".
- **Correction:** exception occurrence is now tracked with a sentinel boolean independent of the value; any thrown/rejected value (Error, null, undefined, false, 0, '') stops combined execution immediately. Error reporting uses a safe `describeThrown()` that exposes messages, not credentials.

### Testability seams (minimal, production-default preserving)

- `configureSeams()`/`resetSeams()` inject the pool factory and evidence directory; defaults are the production behaviour (`createMigrationPool`, `tools/migration-recovery/evidence/`).
- New focused suite `tools/migration-recovery/tests/cli-dispatch.test.mjs` exercises the **actual** `executeCommand` dispatch, result handling, `withClient`/`withPool` connection management and scenario implementations, including **real installed Drizzle `migrate()`** (drizzle-orm 0.45.4) executing against a stateful mocked client. Evidence writes are suppressed (null seam), so no evidence file is created or modified.
- Mock defect found and fixed during this assignment (test-side only): Drizzle's `readMigrationFiles` splits SQL on `--> statement-breakpoint`, so every statement after the first carries leading whitespace — the mock now trims query text before pattern matching (real PostgreSQL ignores it). The mock's `pool.query` delegates to the mock client because read-only subcommands (`preflight`, `inspect`, `assert-fresh`) legitimately dispatch pool-level queries through `withPool` (pre-existing R2 architecture; client pinning for those subcommands remains a possible follow-up, out of scope).

### Regression results

- `node --test tools/migration-recovery/tests/` — **45/45 PASS, exit 0** (37 in `run-verification.test.mjs`, 8 in `cli-dispatch.test.mjs`).
- New coverage: standalone migrate/repeat success → PASS + exit 0 (real Drizzle migration executed against the mock; history hashes recorded in journal order); explicit-false contract; failed recorded checks → exit 1; thrown/rejected and mandatory-precondition failures → exit 1; invalid command → exit 2; parameterized falsy thrown/rejected stop (null, undefined, false, 0, ''); exact `db.$client` identity for scenarios A and C; client release + pool shutdown ordering after a migration-execution exception; pool shutdown on failed checkout without releasing an unacquired client; combined `all` end-to-end through real dispatch.
- Non-mutating checks: `node --check` clean on runner and test files; `git diff --check` reports only the pre-existing `AGENTS.md` EOF blank line (pre-existing working-tree change, untouched by this assignment).

### Limitations (mock-only verification)

- No live database was contacted; no Docker command was run; no real migration executed; no evidence file regenerated. Dedicated-client behaviour against a real PostgreSQL 16 target remains to be exercised in the authorized WP2B assignment.
- R3 is **not** independently approved; this record documents self-verification only.

### Status

WP2A-R3 **complete, pending independent review**. WP2B remains pending separate authorization.

---

## Stage 2A.1B-WP2B-1 — Isolated Existing-Household Upgrade Verification (prepared, mock-only)

**Date:** 2026-12-17 · **Branch:** `stage-2a-maintenance-inventory` · **Base HEAD:** `4d722b9`
**Scope:** Workflow PREPARATION only. **MOCK-ONLY assignment: no live database connections of any kind; no Docker commands; no real migrations executed; no evidence files written by tests.** The live upgrade run against the disposable 5435 target is WP2B-2, pending separate authorization.

### What was built (tools/migration-recovery/)

- `upgrade-target-guard.mjs` — fail-closed configuration validation for the isolated UPGRADE target: exactly `127.0.0.1:5435`, database `hearth_migration_upgrade_test`, user `hearth_upgrade_test`, non-empty password, no query parameters or fragments. Validation only — never connects. It rejects every WP2A/dev/test target (ports 5434/5432/5433, wrong databases/users), so neither runner can consume the other's target; the cross-guard rejection is itself a regression-tested check.
- `fixtures.mjs` — deterministic two-household synthetic fixtures (households 2, locations 6, products 5, stock_movements 9, stock_balances 5, recurring_tasks 3, task_occurrences 5, shopping_lines 3, purchase_receipts 1) with stable UUIDs, explicit baseline column lists per table, FK-safe insertion order, and pure `checkFixtureIntegrity()` (unique IDs, reference resolution, nested location chain, balance/movement reconciliation, NULL/populated legacy-value coverage, overlapping product names across households with distinct IDs).
- `run-upgrade-verification.mjs` — the upgrade runner. Subcommands: `target-protection` (config-validation rejection matrix, no connections), `preflight` (read-only identity + empty-database check), `all` (full workflow). The full workflow: mandatory identity + empty-database preconditions on ONE dedicated physical client (a previously populated upgrade target is REFUSED, never reset) → approved SHA-256 artifact verification → fixture-integrity validation → baseline-only phase (isolated temp directory with a byte-identical 0000 copy and a derived single-entry journal, applied via the installed Drizzle migrator; mandatory history precondition: exactly 1 correct record; candidate 0001 proven absent) → transactional fixture insertion with exact count verification → capture of ALL original application rows (original columns, ORDER BY id) → upgrade phase (candidate 0001 via the installed Drizzle migrator) → verification (exact row preservation, additive 0001 defaults on existing rows, `task_occurrences.household_id` stays NULL with ownership derivable via task_id, catalog shape 9 tables / 71 columns / 16 FKs / 23 indexes / 2 history entries) → repeatability pass (second full-directory `migrate()` leaves data, schema and history unchanged). Dedicated client released in `finally`; pool ended after release on all paths. Injectable seams (`configureSeams`/`resetSeams`) mirror the WP2A runner.
- `safe-report.mjs` — shared credential redaction (`redactSensitive`, `describeThrown`, `registerSecret`, `registerPasswordFromUrl`, `clearRegisteredSecrets`, `getRegisteredSecretCount`).
- `docker-compose.migration-upgrade-test.yml` (repo root) — isolated disposable target definition: explicit project name `hearth-migration-upgrade-test`, postgres:16-alpine, loopback-only `127.0.0.1:5435:5432`, credentials exclusively via `HEARTH_MIGRATION_UPGRADE_TEST_PASSWORD` with no fallback (`:?` fail-fast). NOT started in this assignment.

### Independent-review finding corrected in the WP2A runner

`run-verification.mjs` error reporting now delegates to `safe-report.mjs`: the previously local `describeThrown()` forwarded `error.message` without redaction (a synthetic connection error containing a credential-bearing URL could expose it); `requireTargetUrl()` registers the supplied password for redaction; the Scenario C failure record uses the safe description. Behaviour is otherwise unchanged; all 45 pre-existing regression tests still pass.

### Regression results (mock-only)

- `node --test tools/migration-recovery/tests/` — **73/73 PASS, exit 0** (45 pre-existing preserved + 28 new in `tests/upgrade-verification.test.mjs`).
- New coverage: guard rejection matrix (17 rejection classes + positive control + WP2A cross-guard), approved hash verification incl. tamper detection, baseline directory preparation (byte-identical 0000, single-entry derived journal, source untouched), fixture integrity incl. corrupted-variant detection, pure check functions, core upgrade orchestration with the REAL installed Drizzle migrator against a stateful mock (phase ordering: baseline-only → upgrade → repeatability; migrate never reached when identity/empty-database preconditions fail; fixture insert failure rolls back and never reaches the upgrade), connection lifecycle (release + pool end on success/failure/checkout-failure; fail-closed before pool creation on invalid config), and real CLI dispatch (`target-protection` → 0, invalid command → 2, `all` → 0/1 fail-closed, `preflight` fail-closed on wrong identity).
- Non-mutating checks: `node --check` clean on all touched modules; `git diff --check` reports only the pre-existing `AGENTS.md` EOF blank line (pre-existing working-tree change, untouched by this assignment).

### Limitations

- Mock-only: dedicated-client behaviour, real PostgreSQL 16 upgrade execution, the 5435→5432 host mapping (docker inspect) and real evidence generation remain for the authorized WP2B-2 live run.
- WP2B-1 is **not** independently approved; this record documents self-verification only.

---

## Stage 2A.1B-WP2B-1-R1 — Fixture UUID validation + complete fail-closed verification

**Date:** 2026-12-17 · **Branch:** `stage-2a-maintenance-inventory` · **Base HEAD:** `8426ff4`
**Scope:** Correction of five independently identified defects (R1-01…R1-05) in the mock-only isolated upgrade verification tooling (`tools/migration-recovery/`). **MOCK-ONLY: no live database connections of any kind; no Docker commands; no real migrations executed; no evidence files written by tests.** The live upgrade run remains WP2B-2, pending separate authorization.

### Defects corrected

- **R1-01 — malformed fixture UUIDs.** Nine `stock_movements` IDs and five `task_occurrences.operation_id` values had 14-character final UUID groups (invalid 8-4-4-4-12 shape). Fixed in `fixtures.mjs`: canonical UUIDs throughout, new `UUID_PATTERN`/`isValidUuid()`/`UUID_COLUMNS`/`NULLABLE_UUID_COLUMNS` exports, `OCC_OP` map rewiring `operation_id`, and new integrity checks (canonical UUID formatting on every UUID field, `source_task_occurrence_id` same-household consistency, overlapping location names across households via renaming `LOC.B_SHED` `'Shed'` → `'Garage'` — row count preserved at 39). Malformed fixtures now fail before the first migrator invocation (regression-tested: invocation count 0, no fixture insertion).
- **R1-02 — verification failures did not stop the workflow.** New `VerificationGateError`: any failed recorded check throws before the repeatability migration invocation; baseline history is revalidated via mandatory `baselineHistoryChecks` before candidate `0001` is applied. Regression tests assert actual migrator invocation counts/ordering for tampered history, changed original data, wrong thresholds, wrong history and failed ownership derivation (repeatability never invoked).
- **R1-03 — incomplete repeatability comparison.** `captureAllRows` now captures all 71 application columns (63 baseline + 8 additive) on both sides of the repeatability invocation, `ORDER BY id`. Parameterised tests prove detection of changed interval, supply quantity, supply product/location, occurrence `household_id`, legacy field and history during the third invocation (exit 1 each), including the independently reproduced threshold 0→9 case.
- **R1-04 — ownership derivation not reversal-safe.** `OWNERSHIP_DERIVATION_SQL` uses an explicit `LEFT JOIN`; ownership expectations are derived only from `FIXTURES` (never from queried rows), so premature backfill or a reversed derivation cannot self-verify; household scoping is exercised by the overlapping location names.
- **R1-05 — lenient additive-default verification.** Strict integer equality (exactly the number or its canonical string; no `Number()` coercion), coverage enforcement via `EXPECTED_TASK_IDS`/`EXPECTED_BALANCE_IDS`/`EXPECTED_OCCURRENCE_IDS`/`EXPECTED_OCCURRENCE_OWNERSHIP`, and negative tests for null/missing/empty/wrong-type additive values and missing result rows.

### Regression results (mock-only)

- `node --test tools/migration-recovery/tests/` — **96/96 PASS, exit 0** (73 preserved — updated only where a signature changed — plus 23 new R1 tests).
- `node --check` clean on all touched modules; `git diff --check` reports only the pre-existing `AGENTS.md` EOF blank line (pre-existing working-tree change, untouched).

### Limitations / remaining

- Mock-only: real PostgreSQL 16 upgrade execution, the container-internal identity check, the docker-inspect port mapping and real evidence generation remain for the authorized WP2B-2 live run.
- Remaining R2 items not addressed here: credential protection hardening, evidence file detail, application-record timestamp precision (addressed by R2A-02 below), catalog metadata coverage (addressed by R2A-03 below).
- **Status update:** WP2B-1-R1 commit `9c187b9` was **APPROVED by Codex independent review** (96/96 regression tests, 39 synthetic application records, 121 populated UUID values valid, malformed UUIDs block the first migration, incorrect thresholds/reversed ownership/missing household fields/unexpected NULL thresholds rejected). Prior attempt history above is retained.

### Status

WP2B-1-R1 **complete — approved by Codex independent review of `9c187b9`**. WP2B-2 (live upgrade run) remains pending separate authorization.

---

## Stage 2A.1B-WP2B-1-R2A — Household fixture consistency, timestamp precision and catalog metadata verification

**Date:** 2026-12-17 · **Branch:** `stage-2a-maintenance-inventory` · **Base HEAD:** `9c187b9`
**Scope:** Correction of three additional independent-review findings (R2A-01…R2A-03) in the mock-only isolated upgrade verification tooling (`tools/migration-recovery/`). **MOCK-ONLY: no live database connections of any kind; no Docker commands; no real migrations executed; no evidence files written by tests.** The live upgrade run remains WP2B-2, pending separate authorization.
### Independent-review context

Codex independently verified and APPROVED WP2B-1-R1 (`9c187b9`): 96/96 regression tests, 39 synthetic application records, 121 populated UUID values valid against the original SQL UUID column definitions, malformed UUIDs blocking the first migration, incorrect thresholds blocking repeatability, reversed household ownership blocking repeatability, and missing household fields / unexpected NULL thresholds rejected. R2A corrects three additional findings assigned from that review.

### Findings corrected

- **R2A-01 — household fixture consistency.** `checkFixtureIntegrity()` accepted a stock movement whose `household_id` belonged to Household B while its product and location belonged to Household A, and accepted a Household A shopping line referencing a Household B product (both reproduced against the pre-correction code: the cross-household shopping product produced ZERO failed checks). Added integrity checks: stock movement product/location belong to the movement household (NULL locations remain permitted where 0000 allows); stock balance product and location belong to the same household; populated shopping-line `product_id` belongs to the line's household. Existing checks (location parent, purchase receipt, occurrence ownership via `recurring_tasks`) are preserved. Malformed references produce failed checks, never uncontrolled exceptions. **Seam consistency fix:** `insertFixtures` previously read the module-level `FIXTURES` directly while integrity validated `seams.fixtures`; insertion now reads the same seam dataset, so a test fixture override can never diverge between validation and insertion. Production dataset unchanged at 39 records.
- **R2A-02 — lossless PostgreSQL timestamp comparison.** The installed pg driver's OID 1114 parser converts timestamp WITHOUT time zone values to JavaScript `Date` (millisecond precision): the Codex reproduction confirmed `2026-01-01 12:00:00.123001` and `2026-01-01 12:00:00.123999` became IDENTICAL Date values (reproduced locally against the installed driver). This affected APPLICATION-RECORD timestamp columns during verification — it does NOT concern Drizzle migration journal timestamps (the earlier "journal timestamp precision" phrasing in records above was inaccurate and is corrected here). Fix: capture queries (`captureOriginalRows`, `captureAllRows`) now format every timestamp column server-side via `to_char(col, 'YYYY-MM-DD HH24:MI:SS.US')` (new `TIMESTAMP_COLUMNS` map in `fixtures.mjs`; `captureColumnExpressions` in the runner). Properties: exactly six fractional decimals, no local-timezone conversion, SQL NULL preserved, missing fields still distinguished from NULL, identical representation on both sides of every comparison, no global pg type parser changes, no application-runtime or schema changes, no new dependencies.
- **R2A-03 — candidate catalog metadata.** New `checkCandidateCatalogMetadata()` verifies: the exact 71-column (table, column) identity set (missing AND unexpected columns detected even when the total count is unchanged); the eight additive 0001 column definitions (type / length / default / nullability — confirmed against the preserved `0001_additive_stage2a.sql` and the WP2A Scenario A evidence snapshot, inspected read-only); preserved legacy shape (`frequency` varchar(50) NOT NULL, legacy `due_date`/`next_due_date`/`supply_requirement_id`); absence of a premature `task_occurrences -> households` foreign key (0002/0003 not implemented); index-to-table associations for the 14 explicit and 9 primary-key indexes (an index name on the wrong table fails). Failed catalog checks feed the existing R1-02 gate and stop execution before the repeatability migration (regression-tested: migrator invocation count 2).

### Baseline reproductions (before correction)

- R2A-01: cross-household shopping product and cross-household balance location produced ZERO failed integrity checks; the movement case was caught only incidentally by balance-total reconciliation.
- R2A-02: installed pg `getTypeParser(1114)` mapped `.123001` and `.123999` to one identical Date.
- R2A-03: a complete 71-column snapshot with wrong additive metadata (bigint / default '9' / nullable) passed the count-based catalog check.

### Regression results (mock-only)

- `node --test tools/migration-recovery/tests/` — **113/113 PASS, exit 0** (96 preserved + 17 new: 6 R2A-01, 4 R2A-02, 7 R2A-03).
- `node --check` clean on all touched modules; `git diff --check` reports only the pre-existing `AGENTS.md` EOF blank line (pre-existing working-tree change, untouched).

### Limitations / remaining

- Mock-only: the mock emulates the production `to_char` capture behavior; actual PostgreSQL 16 `to_char` formatting against a live target is confirmed during the authorized WP2B-2 run. Real PostgreSQL upgrade execution, the container-internal identity check, the docker-inspect port mapping and real evidence generation remain for WP2B-2.
- Remaining R2B items (explicitly assigned elsewhere): credential protection hardening, evidence file detail.
- WP2B-1-R2A is **not** independently approved; this record documents self-verification only.
- WP2B-1-R2A is **not** independently approved; this record documents self-verification only.

---

## Stage 2A.1B-WP2B-1-R2B — Credential protection and run-scoped upgrade evidence

**Date:** 2026-12-17 · **Branch:** `stage-2a-maintenance-inventory` · **Base HEAD:** `5d7b285`
**Scope:** Correction of three independently identified findings (R2B-01…R2B-03) in the mock-only isolated upgrade verification tooling (`tools/migration-recovery/`). **MOCK-ONLY: no live database connections of any kind; no Docker commands; no real migrations executed; no evidence files written by tests.** The live upgrade run remains WP2B-2, pending separate authorization.

### Independent-review context

Codex independently reviewed and APPROVED WP2B-1-R2A (`5d7b285`). R2B corrects three additional findings assigned from that review.

### Findings corrected

- **R2B-01 — timestamp identity coverage.** `TIMESTAMP_COLUMNS.recurring_tasks` omitted `start_date`, so `start_date` was captured as a raw driver `Date` (millisecond precision) during legacy-preservation and repeatability comparisons while every other timestamp column was compared losslessly via `to_char`. The map now covers all 17 timestamp columns across the nine fixture tables (`start_date` included); a regression test derives the expected map from the fixture table definitions so a future column addition cannot silently omit its timestamp columns.
- **R2B-02 — PostgreSQL credential handling.** Empirically confirmed root cause: WHATWG `URL.password` returns the **encoded** form of the password while the installed `pg-connection-string` (pg 8.23.1, Node v26.15.0) **decodes exactly once**. `registerPasswordFromUrl` now registers both the encoded and the decoded-once variants so redaction covers either form appearing in an error message; `upgradeConnectionProperties` decodes the credential exactly once and fails closed with `UpgradeTargetValidationError('MALFORMED_CREDENTIAL_ENCODING')` on malformed percent-encoding instead of passing an ambiguous value to pg. The `target-protection` positive control registers the credential variants before any reporting path.
- **R2B-03 — durable run-scoped evidence.** New `wp2b-evidence.mjs`: unique run IDs, `wx`-exclusive directory creation, atomic tmp+rename persistence, RUNNING→PASS/FAIL lifecycle, per-stage planning, redaction applied on EVERY serialization. The upgrade runner records observed data only (identity, history, fixture counts, legacy preservation, additive values, ownership derivation, catalog metadata, repeatability) — unreached phases are never fabricated and an interrupted run remains status=RUNNING, never PASS. Evidence root is the dedicated `tools/migration-recovery/evidence-wp2b/<runId>/evidence.json`, separate from the preserved WP2A `evidence/` directory; tests never create it (legacy `evidenceDir: null` suppression contract preserved). The run is created BEFORE any live mutation; PASS is finalized only on full success; a failure records a sanitized FAIL and rethrows.

### Regression results (mock-only)

- `node --test tools/migration-recovery/tests/` — **140/140 PASS, exit 0** (113 preserved + 27 new in `tests/r2b-hardening.test.mjs`: R2B-01 timestamp derivation, C1–C13 credentials, E1–E13 evidence lifecycle).
- `node --check` clean on all touched modules; `git diff --check` reports only the pre-existing `AGENTS.md` EOF blank line (pre-existing working-tree change, untouched). `tools/migration-recovery/evidence-wp2b/` confirmed NOT created by the test run; preserved `evidence/*.json` timestamps unchanged.

### Limitations / remaining

- Mock-only: the mock emulates driver/redactor behaviour; real PostgreSQL 16 `to_char` formatting, the 5435 container identity (docker inspect) and real evidence generation remain for the authorized WP2B-2 live run.
- `.gitignore` has no rule for `tools/migration-recovery/evidence-wp2b/`; the file is outside this assignment's permitted scope, so generated live-run evidence will simply remain untracked until a follow-up decides the ignore rule.
- WP2B-1-R2B is **not** independently approved; this record documents self-verification only.

### Status

WP2B-1-R2B **complete, pending independent review**. WP2B-2 (live upgrade run) remains pending separate authorization.

---

## Stage 2A.1B-WP2B-1-R2B-R1 — Evidence finalization and serialization integrity

**Date:** 2026-12-17 · **Branch:** `stage-2a-maintenance-inventory` · **Base HEAD:** `04ff958`
**Scope:** Four independently reviewed defects (R2B-R1-01…R2B-R1-04) in the mock-only isolated upgrade verification tooling (`tools/migration-recovery/`). **MOCK-ONLY: no live PostgreSQL connections of any kind; no Docker commands; no production evidence generated; preserved evidence untouched.** WP2B-2 remains pending separate authorization.

### Independent-review context

Codex independently reviewed `04ff958` and **partially accepted** WP2B-1-R2B: the core evidence architecture, timestamp coverage (all 17 columns) and the encoded-password correction were accepted. Codex confirmed 140/140 regression tests, synthetic encoded+decoded credential redaction in both production dispatchers, 71 application columns / 39 synthetic records in successful upgrade evidence, and that earlier mandatory verification failures prevent repeatability and produce FAIL evidence. Those results are preserved. Four new defects were independently reproduced or identified through direct inspection; all were corrected here.

### Findings and baseline reproductions (recorded BEFORE corrections; attempt 1 each)

- **R2B-R1-01 — incorrect successful evidence.** `scenarioUpgradeAll()` computed failed checks but called `finalizePass()` unconditionally, so a saved PASS did not require zero failed checks. Baseline reproductions (new tests T1–T5 against the pre-correction code):
  - Threshold mutation during the third migration invocation → exit 1 but **saved evidence PASS** (T1 baseline: `actual: 'PASS', expected: 'FAIL'`).
  - Migration-history mutation during the third invocation → the baseline T2 (hash-only mutation) exited 0 and exposed a library fact: the installed Drizzle migrator (`drizzle-orm/pg-core/dialect.js`) decides pending migrations **solely by `created_at` ordering** (`order by created_at desc limit 1`; `Number(lastDbMigration.created_at) < migration.folderMillis`) and never compares hashes, so a hash-only mutation is a no-op for the migrator. The corrected reproduction mutates the recorded hash AND `created_at`; the defect mechanism (unconditional `finalizePass`) is identical to T1.
  - Invalid threshold immediately after 0001 → gate failure, exit 1, exactly two migration invocations; baseline FAIL evidence discarded the available failed checks (`finalizeFail` set `checks: null`; T3 baseline: `the failed checks are preserved in FAIL evidence — actual: false`).
  - No defensive finalizer invariant existed (T4 baseline: `Missing expected exception ... /invariant/`).
- **R2B-R1-02 — unsafe structured serialization.** `serializePayload()` applied `redactSensitive()` to the already-`JSON.stringify`'d document. Baseline: a single-character numeric secret produced **unparseable evidence** (S1 baseline: `SyntaxError ... "ements": [REDACTED-S"... is not valid JSON`; S4 baseline: `Expected ',' or '}' ... position 2261`) because unrestricted replacement corrupted numeric JSON tokens; a quotation-mark secret **survived JSON.parse()** (S2 baseline: `the quotation-mark secret is absent after JSON.parse() — actual: false`) because JSON escaping changed its textual form before redaction.
- **R2B-R1-03 — fragile regression invariant.** The suite asserted the ABSENCE of `tools/migration-recovery/evidence-wp2b/`; that assertion would fail after the first authorized live run creates legitimate production evidence.
- **R2B-R1-04 — target-protection overwrite.** The command wrote the fixed legacy path `evidence/wp2b-target-protection.json` (preserved, untracked); a future production execution would overwrite it. Baseline (new preservation test against the pre-correction code): the sentinel file was overwritten with fresh generated content.

### Corrective changes

- **R2B-R1-01**: `scenarioUpgradeAll()` now makes ONE consistent success/failure decision — `finalizePass` only when zero recorded checks failed; ANY failed check produces `finalizeFail` evidence (failure location `repeatability`, collected checks preserved) and a non-zero command result. `finalizePass` carries a defensive fail-closed invariant (refuses to persist PASS when supplied checks contain failures or planned stages remain unreached; the run stays RUNNING on disk). `finalizeFail` accepts and preserves collected checks; the thrown-error path preserves them too. Migration execution is never retried; an incomplete run never becomes PASS. Existing E2/E3 tests received the minimal necessary update (mark the planned stage before a direct `finalizePass`).
- **R2B-R1-02**: redaction moved to the recorded-VALUE boundary — new `sanitizeEvidenceValue()` deep-walks recorded data applying `redactSensitive()` to STRING VALUES ONLY; `serializePayload()` is now pure structural serialization. Numeric/boolean/null types, object keys, and the store's structural fields (runId, status, timestamps, stage plan) are preserved exactly; registered secrets can never survive into recorded string data. No credential rejection, no silent ignoring of registered secrets, no generalized redaction framework.
- **R2B-R1-03**: the suite invariant is now NON-MODIFICATION — recursive before/after snapshots (including nested run directories) of both production evidence locations, valid whether the root is absent (`null` sentinel) or legitimately populated. The snapshot helper itself is tested against an isolated temp directory with synthetic pre-existing evidence (detects modification, deletion and absence). Production evidence access remains read-only.
- **R2B-R1-04**: `scenarioUpgradeTargetProtection()` is configuration-validation-only — console reporting, zero filesystem mutation (the `writeEvidence` writer was removed from the upgrade runner); the 19-check rejection/positive-control matrix is unchanged. README live-run procedure corrected: command ordering (target-protection → preflight → all), filtered Docker inspection commands that never dump the credential-bearing `Config.Env`, both credential environment settings, populated targets never reset, no routine `down -v` (destructive removal requires separate explicit product-owner approval), live evidence preserved for independent review.

### Regression results (mock-only)

- `node --test tools/migration-recovery/tests/` — **151/151 PASS, exit 0** (140 preserved + 11 new in `tests/r2b-hardening.test.mjs`: T1–T5 successful-evidence decisions, S1–S4 serialization boundary, snapshot non-modification, target-protection preservation).
- `node --check` clean on all touched modules; baseline failure reproductions recorded above BEFORE corrections (attempt 1 each — no repeated unobserved mutations).
- Mock-only invariants verified after the run: `evidence-wp2b/` NOT created (`Test-Path` → False); preserved `evidence/` still exactly 4 files with unchanged timestamps; no Docker, container, network, database or volume interaction; all temporary evidence roots cleaned up by the tests.

### Limitations / remaining

- Mock-only: corrections are verified against the production code paths with the mocked client; real PostgreSQL 16 behavior and genuine live evidence generation remain for the authorized WP2B-2 run.
- The installed Drizzle migrator's `created_at`-only pending detection is an observation about the installed library (recorded for WP2B-2 interpretation); no dependency change was made.
- `.gitignore` rule for `tools/migration-recovery/evidence-wp2b/` remains deferred (outside this assignment's permitted scope).
- WP2B-1-R2B-R1 is **not** independently approved; this record documents self-verification only.

### Status

WP2B-1-R2B-R1 **complete, pending independent review**. WP2B-2 (live upgrade run) remains pending separate authorization.

---

## Stage 2A.1B-WP2B-2 — LIVE Isolated PostgreSQL Upgrade Verification

**Date:** 2026-12-17 · **Branch:** `stage-2a-maintenance-inventory` · **Base HEAD:** `251ccc2`
**Scope:** Controlled execution of the approved WP2B upgrade verification workflow against ONE new isolated target. Verification only: no application code, migration SQL, journals, snapshots, runner implementations, tests, Compose files, dependencies or lockfiles were modified. No push/merge/reset/clean performed.

### Independent review context

Codex independently reviewed `251ccc2` (WP2B-1-R2B-R1) and approved progression to WP2B-2: 151/151 regression tests, target protection 19/19, both approved migration hashes, all seventeen timestamp columns covered, healthy simulated upgrade (exit 0/PASS), repeatability-mutation (exit 1/FAIL), hash-only history mutation (exit 1/FAIL) and verification-gate failure (exit 1/FAIL, exactly two migration invocations) all confirmed.

### Authorized target and isolation (verified before any mutation)

- Compose project `hearth-migration-upgrade-test`, service `migration-upgrade-test`, container `hearth-migration-upgrade-test` (id `11a2cb3fbc276727bde5c77513dff1d4e6e3e491646006c6e9145917a54aa238`), image `postgres:16-alpine` (`sha256:32d89e53fae4fdd5b1dfc4d5b3bab30ddc63bc11828467ac89f80e4fcb9ae585`), PostgreSQL 16.16.
- Published port exactly `127.0.0.1:5435 -> 5432/tcp`; no additional public bindings; filtered inspection only (never dumped `Config.Env`).
- Fresh dedicated anonymous volume `fc6ad06e266e…` (created 2026-12-17T16:56:03Z) and dedicated network `hearth-migration-upgrade-test_default`. Protected targets (5432 dev, 5433 test, 5434 WP2A) were neither contacted via SQL, modified, stopped nor removed.
- Pre-mutation preconditions: SHA-256 hashes of `0000_mean_spectrum.sql` and `0001_additive_stage2a.sql` matched the approved values (`7191e76b…e55a37`, `49f21b66…a38`); isolated journal contained exactly two strictly-increasing entries (1797448172558, 1797457735859); 151/151 pre-run mock tests; target protection 19/19 exit 0 with zero filesystem mutation; port 5435 free; no pre-existing project/container/volume/network conflicts.
### Credential handling

- Fresh cryptographically random 32-byte secret (64 hexadecimal characters) generated in-process via `RandomNumberGenerator`; both required environment variables set in the same controlled execution environment; credential never printed, committed, or written to any repository file; no machine/user-level environment changes.
- Operational note (deviation, recorded): each terminal invocation is a separate process, so process-local environment variables did not persist between invocations. For subsequent steps the credential was re-derived in-process by a filtered extraction of the container's `POSTGRES_PASSWORD` (value never displayed). The disposable credential exists only inside the container environment.
- Deferred technical debt (observation A): single-character passwords can redact ordinary matching characters in recorded string values, including migration hashes. This live run used a 64-hex-character password; the persisted migration hashes were independently verified against the approved source artifacts (evidence + psql). Redaction redesign is out of scope for WP2B-2.

### Executed commands (credentials omitted)

```powershell
node --test tools/migration-recovery/tests/                       # 151/151 PASS (pre-run baseline)
node tools/migration-recovery/run-upgrade-verification.mjs target-protection  # 19/19, exit 0
docker compose -p hearth-migration-upgrade-test -f docker-compose.migration-upgrade-test.yml up -d --wait migration-upgrade-test
node tools/migration-recovery/run-upgrade-verification.mjs preflight          # 5/5, exit 0
node tools/migration-recovery/run-upgrade-verification.mjs all                # 134 passed, 0 failed, PASS, exit 0 (executed ONCE)
node --test tools/migration-recovery/tests/                       # 151/151 PASS (post-run; evidence hashes unchanged)
```

### Observed live results

- Identity: database `hearth_migration_upgrade_test`, user `hearth_upgrade_test`, container-internal server port 5432, PostgreSQL 16.16; database empty before the run (populated targets are refused, never reset).
- Fixture counts (39 total): households 2, locations 6, products 5, stock_movements 9, stock_balances 5, recurring_tasks 3, task_occurrences 5, shopping_lines 3, purchase_receipts 1.
- Migration history: baseline phase exactly 1 entry (0000); upgraded 2 entries (0000, 0001) with correct ordering; repeatability history identical. Recorded hashes equal the approved SHA-256 values; independently re-verified via read-only in-container psql.
- Legacy preservation: before/after identical across all nine tables (independently confirmed from the persisted evidence JSON in addition to the runner's checks).
- Additive defaults on existing rows: `interval_days` 1, `start_mode` 'date', `start_date` NULL, `supply_quantity` 1, `threshold` 0, supply product/location NULL; all five `task_occurrences.household_id` remain SQL NULL (no backfill); ownership derivation resolves both synthetic households via the task join (reversal-safe, fixture-derived expectations).
- Catalog: 9 tables / 71 columns / 16 foreign keys / 23 indexes; legacy `frequency` remains varchar(50); occurrence `household_id` nullable without default; no premature occurrence household FK; index-to-table associations verified.
- Repeatability: `dataUnchanged` true, `schemaUnchanged` true, history identical before/after the third invocation.
- Evidence integrity: zero `REDACTED` markers; the only 64-hex strings in the document are the two approved migration hashes; no credentials; complete JSON parses.
- Independent psql cross-check (read-only, authorized target only): identity, history hashes/timestamps, counts, occurrence NULL `household_id` = 5, orphan occurrences = 0, per-product balance/movement reconciliation (4+1=5, 3=3, 2=2, 0=0). `inet_server_port()` correctly returns NULL over a Unix socket connection; the TCP 5435→5432 mapping was verified via filtered docker inspect and the runner's TCP-based identity checks. No failure cases were deliberately induced against the live database.

### Documentation and repository scope

- README Compose port command service-name correction (`postgres` → `migration-upgrade-test`) — observation B.
- Narrow `.gitignore` rule added: `/tools/migration-recovery/evidence-wp2b/` (existing content preserved).
- Documentation updated: `PROJECT_STATE.md`, `docs/tickets.md`, `tools/migration-recovery/README.md`.
- Generated live evidence remains untracked (ignored); preserved `evidence/` files untouched (byte-identical before/after post-run tests).
- Pre-existing outstanding working-tree paths (AGENTS.md, packages/db/migrations/meta/_journal.json, docker-compose.migration-test.yml, tools/migration-recovery/evidence/) preserved and not staged.

### Status

- Evidence preserved: `tools/migration-recovery/evidence-wp2b/2026-12-17T16-57-10-412Z-c15e489bd248/evidence.json` (status PASS).
- Container `hearth-migration-upgrade-test` left running with its database and anonymous volume preserved for Codex independent review. No teardown, deletion, reset or `docker compose down` performed; destructive removal requires separate explicit product-owner approval.
- WP2B-2 is **not** independently approved; this record documents self-verification only. WP3 not begun.
---

## Stage 2A.1B-WP3A — Isolated candidate custom migration 0002: task_occurrences household ownership backfill

**Date:** 2026-12-17 · **Branch:** `stage-2a-maintenance-inventory` · **Base HEAD:** `7dd8e63`
**Scope:** Isolated generation + static verification of candidate data-backfill migration 0002 only. **No live database was contacted; no Docker command was run; no migration was executed.** Active application files, active schema, active journal, dependencies and lockfiles untouched.

### Independent review context

WP2B-2 (live isolated upgrade verification) was approved by Codex independent review (approval communicated by Robert, 2026-12-17). WP3A itself is NOT independently approved; this record documents self-verification only.

### What was built

- `tools/migration-recovery/wp3/` — isolated generation workspace: byte-identical copies of the approved 0000/0001 SQL + snapshots + journal, plus isolated `drizzle.config.ts` (schema `../schema.ts`, out `./migrations`, dialect postgresql, no `dbCredentials`).
- Candidate generated with installed Drizzle Kit 0.31.11 via the supported `generate --custom` mechanism (`--name backfill_task_occurrence_households`); the empty stub was replaced with hand-authored SQL.
- `tools/migration-recovery/tests/wp3-candidate.test.mjs` — 12 focused regression tests (no DB, no Docker).

### Candidate 0002 (data backfill only)

Four breakpoint-separated statements: (1) `LOCK TABLE "recurring_tasks" IN SHARE MODE, "task_occurrences" IN SHARE ROW EXCLUSIVE MODE`; (2) prerequisite DO block aborting on orphan occurrences / NULL task households / missing households / conflicting non-null ownership; (3) backfill updating ONLY NULL-household rows via `task_id -> recurring_tasks.id -> household_id` with transaction-local `set_config` bookkeeping; (4) postcondition DO block (no NULLs, no mismatches, no orphans, no invalid authoritative, populated count identity). No schema changes; NOT NULL enforcement and occurrence household FK deferred to WP4. No BEGIN/COMMIT — the installed Drizzle migrator (`PgDialect.migrate`, drizzle-orm 0.45.4) executes all pending statements plus the history INSERT in ONE session transaction; any RAISE EXCEPTION rolls back the whole migration.

### Hashes and metadata

- Candidate 0002 SQL SHA-256: `530575fb8309e11fcb112b7cb9ec9c2b93600c4699d03c67860db4692ea32a8e`
- Journal: entries idx 0/1 preserved deep-equal to the approved journal; candidate idx 2, when 1797527721411, breakpoints true.
- Snapshot 0002: id `9ee10fc6-8026-48a7-99b4-4bf06756d0bb`, prevId `48e264db-7651-4fd3-a2a5-0175a3e15212` (= 0001 id); `tables` deep-equal to 0001 (data-only migration produces no structural diff).
- Approved artifact hashes re-verified unchanged: 0000 `7191e76b…e55a37`, 0001 `49f21b66…0760a38`, snapshots `5694f7a2…da56363` / `fe9a6a08…7a86cb`, WP2B live evidence `edc2d65f…db485c` (status PASS). Approved WP2 migration directory verified untouched after all runs.

### Windows / Drizzle Kit path findings (empirical)

- `--schema` with Windows backslashes fails glob resolution; forward-slash paths work.
- An absolute `--out` outside the project root is path-joined under the discovered project root and fails (`ENOENT`); `prepareAndMigratePg` swallows the error (exit 0, error only on stderr). The regression suite uses a repo-root temp directory with relative `--out ./migrations` for the second-generation check.

### Regression results

`node --test tools/migration-recovery/tests/` — **163/163 PASS, exit 0** (151 preserved + 12 new).

### Status

- WP2B-2 approved by Codex independent review (approval communicated by Robert).
- WP3A candidate is prepared and statically verified only; NOT independently approved. No live execution. WP3B (live verification of the full chain incl. 0002 against an isolated target) requires separate authorization; it was NOT started.

> **Update (WP3A-R1):** Codex independently reviewed `d32148e` and partially accepted WP3A (workspace architecture, predecessor integrity, journal ordering, snapshot relationship, data-only equality, ownership derivation, NULL-only UPDATE, conflict protection, transaction architecture all accepted). One blocking defect WP3A-R1-01 (invalid mixed-mode comma-separated `LOCK TABLE` syntax) was corrected in WP3A-R1 — see the WP3A-R1 section below. The historical candidate hash `530575fb…32a8e` above records the original invalid-syntax candidate; the corrected hash is `10df8433…73495`.

---

## Stage 2A.1B-WP3A-R1 — Correct PostgreSQL locking syntax in candidate 0002

**Date:** 2026-12-17 · **Branch:** `stage-2a-maintenance-inventory` · **Base HEAD:** `d32148e`
**Scope:** SQL-only correction of the isolated candidate 0002 locking statement. **No live database contacted; no Docker commands; no migration executed; no dependency, journal, snapshot or predecessor changes; no active application files touched.**

### Independent review finding (WP3A-R1-01)

Codex independently reviewed `d32148e`: WP3A partially accepted. One blocking defect — candidate 0002 line 50 `LOCK TABLE "recurring_tasks" IN SHARE MODE, "task_occurrences" IN SHARE ROW EXCLUSIVE MODE;` is invalid PostgreSQL 16 syntax: PostgreSQL allows a comma-separated table list with ONE lock mode applying to that whole list; different lock modes require separate LOCK statements (https://www.postgresql.org/docs/16/sql-lock.html). The regression test had asserted the invalid string, so passing tests did not establish SQL validity. New independently identified defect; first repair attempt under the two-attempt policy.

### Correction

- Invalid combined statement split into two statements, preserving acquisition order: (1) `LOCK TABLE "recurring_tasks" IN SHARE MODE;` (2) `LOCK TABLE "task_occurrences" IN SHARE ROW EXCLUSIVE MODE;` → five breakpoint-separated executable statements (two locks; prerequisite DO; backfill DO; postcondition DO). Lock strength, ownership derivation, prerequisite/UPDATE/bookkeeping/postcondition semantics unchanged; no BEGIN/COMMIT; explanatory comments updated.
- Candidate 0002 SQL SHA-256: original (invalid syntax, historical) `530575fb8309e11fcb112b7cb9ec9c2b93600c4699d03c67860db4692ea32a8e` → corrected `10df8433367c2d67aa45202e120d76725541c845e154c5aa1135c6f457d73495`. Candidate journal, snapshots, predecessor copies, approved WP2 migrations and active application files untouched. Approved 0000/0001 hashes and the WP2B live-evidence hash (`edc2d65f…db485c`, status PASS) re-verified unchanged.

### Regression results

`node --test tools/migration-recovery/tests/wp3-candidate.test.mjs` — 14/14 PASS (12 preserved + 2 new: per-statement lock validation; negative control proving the old mixed-mode comma-separated syntax fails the corrected validation). Complete suite `node --test tools/migration-recovery/tests/` — **165/165 PASS, exit 0** (151 preserved + 14). Installed `readMigrationFiles` verified to expose five candidate statements in order (lock, lock, prerequisite DO, backfill DO, postcondition DO). Static pattern validation is focused, not a general SQL parser; it does not prove the whole file is executable — that remains a WP3B live-verification requirement.

### WP3B plan clarification (Stage 1 constraints)

Under the actual Stage 1 schema some prerequisite failure modes may already be prevented: orphan occurrences and missing household relationships by `task_occurrences_task_id_recurring_tasks_id_fk` / `recurring_tasks_household_id_households_id_fk`, and a NULL authoritative task household by `recurring_tasks.household_id NOT NULL`. Where an invalid state cannot exist under the actual schema, WP3B must verify and document the enforcing constraint; it must NOT weaken, disable or drop constraints to manufacture invalid records. The conflicting non-null occurrence household scenario remains independently testable before WP4 (`task_occurrences.household_id` is nullable and unconstrained until WP4) and must still be covered.

### Status

- WP3A-R1 correction complete and statically verified; NOT independently approved; awaits Codex independent re-review. No live execution. WP3B not started; requires separate authorization.
---

## Stage 2A.1B-WP3B — LIVE verification of the isolated household ownership backfill (executed)

**Date:** 2026-12-17 · **Branch:** `stage-2a-maintenance-inventory` · **Base HEAD:** `e225726`
**Scope:** Live verification of candidate `0002_backfill_task_occurrence_households` (data-only backfill of `task_occurrences.household_id`) against ONE new isolated PostgreSQL 16 target on loopback port 5436: rollback-controlled scenarios A–G, concurrency lock verification, permanent application, repeatability, run-scoped evidence and a local commit. No active application schema/migrations touched; no dependency changes; protected targets 5432/5433/5434/5435 untouched; no deletion/reset/teardown.

### Authorized target and isolation (verified before any mutation)

- Compose project `hearth-migration-backfill-test` (`docker-compose.migration-backfill-test.yml`): explicit project name, `postgres:16-alpine`, loopback-only `127.0.0.1:5436 -> 5432/tcp`, credentials exclusively via mandatory `HEARTH_MIGRATION_BACKFILL_TEST_PASSWORD` (`:?` fail-fast, no fallback), healthcheck.
- Target identity: database `hearth_migration_backfill_test`, user `hearth_backfill_test`, PostgreSQL 16.16; fresh anonymous volume; dedicated network `hearth-migration-backfill-test_default`; filtered inspection only (never dumped `Config.Env`).
- Pre-mutation preconditions: approved artifact hashes matched (`0000` = `7191e76b…e55a37`, `0001` = `49f21b66…0760a38`, candidate `0002` = `10df8433…73495`); isolated journal `when` values strictly increasing (1797448172558 < 1797457735859 < 1797527721411); WP2B live-evidence SHA-256 `edc2d65f…db485c` re-verified; port 5436 free; no pre-existing project/container/volume.

### Credential handling

- Fresh cryptographically random 32-byte (64-hex) password generated in-process. Environment variables do not persist between terminal invocations, so the secret was generated and consumed within single controlled processes; the runner registers encoded and decoded-once credential variants in the redactor, and zero credential material appears in recorded evidence. The credential exists only inside the container environment.
- Post-run verification re-derived the credential by filtered extraction of the container's `POSTGRES_PASSWORD` (value never displayed), mirroring the WP2B-2 pattern.

### Tooling created

- `tools/migration-recovery/wp3/backfill-target-guard.mjs` — fail-closed configuration validation: exactly `127.0.0.1:5436`, database `hearth_migration_backfill_test`, user `hearth_backfill_test`, non-empty password, no query params/fragments; rejects non-loopback hosts and every other port/user/database (cross-guard rejections regression-tested). Validation only — never connects.
- `tools/migration-recovery/wp3/run-backfill-verification.mjs` — runner with subcommands `target-protection` (26-check rejection matrix, config-validation only, zero filesystem mutation), `preflight` (read-only identity + mandatory empty-database guard), `all`. Mandatory identity/empty-database/history preconditions on one dedicated physical client; approved-hash + WP2B-evidence verification; predecessor-only (0000+0001) migration via the installed Drizzle migrator; scenarios A–G; concurrency lock exercise (SQLSTATE 55P03); permanent 0002 application with column-level before/after diff; catalog structural invariance; repeatability; `VerificationGateError` gate; run-scoped evidence (`Wp3EvidenceRun`, dedicated `evidence-wp3/` root).
- `docker-compose.migration-backfill-test.yml` — isolated target definition (loopback-only 5436).
- `tools/migration-recovery/tests/wp3-backfill.test.mjs` — 19 mocked regression tests; complete focused suite 184/184 PASS (165 preserved + 19).
- `.gitignore` — narrow rule `/tools/migration-recovery/evidence-wp3/`.

### Live results (executed once)

- Pre-run: 184/184 regression tests; target protection 26/26 PASS (exit 0, zero filesystem mutation); port 5436 free; no project/container/volume conflicts.
- `all`: **247 checks passed, 0 failed, RESULT: PASS, exit 0**; all 11 planned stages reached; stderr empty; evidence `tools/migration-recovery/evidence-wp3/2026-12-17T19-57-46-314Z-af449649bf32/evidence.json` (status PASS; 247 recorded checks).
- Scenarios (rollback-controlled; each restores the complete 71-column baseline and the two-entry history):
  - A (empty occurrence dataset): success; updated=0, pre_populated=0; occurrence count unchanged (no records deleted to manufacture emptiness).
  - B (all five unresolved): updated=5, pre_populated=0; expected three/two household distribution; rollback restored the five NULL values.
  - C (mixed existing ownership): updated=3, pre_populated=2; pre-populated matching ownership counted, not rewritten.
  - D (all occurrences already correct): updated=0, pre_populated=5; no unnecessary rewrites.
  - E (conflicting non-null ownership): prerequisite block raised the specific ownership-conflict exception (SQLSTATE P0001); no silent repair; history stayed at two entries.
  - F (rollback after successful update): ownership changed inside the transaction (updated=5); explicit rollback restored the complete original dataset — ownership changes are transactional.
  - G (existing constraints): read-only catalog inspection documented the enforcing Stage 1 constraints (`task_occurrences`→`recurring_tasks` FK prevents orphans; `recurring_tasks`→`households` FK prevents missing authoritative households; `recurring_tasks.household_id` NOT NULL prevents NULL authoritative households). No constraint was disabled, removed or weakened; impossible states documented, not manufactured.
- Concurrency locks: connection A held the two actual candidate LOCK statements; connection B (independently identity-validated) read successfully while writes to both locked tables were blocked under bounded `lock_timeout` with the expected SQLSTATE 55P03; locks released via rollback; baseline unchanged.
- Permanent phase: candidate 0002 applied via the installed Drizzle migrator; history 3 entries with approved hashes; all five occurrences acquired authoritative ownership; column-level before/after diff confined to `task_occurrences.household_id`; catalog structural invariance verified; repeatability: second `migrate()` run applied nothing (data/schema/history identical).

### Post-run behavior (fail-closed contract confirmed)

- The target is now populated by design. Post-run `preflight` correctly REFUSES it: identity checks 4/4 pass, the mandatory empty-database guard fails closed (exit 1) — populated targets are never reset. This is the intended protection, not a regression.
- Post-run regression: 184/184 PASS, exit 0; preserved evidence locations untouched.

### Preservation

- Container `hearth-migration-backfill-test` left running (healthy) with database and anonymous volume preserved for Codex independent review; no teardown, deletion, reset or `down` performed; destructive removal requires separate explicit product-owner approval.
- Evidence preserved at `tools/migration-recovery/evidence-wp3/2026-12-17T19-57-46-314Z-af449649bf32/evidence.json` (gitignored root).

### Status

- WP3B live verification PASS (self-verified); NOT independently approved; awaits Codex independent review. WP4 (final constraints: `task_occurrences.household_id` NOT NULL + occurrence household FK) remains pending separate authorization.
---

## Stage 2A.1B-WP4A — Occurrence integrity constraints (isolated candidate)

**Date:** 2026-12-18 · **Branch:** `stage-2a-maintenance-inventory` · **Base HEAD:** `1e732e1`
**Scope:** Isolated generation and static verification of candidate `0003_occurrence_integrity` only. **No live database contacted; no Docker command run; no migration executed; no dependency, journal, snapshot or predecessor changes; no active application files touched.**

### Independent review context

Robert paused automation on 2026-12-18 and delivered a manual handoff recording the WP3B review. WP4A was NOT approved at handoff. This record documents self-verification only. No WP4B authorization exists. The `verify.mjs` independent-assertion script referenced in the handoff does not exist anywhere in the workspace; per Robert's direction it was dropped and `tools/migration-recovery/wp4/integrity.test.mjs` is the single static test surface for WP4A.

### Defects recorded

**WP4A-R1-01 — generated migration dependency defect (artifact; not merely a test defect).** Drizzle Kit 0.31.11 generated `0003_occurrence_integrity.sql` with the required unique constraint `recurring_tasks_id_household_uq` on `recurring_tasks(id, household_id)` LAST. PostgreSQL requires a unique constraint covering the referenced columns to exist before a foreign key may reference them, so statement 3 (`occurrences_task_household_fk` referencing `recurring_tasks(id, household_id)`) cannot execute before statement 4 creates that constraint. Expected behaviour: a generated file that applies in order. Actual behaviour: the generated order is not applicable. Minimal reproduction: apply the generated file in order to a database at the 0002 state. **Evidence status: DERIVED statically from the documented PostgreSQL foreign-key requirement — the runtime failure was NOT observed, because no database is authorized for WP4A.** Repair: manual reorder to 4, 1, 2, 3 (one targeted fix). Attempt 1 of 2.

**WP4A-R1-02 — latent test defect (masking).** `integrity.test.mjs` asserted a `UNIQUE` regex that mandates a space after `UNIQUE`; the generator emits `UNIQUE("id","household_id")` with no space. The assertion was unreachable before WP4A-R1-01 was repaired, because the test aborted earlier at the statement-order assertion. Corrected to a whitespace-tolerant pattern. Separately reproducible; recorded independently. Attempt 1 of 2.

**Test expectation corrected (not an artifact defect).** The journal tag expectation was `'occurrence_integrity'`; the generated journal tag is `'0003_occurrence_integrity'`, consistent with the wp3 convention that the tag mirrors the SQL filename stem. The generated journal is authoritative and was preserved unchanged.

### Correction applied

- `tools/migration-recovery/wp4/migrations/0003_occurrence_integrity.sql` reordered from 1,2,3,4 to **4, 1, 2, 3**. No statement added, removed or edited; the statement multiset was proven identical by hash; all three `--> statement-breakpoint` separators retained (four statements, three markers); LF endings and the absent trailing newline preserved; byte length unchanged at 651.
  - SHA-256 `20ee514a948d6591d00c0e4ac4e13e25fbb5f2050b46d6a5be0065efc7d56b16` -> `1e5d7d8fad4c50b10fe84136b592f7c066a35dc692e1e22fc2dba478d4de3756`
- `tools/migration-recovery/wp4/schema.ts` — replaced the misleading comment claiming that declaration order controls generated SQL order.
- `tools/migration-recovery/wp4/README.md` — corrected the same claim and added a "Manual reorder" section recording both hashes and the dependency rationale.
- `tools/migration-recovery/wp4/integrity.test.mjs` — tag expectation corrected; dual count assertions (four statements / three markers); exact four-statement order assertions including referenced columns and referential actions; snapshot `id`/`prevId` chain; real Drizzle Kit fields (`columns`, `nullsNotDistinct`, `tableFrom`/`tableTo`/`columnsFrom`/`columnsTo`, `onDelete`/`onUpdate`); strictly ascending journal `when`; preserved-cascade checks. Five test blocks retained.

### Preservation (verified after all edits)

- Predecessor SQL unchanged: `0000` = `7191e76b…`, `0001` = `49f21b66…`, `0002` = `10df8433…` (full values re-verified, identical to the approved WP3A-R1 candidate).
- Metadata unchanged: `_journal.json` = `783b0d08…`; snapshots `0000` = `5694f7a2…`, `0001` = `fe9a6a08…`, `0002` = `c4c3080a…`, `0003` = `47255424…`.

### Regression results

- `node --test tools/migration-recovery/wp4/integrity.test.mjs` — **5/5 PASS, exit 0** (3/5 on disk at handoff: the journal-tag expectation and the statement-order assertion).
- `node --test tools/migration-recovery/tests/` — **184/184 PASS, exit 0** (unchanged baseline).
- Negative checks prepared but NOT run, per handoff. No live database, no Docker, no migration executed.

### Status

- WP4A candidate prepared and statically verified; NOT independently approved. No live execution. WP4B (delete-behaviour verification of the new FKs) requires separate authorization and was NOT started.
---

## Stage 2A.1B-WP4B-1B — Occurrence-integrity verification runner (mock-only)

**Date:** 2026-12-18 · **Branch:** `stage-2a-maintenance-inventory` · **Base HEAD:** `96226fb` (WP4B-1A-R1)
**Scope:** WP4B-1B = verification runner, scenario implementation, catalog comparisons, evidence handling and mocked regression tests ONLY. **No live database was contacted; no Docker command was run; no migration was executed against a real database; no dependency changes; approved migration SQL is unchanged.** NO live verification is claimed.

### What was built

- `tools/migration-recovery/wp4/run-integrity-verification.mjs` — verification runner (`target-protection` / `preflight` / `all`; exit codes 0 success / 1 failed recorded checks / 2 invalid command, mirroring the WP2A/WP2B runners). Fail-closed mandatory preconditions (server identity, approved-assembly SHA-256 verification, fixture integrity, scenario-UUID validation) throw `MandatoryPreconditionError` BEFORE any migration invocation; the scenario stage stops at the first failed scenario/rollback failure; a saved PASS is finalized only after every planned phase completes with zero failed recorded checks. Injectable seams (`configureSeams`/`resetSeams`) preserve production defaults (real installed `drizzle-orm/node-postgres/migrator`, real pool factory, `wp4/evidence-wp4/` evidence root). No import-time side effects (child-process purity test).
- `tools/migration-recovery/wp4/integrity-scenarios.mjs` — occurrence-integrity scenarios A–L, each executed in an isolated rolled-back transaction so every scenario observes fixture state. `classifyPgError`/`matchExpectedViolation` require the exact SQLSTATE AND composite-FK constraint identity (a bare SQLSTATE is never sufficient evidence); an unexpected outcome is recorded as a FAILURE — observation alone never constitutes success.
- `tools/migration-recovery/wp4/integrity-catalog.mjs` — expected WP4 catalog shape (composite FKs, explicit indexes, pkey columns, `household_id` nullability) for source-vs-target comparison of type/nullability/defaults, composite-FK column ordering and referential actions, not mere counts.
- `tools/migration-recovery/tests/wp4-integrity-verification.test.mjs` — 25 mocked regression tests (Node built-ins only) exercising the REAL runner, guards and approved migration SQL through the installed Drizzle migrator against a constraint-emulating mocked client: import-time purity/export surface, guard rejection matrix + cross-guard rejection, error classification, mandatory-precondition gating (migration provably never invoked), fail-closed scenario stop, CLI exit codes 0/1/2, evidence suppression + PASS/FAIL finalization, secret-free console/evidence.
- `.gitignore` — narrow rule `/tools/migration-recovery/wp4/evidence-wp4/` (the runner's evidence root; never created by mock-only tests).
- Docs updated: `docs/tickets.md`, `tools/migration-recovery/wp4/README.md`, `tools/migration-recovery/wp4/PREFLIGHT-NOTES.md`.

### Scenario H precondition correction

Scenario H (parent-task ownership reassignment rejected by `occurrences_task_household_fk`) had a precondition expecting THREE occurrences under `TASK.A_FILTER`. The pinned fixture carries exactly TWO (`OCC.A_FILTER_DONE`, `OCC.A_FILTER_PENDING`). Corrected to two in `integrity-scenarios.mjs`. Scenarios run in isolated rolled-back transactions, so each observes fixture state rather than any earlier scenario's insertion.

### Regression results (mock-only)

- `node --test tools/migration-recovery/tests/` — **327/327 PASS, exit 0** (302 preserved + 25 new in `tests/wp4-integrity-verification.test.mjs`).
- `node --test tools/migration-recovery/wp4/integrity.test.mjs` — **5/5 PASS, exit 0**.
- Approved migration SQL unchanged (tracked wp4 migration artifacts clean; pinned-hash preflight tests pass). No live database, no Docker, no dependency changes, no evidence writes from tests.

### Status

- WP4B-1B complete (self-verified; mock-only); NOT independently approved. NO live verification is claimed. WP4B-2 (live PostgreSQL verification against the proposed 5437 target) requires separate authorization and was NOT started.
