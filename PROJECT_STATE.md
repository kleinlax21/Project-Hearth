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
| 2026-12-16 | T007 | Verified | API tests pass (4/4) with round-trip against live test DB |
| 2026-12-16 | T008 | Verified | Seed data script fixed; transactional; idempotent |
| 2026-12-16 | Stage 1 | **Complete** | All gates passed — see Stage 1 Results below |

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
| Lint (ESLint) | **PASS** | 0 errors, 13 warnings (console.log in seed/routes — acceptable for dev tooling) |
| Tests (vitest) | **PASS** | API: 4/4 passed (round-trip against live test DB). Web: no test files yet. |
| Docker Compose | **PASS** | dev (5432) + test (5433) both healthy |
| DB migration from empty | **PASS** | Drizzle Kit SQL generated, all 9 tables + 14 FKs created |
| API /health endpoint | **PASS** | Returns 200 with `database: "connected"` against live PostgreSQL |
| API /api/products endpoint | **PASS** | Returns seeded products with correct IDs and categories |
| API /api/stock endpoint | **PASS** | Returns stock balances linked to products by ID |
| Seed data round-trip | **PASS** | Transactional, idempotent, no double-seeding on repeat |
| Frontend-to-backend integration | **PASS** | InventoryList checks response.ok, shows retryable errors, distinguishes empty vs failure |
| Clean shutdown | **PASS** | Removed double-close from routes.ts onClose; entry point owns pool lifecycle |
| Loopback binding | **PASS** | API (127.0.0.1:3000), Web (127.0.0.1:5173) |
| Drizzle Kit SQL committed | **PASS** | packages/db/migrations/0000_mean_spectrum.sql + metadata |
| Seed targets test DB | **PASS** | DATABASE_TEST_URL required; blocks dev DB |
| Restart persistence | **PASS** | Data survives container restart without reseed |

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

- **Web tests:** No test files yet for the frontend. Could add Vitest tests for InventoryList error/retry behavior.
- **Node.js v26:** vitest 3.x / vite 6.x have ESM resolution issues with Node.js v26. Web build works; web tests may need Node.js 22/24.

## Next Action

**Stage 1 complete. Ready for independent review before Stage 2.**

Stage 1 gates verified:
1. Clean migration from empty — Drizzle Kit SQL committed
2. API health, products, stock endpoints — all return correct HTTP status + JSON
3. Seed data — transactional, idempotent, targets test DB only
4. Automated round-trip test — 4/4 pass against live PostgreSQL
5. Restart persistence — data survives container restart
6. Clean shutdown — no double-close, pool ownership clear
7. Loopback binding — API + frontend bound to 127.0.0.1
8. UI error handling — InventoryList checks response.ok, shows retryable errors
9. Typecheck, lint, build — all pass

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

