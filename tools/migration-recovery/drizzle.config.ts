// Stage 2A.1B-WP1 — ISOLATED Drizzle Kit configuration for the migration
// recovery experiment (Option C). This file is NOT used by the active
// application; packages/db/drizzle.config.ts remains authoritative.
//
// No dbCredentials is declared: `drizzle-kit generate` is file-based and this
// experiment must not require a live database connection.
import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  schema: './schema.ts',
  out: './migrations',
  dialect: 'postgresql',
  verbose: true,
});