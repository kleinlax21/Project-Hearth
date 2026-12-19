/**
 * Stage 2A.1B-WP4B-1B — WP4 occurrence-integrity scenarios A–L.
 *
 * Every scenario establishes its own controlled preconditions, runs inside an
 * isolated transaction managed by executeScenario() and is followed by a
 * guaranteed ROLLBACK plus a complete application-state restoration
 * verification. Deterministic synthetic UUIDs (SCEN below) are used for every
 * scenario-created row; all of them are validated against the canonical
 * fixtures UUID pattern before any scenario executes.
 *
 * Expected-failure semantics (assignment section 11):
 *   - the EXACT operation expected to fail is isolated;
 *   - a wrong SQLSTATE, a wrong deterministic constraint, an unexpected
 *     success or a setup failure are all recorded as scenario FAILURE —
 *     never as success;
 *   - a failed ROLLBACK compromises the transaction/client: executeScenario
 *     reports it and the runner stops further mutations;
 *   - mocks prove the verification LOGIC only; actual PostgreSQL constraint
 *     behaviour is verified during the separately authorized WP4B-2 live run.
 *
 * This module never connects on its own, never reads process.env and has no
 * import-time side effects.
 */
import { redactSensitive } from '../safe-report.mjs';
import { captureAllRows } from '../run-upgrade-verification.mjs';
import { compareApplicationState } from './integrity-catalog.mjs';
import {
  EXPECTED_OCCURRENCE_OWNERSHIP,
  EXPECTED_OCCURRENCE_IDS,
  HOUSEHOLD_A,
  HOUSEHOLD_B,
  OCC,
  TASK,
  UUID_PATTERN,
} from '../fixtures.mjs';

// ---------------------------------------------------------------------------
// Deterministic synthetic scenario identifiers (canonical 8-4-4-4-12 hex)
// ---------------------------------------------------------------------------

export const SCEN = Object.freeze({
  // task_occurrences rows created/expected by scenarios A, B, C, D, G, L.
  OCC_A: '99999999-0001-4000-8000-0000000000a1',
  OCC_B: '99999999-0001-4000-8000-0000000000a2',
  OCC_C: '99999999-0001-4000-8000-0000000000a3',
  OCC_D: '99999999-0001-4000-8000-0000000000a4',
  OCC_G: '99999999-0001-4000-8000-0000000000a5',
  OCC_L: '99999999-0001-4000-8000-0000000000a6',
  OCC_I_1: '99999999-0001-4000-8000-0000000000a7',
  OCC_I_2: '99999999-0001-4000-8000-0000000000a8',
  OCC_J_1: '99999999-0001-4000-8000-0000000000a9',
  OCC_J_2: '99999999-0001-4000-8000-0000000000aa',
  OCC_L_FAIL: '99999999-0001-4000-8000-0000000000ab',
  // operation_id values (task_occurrences.operation_id carries a unique index).
  OP_A: '99999999-0002-4000-8000-0000000000b1',
  OP_B: '99999999-0002-4000-8000-0000000000b2',
  OP_C: '99999999-0002-4000-8000-0000000000b3',
  OP_D: '99999999-0002-4000-8000-0000000000b4',
  OP_G: '99999999-0002-4000-8000-0000000000b5',
  OP_L: '99999999-0002-4000-8000-0000000000b6',
  OP_I_1: '99999999-0002-4000-8000-0000000000b7',
  OP_I_2: '99999999-0002-4000-8000-0000000000b8',
  OP_J_1: '99999999-0002-4000-8000-0000000000b9',
  OP_J_2: '99999999-0002-4000-8000-0000000000ba',
  OP_L_FAIL: '99999999-0002-4000-8000-0000000000bb',
  // Deliberately nonexistent references.
  HH_NONEXISTENT: '99999999-0003-4000-8000-0000000000c1',
  TASK_NONEXISTENT: '99999999-0004-4000-8000-0000000000c2',
  // Controlled synthetic rows created inside scenario transactions.
  HH_J: '99999999-0003-4000-8000-0000000000c3',
  TASK_I: '99999999-0004-4000-8000-0000000000c4',
  TASK_J: '99999999-0004-4000-8000-0000000000c5',
});

/** Every SCEN value must be a canonical lowercase UUID (fixtures pattern). */
export function validateScenarioUuids() {
  const results = [];
  for (const [name, value] of Object.entries(SCEN)) {
    results.push({
      label: `scenario uuids: SCEN.${name} is canonical`,
      ok: UUID_PATTERN.test(value),
      detail: value,
    });
  }
  // The deliberately nonexistent references must not collide with fixtures.
  const fixtureIds = new Set(EXPECTED_OCCURRENCE_IDS);
  for (const name of ['OCC_A', 'OCC_B', 'OCC_C', 'OCC_D', 'OCC_G', 'OCC_L', 'OCC_I_1', 'OCC_I_2', 'OCC_J_1', 'OCC_J_2']) {
    results.push({
      label: `scenario uuids: SCEN.${name} does not collide with fixture occurrences`,
      ok: !fixtureIds.has(SCEN[name]),
      detail: '',
    });
  }
  return results;
}
// ---------------------------------------------------------------------------
// Failure classification (pure; no database)
// ---------------------------------------------------------------------------

export class ScenarioFailure extends Error {
  constructor(id, message, options) {
    super(message, options);
    this.name = 'ScenarioFailure';
    this.scenarioId = id;
  }
}

// ---------------------------------------------------------------------------
// Explicit operation-rejection attribution (WP4B-1B-R1 follow-up — Codex
// review of f467fd1).
//
// Only a rejection CAUGHT AT THE INTENDED OPERATION may contribute
// observedViolation. The expected-rejection scenario functions (B–H, L)
// capture that rejection with EXPLICIT throw detection (never truthiness)
// and, when it does not match the approved expectation, throw an EXPLICITLY
// TAGGED failure carrying the raw rejected value as `cause`. executeScenario
// attributes observedViolation only from tagged failures: BEGIN,
// setup/precondition, outcome-validation and ROLLBACK failures never
// contribute — there the operation identity was not observed.
// ---------------------------------------------------------------------------

const OPERATION_REJECTION = Symbol('hearth.wp4b.operation-rejection');

/** True when a thrown value is an explicitly tagged operation rejection. */
function isOperationRejection(value) {
  return value !== null && typeof value === 'object' && value[OPERATION_REJECTION] === true;
}

/**
 * Run the intended operation and capture its rejection with EXPLICIT throw
 * detection: a thrown null/undefined/false/0/'' is a REJECTION, never a
 * resolved operation. The `threw` sentinel — not truthiness — distinguishes
 * the two, so a falsy rejection is never misreported as "unexpected success".
 */
async function captureOperationRejection(client, text, params) {
  let threw = false;
  let value;
  try {
    await q(client, text, params);
  } catch (err) {
    threw = true;
    value = err;
  }
  return { threw, value };
}

/**
 * Explicit tagged failure for a rejection observed at the intended operation
 * (the mismatch case). The tag is the only basis on which executeScenario
 * attributes observedViolation; the raw rejected value travels as `cause`
 * and is classified STRUCTURALLY — its message is never persisted.
 */
