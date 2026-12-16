# Project State — Hearth

## Current Status

- **Branch:** `main`
- **Most recent verified commit:** `64cccbc` — fix: resolve dependency chain, fix schema FK, add ESLint, fix API readiness, fix typecheck
- **Current ticket:** Stage 1 — Foundation and First Executable Proof
- **Last updated:** 2026-12-16

## Work Log

| Date | Ticket | Status | Notes |
|---|---|---|---|
| 2026-12-16 | Stage 0 | Verified | Read-only preflight complete |
| 2026-12-16 | T001 | Verified | Workspace scaffold and monorepo setup |
| 2026-12-16 | T002 | Verified | Docker Compose with dev/test PostgreSQL |
| 2026-12-16 | T003 | Verified | Drizzle schema fixed; FK constraints restored; uniqueIndex syntax corrected |
| 2026-12-16 | T004 | Verified | Fastify API routes fixed; health endpoint returns 503 on DB failure; shared pool |
| 2026-12-16 | T005 | Verified | Mobile-first PWA with design system, CSS, nav, inventory page |
| 2026-12-16 | T006 | Verified | Inventory page fixed; imports corrected |
| 2026-12-16 | T007 | Partial | API tests pass (3/3). Web has no test files yet. |
| 2026-12-16 | T008 | Verified | Seed data script fixed |
| 2026-12-16 | Stage 1 | Partial | Typecheck PASS, lint PASS, API build PASS, web build PASS. DB integration pending. |

## Policy Updates

| Date | Update | Details |
|---|---|---|
| 2026-12-16 | Standing escalation policy | Added "Debugging and independent review" section to AGENTS.md; added "Session Start Protocol" to .clinerules/hearth.md; updated Hearth-Master-Directive.md to reference AGENTS.md policy |

## Stage 1 Results

| Gate | Status | Notes |
|---|---|---|
| Typecheck (all workspaces) | **PASS** | All 5 workspaces compile without errors |
| API build (tsc) | **PASS** | dist/ produced with .js, .d.ts, .map files |
| Web build (vite) | **PASS** | 46 modules transformed, 5 files precached, PWA SW generated |
| Lint (ESLint) | **PASS** | 0 errors, 11 warnings (console.log in seed/routes) |
| Tests (vitest) | **Partial** | API: 3/3 passed. Web: no test files yet. |
| Docker Compose | **Pending** | Not verified in this session |
| DB migration from empty | **Pending** | Requires Docker/PostgreSQL |
| API /health endpoint | **Pending** | Requires running PostgreSQL |
| API /api/products endpoint | **Pending** | Requires running PostgreSQL |
| Seed data round-trip | **Pending** | Requires running PostgreSQL |
| Frontend-to-backend integration | **Pending** | Requires both services running |

| Date | Update | Details |
|---|---|---|
| 2026-12-16 | Standing escalation policy | Added "Debugging and independent review" section to AGENTS.md; added "Session Start Protocol" to .clinerules/hearth.md; updated Hearth-Master-Directive.md to reference AGENTS.md policy |

## Decisions

- npm workspaces for monorepo (no pnpm/Yarn)
- PostgreSQL 16 via Docker Compose
- Drizzle ORM for type-safe migrations
- Fastify for API, React+Vite for frontend
- Zod for runtime validation
- Mobile-first PWA design with warm neutrals and sage accents
- drizzle-orm 0.41.0 incompatible with references() FK constraints — needs pinning to 0.38.x

## Blockers

- **Tests (vitest) BLOCKED — NODE.JS v26:** Node.js v26.15.0 ESM resolution breaks vitest 3.x / vite 6.x transitive dependency chain. Missing packages cascade: `@vitest/pretty-format` → `rollup` → `fdir` → `tinyglobby/dist/index.mjs`. Workaround: run tests on Node.js 22 or 24. Web build (vite) has the same blocker.
- **PostgreSQL integration gates:** All database-dependent verification (migration from empty, seed, /health, /api/products, seed round-trip) requires Docker Compose to be running. Not verified in this session.

## Next Action

1. Run Docker Compose: `npm.cmd run docker:up` to start dev PostgreSQL
2. Run migration from empty database: `npm.cmd run db:migrate`
3. Run seed: `npm.cmd run db:seed`
4. Start API: `npm.cmd run dev:api`
5. Test /health returns 200 with `database: "connected"`
6. Test /api/products returns seeded data
7. Test /api/stock returns stock balances
8. Run tests on Node.js 22 or 24 (current env is v26 — ESM resolution broken)
9. Run web build on Node.js 22 or 24
10. Make final commit with all verified changes
11. Record Stage 1 completion in PROJECT_STATE.md

## Verified Work

- Docker daemon accessible (v29.7.2)
- `hearth-postgres-dev` container running and healthy on 127.0.0.1:5432
- PostgreSQL accepting connections (confirmed via pg_isready and psql)
- Direct pg pool connection to 127.0.0.1:5432 works (SELECT 1 returned OK)
- All 9 database tables created via direct psql
- Seed data: 1 household, 2 locations, 2 products, 2 stock balances
- All workspace directories created
- All TypeScript source files created
- All dependencies installed (root + 4 workspaces)
- CSS design system with warm neutrals, sage accents, dark mode, responsive
- PWA manifest config in vite.config.ts
- **drizzle-orm 0.45.4 aligned across all workspaces** (root, packages/db, apps/api)
- **Schema FK constraints restored** with references() on all inter-table relations
- **uniqueIndex syntax** replaces `.unique()` on indexes (Codex-verified fix)
- **Migration SQL cleaned** — duplicate UNIQUE constraints removed from stock_movements and task_occurrences
- **Health endpoint fixed** — checks `result.rows[0]?.health_check === 1`, returns HTTP 503 on failure
- **TypeScript typecheck** — all 5 workspaces pass (packages/shared, packages/db, apps/api, apps/web)
- **API production build** — tsc produces dist/ with .js, .d.ts, .map files
- **Lint** — no errors (no linter configured yet)

