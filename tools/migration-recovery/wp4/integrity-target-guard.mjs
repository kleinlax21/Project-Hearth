/**
 * Stage 2A.1B-WP4B-1A - fail-closed target guard for the isolated integrity
 * verification target (occurrence integrity chain; future WP4B-2 live run).
 *
 * Deliberately independent of target-guard.mjs (WP2A, port 5434),
 * upgrade-target-guard.mjs (WP2B, port 5435) and
 * wp3/backfill-target-guard.mjs (WP3B, port 5436). Each runner accepts
 * EXCLUSIVELY its own dedicated target:
 *
 *   host      127.0.0.1 (exact loopback literal)
 *   port      5437
 *   database  hearth_migration_integrity_test
 *   user      hearth_integrity_test
 *   password  must be supplied (never hardcoded, never logged)
 *
 * There is NO fallback to DATABASE_URL, development, standard test, WP2A,
 * WP2B or WP3B configuration. Any malformed, missing or unexpected
 * configuration throws IntegrityTargetValidationError; callers must never
 * proceed to mutation after an error.
 *
 * WP4B-1A is validation-only: this module never imports a database client,
 * never connects, never reads process.env and has no import-time side
 * effects. Port 5437 is a proposed future allocation; nothing is probed,
 * reserved or bound here.
 *
 * Strict input handling (binding Codex clarification): Node's WHATWG URL
 * parser NORMALIZES several noncanonical representations - empirically
 * confirmed on this machine: zero-padded ports (":05437" -> "5437"),
 * uppercase schemes, leading/trailing whitespace, embedded control
 * characters and trailing "?" / "#" delimiters are all erased by parsing,
 * so post-parse component comparison alone would accept them. Validation
 * therefore rejects on the ORIGINAL raw input structure first, then
 * cross-checks the parsed components as defense in depth. Validation error
 * messages never reproduce the supplied input, so no credential material can
 * leak through diagnostics. The parsed password component equals the raw
 * password component exactly for every canonical form accepted here
 * (non-special scheme: the parser preserves userinfo verbatim).
 *
 * Canonical raw contract for the password component: non-empty, containing
 * no literal ':' or '@' and no non-ASCII characters (ambiguous
 * representations must be percent-encoded, e.g. %3A / %40), with every '%'
 * followed by exactly two hex digits. WP4B-1A-R1-02: one shared internal
 * parsing contract (decodeCredentialOnce) is used by BOTH public entry
 * points - validateIntegrityTarget() and integrityConnectionProperties() -
 * so they can never disagree: malformed percent-encoding and invalid-UTF-8
 * percent-encoded sequences are rejected, decoded NUL characters are
 * rejected (NUL_CREDENTIAL), and a validly encoded password is decoded
 * EXACTLY ONCE so pg receives precisely the credential PostgreSQL expects.
 * No credential content is reproduced in any error message, and the decoded
 * credential only ever reaches integrityConnectionProperties()'s discrete
 * connection-properties result - never a public sanitized interface.
 */

export const EXPECTED_INTEGRITY_TARGET = Object.freeze({
  protocol: 'postgresql:',
  hostname: '127.0.0.1',
  port: '5437',
  database: 'hearth_migration_integrity_test',
  user: 'hearth_integrity_test',
});

export class IntegrityTargetValidationError extends Error {
  constructor(reason, message) {
    super(message);
    this.name = 'IntegrityTargetValidationError';
    this.reason = reason;
  }
}

const SCHEME_RE = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const HEX_RE = /^[0-9a-fA-F]{2}$/;

function fail(reason, message) {
  throw new IntegrityTargetValidationError(reason, message);
}

/**
 * Validate the raw candidate connection URL against the authorized integrity
 * target. Returns ONLY approved nonsecret target identity properties
 * (hostname, port, database, user) - WP4B-1A-R1-01: the result deliberately
 * contains NO url field and no credential material of any form, so JSON
 * serialization of the result is credential-safe. Throws
 * IntegrityTargetValidationError otherwise; error messages never embed the
 * supplied input, so no credential material can leak through diagnostics.
 *
 * @param {unknown} candidate - candidate connection URL (typically from env)
 * @returns {{ hostname: string, port: string, database: string, user: string }}
 */