function taggedOperationRejection(id, message, operationValue) {
  const failure = new ScenarioFailure(id, message, { cause: operationValue });
  Object.defineProperty(failure, OPERATION_REJECTION, {
    value: true,
    enumerable: false,
    configurable: false,
    writable: false,
  });
  return failure;
}

/**
 * Controlled, SAFE phase-specific diagnostic (WP4B-1B-R1 follow-up).
 * Failures raised by this module (ScenarioFailure) keep their controlled
 * message; any other thrown value — a raw driver error, a falsy value — is
 * reduced to a phase description. Raw driver messages are NEVER persisted or
 * printed; only safe structured identity fields are recorded.
 */
function phaseDiagnostic(value, phase) {
  if (value instanceof ScenarioFailure) {
    return redactSensitive(value.message);
  }
  return `${phase} phase failure (non-controlled thrown value; raw value not persisted)`;
}

/**
 * Classify a thrown value into the deterministic identity fields the scenario
 * expectations compare: SQLSTATE, constraint name, column, table. The message
 * is redacted through safe-report before it can reach any recorded output.
 */
export function classifyPgError(value) {
  const err = value;
  const sqlstate = err && typeof err === 'object' && typeof err.code === 'string' ? err.code : null;
  const constraint = err && typeof err === 'object' && typeof err.constraint === 'string' ? err.constraint : null;
  const column = err && typeof err === 'object' && typeof err.column === 'string' ? err.column : null;
  const table = err && typeof err === 'object' && typeof err.table === 'string' ? err.table : null;
  return {
    sqlstate,
    constraint,
    column,
    table,
    message: err instanceof Error ? redactSensitive(err.message) : redactSensitive(String(err)),
  };
}

/**
 * Match an observed failure against a scenario's expected violation.
 *
 * R1-04: identity matching is STRUCTURED ONLY — the observed SQLSTATE,
 * table, column and constraint are compared field-by-field against the
 * expectation. There is deliberately NO substring/fallback matching against
 * the error message: a column identity that merely appears inside message
 * text is NOT evidence.
 *
 * @param {unknown} value - thrown/rejected value
 * @param {{ sqlstate: string, table?: string | null, constraintNames?: string[] | null, column?: string | null }} expectation
 * @returns {{ ok: boolean, detail: string, observed: object }}
 *
 * Firing-order note: where more than one applicable foreign key can reject an
 * operation (scenarios C and G), constraintNames lists ALL applicable
 * constraints; the order in which PostgreSQL fires them is NOT assumed.
 */
export function matchObservedIdentity(observed, expectation) {
  const problems = [];
  if (observed.sqlstate !== expectation.sqlstate) {
    problems.push(`SQLSTATE ${observed.sqlstate === null ? '(missing)' : observed.sqlstate} != ${expectation.sqlstate}`);
  }
  if (expectation.table !== undefined && expectation.table !== null) {
    if (observed.table !== expectation.table) {
      problems.push(`table identity ${observed.table === null ? '(missing)' : observed.table} != ${expectation.table}`);
    }
  }
  if (expectation.constraintNames) {
    if (!observed.constraint) {
      problems.push('missing constraint identity');
    } else if (!expectation.constraintNames.includes(observed.constraint)) {
      problems.push(`constraint ${observed.constraint} not in [${expectation.constraintNames.join(', ')}]`);
    }
  }
  if (expectation.column !== undefined && expectation.column !== null) {
    // Structured comparison only (R1-04): never substring matching.
    if (observed.column !== expectation.column) {
      problems.push(`column identity ${observed.column === null ? '(missing)' : observed.column} != ${expectation.column}`);
    }
  }
  return { ok: problems.length === 0, detail: problems.join('; ') };
}

export function matchExpectedViolation(value, expectation) {
  const observed = classifyPgError(value);
  const { ok, detail } = matchObservedIdentity(observed, expectation);
  return { ok, detail, observed };
}

// ---------------------------------------------------------------------------
// Explicit scenario outcome contract (WP4B-1B-R1 follow-up).
//
// Every scenario A–L MUST return an EXPLICIT, validated success result:
//   * success scenarios (A, I, J, K): { id, outcome: 'success' };
//   * expected-rejection scenarios (B–H, L):
//     { id, outcome: 'rejected', observed: { sqlstate, table, constraint,
//       column } } where `observed` is classified from the value the actual
//     operation threw — never reconstructed from the expectation.
// A missing, malformed, wrong-scenario, false or incomplete outcome is a
// scenario FAILURE. Only safe structured identity fields are ever persisted;
// raw database messages are not.
// ---------------------------------------------------------------------------

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Explicit successful completion outcome (scenarios A, I, J, K). */
function successOutcome(id) {
  return Object.freeze({ id, outcome: 'success' });
}

/**
 * Explicit expected-rejection outcome (scenarios B–H, L). The observed
 * identity fields are classified from the ACTUALLY thrown value; the raw
 * message is deliberately dropped (never persisted).
 */
function rejectionOutcome(id, thrown) {
  const classified = classifyPgError(thrown);
  return Object.freeze({
    id,
    outcome: 'rejected',
    observed: Object.freeze({
      sqlstate: classified.sqlstate,
      table: classified.table,
      constraint: classified.constraint,
      column: classified.column,
    }),
  });
}

/**
 * Extract the structured observed identity fields from an outcome object.
 * Returns null unless the outcome carries a well-formed observed identity
 * (string sqlstate) — malformed outcomes never fabricate an identity.
 */
function outcomeIdentityFields(outcome) {
  if (!isPlainObject(outcome) || !isPlainObject(outcome.observed)) return null;
  const observed = outcome.observed;
  if (typeof observed.sqlstate !== 'string') return null;
  return {
    sqlstate: observed.sqlstate,
    table: typeof observed.table === 'string' ? observed.table : null,
    constraint: typeof observed.constraint === 'string' ? observed.constraint : null,
    column: typeof observed.column === 'string' ? observed.column : null,
  };
}

/** True when the scenario definition carries an approved expected violation. */
function expectsExpectedRejection(scenario) {
  return scenario.expectedViolation !== null && scenario.expectedViolation !== undefined;
}

/**
 * Validate the explicit outcome contract of ONE scenario execution:
 *   * the outcome must be a non-null, non-array object;
 *   * its identity must be the executing scenario's own id;
 *   * expected-rejection scenarios require outcome 'rejected' with an
 *     observed identity that STRUCTURALLY matches the approved expectation;
 *   * success scenarios require outcome 'success'.
 * Returns { ok, problems }.
 */
function validateScenarioOutcome(scenario, outcome) {
  const problems = [];
  if (!isPlainObject(outcome)) {
    return { ok: false, problems: ['scenario outcome missing or malformed (not an object)'] };
  }
  if (outcome.id !== scenario.id) {
    problems.push(`scenario outcome identity mismatch: ${JSON.stringify(outcome.id ?? null)} != ${JSON.stringify(scenario.id)}`);
  }
  if (expectsExpectedRejection(scenario)) {
    if (outcome.outcome !== 'rejected') {
      problems.push(`expected-rejection scenario outcome is ${outcome.outcome === undefined ? '(missing)' : JSON.stringify(outcome.outcome)}, not 'rejected'`);
    } else {
      const observed = outcomeIdentityFields(outcome);
      if (observed === null) {
        problems.push('expected-rejection scenario observed identity missing or malformed');
      } else {
        const m = matchObservedIdentity(observed, scenario.expectedViolation);
        if (!m.ok) problems.push(`observed violation does not match the approved expectation: ${m.detail}`);
      }
    }
  } else if (outcome.outcome !== 'success') {
    problems.push(`success scenario outcome is ${outcome.outcome === undefined ? '(missing)' : JSON.stringify(outcome.outcome)}, not 'success'`);
  }
  return { ok: problems.length === 0, problems };
}

