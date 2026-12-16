/**
 * Stage 2A.1B-WP2A — Isolated migration verification target guard.
 *
 * FAIL-CLOSED configuration validation for the disposable migration test
 * database. This module performs CONFIGURATION VALIDATION ONLY: it never
 * opens a network connection, never prints credentials, and rejects any
 * target that does not exactly match the authorized isolated target:
 *
 *   host      127.0.0.1 (loopback only)
 *   port      5434
 *   database  hearth_migration_test
 *   user      hearth
 *   password  must be supplied (never hardcoded, never logged)
 *   query parameters: rejected (they can override the validated target)
 *
 * Any malformed, missing, or unexpected configuration throws
 * TargetValidationError. Callers must not proceed to migration on error.
 */

export const EXPECTED_TARGET = Object.freeze({
  protocol: 'postgresql:',
  hostname: '127.0.0.1',
  port: '5434',
  database: 'hearth_migration_test',
  user: 'hearth',
});

export class TargetValidationError extends Error {
  constructor(reason, message) {
    super(message);
    this.name = 'TargetValidationError';
    this.reason = reason;
  }
}

/**
 * Validate a candidate connection URL against the authorized isolated target.
 * Returns a sanitized descriptor (never contains the password) or throws.
 *
 * @param {unknown} candidate - candidate connection URL (typically from env)
 * @returns {{ url: string, hostname: string, port: string, database: string, user: string }}
 */
export function validateMigrationTestTarget(candidate) {
  if (typeof candidate !== 'string' || candidate.trim() === '') {
    throw new TargetValidationError(
      'MISSING_CONFIG',
      'Missing migration test target configuration: HEARTH_MIGRATION_TEST_URL is not set.',
    );
  }

  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new TargetValidationError(
      'INVALID_URL',
      'Migration test target configuration is not a valid URL.',
    );
  }

  if (parsed.protocol !== EXPECTED_TARGET.protocol) {
    throw new TargetValidationError(
      'UNSUPPORTED_PROTOCOL',
      `Unsupported protocol "${parsed.protocol}"; expected "${EXPECTED_TARGET.protocol}".`,
    );
  }

  // Loopback-only: accept exactly 127.0.0.1. Reject all other hosts, including
  // names that could resolve elsewhere (e.g. localhost -> ::1).
  if (parsed.hostname !== EXPECTED_TARGET.hostname) {
    throw new TargetValidationError(
      'NON_LOOPBACK_HOST',
      `Rejected host "${parsed.hostname}"; only the loopback address ${EXPECTED_TARGET.hostname} is authorized.`,
    );
  }

  if (parsed.port !== EXPECTED_TARGET.port) {
    throw new TargetValidationError(
      'UNEXPECTED_PORT',
      `Rejected port "${parsed.port}"; only port ${EXPECTED_TARGET.port} (isolated migration test target) is authorized.`,
    );
  }

  if (parsed.username !== EXPECTED_TARGET.user) {
    throw new TargetValidationError(
      'UNEXPECTED_USER',
      `Rejected user "${parsed.username}"; expected "${EXPECTED_TARGET.user}".`,
    );
  }

  if (parsed.password === '') {
    throw new TargetValidationError(
      'MISSING_PASSWORD',
      'Missing password for the migration test target; refusing to connect fail-open.',
    );
  }

  if (parsed.pathname !== `/${EXPECTED_TARGET.database}`) {
    throw new TargetValidationError(
      'UNEXPECTED_DATABASE',
      `Rejected database path "${parsed.pathname}"; expected "/${EXPECTED_TARGET.database}".`,
    );
  }

  // Query parameters (host, port, dbname, options, sslmode, ...) can override
  // the validated target at the driver level. Reject any of them.
  if (parsed.search !== '') {
    throw new TargetValidationError(
      'OVERRIDE_PARAMS',
      'Connection query parameters are rejected because they can override the validated target.',
    );
  }

  if (parsed.hash !== '') {
    throw new TargetValidationError(
      'OVERRIDE_PARAMS',
      'URL fragments are rejected for the migration test target.',
    );
  }

  return {
    url: parsed.toString(),
    hostname: parsed.hostname,
    port: parsed.port,
    database: parsed.pathname.replace(/^\//, ''),
    user: parsed.username,
  };
}

/**
 * Safe one-line description of a target for logging (never includes secrets).
 */
export function describeTarget(candidate) {
  try {
    const t = validateMigrationTestTarget(candidate);
    return `${t.user}@${t.hostname}:${t.port}/${t.database}`;
  } catch (err) {
    return `<invalid target: ${err.reason ?? 'unknown'}>`;
  }
}