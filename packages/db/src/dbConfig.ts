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
 */

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function extractDatabaseName(url: string): string {
  const match = url.match(/\/([^/?]+)(?:\?|$)/);
  return match ? match[1] : '';
}

function validateTestDatabase(url: string | undefined): string {
  if (!url || url.trim() === '') {
    throw new Error(
      'DATABASE_TEST_URL is required when NODE_ENV=test but was not set.',
    );
  }

  const dbName = extractDatabaseName(url);

  if (dbName === 'hearth_dev') {
    throw new Error(
      `DATABASE_TEST_URL points to the development database (${dbName}). ` +
        'Tests must target hearth_test to avoid corrupting development data.',
    );
  }

  if (dbName === 'hearth') {
    throw new Error(
      `DATABASE_TEST_URL points to the default database (${dbName}). ` +
        'Tests must target hearth_test to avoid corrupting development data.',
    );
  }

  if (dbName !== 'hearth_test') {
    throw new Error(
      `DATABASE_TEST_URL targets unknown database "${dbName}". ` +
        'Expected "hearth_test" to ensure test isolation.',
    );
  }

  return url;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

let _config: {
  url: string;
  environment: 'development' | 'test' | 'production';
} | null = null;

function getConfig(): { url: string; environment: 'development' | 'test' | 'production' } {
  if (_config) return _config;

  const nodeEnv = process.env.NODE_ENV;

  if (nodeEnv === 'test') {
    const testUrl = process.env.DATABASE_TEST_URL;
    const validated = validateTestDatabase(testUrl);
    _config = { url: validated, environment: 'test' };
  } else {
    // Non-test mode: use DATABASE_URL with safe fallback for development
    const devUrl =
      process.env.DATABASE_URL ||
      'postgresql://hearth@127.0.0.1:5432/hearth_dev';

    if (nodeEnv === 'production' && (!process.env.DATABASE_URL || process.env.DATABASE_URL.trim() === '')) {
      throw new Error(
        'DATABASE_URL is required in production mode (NODE_ENV=production). ' +
          'No fallback is provided for safety.',
      );
    }

    _config = { url: devUrl, environment: 'development' };
  }

  return _config!;
}

export function getDatabaseUrl(): string {
  return getConfig().url;
}

export function getDatabaseEnvironment(): 'development' | 'test' | 'production' {
  const cfg = getConfig();
  return cfg.environment;
}

export function isTestEnvironment(): boolean {
  return process.env.NODE_ENV === 'test';
}

export function getTestDatabaseUrl(): string {
  if (!isTestEnvironment()) {
    throw new Error(
      'getTestDatabaseUrl() may only be called when NODE_ENV=test. ' +
        'Current NODE_ENV=' + (process.env.NODE_ENV || '(not set)'),
    );
  }
  const cfg = getConfig();
  return cfg.url;
}

export function validateDatabaseTarget(
  url: string,
  expectedDb: string,
  context: string,
): void {
  const dbName = extractDatabaseName(url);
  if (dbName !== expectedDb) {
    throw new Error(
      `${context}: expected database "${expectedDb}" but got "${dbName}" in "${url}".`,
    );
  }
}

export function resetConfigForTesting(): void {
  _config = null;
}