/**
 * Pure backfill verification (stage 5): every fixture occurrence must be
 * present exactly once with the fixture-derived household ownership
 * (EXPECTED_OCCURRENCE_OWNERSHIP — derived ONLY from the deterministic
 * fixture definitions, never from the verified rows), the expected
 * three/two household distribution, no NULL ownership and no cross-household
 * mismatch.
 */
export function checkBackfilledOwnership(rows, expected = EXPECTED_OCCURRENCE_OWNERSHIP) {
  const results = [];
  const add = (label, ok, detail = '') => results.push({ label, ok: !!ok, detail });
  if (!Array.isArray(rows)) {
    add('backfill: rows are an array', false, 'not an array');
    return results;
  }
  const byId = new Map();
  let duplicates = 0;
  for (const r of rows) {
    const key = String(r.id ?? '');
    if (byId.has(key)) duplicates += 1;
    else byId.set(key, r);
  }
  const expectedIds = Object.keys(expected);
  const missing = expectedIds.filter((id) => !byId.has(id));
  const unexpected = [...byId.keys()].filter((id) => !Object.prototype.hasOwnProperty.call(expected, id));
  add('backfill: every fixture occurrence present exactly once (no missing, duplicate or unexpected rows)',
    missing.length === 0 && unexpected.length === 0 && duplicates === 0,
    `rows=${rows.length} unique=${byId.size} missing=${missing.length} unexpected=${unexpected.length} duplicates=${duplicates}`);

  const wrongTask = [];
  const wrongHousehold = [];
  const nullHousehold = [];
  const distribution = { [HOUSEHOLD_A]: 0, [HOUSEHOLD_B]: 0 };
  for (const [id, r] of byId) {
    const exp = expected[id];
    if (!exp) continue;
    if (String(r.task_id ?? '') !== String(exp.taskId)) wrongTask.push(id);
    if (!Object.prototype.hasOwnProperty.call(r, 'household_id') || r.household_id === null || r.household_id === undefined) {
      nullHousehold.push(id);
      continue;
    }
    if (r.household_id !== exp.householdId) wrongHousehold.push(id);
    else if (distribution[exp.householdId] !== undefined) distribution[exp.householdId] += 1;
  }
  add('backfill: every occurrence task association matches the fixture-derived expectation',
    wrongTask.length === 0, wrongTask.length ? `wrong task: ${wrongTask.join(', ')}` : '');
  add('backfill: no remaining NULL occurrence ownership',
    nullHousehold.length === 0, nullHousehold.length ? `NULL household: ${nullHousehold.join(', ')}` : '');
  add('backfill: no cross-household mismatch (occurrence household equals parent task household)',
    wrongHousehold.length === 0, wrongHousehold.length ? `mismatch: ${wrongHousehold.join(', ')}` : '');
  const expectedDistribution = { [HOUSEHOLD_A]: 3, [HOUSEHOLD_B]: 2 };
  const distributionOk = distribution[HOUSEHOLD_A] === expectedDistribution[HOUSEHOLD_A]
    && distribution[HOUSEHOLD_B] === expectedDistribution[HOUSEHOLD_B];
  add('backfill: expected three/two household distribution (A=3, B=2)',
    distributionOk,
    `A=${distribution[HOUSEHOLD_A]} B=${distribution[HOUSEHOLD_B]}`);
  return results;
}
// ---------------------------------------------------------------------------
// Scenario SQL (explicit column lists only; no SELECT *)
// ---------------------------------------------------------------------------

const INSERT_OCCURRENCE_SQL = 'INSERT INTO task_occurrences (id, task_id, due_date, completed_at, completed_by, operation_id, household_id) VALUES ($1, $2, $3, $4, $5, $6, $7)';
const INSERT_TASK_SQL = 'INSERT INTO recurring_tasks (id, household_id, name, frequency, due_date, next_due_date, supply_requirement_id, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)';
const INSERT_HOUSEHOLD_SQL = 'INSERT INTO households (id, name, timezone, created_at) VALUES ($1, $2, $3, $4)';
const SELECT_OCC_IDENTITY_SQL = 'SELECT id, task_id, household_id FROM task_occurrences WHERE id = $1';
const SELECT_TASK_BY_ID_SQL = 'SELECT id FROM recurring_tasks WHERE id = $1';
const SELECT_TASK_HH_SQL = 'SELECT id, household_id FROM recurring_tasks WHERE id = $1';
const SELECT_HOUSEHOLD_BY_ID_SQL = 'SELECT id FROM households WHERE id = $1';
const SELECT_OCC_COUNT_BY_TASK_SQL = 'SELECT count(*)::int AS n FROM task_occurrences WHERE task_id = $1';
const SELECT_OCC_TOTAL_SQL = 'SELECT count(*)::int AS n FROM task_occurrences';
const SELECT_HH_TOTAL_SQL = 'SELECT count(*)::int AS n FROM households';
const UPDATE_OCC_HOUSEHOLD_SQL = 'UPDATE task_occurrences SET household_id = $1 WHERE id = $2';
const UPDATE_OCC_TASK_SQL = 'UPDATE task_occurrences SET task_id = $1 WHERE id = $2';
const UPDATE_TASK_HH_SQL = 'UPDATE recurring_tasks SET household_id = $1 WHERE id = $2';
const DELETE_TASK_BY_ID_SQL = 'DELETE FROM recurring_tasks WHERE id = $1';
const DELETE_HOUSEHOLD_BY_ID_SQL = 'DELETE FROM households WHERE id = $1';

async function q(client, text, params = []) {
  const result = await client.query(text, params);
  return result.rows;
}

/** Strict count comparison: exact number or canonical string form only. */
function isCount(rows, expected) {
  if (!Array.isArray(rows) || rows.length !== 1) return false;
  const value = rows[0].n ?? rows[0].count;
  return value === expected || value === String(expected);
}

// ---------------------------------------------------------------------------
// Scenarios A–L. Each function runs INSIDE a transaction opened by
// executeScenario(), which guarantees ROLLBACK + restoration verification.
// Setup (precondition) failures throw ScenarioFailure and are recorded as
// scenario FAILURE — never conflated with an expected rejection.
// ---------------------------------------------------------------------------

/** A: valid same-household occurrence insertion succeeds and is observable. */
export async function scenarioA(client) {
  await q(client, INSERT_OCCURRENCE_SQL, [SCEN.OCC_A, TASK.A_FILTER, '2026-04-16', null, null, SCEN.OP_A, HOUSEHOLD_A]);
  const rows = await q(client, SELECT_OCC_IDENTITY_SQL, [SCEN.OCC_A]);
  if (rows.length !== 1
    || String(rows[0].id ?? '') !== SCEN.OCC_A
    || String(rows[0].task_id ?? '') !== TASK.A_FILTER
    || String(rows[0].household_id ?? '') !== HOUSEHOLD_A) {
    throw new ScenarioFailure('A', `valid same-household insertion not observable in-transaction: ${JSON.stringify(rows)}`);
  }
  return successOutcome('A');
}