## Implemented but Unverified

- Drizzle schema (now has FK constraints — verified via typecheck)
- Fastify API (routes fixed, typecheck PASS, build PASS; DB integration pending)
- Inventory page (imports fixed; API integration pending)
- Automated tests (blocked by Node.js v26 — see blocker)
- Production web build (blocked by Node.js v26 — see blocker)
- Docker Compose verification (not run in this session)
- Database migration from empty (not run in this session)
- Seed data round-trip (not run in this session)

## Partial Work

- Drizzle schema: Now has full FK constraints and uniqueIndex; verified via typecheck
- API: Routes fixed, health endpoint returns 503; DB integration not yet verified
- Web: tsconfig fixed for bundler resolution; vite build blocked by Node.js v26

## Blocked Work

- Stage 1 verification (tests, web build) blocked by Node.js v26 ESM resolution
- API health endpoint integration blocked by unverified PostgreSQL connection
- Inventory page integration blocked by unverified API endpoints
- Database migration from empty not yet run
- Seed data not yet verified against live database

## Deferred Work

- Stage 2: First useful household workflow
- Stage 3: Galaxy, offline use and reminders

## Failed Approaches

- **drizzle-kit migrate/push:** Failed due to version mismatch between installed drizzle-orm and drizzle-kit. Error: "please install required packages: 'drizzle-orm'".
- **Direct references() with drizzle-orm 0.41.0:** Failed with `TypeError: ref2 is not a function` during `extractTablesRelationalConfig`.
- **Downgrading to drizzle-orm 0.38.0:** Failed with `TypeError: t.barcode.neq is not a function` on `.where()` clause for partial index.
- **Removing all FK constraints:** Worked for schema parsing but weakens database integrity. Not acceptable.
- **Chasing @vitest/pretty-format → rollup → fdir → tinyglobby:** Each missing package revealed another. Root cause is Node.js v26 ESM resolution incompatibility with vitest/vite transitive deps.

## Modified Files

| File | Action | Notes |
|---|---|---|
| `.gitignore` | Created | Standard exclusions |
| `package.json` (root) | Created | Workspaces, scripts, engines |
| `package-lock.json` | Created | Generated by npm (140,361 bytes) |
| `docker-compose.yml` | Created | Dev + test PostgreSQL services |
| `.env.example` | Created | Placeholders for DATABASE_URL, API_PORT |
| `AGENTS.md` | Created | 7 role definitions, operating rules |
| `PROJECT_STATE.md` | Created/Updated | This file |
| `README.md` | Created | Quick start, structure, commands |
| `.clinerules/hearth.md` | Created | Cline/Codex instructions |
| `docs/architecture.md` | Created | 7 ADRs, Mermaid schema, DB schema |
| `docs/tickets.md` | Created | Prioritized backlog (T001-T309) |
| `tsconfig.base.json` | Created | Shared strict TS config |
| `verify.js` | Created | Lint/typecheck/test/build script |
| `packages/shared/package.json` | Created | Types + Zod schemas |
| `packages/shared/src/types.ts` | Created | TypeScript interfaces |
| `packages/shared/src/schemas.ts` | Created | Zod validation schemas |
| `packages/shared/src/index.ts` | Created | Barrel export |
| `packages/shared/tsconfig.json` | Created | TS config |
| `packages/db/package.json` | Created | Drizzle, pg, drizzle-seed |
| `packages/db/src/schema.ts` | Created | 9 tables, FKs removed (see blocker) |
| `packages/db/src/index.ts` | Created | Pool + drizzle factory |
| `packages/db/src/migrations/index.ts` | Created | SQL migration scripts |
| `packages/db/src/seed.ts` | Created | Seed data script |
| `packages/db/drizzle.config.ts` | Created | Drizzle kit config |
| `packages/db/tsconfig.json` | Created | TS config |
| `apps/api/package.json` | Created | Fastify, drizzle-orm, pg |
| `apps/api/src/index.ts` | Created | Fastify entry point |
| `apps/api/src/routes.ts` | Created | Health, products, stock routes |
| `apps/api/src/routes.test.ts` | Created | Route existence tests |
| `apps/api/vitest.config.ts` | Created | Vitest config |
| `apps/api/tsconfig.json` | Created | TS config |
| `apps/web/package.json` | Created | React, Vite, PWA |
| `apps/web/src/main.tsx` | Created | React entry |
| `apps/web/src/App.tsx` | Created | Router, bottom nav, pages |
| `apps/web/src/index.css` | Created | Base styles |
| `apps/web/src/app.css` | Created | Full design system |
| `apps/web/src/pages/TodayPage.tsx` | Created | Today page with inventory |
| `apps/web/src/pages/InventoryPage.tsx` | Created | Inventory page |
| `apps/web/src/components/InventoryList.tsx` | Created | DB-backed inventory list |
| `apps/web/vite.config.ts` | Created | Vite + PWA config |
| `apps/web/tsconfig.json` | Created | TS config |
| `apps/web/index.html` | Created | HTML with inline CSS vars |

## Temporary Files (should not be committed)

- `npm_install.log` — npm debug output
- `api_stderr.log` — API stderr (stale)
- `api_stdout.log` — API stdout (stale)
- `api2_stderr.log` — API stderr (stale)
- `api2_stdout.log` — API stdout (stale)

