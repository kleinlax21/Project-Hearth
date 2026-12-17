// Stage 2A.1B-WP3A — ISOLATED Drizzle Kit configuration for the candidate
// custom data-backfill migration 0002 (household ownership backfill).
//
// This file is NOT used by the active application; packages/db/drizzle.config.ts
// remains authoritative. No dbCredentials is declared: `drizzle-kit generate`
// is file-based and must not require a live database connection.
//
// The generation baseline is the APPROVED WP2 migration chain, copied
// byte-for-byte into ./migrations (0000, 0001 + meta snapshots + journal).
// The intermediate schema is the shared isolated schema at ../schema.ts
// (task_occurrences.household_id nullable — transitional state).
import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  schema: '../schema.ts',
  out: './migrations',
  dialect: 'postgresql',
  verbose: true,
});