/** B: NULL household_id insertion is rejected with SQLSTATE 23502. */
export async function scenarioB(client) {
  // Explicit throw detection: a falsy rejection (null/undefined/false/0/'')
  // is a REJECTION — never misread as "unexpected success" via truthiness.
  const rejection = await captureOperationRejection(client, INSERT_OCCURRENCE_SQL, [SCEN.OCC_B, TASK.A_FILTER, '2026-04-16', null, null, SCEN.OP_B, null]);
  if (!rejection.threw) throw new ScenarioFailure('B', 'unexpected success: NULL household_id accepted after 0003');
  // R1-04: 23502 on task_occurrences.household_id requires the STRUCTURED
  // identity fields (table + column) — never substring matching.
  const m = matchExpectedViolation(rejection.value, {
    sqlstate: '23502',
    table: 'task_occurrences',
    column: 'household_id',
  });
  // Explicit tagged failure — the only shape that contributes observedViolation.
  if (!m.ok) throw taggedOperationRejection('B', `unexpected rejection identity: ${m.detail}`, rejection.value);
  return rejectionOutcome('B', rejection.value);
}

/** C: nonexistent household_id insertion is rejected with SQLSTATE 23503. */
export async function scenarioC(client) {
  const taskRows = await q(client, SELECT_TASK_BY_ID_SQL, [TASK.A_FILTER]);
  if (taskRows.length !== 1) throw new ScenarioFailure('C', 'precondition failure: fixture task A_FILTER missing');
  const hhRows = await q(client, SELECT_HOUSEHOLD_BY_ID_SQL, [SCEN.HH_NONEXISTENT]);
  if (hhRows.length !== 0) throw new ScenarioFailure('C', 'precondition failure: the deliberately nonexistent household is present');
  const rejection = await captureOperationRejection(client, INSERT_OCCURRENCE_SQL, [SCEN.OCC_C, TASK.A_FILTER, '2026-04-16', null, null, SCEN.OP_C, SCEN.HH_NONEXISTENT]);
  if (!rejection.threw) throw new ScenarioFailure('C', 'unexpected success: nonexistent household_id accepted');
  const m = matchExpectedViolation(rejection.value, {
    sqlstate: '23503',
    constraintNames: ['occurrences_household_fk', 'occurrences_task_household_fk'],
  });
  // Follow-up: the explicit tagged failure preserves the OBSERVED identity
  // when the actual rejection does not match the approved expectation.
  if (!m.ok) throw taggedOperationRejection('C', `unexpected rejection identity: ${m.detail}`, rejection.value);
  return rejectionOutcome('C', rejection.value);
}

/** D: cross-household occurrence insertion is rejected deterministically. */
export async function scenarioD(client) {
  const taskRows = await q(client, SELECT_TASK_BY_ID_SQL, [TASK.A_FILTER]);
  if (taskRows.length !== 1) throw new ScenarioFailure('D', 'precondition failure: fixture task A_FILTER missing');
  const hhRows = await q(client, SELECT_HOUSEHOLD_BY_ID_SQL, [HOUSEHOLD_B]);
  if (hhRows.length !== 1) throw new ScenarioFailure('D', 'precondition failure: household B missing');
  const rejection = await captureOperationRejection(client, INSERT_OCCURRENCE_SQL, [SCEN.OCC_D, TASK.A_FILTER, '2026-04-16', null, null, SCEN.OP_D, HOUSEHOLD_B]);
  if (!rejection.threw) throw new ScenarioFailure('D', 'unexpected success: cross-household occurrence accepted');
  const m = matchExpectedViolation(rejection.value, { sqlstate: '23503', constraintNames: ['occurrences_task_household_fk'] });
  if (!m.ok) throw taggedOperationRejection('D', `unexpected rejection identity: ${m.detail}`, rejection.value);
  return rejectionOutcome('D', rejection.value);
}
/** E: cross-household occurrence ownership update is rejected deterministically. */
export async function scenarioE(client) {
  const rows = await q(client, SELECT_OCC_IDENTITY_SQL, [OCC.A_FILTER_DONE]);
  if (rows.length !== 1
    || String(rows[0].task_id ?? '') !== TASK.A_FILTER
    || String(rows[0].household_id ?? '') !== HOUSEHOLD_A) {
    throw new ScenarioFailure('E', 'precondition failure: occurrence A_FILTER_DONE not in the expected pre-update state');
  }
  const rejection = await captureOperationRejection(client, UPDATE_OCC_HOUSEHOLD_SQL, [HOUSEHOLD_B, OCC.A_FILTER_DONE]);
  if (!rejection.threw) throw new ScenarioFailure('E', 'unexpected success: cross-household ownership update accepted');
  const m = matchExpectedViolation(rejection.value, { sqlstate: '23503', constraintNames: ['occurrences_task_household_fk'] });
  if (!m.ok) throw taggedOperationRejection('E', `unexpected rejection identity: ${m.detail}`, rejection.value);
  return rejectionOutcome('E', rejection.value);
}

/** F: cross-household task reassignment is rejected deterministically. */
export async function scenarioF(client) {
  const rows = await q(client, SELECT_OCC_IDENTITY_SQL, [OCC.A_FILTER_DONE]);
  if (rows.length !== 1
    || String(rows[0].task_id ?? '') !== TASK.A_FILTER
    || String(rows[0].household_id ?? '') !== HOUSEHOLD_A) {
    throw new ScenarioFailure('F', 'precondition failure: occurrence A_FILTER_DONE not in the expected pre-update state');
  }
  const rejection = await captureOperationRejection(client, UPDATE_OCC_TASK_SQL, [TASK.B_FILTER, OCC.A_FILTER_DONE]);
  if (!rejection.threw) throw new ScenarioFailure('F', 'unexpected success: cross-household task reassignment accepted');
  const m = matchExpectedViolation(rejection.value, { sqlstate: '23503', constraintNames: ['occurrences_task_household_fk'] });
  if (!m.ok) throw taggedOperationRejection('F', `unexpected rejection identity: ${m.detail}`, rejection.value);
  return rejectionOutcome('F', rejection.value);
}

/** G: nonexistent recurring task reference is rejected with SQLSTATE 23503. */
export async function scenarioG(client) {
  const taskRows = await q(client, SELECT_TASK_BY_ID_SQL, [SCEN.TASK_NONEXISTENT]);
  if (taskRows.length !== 0) throw new ScenarioFailure('G', 'precondition failure: the deliberately nonexistent task is present');
  const hhRows = await q(client, SELECT_HOUSEHOLD_BY_ID_SQL, [HOUSEHOLD_A]);
  if (hhRows.length !== 1) throw new ScenarioFailure('G', 'precondition failure: household A missing');
  const rejection = await captureOperationRejection(client, INSERT_OCCURRENCE_SQL, [SCEN.OCC_G, SCEN.TASK_NONEXISTENT, '2026-04-16', null, null, SCEN.OP_G, HOUSEHOLD_A]);
  if (!rejection.threw) throw new ScenarioFailure('G', 'unexpected success: nonexistent task_id accepted');
  const m = matchExpectedViolation(rejection.value, {
    sqlstate: '23503',
    constraintNames: ['task_occurrences_task_id_recurring_tasks_id_fk', 'occurrences_task_household_fk'],
  });
  if (!m.ok) throw taggedOperationRejection('G', `unexpected rejection identity: ${m.detail}`, rejection.value);
  return rejectionOutcome('G', rejection.value);
}

