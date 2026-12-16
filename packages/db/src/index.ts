import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.js';

export function createDbPool(url: string) {
  return new Pool({ connectionString: url });
}

export function createDb(pool: ReturnType<typeof createDbPool>) {
  return drizzle(pool, { schema });
}

export { schema };

// Database configuration — centralized, validated URL selection
export {
  getDatabaseUrl,
  getDatabaseEnvironment,
  isTestEnvironment,
  getTestDatabaseUrl,
  validateDatabaseTarget,
  verifyDatabaseTarget,
  resetConfigForTesting,
} from './dbConfig.js';