export function validateIntegrityTarget(candidate) {
  if (typeof candidate !== 'string' || candidate.trim() === '') {
    fail(
      'MISSING_CONFIG',
      'Missing integrity target configuration: HEARTH_MIGRATION_INTEGRITY_TEST_URL is not set or is empty.',
    );
  }

  // Raw structure must be checked BEFORE parsing: the WHATWG parser erases
  // whitespace, control characters, noncanonical ports and empty query or
  // fragment delimiters, making those forms indistinguishable after parsing.
  if (/[\s\x00-\x1f\x7f]/.test(candidate)) {
    fail(
      'RAW_WHITESPACE_OR_CONTROL',
      'Integrity target configuration contains whitespace or control characters; refusing noncanonical raw input.',
    );
  }
  if (!candidate.startsWith('postgresql://')) {
    if (SCHEME_RE.test(candidate)) {
      fail(
        'UNSUPPORTED_PROTOCOL',
        'Unsupported protocol; only the exact scheme "postgresql://" is accepted for the integrity target.',
      );
    }
    fail('INVALID_URL', 'Integrity target configuration is not a valid connection URL.');
  }

  const afterScheme = candidate.slice('postgresql://'.length);
  const slashIdx = afterScheme.indexOf('/');
  if (slashIdx < 0) {
    fail('UNEXPECTED_DATABASE', 'Integrity target configuration is missing the database path component.');
  }

  const authority = afterScheme.slice(0, slashIdx);
  const dbPart = afterScheme.slice(slashIdx);

  // Exactly one '@' is authorized. Multiple '@' characters create ambiguous
  // credential/host interpretations and are rejected.
  const atCount = authority.split('@').length - 1;
  if (atCount > 1) {
    fail(
      'AMBIGUOUS_AUTHORITY',
      'Connection authority contains multiple "@" characters; ambiguous credential/host interpretations are rejected.',
    );
  }
  if (atCount === 0) {
    fail(
      'MISSING_PASSWORD',
      'Connection authority is missing the required user:password credential component.',
    );
  }

  const atIdx = authority.indexOf('@');
  const userinfo = authority.slice(0, atIdx);
  const hostPart = authority.slice(atIdx + 1);

  // Exact literal host:port. Only 127.0.0.1:5437 is authorized; every other
  // form (localhost, ::1, other addresses, zero-padded or empty ports, other
  // ports, missing port) is rejected.
  if (hostPart !== `${EXPECTED_INTEGRITY_TARGET.hostname}:${EXPECTED_INTEGRITY_TARGET.port}`) {
    if (hostPart === EXPECTED_INTEGRITY_TARGET.hostname || hostPart.startsWith(`${EXPECTED_INTEGRITY_TARGET.hostname}:`)) {
      fail(
        'UNEXPECTED_PORT',
        'Rejected port; only port 5437 (the isolated integrity test target) is authorized.',
      );
    }
    fail(
      'NON_LOOPBACK_HOST',
      'Rejected host; only the exact loopback literal 127.0.0.1 is authorized (not "localhost", "::1" or any other form).',
    );
  }

  // Database path: exactly one canonical component; query/fragment delimiters
  // are rejected even when empty (they are indistinguishable after parsing).
  if (dbPart !== `/${EXPECTED_INTEGRITY_TARGET.database}`) {
    if (dbPart.includes('?') || dbPart.includes('#')) {
      fail(
        'OVERRIDE_PARAMS',
        'Connection query parameters or fragments are rejected because they can override the validated target.',
      );
    }
    fail(
      'UNEXPECTED_DATABASE',
      'Rejected database path; expected exactly "/hearth_migration_integrity_test".',
    );
  }

  // Userinfo: exact literal user; non-empty raw password in canonical form.
  const colonIdx = userinfo.indexOf(':');
  if (colonIdx < 0) {
    fail(
      'MISSING_PASSWORD',
      'Connection userinfo is missing the required password component.',
    );
  }
  const rawUser = userinfo.slice(0, colonIdx);
  const rawPassword = userinfo.slice(colonIdx + 1);
  if (rawUser !== EXPECTED_INTEGRITY_TARGET.user) {
    fail(
      'UNEXPECTED_USER',
      'Rejected user; expected "hearth_integrity_test". Percent-encoded or ambiguous user representations are rejected as noncanonical.',
    );
  }
  if (rawPassword === '') {
    fail(
      'MISSING_PASSWORD',
      'Missing password for the integrity target; refusing to connect fail-open.',
    );
  }
  if (rawPassword.includes(':')) {
    fail(
      'NONCANONICAL_CREDENTIAL',
      'Raw password contains a literal ":"; ambiguous credential representations must be percent-encoded (e.g. %3A).',
    );
  }
  for (const ch of rawPassword) {
    if (ch.codePointAt(0) > 0x7e) {
      fail(
        'NONCANONICAL_CREDENTIAL',
        'Raw password contains non-ASCII characters; credential representations must be ASCII (use percent-encoding for other characters).',
      );
    }
  }
  // WP4B-1A-R1-02: the single shared credential parsing contract. The
  // decoded value is intentionally discarded here - validation only needs
  // the acceptance decision, and the decoded credential must never reach a
  // public sanitized interface.
  decodeCredentialOnce(rawPassword);

  // Defense in depth: the parsed components must agree exactly with the raw
  // analysis. For the postgresql (non-special) scheme the parser preserves
  // userinfo verbatim, so parsed.password === rawPassword for every canonical
  // form; any disagreement means an unexpected parser normalization and fails
  // closed.
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    fail('INVALID_URL', 'Integrity target configuration could not be parsed as a URL.');
  }
  if (
    parsed.protocol !== EXPECTED_INTEGRITY_TARGET.protocol ||
    parsed.hostname !== EXPECTED_INTEGRITY_TARGET.hostname ||
    parsed.port !== EXPECTED_INTEGRITY_TARGET.port ||
    parsed.username !== EXPECTED_INTEGRITY_TARGET.user ||
    parsed.password !== rawPassword ||
    parsed.pathname !== `/${EXPECTED_INTEGRITY_TARGET.database}` ||
    parsed.search !== '' ||
    parsed.hash !== ''
  ) {
    fail(
      'NONCANONICAL_INPUT',
      'Parsed URL components disagree with the validated raw form; refusing an ambiguous or noncanonical configuration.',
    );
  }

  return {
    hostname: parsed.hostname,
    port: parsed.port,
    database: parsed.pathname.replace(/^\//, ''),
    user: parsed.username,
  };
}