/**
 * H: parent task ownership reassignment away from dependent occurrences is
 * rejected deterministically (occurrences_task_household_fk). The runner's
 * post-rollback restoration verification proves the task and dependent
 * occurrence ownership remain unchanged after recovery.
 */
export async function scenarioH(client) {
  const taskRows = await q(client, SELECT_TASK_HH_SQL, [TASK.A_FILTER]);
  if (taskRows.length !== 1 || String(taskRows[0].household_id ?? '') !== HOUSEHOLD_A) {
    throw new ScenarioFailure('H', 'precondition failure: task A_FILTER not in household A');
  }
  const countRows = await q(client, SELECT_OCC_COUNT_BY_TASK_SQL, [TASK.A_FILTER]);
  // The deterministic fixture carries exactly TWO occurrences under task
  // A_FILTER (OCC.A_FILTER_DONE, OCC.A_FILTER_PENDING). Scenarios run in
  // isolated, rolled-back transactions (executeScenario), so this precondition
  // observes the fixture state, not any earlier scenario's insertion.
  if (!isCount(countRows, 2)) throw new ScenarioFailure('H', 'precondition failure: expected two occurrences under task A_FILTER');
  const rejection = await captureOperationRejection(client, UPDATE_TASK_HH_SQL, [HOUSEHOLD_B, TASK.A_FILTER]);
  if (!rejection.threw) throw new ScenarioFailure('H', 'unexpected success: parent task ownership reassignment accepted');
  const m = matchExpectedViolation(rejection.value, { sqlstate: '23503', constraintNames: ['occurrences_task_household_fk'] });
  if (!m.ok) throw taggedOperationRejection('H', `unexpected rejection identity: ${m.detail}`, rejection.value);
  return rejectionOutcome('H', rejection.value);
}
/**
 * I: existing task deletion cascades to its occurrences (approved baseline
 * cascade behavior). Any rejection is recorded as a scenario FAILURE.
 *
 * R2-03: row-level (not merely count) in-transaction proof — the controlled
 * occurrences are observed by identity BEFORE the intended DELETE (proving
 * they persisted inside the transaction) and are observed GONE by identity
 * after it, while a fixture occurrence under a different task is observed
 * row-level still present (same-count cascade corruption is detectable).
 * The COMPLETE nine-table application state (all 71 columns) captured before
 * the controlled inserts must be IDENTICAL after the cascade — no unrelated
 * row may be mutated, added or removed inside the transaction.
 */
export async function scenarioI(client) {
  // R2-03: capture the COMPLETE nine-table application state (all 71 columns)
  // BEFORE the controlled inserts, inside the transaction. The post-cascade
  // comparison below proves the controlled chain is entirely gone AND every
  // surviving row is identical across every column — a mutation of UNRELATED
  // rows inside the transaction is detected here, even though the scenario's
  // ROLLBACK would otherwise erase it from the final state.
  const stateBefore = await captureAllRows(client);
  await q(client, INSERT_TASK_SQL, [SCEN.TASK_I, HOUSEHOLD_A, 'WP4B scenario I', 'weekly', '2026-04-16', '2026-04-23', null, '2026-04-01']);
  await q(client, INSERT_OCCURRENCE_SQL, [SCEN.OCC_I_1, SCEN.TASK_I, '2026-04-16', null, null, SCEN.OP_I_1, HOUSEHOLD_A]);
  await q(client, INSERT_OCCURRENCE_SQL, [SCEN.OCC_I_2, SCEN.TASK_I, '2026-04-23', null, null, SCEN.OP_I_2, HOUSEHOLD_A]);
  // R2-03: row-level BEFORE proof — both controlled occurrences persisted
  // in-transaction with the expected identity prior to the cascade DELETE.
  for (const [occId, label] of [[SCEN.OCC_I_1, 'OCC_I_1'], [SCEN.OCC_I_2, 'OCC_I_2']]) {
    const before = await q(client, SELECT_OCC_IDENTITY_SQL, [occId]);
    if (before.length !== 1
      || String(before[0].id ?? '') !== occId
      || String(before[0].task_id ?? '') !== SCEN.TASK_I
      || String(before[0].household_id ?? '') !== HOUSEHOLD_A) {
      throw new ScenarioFailure('I', `controlled occurrence ${label} not observable in-transaction before cascade: ${JSON.stringify(before)}`);
    }
  }
  await q(client, DELETE_TASK_BY_ID_SQL, [SCEN.TASK_I]);
  const taskRows = await q(client, SELECT_TASK_BY_ID_SQL, [SCEN.TASK_I]);
  if (taskRows.length !== 0) throw new ScenarioFailure('I', 'controlled task survived cascade deletion');
  const occRows = await q(client, SELECT_OCC_COUNT_BY_TASK_SQL, [SCEN.TASK_I]);
  if (!isCount(occRows, 0)) throw new ScenarioFailure('I', 'controlled occurrences survived cascade deletion');
  // R2-03: row-level AFTER proof — the controlled occurrence identities are
  // gone, and a fixture occurrence under a surviving task is STILL present
  // with its expected identity (count-only verification cannot detect a
  // same-count cascade corruption).
  for (const [occId, label] of [[SCEN.OCC_I_1, 'OCC_I_1'], [SCEN.OCC_I_2, 'OCC_I_2']]) {
    const after = await q(client, SELECT_OCC_IDENTITY_SQL, [occId]);
    if (after.length !== 0) throw new ScenarioFailure('I', `controlled occurrence ${label} survived cascade deletion (row-level): ${JSON.stringify(after)}`);
  }
  const fixtureRows = await q(client, SELECT_OCC_IDENTITY_SQL, [OCC.A_FILTER_DONE]);
  if (fixtureRows.length !== 1
    || String(fixtureRows[0].id ?? '') !== OCC.A_FILTER_DONE
    || String(fixtureRows[0].task_id ?? '') !== TASK.A_FILTER
    || String(fixtureRows[0].household_id ?? '') !== HOUSEHOLD_A) {
    throw new ScenarioFailure('I', `fixture occurrence A_FILTER_DONE corrupted by the cascade (row-level): ${JSON.stringify(fixtureRows)}`);
  }
  const totalRows = await q(client, SELECT_OCC_TOTAL_SQL);
  if (!isCount(totalRows, 5)) throw new ScenarioFailure('I', `fixture occurrence count changed after cascade: ${JSON.stringify(totalRows)}`);
  // R2-03: MANDATORY in-transaction full-state proof — after the controlled
  // cascade the nine-table state must be IDENTICAL to the pre-insert capture
  // (every column, every surviving row): the controlled chain fully removed,
  // no unrelated row mutated or removed. Identities only in diagnostics.
  const stateAfter = await captureAllRows(client);
  const drift = compareApplicationState(stateBefore, stateAfter);
  const driftProblem = drift.find(
    (c) => !c.ok || c.missing.length > 0 || c.added.length > 0 || c.changed.length > 0,
  );
  if (driftProblem) {
    throw new ScenarioFailure('I',
      `controlled cascade altered unrelated application state in ${driftProblem.table}: missing=${driftProblem.missing.length} added=${driftProblem.added.length} changed=${driftProblem.changed.length}`);
  }
  return successOutcome('I');
}

