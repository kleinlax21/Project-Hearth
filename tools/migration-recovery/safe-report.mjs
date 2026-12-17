/**
 * Stage 2A.1B-WP2B-1 — Safe error reporting shared by both migration runners.
 *
 * Independent review finding (Codex, WP2A-R3): the previous describeThrown()
 * forwarded error.message without redaction; a synthetic connection error
 * containing a simulated PostgreSQL URL exposed its synthetic password in
 * output. This corrects the earlier documentation claim that the function was
 * inherently credential-safe.
 *
 * Protection layers:
 *   1. Any credential-bearing URL (postgres:// or postgresql:// with user:pass@)
 *      has its entire userinfo component replaced, keeping host/port/database
 *      diagnostics available.
 *   2. Explicitly registered secrets (e.g. the supplied password) are replaced
 *      wherever they appear, even in bare fragments that are not URLs.
 *   3. Both Error instances and thrown string/other values are covered.
 *
 * This module never prints credentials itself and never throws.
 */

const registeredSecrets = new Set();

/** Register a secret value (e.g. a supplied password) for redaction. */
export function registerSecret(value) {
  if (typeof value === 'string' && value !== '') {
    registeredSecrets.add(value);
  }
}

/** Remove all registered secrets (test isolation only). */
export function clearRegisteredSecrets() {
  registeredSecrets.clear();
}

/** Number of registered secrets (test introspection only). */
export function getRegisteredSecretCount() {
  return registeredSecrets.size;
}

// Credential-bearing URL userinfo: scheme://<anything up to @>@
// Keeps the scheme and everything after the @ (host:port/database) visible.
const CREDENTIAL_URL_RE = /((?:postgres(?:ql)?):\/\/)[^/\s@]*@/g;

/**
 * Redact credential-bearing URLs and registered secret values from text.
 * Returns a string; never throws.
 */
export function redactSensitive(text) {
  let out;
  try {
    out = typeof text === 'string' ? text : String(text ?? '');
  } catch {
    return '<unstringifiable value>';
  }
  out = out.replace(CREDENTIAL_URL_RE, '$1[REDACTED-CREDENTIALS]@');
  for (const secret of registeredSecrets) {
    if (secret && out.includes(secret)) {
      out = out.split(secret).join('[REDACTED-SECRET]');
    }
  }
  return out;
}

/**
 * Safe description of a thrown/rejected value for reporting.
 *
 * Covers Error instances (message + standard error code when present) and
 * arbitrary thrown values (strings, null, objects). All output is redacted.
 */
export function describeThrown(value) {
  if (value instanceof Error) {
    let codePart = '';
    const code = value.code;
    if (typeof code === 'string' || typeof code === 'number') {
      codePart = ` (code: ${redactSensitive(String(code))})`;
    }
    return `${redactSensitive(value.message)}${codePart}`;
  }
  try {
    return redactSensitive(String(value));
  } catch {
    return '<unstringifiable thrown value>';
  }
}

/**
 * Best-effort registration of the password embedded in a connection URL for
 * subsequent redaction. Never returns or logs the password; silently ignores
 * unparseable input (the target guard is the authority on validity).
 *
 * R2B-02: WHATWG URL parsing keeps the userinfo PERCENT-ENCODED
 * (url.password === the raw encoded form), while the installed pg driver
 * (pg-connection-string) delivers the DECODED value to PostgreSQL. Both
 * representations of a supplied credential can therefore appear in error
 * paths, so BOTH the encoded and the decoded-once form are registered here,
 * before any reporting path could expose them. Malformed percent-encoding is
 * NOT decoded (and never reproduced in output); the connection-properties
 * boundary rejects such configurations safely.
 */
export function registerPasswordFromUrl(candidate) {
  if (typeof candidate !== 'string' || candidate === '') return;
  try {
    const parsed = new URL(candidate);
    // 1. The encoded form exactly as it appears in the URL.
    registerSecret(parsed.password);
    // 2. The decoded-once form that PostgreSQL actually receives.
    try {
      const decoded = decodeURIComponent(parsed.password);
      if (decoded !== parsed.password) registerSecret(decoded);
    } catch {
      // Malformed percent-encoding: the encoded form is still registered.
      // The upgrade connection-properties boundary rejects such credentials.
    }
  } catch {
    // Not a parseable URL — nothing to register. Validation happens elsewhere.
  }
}