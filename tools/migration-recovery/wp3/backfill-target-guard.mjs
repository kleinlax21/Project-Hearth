/**
 * Stage 2A.1B-WP3B — Fail-closed guard for the isolated BACKFILL verification
 * target (household ownership backfill live verification).
 *
 * This guard is deliberately independent of target-guard.mjs (WP2A, port 5434)
 * and upgrade-target-guard.mjs (WP2B, port 5435). Each runner accepts
 * EXCLUSIVELY its own dedicated target:
 *
 *   host      127.0.0.1 (loopback only)
 *   port      5436
 *   database  hearth_migration_backfill_test
 *   user      hearth_backfill_test
 *   password  must be supplied (never hardcoded, never logged)
 *   query parameters / fragments: rejected (they can override the target)
 *
 * There is NO fallback to DATABASE_URL, development, standard test, WP2A or
 * WP2B configuration. Any malformed, missing or unexpected configuration throws
 * BackfillTargetValidationError; callers must not proceed to mutation on error.
 */

export const EXPECTED_BACKFILL_TARGET = Object.freeze({
  protocol: 'postgresql:',
  hostname: '127.0.0.1',
  port: '5436',
  database: 'hearth_migration_backfill_test',
  user: 'hearth_backfill_test',
});

export class BackfillTargetValidationError extends Error {
  constructor(reason, message) {
    super(message);
    this.name = 'BackfillTargetValidationError';
    this.reason = reason;
  }
}

/**
 * Validate a candidate connection URL against the authorized backfill target.
 * Returns a sanitized descriptor (never contains the password) or throws.
 *
 * @param {unknown} candidate - candidate connection URL (typically from env)
 * @returns {{ url: string, hostname: string, port: string, database: string, user: string }}
 */
export function validateBackfillTarget(candidate) {
  if (typeof candidate !== 'string' || candidate.trim() === '') {
    throw new BackfillTargetValidationError(
      'MISSING_CONFIG',
      'Missing backfill test target configuration: HEARTH_MIGRATION_BACKFILL_TEST_URL is not set.',
    );
  }

  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new BackfillTargetValidationError(
      'INVALID_URL',
      'Backfill test target configuration is not a valid URL.',
    );
  }

  if (parsed.protocol !== EXPECTED_BACKFILL_TARGET.protocol) {
    throw new BackfillTargetValidationError(
      'UNSUPPORTED_PROTOCOL',
      `Unsupported protocol "${parsed.protocol}"; expected "${EXPECTED_BACKFILL_TARGET.protocol}".`,
    );
  }

  // Loopback-only: accept exactly 127.0.0.1. Reject all other hosts, including
  // names that could resolve elsewhere (e.g. localhost -> ::1).
  if (parsed.hostname !== EXPECTED_BACKFILL_TARGET.hostname) {
    throw new BackfillTargetValidationError(
      'NON_LOOPBACK_HOST',
      `Rejected host "${parsed.hostname}"; only the loopback address ${EXPECTED_BACKFILL_TARGET.hostname} is authorized.`,
    );
  }

  if (parsed.port !== EXPECTED_BACKFILL_TARGET.port) {
    throw new BackfillTargetValidationError(
      'UNEXPECTED_PORT',
      `Rejected port "${parsed.port}"; only port ${EXPECTED_BACKFILL_TARGET.port} (isolated backfill test target) is authorized.`,
    );
  }

  if (parsed.username !== EXPECTED_BACKFILL_TARGET.user) {
    throw new BackfillTargetValidationError(
      'UNEXPECTED_USER',
      `Rejected user "${parsed.username}"; expected "${EXPECTED_BACKFILL_TARGET.user}".`,
    );
  }

  if (parsed.password === '') {
    throw new BackfillTargetValidationError(
      'MISSING_PASSWORD',
      'Missing password for the backfill test target; refusing to connect fail-open.',
    );
  }

  if (parsed.pathname !== `/${EXPECTED_BACKFILL_TARGET.database}`) {
    throw new BackfillTargetValidationError(
      'UNEXPECTED_DATABASE',
      `Rejected database path "${parsed.pathname}"; expected "/${EXPECTED_BACKFILL_TARGET.database}".`,
    );
  }
  // Query parameters (host, port, dbname, options, sslmode, ...) can override
  // the validated target at the driver level. Reject any of them.
  if (parsed.search !== '') {
    throw new BackfillTargetValidationError(
      'OVERRIDE_PARAMS',
      'Connection query parameters are rejected because they can override the validated target.',
    );
  }

  if (parsed.hash !== '') {
    throw new BackfillTargetValidationError(
      'OVERRIDE_PARAMS',
      'URL fragments are rejected for the backfill test target.',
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
 * Build EXPLICIT pg connection properties from validated URL components.
 *
 * The validated configuration and the configuration actually consumed by pg
 * cannot diverge: the runner passes these discrete properties (not a connection
 * string) to pg.Pool, so the driver cannot reinterpret anything. The password
 * is included but must never be logged or persisted.
 *
 * Mirrors the WP2B R2B-02 correction: WHATWG URL parsing keeps the userinfo
 * PERCENT-ENCODED, while the installed pg driver decodes a connection string
 * EXACTLY ONCE (pg-connection-string). The validated password is decoded
 * EXACTLY ONCE so pg receives precisely the credential PostgreSQL expects.
 * Malformed percent-encoding is rejected safely (no credential content is
 * reproduced); no fallback credential is ever introduced.
 *
 * @param {unknown} candidate - candidate connection URL (typically from env)
 * @returns {{ host: string, port: number, user: string, password: string, database: string }}
 */
export function backfillConnectionProperties(candidate) {
  const validated = validateBackfillTarget(candidate);
  // Re-parse only to extract the credential component; all other properties
  // come from the validated descriptor above.
  const parsed = new URL(typeof candidate === 'string' ? candidate : '');
  let password;
  try {
    // Exactly ONE decode: the decoded form is what PostgreSQL expects.
    password = decodeURIComponent(parsed.password);
  } catch {
    // Malformed percent-encoding (e.g. '%zz' or a trailing '%'). Reject
    // safely WITHOUT reproducing any credential content.
    throw new BackfillTargetValidationError(
      'MALFORMED_CREDENTIAL_ENCODING',
      'Backfill target credentials contain malformed percent-encoding; refusing to connect (no credential content is reproduced).',
    );
  }
  return {
    host: validated.hostname,
    port: Number(validated.port),
    user: validated.user,
    password,
    database: validated.database,
  };
}

/**
 * Safe one-line description of a backfill target for logging (no secrets).
 */
export function describeBackfillTarget(candidate) {
  try {
    const t = validateBackfillTarget(candidate);
    return `${t.user}@${t.hostname}:${t.port}/${t.database}`;
  } catch (err) {
    return `<invalid backfill target: ${err.reason ?? 'unknown'}>`;
  }
}