/**
 * J: household deletion cascades through recurring_tasks to
 * task_occurrences (approved baseline cascade chain). Any rejection is
 * recorded as a scenario FAILURE; fixture households/occurrences must remain.
 *
 * R2-03: row-level (not merely count) in-transaction proof — the controlled
 * household/task/occurrences are observed by identity BEFORE the cascade
 * DELETE and observed GONE by identity after it, while the fixture
 * households A and B and a fixture occurrence are observed row-level still
 * present with their expected identities, and the COMPLETE nine-table
 * application state (all 71 columns) captured before the controlled inserts
 * must be IDENTICAL after the cascade — no unrelated row may be mutated,
 * added or removed inside the transaction.
 */
export async function scenarioJ(client) {
  // R2-03: capture the COMPLETE nine-table application state (all 71 columns)
  // BEFORE the controlled inserts, inside the transaction. The post-cascade
  // comparison below proves the controlled chain is entirely gone AND every
  // surviving row is identical across every column — a mutation of UNRELATED
  // rows inside the transaction is detected here, even though the scenario's
  // ROLLBACK would otherwise erase it from the final state.
  const stateBefore = await captureAllRows(client);
  await q(client, INSERT_HOUSEHOLD_SQL, [SCEN.HH_J, 'WP4B scenario J', 'UTC', '2026-04-01']);
  await q(client, INSERT_TASK_SQL, [SCEN.TASK_J, SCEN.HH_J, 'WP4B scenario J task', 'weekly', '2026-04-16', '2026-04-23', null, '2026-04-01']);
  await q(client, INSERT_OCCURRENCE_SQL, [SCEN.OCC_J_1, SCEN.TASK_J, '2026-04-16', null, null, SCEN.OP_J_1, SCEN.HH_J]);
  await q(client, INSERT_OCCURRENCE_SQL, [SCEN.OCC_J_2, SCEN.TASK_J, '2026-04-23', null, null, SCEN.OP_J_2, SCEN.HH_J]);
  // R2-03: row-level BEFORE proof — the controlled chain persisted
  // in-transaction prior to the cascade DELETE.
  const hhBefore = await q(client, SELECT_HOUSEHOLD_BY_ID_SQL, [SCEN.HH_J]);
  if (hhBefore.length !== 1 || String(hhBefore[0].id ?? '') !== SCEN.HH_J) {
    throw new ScenarioFailure('J', `controlled household not observable in-transaction before cascade: ${JSON.stringify(hhBefore)}`);
  }
  const taskBefore = await q(client, SELECT_TASK_BY_ID_SQL, [SCEN.TASK_J]);
  if (taskBefore.length !== 1 || String(taskBefore[0].id ?? '') !== SCEN.TASK_J) {
    throw new ScenarioFailure('J', `controlled task not observable in-transaction before cascade: ${JSON.stringify(taskBefore)}`);
  }
  for (const [occId, label] of [[SCEN.OCC_J_1, 'OCC_J_1'], [SCEN.OCC_J_2, 'OCC_J_2']]) {
    const before = await q(client, SELECT_OCC_IDENTITY_SQL, [occId]);
    if (before.length !== 1
      || String(before[0].id ?? '') !== occId
      || String(before[0].task_id ?? '') !== SCEN.TASK_J
      || String(before[0].household_id ?? '') !== SCEN.HH_J) {
      throw new ScenarioFailure('J', `controlled occurrence ${label} not observable in-transaction before cascade: ${JSON.stringify(before)}`);
    }
  }
  await q(client, DELETE_HOUSEHOLD_BY_ID_SQL, [SCEN.HH_J]);
  const hhRows = await q(client, SELECT_HOUSEHOLD_BY_ID_SQL, [SCEN.HH_J]);
  if (hhRows.length !== 0) throw new ScenarioFailure('J', 'controlled household survived cascade deletion');
  const taskRows = await q(client, SELECT_TASK_BY_ID_SQL, [SCEN.TASK_J]);
  if (taskRows.length !== 0) throw new ScenarioFailure('J', 'controlled task survived household cascade');
  const occRows = await q(client, SELECT_OCC_COUNT_BY_TASK_SQL, [SCEN.TASK_J]);
  if (!isCount(occRows, 0)) throw new ScenarioFailure('J', 'controlled occurrences survived household cascade');
  // R2-03: row-level AFTER proof — the controlled identities are gone and
  // the fixture rows survive with their expected identities (count-only
  // verification cannot detect a same-count cascade corruption).
  for (const [occId, label] of [[SCEN.OCC_J_1, 'OCC_J_1'], [SCEN.OCC_J_2, 'OCC_J_2']]) {
    const after = await q(client, SELECT_OCC_IDENTITY_SQL, [occId]);
    if (after.length !== 0) throw new ScenarioFailure('J', `controlled occurrence ${label} survived household cascade (row-level): ${JSON.stringify(after)}`);
  }
  for (const [hhId, label] of [[HOUSEHOLD_A, 'A'], [HOUSEHOLD_B, 'B']]) {
    const hhAfter = await q(client, SELECT_HOUSEHOLD_BY_ID_SQL, [hhId]);
    if (hhAfter.length !== 1 || String(hhAfter[0].id ?? '') !== hhId) {
      throw new ScenarioFailure('J', `fixture household ${label} corrupted by the cascade (row-level): ${JSON.stringify(hhAfter)}`);
    }
  }
  const fixtureRows = await q(client, SELECT_OCC_IDENTITY_SQL, [OCC.A_FILTER_DONE]);
  if (fixtureRows.length !== 1
    || String(fixtureRows[0].id ?? '') !== OCC.A_FILTER_DONE
    || String(fixtureRows[0].task_id ?? '') !== TASK.A_FILTER
    || String(fixtureRows[0].household_id ?? '') !== HOUSEHOLD_A) {
    throw new ScenarioFailure('J', `fixture occurrence A_FILTER_DONE corrupted by the cascade (row-level): ${JSON.stringify(fixtureRows)}`);
  }
  const totalRows = await q(client, SELECT_OCC_TOTAL_SQL);
  if (!isCount(totalRows, 5)) throw new ScenarioFailure('J', `fixture occurrence count changed after household cascade: ${JSON.stringify(totalRows)}`);
  const hhCountRows = await q(client, SELECT_HH_TOTAL_SQL);
  if (!isCount(hhCountRows, 2)) throw new ScenarioFailure('J', `fixture household count changed after cascade: ${JSON.stringify(hhCountRows)}`);
  // R2-03: MANDATORY in-transaction full-state proof — after the controlled
  // cascade the nine-table state must be IDENTICAL to the pre-insert capture
  // (every column, every surviving row): the controlled chain fully removed,
  // no unrelated row mutated or removed. Identities only in diagnostics.
  const stateAfter = await captureAllRows(client);
  const drift = compareApplicationState(stateBefore, stateAfter);
  const driftProblem = drift.find(
    (c) => !c.ok || c.missing.length > 0 || c.added.length > 0 || c.changed.length > 0,
  );
  if (driftProblem) {
    throw new ScenarioFailure('J',
      `controlled cascade altered unrelated application state in ${driftProblem.table}: missing=${driftProblem.missing.length} added=${driftProblem.added.length} changed=${driftProblem.changed.length}`);
  }
  return successOutcome('J');
}
/** K: legitimate same-household task reassignment succeeds and is observable. */
export async function scenarioK(client) {
  const rows = await q(client, SELECT_OCC_IDENTITY_SQL, [OCC.A_FILTER_DONE]);
  if (rows.length !== 1 || String(rows[0].household_id ?? '') !== HOUSEHOLD_A) {
    throw new ScenarioFailure('K', 'precondition failure: occurrence A_FILTER_DONE not owned by household A');
  }
  const taskRows = await q(client, SELECT_TASK_HH_SQL, [TASK.A_VACUUM]);
  if (taskRows.length !== 1 || String(taskRows[0].household_id ?? '') !== HOUSEHOLD_A) {
    throw new ScenarioFailure('K', 'precondition failure: target task A_VACUUM not in household A');
  }
  await q(client, UPDATE_OCC_TASK_SQL, [TASK.A_VACUUM, OCC.A_FILTER_DONE]);
  const after = await q(client, SELECT_OCC_IDENTITY_SQL, [OCC.A_FILTER_DONE]);
  if (after.length !== 1
    || String(after[0].task_id ?? '') !== TASK.A_VACUUM
    || String(after[0].household_id ?? '') !== HOUSEHOLD_A) {
    throw new ScenarioFailure('K', `legitimate same-household reassignment not observable in-transaction: ${JSON.stringify(after)}`);
  }
  return successOutcome('K');
}

