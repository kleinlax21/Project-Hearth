/**
 * Stage 2A.1B-WP2B-1 — Fail-closed guard for the isolated UPGRADE verification
 * target (existing-household upgrade testing).
 *
 * This guard is deliberately independent of target-guard.mjs (WP2A, port
 * 5434). Each runner accepts EXCLUSIVELY its own dedicated target:
 *
 *   host      127.0.0.1 (loopback only)
 *   port      5435
 *   database  hearth_migration_upgrade_test
 *   user      hearth_upgrade_test
 *   password  must be supplied (never hardcoded, never logged)
 *   query parameters / fragments: rejected (they can override the target)
 *
 * There is NO fallback to DATABASE_URL, development, standard test or
 * WP2A migration-test configuration. Any malformed, missing or unexpected
 * configuration throws UpgradeTargetValidationError; callers must not proceed
 * to mutation on error.
 */

export const EXPECTED_UPGRADE_TARGET = Object.freeze({
  protocol: 'postgresql:',
  hostname: '127.0.0.1',
  port: '5435',
  database: 'hearth_migration_upgrade_test',
  user: 'hearth_upgrade_test',
});

export class UpgradeTargetValidationError extends Error {
  constructor(reason, message) {
    super(message);
    this.name = 'UpgradeTargetValidationError';
    this.reason = reason;
  }
}

/**
 * Validate a candidate connection URL against the authorized upgrade target.
 * Returns a sanitized descriptor (never contains the password) or throws.
 *
 * @param {unknown} candidate - candidate connection URL (typically from env)
 * @returns {{ url: string, hostname: string, port: string, database: string, user: string }}
 */
export function validateUpgradeTarget(candidate) {
  if (typeof candidate !== 'string' || candidate.trim() === '') {
    throw new UpgradeTargetValidationError(
      'MISSING_CONFIG',
      'Missing upgrade test target configuration: HEARTH_MIGRATION_UPGRADE_TEST_URL is not set.',
    );
  }

  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new UpgradeTargetValidationError(
      'INVALID_URL',
      'Upgrade test target configuration is not a valid URL.',
    );
  }

  if (parsed.protocol !== EXPECTED_UPGRADE_TARGET.protocol) {
    throw new UpgradeTargetValidationError(
      'UNSUPPORTED_PROTOCOL',
      `Unsupported protocol "${parsed.protocol}"; expected "${EXPECTED_UPGRADE_TARGET.protocol}".`,
    );
  }

  // Loopback-only: accept exactly 127.0.0.1. Reject all other hosts, including
  // names that could resolve elsewhere (e.g. localhost -> ::1).
  if (parsed.hostname !== EXPECTED_UPGRADE_TARGET.hostname) {
    throw new UpgradeTargetValidationError(
      'NON_LOOPBACK_HOST',
      `Rejected host "${parsed.hostname}"; only the loopback address ${EXPECTED_UPGRADE_TARGET.hostname} is authorized.`,
    );
  }

  if (parsed.port !== EXPECTED_UPGRADE_TARGET.port) {
    throw new UpgradeTargetValidationError(
      'UNEXPECTED_PORT',
      `Rejected port "${parsed.port}"; only port ${EXPECTED_UPGRADE_TARGET.port} (isolated upgrade test target) is authorized.`,
    );
  }

  if (parsed.username !== EXPECTED_UPGRADE_TARGET.user) {
    throw new UpgradeTargetValidationError(
      'UNEXPECTED_USER',
      `Rejected user "${parsed.username}"; expected "${EXPECTED_UPGRADE_TARGET.user}".`,
    );
  }

  if (parsed.password === '') {
    throw new UpgradeTargetValidationError(
      'MISSING_PASSWORD',
      'Missing password for the upgrade test target; refusing to connect fail-open.',
    );
  }

  if (parsed.pathname !== `/${EXPECTED_UPGRADE_TARGET.database}`) {
    throw new UpgradeTargetValidationError(
      'UNEXPECTED_DATABASE',
      `Rejected database path "${parsed.pathname}"; expected "/${EXPECTED_UPGRADE_TARGET.database}".`,
    );
  }

  // Query parameters (host, port, dbname, options, sslmode, ...) can override
  // the validated target at the driver level. Reject any of them.
  if (parsed.search !== '') {
    throw new UpgradeTargetValidationError(
      'OVERRIDE_PARAMS',
      'Connection query parameters are rejected because they can override the validated target.',
    );
  }

  if (parsed.hash !== '') {
    throw new UpgradeTargetValidationError(
      'OVERRIDE_PARAMS',
      'URL fragments are rejected for the upgrade test target.',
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
 * cannot diverge: the runner passes these discrete properties (not a
 * connection string) to pg.Pool, so the driver cannot reinterpret anything.
 * The password is included but must never be logged or persisted.
 *
 * R2B-02 correction: WHATWG URL parsing keeps the userinfo PERCENT-ENCODED
 * (url.password returns the raw encoded form), while the installed pg driver
 * decodes a connection string EXACTLY ONCE (pg-connection-string). Passing
 * the raw encoded property to pg would therefore supply the wrong credential
 * and could leave the decoded form visible in simulated error output. The
 * validated password is here decoded EXACTLY ONCE — no more, no less — so
 * pg receives precisely the credential PostgreSQL expects. Malformed percent
 * encoding is rejected safely (no credential content is reproduced) instead
 * of being silently mangled; no fallback credential is ever introduced.
 *
 * @param {unknown} candidate - candidate connection URL (typically from env)
 * @returns {{ host: string, port: number, user: string, password: string, database: string }}
 */
export function upgradeConnectionProperties(candidate) {
  const validated = validateUpgradeTarget(candidate);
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
    throw new UpgradeTargetValidationError(
      'MALFORMED_CREDENTIAL_ENCODING',
      'Upgrade target credentials contain malformed percent-encoding; refusing to connect (no credential content is reproduced).',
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
 * Safe one-line description of an upgrade target for logging (no secrets).
 */
export function describeUpgradeTarget(candidate) {
  try {
    const t = validateUpgradeTarget(candidate);
    return `${t.user}@${t.hostname}:${t.port}/${t.database}`;
  } catch (err) {
    return `<invalid upgrade target: ${err.reason ?? 'unknown'}>`;
  }
}