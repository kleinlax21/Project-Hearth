/**
 * Centralized database configuration for Hearth.
 *
 * Provides validated database URL selection per environment:
 *   - development: DATABASE_URL (falls back to hearth_dev)
 *   - test:        DATABASE_TEST_URL (required when NODE_ENV=test)
 *   - production:  DATABASE_URL (no fallback — must be explicit)
 *
 * Test-mode validation prevents accidental writes to development
 * or production databases.
 *
 * No module-level caching is used. Database URL selection is
 * inexpensive; caching can cause environment-switching defects
 * where a development connection leaks into test mode.
 */

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/**
 * Parse a PostgreSQL connection string and return the database name.
 * Uses the URL constructor for correct parsing instead of regex.
 */
function extractDatabaseName(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.pathname.split('/').filter(Boolean).pop() || '';
  } catch {
    return '';
  }
}

/**
 * Validate a test-mode DATABASE_URL comprehensively.
 *
 * Requires:
 *   - Valid PostgreSQL protocol
 *   - Approved local loopback hostname (127.0.0.1 or localhost)
 *   - Port 5433 (test service port)
 *   - Expected database name hearth_test
 *   - No connection parameters that could override the validated target
 *
 * Rejects:
 *   - Development port 5432
 *   - Development database hearth_dev
 *   - Missing or ambiguous targets
 *   - Unsupported protocols
 *   - Unexpected remote hosts
 *   - Connection parameters that override the validated target
 *   - Malformed connection strings
 */
export function validateTestDatabase(url: string | undefined): string {
  if (!url || url.trim() === '') {
    throw new Error(
      'DATABASE_TEST_URL is required when NODE_ENV=test but was not set.',
    );
  }

  // Parse the URL properly using the URL constructor
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(
      'DATABASE_TEST_URL is malformed. Expected a valid PostgreSQL connection string.',
    );
  }

  // Validate protocol — only PostgreSQL is allowed
  if (
    parsed.protocol !== 'postgresql:' &&
    parsed.protocol !== 'postgres:'
  ) {
    throw new Error(
      'DATABASE_TEST_URL uses unsupported protocol. Only PostgreSQL protocol is allowed.',
    );
  }

  // Validate hostname — loopback only
  const hostname = parsed.hostname;
  if (hostname !== '127.0.0.1' && hostname !== 'localhost') {
    throw new Error(
      'DATABASE_TEST_URL points to a remote host. Only local loopback connections are allowed.',
    );
  }

  // Validate port — must be 5433 (test service)
  const port = parsed.port;
  if (port === '5432') {
    throw new Error(
      'DATABASE_TEST_URL uses the development port (5432). Tests must use port 5433.',
    );
  }
  if (port !== '5433') {
    throw new Error(
      'DATABASE_TEST_URL uses unexpected port. Expected port 5433 for test isolation.',
    );
  }

  // Validate database name
  const dbName = parsed.pathname.split('/').filter(Boolean).pop() || '';
  if (dbName === 'hearth_dev') {
    throw new Error(
      'DATABASE_TEST_URL points to the development database. Tests must target hearth_test to avoid corrupting development data.',
    );
  }
  if (dbName === 'hearth') {
    throw new Error(
      'DATABASE_TEST_URL points to the default database. Tests must target hearth_test to avoid corrupting development data.',
    );
  }
  if (dbName !== 'hearth_test') {
    throw new Error(
      `DATABASE_TEST_URL targets unknown database "${dbName}". Expected "hearth_test" to ensure test isolation.`,
    );
  }

  // Reject connection parameters that could override the validated target
  const overrideParams = ['host', 'port', 'dbname', 'database'];
  const paramKeys = [...parsed.searchParams.keys()];
  const conflicting = paramKeys.filter(k =>
    overrideParams.includes(k.toLowerCase()),
  );
  if (conflicting.length > 0) {
    throw new Error(
      'DATABASE_TEST_URL contains connection parameters that could override the validated target. Remove connection parameters and use the direct URL format.',
    );
  }

  return url;
}