/**
 * L: transaction rollback restoration — a valid insertion followed by an
 * expected 23502 rejection; the executor's guaranteed ROLLBACK + complete
 * application-state restoration verification proves the valid insertion left
 * no residue.
 *
 * R2-03: the valid L insertion is proven row-level IN-TRANSACTION before the
 * intended invalid statement executes — an executor that silently discarded
 * the first insertion cannot pass this scenario.
 */
export async function scenarioL(client) {
  await q(client, INSERT_OCCURRENCE_SQL, [SCEN.OCC_L, TASK.A_FILTER, '2026-04-16', null, null, SCEN.OP_L, HOUSEHOLD_A]);
  // R2-03: row-level ordering proof — the valid insertion persisted inside
  // the transaction BEFORE the intended invalid statement was attempted.
  const validRows = await q(client, SELECT_OCC_IDENTITY_SQL, [SCEN.OCC_L]);
  if (validRows.length !== 1
    || String(validRows[0].id ?? '') !== SCEN.OCC_L
    || String(validRows[0].task_id ?? '') !== TASK.A_FILTER
    || String(validRows[0].household_id ?? '') !== HOUSEHOLD_A) {
    throw new ScenarioFailure('L', `valid L insertion not observable in-transaction before the intended invalid statement: ${JSON.stringify(validRows)}`);
  }
  const rejection = await captureOperationRejection(client, INSERT_OCCURRENCE_SQL, [SCEN.OCC_L_FAIL, TASK.A_FILTER, '2026-04-17', null, null, SCEN.OP_L_FAIL, null]);
  if (!rejection.threw) throw new ScenarioFailure('L', 'unexpected success: NULL household_id accepted (not-null integrity missing)');
  // R1-04: structured identity required for the 23502 rejection — never
  // substring matching.
  const m = matchExpectedViolation(rejection.value, {
    sqlstate: '23502',
    table: 'task_occurrences',
    column: 'household_id',
  });
  if (!m.ok) throw taggedOperationRejection('L', `unexpected rejection identity: ${m.detail}`, rejection.value);
  return rejectionOutcome('L', rejection.value);
}

// R1-04: every rejection-expecting scenario carries its STRUCTURED expected
// violation identity (sqlstate + table/column/constraint where applicable).
// The identity is recorded in evidence OBSERVED-vs-EXPECTED; observed values
// are classified from the actually thrown value, never reconstructed from
// these expectations.
export const SCENARIOS = Object.freeze([
  Object.freeze({ id: 'A', label: 'valid same-household occurrence insertion succeeds', fn: scenarioA, expectedViolation: null }),
  Object.freeze({ id: 'B', label: 'NULL household_id insertion rejected (SQLSTATE 23502)', fn: scenarioB, expectedViolation: Object.freeze({ sqlstate: '23502', table: 'task_occurrences', column: 'household_id' }) }),
  Object.freeze({ id: 'C', label: 'nonexistent household_id insertion rejected (SQLSTATE 23503)', fn: scenarioC, expectedViolation: Object.freeze({ sqlstate: '23503', constraintNames: Object.freeze(['occurrences_household_fk', 'occurrences_task_household_fk']) }) }),
  Object.freeze({ id: 'D', label: 'cross-household occurrence insertion rejected (occurrences_task_household_fk)', fn: scenarioD, expectedViolation: Object.freeze({ sqlstate: '23503', constraintNames: Object.freeze(['occurrences_task_household_fk']) }) }),
  Object.freeze({ id: 'E', label: 'cross-household ownership update rejected (occurrences_task_household_fk)', fn: scenarioE, expectedViolation: Object.freeze({ sqlstate: '23503', constraintNames: Object.freeze(['occurrences_task_household_fk']) }) }),
  Object.freeze({ id: 'F', label: 'cross-household task reassignment rejected (occurrences_task_household_fk)', fn: scenarioF, expectedViolation: Object.freeze({ sqlstate: '23503', constraintNames: Object.freeze(['occurrences_task_household_fk']) }) }),
  Object.freeze({ id: 'G', label: 'nonexistent recurring task reference rejected (SQLSTATE 23503)', fn: scenarioG, expectedViolation: Object.freeze({ sqlstate: '23503', constraintNames: Object.freeze(['task_occurrences_task_id_recurring_tasks_id_fk', 'occurrences_task_household_fk']) }) }),
  Object.freeze({ id: 'H', label: 'parent task ownership reassignment rejected (occurrences_task_household_fk)', fn: scenarioH, expectedViolation: Object.freeze({ sqlstate: '23503', constraintNames: Object.freeze(['occurrences_task_household_fk']) }) }),
  Object.freeze({ id: 'I', label: 'existing task deletion cascades to occurrences', fn: scenarioI, expectedViolation: null }),
  Object.freeze({ id: 'J', label: 'household deletion cascades through tasks to occurrences', fn: scenarioJ, expectedViolation: null }),
  Object.freeze({ id: 'K', label: 'legitimate same-household task reassignment succeeds', fn: scenarioK, expectedViolation: null }),
  Object.freeze({ id: 'L', label: 'transaction rollback leaves complete application-state restoration', fn: scenarioL, expectedViolation: Object.freeze({ sqlstate: '23502', table: 'task_occurrences', column: 'household_id' }) }),
]);

/**
 * R1-04: classify the OBSERVED violation identity from the actually thrown
 * error objects. When a scenario converts a database rejection into a
 * ScenarioFailure, the underlying error is preserved as `cause`; classification
 * walks that chain so the structured identity fields come from the operation
 * itself — never from an expectation.
 *
 * Follow-up (Codex review of f467fd1): returns the structured identity fields
 * when an identity WAS observed somewhere in the chain, otherwise null — an
 * all-null identity is never fabricated where none was observed. Only
 * explicitly tagged operation rejections reach classification.
 */
