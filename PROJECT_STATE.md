# Project State — Hearth

## Current Status

- **Branch:** `main`
- **Most recent verified commit:** (none — Stage 1 in progress)
- **Current ticket:** Stage 1 — Foundation and First Executable Proof
- **Last updated:** 2026-12-16

## Work Log

| Date | Ticket | Status | Notes |
|---|---|---|---|
| 2026-12-16 | Stage 0 | Verified | Read-only preflight complete |
| 2026-12-16 | T001 | Verified | Workspace scaffold and monorepo setup |
| 2026-12-16 | T002 | Verified | Docker Compose with dev/test PostgreSQL |
| 2026-12-16 | T003 | Partial | Drizzle schema created; FK constraints removed due to drizzle-orm 0.41.0 bug. Tables created via direct psql. Seed data inserted. |
| 2026-12-16 | T004 | Partial | Fastify API routes created; health endpoint has bug (Array.isArray check). API cannot initialize Drizzle. |
| 2026-12-16 | T005 | Verified | Mobile-first PWA with design system, CSS, nav, inventory page |
| 2026-12-16 | T006 | Partial | Inventory page created; API returns 500 due to Drizzle init failure |
| 2026-12-16 | T007 | Not started | Automated round-trip test |
| 2026-12-16 | T008 | Partial | Seed data via psql; verification script created |
| 2026-12-16 | Stage 1 | In progress | Recovery plan from Codex review (this session) |

## Policy Updates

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

- **Drizzle ORM compatibility:** drizzle-orm 0.41.0 fails with `references()` circular dependency resolution (`TypeError: ref2 is not a function`). Downgrading to 0.38.0 causes `TypeError: t.barcode.neq is not a function` on `.where()` clauses. **Fix:** pin to 0.38.x and remove `.where()` from index definitions.
- **Health endpoint bug:** `Array.isArray(result)` check is incorrect for Drizzle execute results. **Fix:** check `result.rows?.length >= 0`.
- **Health endpoint:** Returns HTTP 200 when DB is down. **Fix:** return HTTP 503 for readiness.

## Next Action

1. Pin drizzle-orm to 0.38.x in packages/db/package.json
2. Remove `.where()` from products_barcode_idx index
3. Restore all 13 FK constraints using references()
4. Fix health endpoint to check result.rows and return 503
5. Restart API and verify /health returns 200 ok
6. Verify /api/products returns seeded data
7. Run typecheck, lint, tests
8. Make initial Git commit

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
- package-lock.json generated (140,361 bytes)
- CSS design system with warm neutrals, sage accents, dark mode, responsive
- PWA manifest config in vite.config.ts

## Implemented but Unverified

- Drizzle schema (FK constraints removed — see blocker)
- Fastify API (health endpoint bug, Drizzle init fails)
- Inventory page (API returns 500)
- Automated tests (not yet run)
- Production build (not yet run)

## Partial Work

- Drizzle schema: tables created via psql but Drizzle ORM cannot initialize due to version incompatibility
- API: routes defined but cannot connect to database

## Blocked Work

- Stage 1 verification (typecheck, lint, test, build) blocked by Drizzle ORM compatibility issue
- API health endpoint blocked by incorrect result check
- Inventory page blocked by API returning 500

## Deferred Work

- Stage 2: First useful household workflow
- Stage 3: Galaxy, offline use and reminders

## Failed Approaches

- **drizzle-kit migrate/push:** Failed due to version mismatch between installed drizzle-orm and drizzle-kit. Error: "please install required packages: 'drizzle-orm'".
- **Direct references() with drizzle-orm 0.41.0:** Failed with `TypeError: ref2 is not a function` during `extractTablesRelationalConfig`.
- **Downgrading to drizzle-orm 0.38.0:** Failed with `TypeError: t.barcode.neq is not a function` on `.where()` clause for partial index.
- **Removing all FK constraints:** Worked for schema parsing but weakens database integrity. Not acceptable.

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