/**
 * Assert every '%' in the raw password is followed by exactly two hex digits.
 * Rejects malformed percent-encoding WITHOUT reproducing any credential
 * content in the error.
 */
function assertValidPercentEncoding(rawPassword) {
  for (let i = 0; i < rawPassword.length; i++) {
    if (rawPassword[i] !== '%') continue;
    const ok = i + 2 < rawPassword.length && HEX_RE.test(rawPassword.slice(i + 1, i + 3));
    if (!ok) {
      throw new IntegrityTargetValidationError(
        'MALFORMED_CREDENTIAL_ENCODING',
        'Integrity target credentials contain malformed percent-encoding; refusing to connect (no credential content is reproduced).',
      );
    }
  }
}

/**
 * WP4B-1A-R1-02 - the SINGLE credential parsing and validation contract,
 * shared by every public entry point (validateIntegrityTarget and
 * integrityConnectionProperties) so acceptance/rejection can never disagree:
 *
 *   1. every '%' must be followed by exactly two hex digits;
 *   2. the raw component must decode via exactly ONE decodeURIComponent
 *      operation to valid UTF-8 (invalid-UTF-8 sequences such as %FF or
 *      %C3%28 are rejected, never silently accepted);
 *   3. the decoded credential must not contain a NUL character.
 *
 * There is no trimming, normalization or double-decoding. Legitimately
 * encoded credentials decode exactly once (e.g. %2500 -> the literal text
 * "%00" is preserved as intended). INTERNAL helper: the returned decoded
 * credential must only be passed to integrityConnectionProperties()'s
 * discrete connection-properties result - never through a public sanitized
 * interface, error message or diagnostic.
 */
