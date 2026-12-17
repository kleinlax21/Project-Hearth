/**
 * Stage 2A.1B-WP2B-1-R2B — Run-scoped upgrade evidence store.
 *
 * Purpose: every `all` upgrade verification run gets its OWN uniquely named
 * directory under the dedicated WP2B evidence root
 * (tools/migration-recovery/evidence-wp2b/ by default). Previous runs are
 * NEVER overwritten: run directories are created exclusively (wx flag) and
 * a failed or interrupted run can never replace, or masquerade as, a
 * successful one.
 *
 * Lifecycle (fail-closed):
 *   1. createUpgradeEvidenceRun(root) — creates the unique run directory and
 *      persists an initial status=RUNNING evidence.json BEFORE any live
 *      mutation. If this cannot succeed the caller must fail closed before
 *      starting migration (the runner throws before any pool/client use).
 *   2. record(section, data) — merges an evidence section and persists it
 *      immediately (atomic temp-file + rename), so an interrupted run leaves
 *      real, inspectable progress on disk with status=RUNNING.
 *   3. finalizePass(...) — sets status=PASS only after all phases complete.
 *   4. finalizeFail(...) — sets status=FAIL with a sanitized failure stage
 *      and reason (passed through safe-report redaction).
 *
 * A run that is never finalized remains status=RUNNING — it can never be
 * mistaken for PASS. Evidence JSON is human-inspectable; every persisted
 * serialization additionally passes through redactSensitive as defence in
 * depth. No external dependencies; no database; no elaborate framework.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { redactSensitive } from './safe-report.mjs';

export const EVIDENCE_SCHEMA_VERSION = 1;

function serializePayload(payload) {
  // Defence in depth: registered secrets (encoded AND decoded credential
  // forms) can never survive into the persisted evidence file.
  return `${redactSensitive(JSON.stringify(payload, null, 2))}\n`;
}

function persistAtomic(runDir, payload) {
  const target = path.join(runDir, 'evidence.json');
  const tmp = path.join(runDir, `evidence.json.tmp-${process.pid}`);
  fs.writeFileSync(tmp, serializePayload(payload), 'utf8');
  fs.renameSync(tmp, target);
}

export class UpgradeEvidenceRun {
  constructor(rootDir, runId) {
    this.rootDir = rootDir;
    this.runId = runId;
    this.runDir = path.join(rootDir, runId);
    this.payload = {
      evidenceSchemaVersion: EVIDENCE_SCHEMA_VERSION,
      status: 'RUNNING',
      runId,
      command: 'upgrade-all',
      startedAt: new Date().toISOString(),
      completedAt: null,
      target: null,
      sections: {},
      stagePlan: [],
      stagesReached: [],
      currentStage: null,
      outcome: null,
    };
    // Collision-safe exclusive creation of the run directory.
    fs.mkdirSync(rootDir, { recursive: true });
    fs.mkdirSync(this.runDir, { flag: 'wx' });
    persistAtomic(this.runDir, this.payload);
  }

  /**
   * Create a run with a unique, sortable identifier. Retries on the
   * (astronomically unlikely) EEXIST collision; any other error propagates
   * so the caller can fail closed BEFORE live mutation.
   */
  static create(rootDir) {
    let lastError = null;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const runId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomBytes(6).toString('hex')}`;
      try {
        return new UpgradeEvidenceRun(rootDir, runId);
      } catch (err) {
        if (err && err.code === 'EEXIST') {
          lastError = err;
          continue;
        }
        throw err;
      }
    }
    throw lastError;
  }

  get status() {
    return this.payload.status;
  }

  /** Declare the ordered verification stage plan (runner-specific). */
  planStages(stages) {
    this.payload.stagePlan = [...stages];
    persistAtomic(this.runDir, this.payload);
  }

  /** Record progress through the stage plan (interrupted runs stay RUNNING). */
  markStage(stage) {
    if (!this.payload.stagesReached.includes(stage)) {
      this.payload.stagesReached.push(stage);
    }
    this.payload.currentStage = stage;
    persistAtomic(this.runDir, this.payload);
  }

  /** Record an evidence section (persisted immediately). */
  record(section, data) {
    this.payload.sections[section] = data;
    persistAtomic(this.runDir, this.payload);
  }

  /** Finalize a VERIFIED successful run. Only this sets status=PASS. */
  finalizePass({ target, checks, notes } = {}) {
    this.payload.status = 'PASS';
    this.payload.completedAt = new Date().toISOString();
    if (target !== undefined) this.payload.target = target;
    this.payload.outcome = {
      result: 'PASS',
      failure: null,
      checks: checks ?? null,
      notes: notes ?? null,
      unreachedPhases: this.payload.stagePlan.filter(
        (s) => !this.payload.stagesReached.includes(s),
      ),
    };
    persistAtomic(this.runDir, this.payload);
  }

  /** Finalize a sanitized failure state. Never produces PASS. */
  finalizeFail({ target, reason, errorName } = {}) {
    this.payload.status = 'FAIL';
    this.payload.completedAt = new Date().toISOString();
    if (target !== undefined) this.payload.target = target;
    this.payload.outcome = {
      result: 'FAIL',
      failure: {
        stage: this.payload.currentStage,
        errorName: errorName ?? null,
        reason: reason ?? null,
      },
      checks: null,
      notes: null,
      unreachedPhases: this.payload.stagePlan.filter(
        (s) => !this.payload.stagesReached.includes(s),
      ),
    };
    persistAtomic(this.runDir, this.payload);
  }
}

/**
 * Create the run-scoped evidence store for an upgrade verification run.
 * Returns null when rootDir is falsy (evidence suppressed for mocked tests).
 * Throws when the run location cannot be initialized — the caller MUST then
 * fail closed before any live mutation.
 */
export function createUpgradeEvidenceRun(rootDir) {
  if (!rootDir) return null;
  return UpgradeEvidenceRun.create(rootDir);
}