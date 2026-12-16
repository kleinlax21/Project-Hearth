import { defineConfig } from 'drizzle-kit';

const devUrl = process.env.DATABASE_URL || 'postgresql://hearth@localhost:5432/hearth_dev';
const testUrl = process.env.DATABASE_TEST_URL || 'postgresql://hearth@localhost:5433/hearth_test';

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