function decodeCredentialOnce(rawPassword) {
  assertValidPercentEncoding(rawPassword);
  let decoded;
  try {
    // Exactly ONE decode operation - the decoded form is what PostgreSQL
    // expects. decodeURIComponent throws URIError on invalid UTF-8.
    decoded = decodeURIComponent(rawPassword);
  } catch {
    throw new IntegrityTargetValidationError(
      'MALFORMED_CREDENTIAL_ENCODING',
      'Integrity target credentials contain malformed or invalid-UTF-8 percent-encoding; refusing to connect (no credential content is reproduced).',
    );
  }
  if (decoded.includes('\u0000')) {
    throw new IntegrityTargetValidationError(
      'NUL_CREDENTIAL',
      'Decoded integrity target credential contains a NUL character; refusing to connect (no credential content is reproduced).',
    );
  }
  return decoded;
}

/**
 * Build EXPLICIT pg connection properties from the validated target.
 *
 * The future runner must pass these discrete properties (not a connection
 * string) to pg.Pool so the driver cannot reinterpret anything. The password
 * is decoded EXACTLY ONCE (the decoded form is what PostgreSQL expects) and
 * must never be logged or persisted.
 *
 * @param {unknown} candidate - candidate connection URL (typically from env)
 * @returns {{ host: string, port: number, user: string, password: string, database: string }}
 */
export function integrityConnectionProperties(candidate) {
  validateIntegrityTarget(candidate);
  // Re-extract the raw password component from the validated canonical form.
  // validateIntegrityTarget guarantees: exact scheme, exactly one '@', exact
  // literal user, non-empty canonical ASCII password.
  const afterScheme = candidate.slice('postgresql://'.length);
  const atIdx = afterScheme.indexOf('@');
  const userinfo = afterScheme.slice(0, atIdx);
  const colonIdx = userinfo.indexOf(':');
  const rawPassword = userinfo.slice(colonIdx + 1);
  // WP4B-1A-R1-02: the SAME shared parsing contract as validateIntegrityTarget
  // (malformed encoding, invalid UTF-8 and decoded NUL rejected identically);
  // the credential is decoded EXACTLY ONCE and returned only as a discrete
  // connection property for the future PostgreSQL client - never logged,
  // persisted or exposed through any sanitized interface.
  const password = decodeCredentialOnce(rawPassword);
  return {
    host: EXPECTED_INTEGRITY_TARGET.hostname,
    port: Number(EXPECTED_INTEGRITY_TARGET.port),
    user: EXPECTED_INTEGRITY_TARGET.user,
    password,
    database: EXPECTED_INTEGRITY_TARGET.database,
  };
}

/**
 * Safe one-line description of an integrity target for logging (no secrets).
 * Never throws; never reproduces the supplied input.
 */
export function describeIntegrityTarget(candidate) {
  try {
    validateIntegrityTarget(candidate);
    return `${EXPECTED_INTEGRITY_TARGET.user}@${EXPECTED_INTEGRITY_TARGET.hostname}:${EXPECTED_INTEGRITY_TARGET.port}/${EXPECTED_INTEGRITY_TARGET.database}`;
  } catch (err) {
    const reason = err instanceof IntegrityTargetValidationError && typeof err.reason === 'string'
      ? err.reason
      : 'unknown';
    return `<invalid integrity target: ${reason}>`;
  }
}