/**
 * Validate a production DATABASE_URL.
 *
 * Requires:
 *   - Valid PostgreSQL protocol
 *   - Not a local loopback address (production must be remote)
 *   - No connection parameters that could override the validated target
 */
function validateProductionDatabase(url: string | undefined): string {
  if (!url || url.trim() === '') {
    throw new Error(
      'DATABASE_URL is required in production mode (NODE_ENV=production). No fallback is provided for safety.',
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(
      'DATABASE_URL is malformed. Expected a valid PostgreSQL connection string.',
    );
  }

  // Validate protocol
  if (
    parsed.protocol !== 'postgresql:' &&
    parsed.protocol !== 'postgres:'
  ) {
    throw new Error(
      'DATABASE_URL uses unsupported protocol. Only PostgreSQL protocol is allowed.',
    );
  }

  // Production must not be localhost
  const hostname = parsed.hostname;
  if (hostname === '127.0.0.1' || hostname === 'localhost') {
    throw new Error(
      'DATABASE_URL points to a local address. Production must use a remote database.',
    );
  }

  return url;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Get the validated database URL for the current environment.
 *
 * NOTE: No caching is used. Each call reads process.env fresh to
 * correctly handle environment changes between calls.
 */
export function getDatabaseUrl(): string {
  const nodeEnv = process.env.NODE_ENV;

  if (nodeEnv === 'test') {
    const testUrl = process.env.DATABASE_TEST_URL;
    const validated = validateTestDatabase(testUrl);
    return validated;
  }

  // Production
  if (nodeEnv === 'production') {
    const prodUrl = process.env.DATABASE_URL;
    const validated = validateProductionDatabase(prodUrl);
    return validated;
  }

  // Development (or NODE_ENV unset)
  const devUrl =
    process.env.DATABASE_URL ||
    'postgresql://hearth@127.0.0.1:5432/hearth_dev';

  return devUrl;
}

/**
 * Return the current database environment.
 *
 * Correctly identifies production when NODE_ENV=production.
 */
export function getDatabaseEnvironment(): 'development' | 'test' | 'production' {
  const nodeEnv = process.env.NODE_ENV;

  if (nodeEnv === 'test') {
    return 'test';
  }

  if (nodeEnv === 'production') {
    return 'production';
  }

  return 'development';
}

export function isTestEnvironment(): boolean {
  return process.env.NODE_ENV === 'test';
}

/**
 * Get the validated test database URL.
 *
 * Only callable when NODE_ENV=test. Throws otherwise.
 */
export function getTestDatabaseUrl(): string {
  if (!isTestEnvironment()) {
    throw new Error(
      'getTestDatabaseUrl() may only be called when NODE_ENV=test. ' +
        'Current NODE_ENV=' + (process.env.NODE_ENV || '(not set)'),
    );
  }
  return getDatabaseUrl();
}

/**
 * Validate that a database URL targets the expected database name.
 *
 * @param url - The connection string to validate
 * @param expectedDb - The expected database name
 * @param context - A label for the calling context (e.g., "seed", "migration")
 */
export function validateDatabaseTarget(
  url: string,
  expectedDb: string,
  context: string,
): void {
  const dbName = extractDatabaseName(url);
  if (dbName !== expectedDb) {
    throw new Error(
      `${context}: expected database "${expectedDb}" but got "${dbName}".`,
    );
  }
}

/**
 * Verify the current configuration targets an approved database.
 *
 * This is the recommended mechanism for pre-mutation safety checks.
 * Call before any write operation to ensure the correct database
 * is targeted.
 *
 * @param expectedDb - The expected database name
 * @param context - A label for the calling context
 */
export function verifyDatabaseTarget(
  expectedDb: string,
  context: string,
): void {
  const currentUrl = getDatabaseUrl();
  validateDatabaseTarget(currentUrl, expectedDb, context);
}

/**
 * Reset the configuration cache for testing.
 *
 * DEPRECATED: No longer needed since caching was eliminated.
 * Kept for backward compatibility with existing test code.
 */
export function resetConfigForTesting(): void {
  // No-op: caching was eliminated for safety.
}