function classifyObservedViolation(value) {
  let current = value;
  for (let depth = 0; depth < 4; depth += 1) {
    const classified = classifyPgError(current);
    if (classified.sqlstate !== null || classified.constraint !== null
      || classified.table !== null || classified.column !== null) {
      return identityFieldsOf(classified);
    }
    const cause = current instanceof Error ? current.cause : undefined;
    if (cause === undefined || cause === null) break;
    current = cause;
  }
  // No identity field was observed anywhere in the chain — the operation
  // identity was NOT observed; keep null (never fabricate an identity).
  return null;
}

/**
 * Execute ONE scenario in an isolated transaction with guaranteed ROLLBACK and
 * complete application-state restoration verification.
 *
 * Returns { id, label, ok, scenarioError, observedViolation, expectedViolation,
 * rollbackFailed, rollbackError, restoration, restorationError }.
 *
 * R1-02: success requires an EXPLICIT, observed successful completion —
 * exception occurrence is tracked with sentinel booleans, never truthiness,
 * so a thrown null/undefined/false/0/'' is recorded as a FAILURE. A failed
 * ROLLBACK compromises the transaction/client: it is reported and the runner
 * stops further mutations (fail closed). Mocks prove this logic only; actual
 * PostgreSQL constraint behavior is verified in the separately authorized
 * WP4B-2 live run.
 *
 * R1-04: observedViolation is classified from the ACTUALLY thrown value and
 * expectedViolation comes from the scenario definition; observed values are
 * never reconstructed from expectations.
 *
 * Follow-up (WP4B-1B-R1): the scenario function MUST return an explicit,
 * validated outcome (see validateScenarioOutcome): a missing, malformed,
 * wrong-scenario, false or incomplete outcome is a scenario FAILURE — a
 * no-op scenario can never masquerade as success. For expected rejections the
 * OBSERVED identity fields come from the actual operation's outcome and are
 * kept SEPARATE from the approved expectation. Attribution is EXPLICIT (Codex
 * review of f467fd1): observedViolation is classified ONLY from an operation
 * rejection TAGGED by the scenario fn (caught at the intended operation,
 * including mismatches); BEGIN, setup/precondition, outcome-validation and
 * ROLLBACK failures keep it null — there the operation identity was not
 * observed. Only safe structured identity fields are recorded — raw driver
 * messages are NEVER persisted; scenarioError and rollbackError are controlled,
 * phase-specific diagnostics (including falsy throws). Dual failures preserve
 * BOTH diagnostics.
 */
export async function executeScenario(client, scenario) {
  // Before-capture runs outside any scenario transaction (autocommit). If the
  // client is already compromised this throws — the runner fails closed.
  const before = await captureAllRows(client);
  // R1-02: sentinel flags — an exception that occurred is tracked independently
  // of its value, so falsy thrown values (null/undefined/false/0/'') can never
  // masquerade as success.
  let scenarioErrored = false;
  let scenarioError;
  // Follow-up (Codex review of f467fd1): attribution is EXPLICIT — only an
  // operation rejection TAGGED by the scenario fn (caught at the intended
  // operation) is ever classified as the intended operation's violation
  // identity. BEGIN, setup/precondition, outcome-validation and ROLLBACK
  // failures surface through the generic scenario error slot but never
  // contribute observedViolation.
  let fnErrored = false;
  let fnError;
  let beganTransaction = false;
  let rollbackFailed = false;
  let rollbackError;
  let observedViolation = null;
  try {
    await client.query('BEGIN');
    beganTransaction = true;
    const outcome = await scenario.fn(client);
    // Follow-up: the explicit outcome contract is enforced HERE, before any
    // success can be recorded. A missing/undefined/no-op/false/malformed or
    // wrong-scenario outcome fails the scenario.
    const contract = validateScenarioOutcome(scenario, outcome);
    if (!contract.ok) {
      fnErrored = true;
      fnError = new ScenarioFailure(
        scenario.id,
        `scenario outcome contract violation: ${contract.problems.join('; ')}`,
      );
      // A contract violation ALWAYS fails the scenario — it can never
      // masquerade as success via a healthy restoration comparison.
      scenarioErrored = true;
      scenarioError = fnError;
      // Outcome validation failed: no operation identity is attributed —
      // observedViolation stays null. A malformed outcome never fabricates
      // an observed identity (Codex review of f467fd1).
    } else if (expectsExpectedRejection(scenario)) {
      // Successful expected rejection: retain the OBSERVED identity the actual
      // operation produced (never reconstructed from the expectation).
      observedViolation = outcomeIdentityFields(outcome);
    }
  } catch (err) {
    scenarioErrored = true;
    scenarioError = err;
    fnErrored = true;
    fnError = err;
  }
  if (beganTransaction) {
    try {
      await client.query('ROLLBACK');
    } catch (err) {
      rollbackFailed = true;
      rollbackError = err;
      if (!scenarioErrored) {
        scenarioErrored = true;
        scenarioError = err;
      }
    }
  }
  let restoration = null;
  let restorationError = null;
  if (!rollbackFailed) {
    try {
      const after = await captureAllRows(client);
      const ok = JSON.stringify(before) === JSON.stringify(after);
      restoration = {
        ok,
        detail: ok ? 'complete application state identical before/after rollback' : 'application state changed despite rollback',
      };
    } catch (err) {
      restorationError = phaseDiagnostic(err, 'restoration');
      if (!scenarioErrored) {
        scenarioErrored = true;
        scenarioError = err;
      }
    }
  }
  // Follow-up (Codex review of f467fd1): attribution is EXPLICIT — only an
  // operation rejection TAGGED by the scenario fn contributes observed
  // violation identity (including mismatches). classifyObservedViolation
  // returns null when no identity field was observed, so BEGIN, setup/
  // precondition, outcome-validation and ROLLBACK failures keep it null.
  if (fnErrored && observedViolation === null && isOperationRejection(fnError)) {
    observedViolation = classifyObservedViolation(fnError);
  }
  // Explicit success contract: every failure dimension must be absent and the
  // restoration comparison must have actually run and observed identity. An
  // empty or missing result can never be a success.
  const ok = !scenarioErrored && !rollbackFailed && restoration !== null && restoration.ok === true;
  return {
    id: scenario.id,
    label: scenario.label,
    ok,
    scenarioError: scenarioErrored ? phaseDiagnostic(scenarioError, 'operation') : null,
    observedViolation,
    expectedViolation: scenario.expectedViolation ?? null,
    rollbackFailed,
    // Follow-up: dual failures preserve BOTH controlled, phase-specific
    // diagnostics — the operation failure (scenarioError) AND the ROLLBACK
    // failure (rollbackError), including falsy operation failures. Raw
    // driver messages are never persisted (phaseDiagnostic).
    rollbackError: rollbackFailed ? phaseDiagnostic(rollbackError, 'rollback') : null,
    restoration,
    restorationError,
  };
}

/** Structured identity fields only — raw database messages are never persisted. */
function identityFieldsOf(classified) {
  return {
    sqlstate: classified.sqlstate,
    table: classified.table,
    constraint: classified.constraint,
    column: classified.column,
  };
}