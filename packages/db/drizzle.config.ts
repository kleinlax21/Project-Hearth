import { defineConfig } from 'drizzle-kit';
import { validateTestDatabase, validateDatabaseTarget } from './src/dbConfig.js';

const devUrl = process.env.DATABASE_URL || 'postgresql://hearth@127.0.0.1:5432/hearth_dev';
const testUrl = process.env.DATABASE_TEST_URL || 'postgresql://hearth@127.0.0.1:5433/hearth_test';

// Validate test URL using centralized validation (no-op if DATABASE_TEST_URL is unset)
if (process.env.DATABASE_TEST_URL) {
  validateTestDatabase(process.env.DATABASE_TEST_URL);
}

export default defineConfig({
  schema: './src/schema.ts',
  out: './migrations',
  dialect: 'postgresql',
  dbCredentials: {
    url: process.env.NODE_ENV === 'test' ? testUrl : devUrl,
  },
  verbose: true,
  strict: true,
});
