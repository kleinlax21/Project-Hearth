# Hearth — Architecture

## Overview

Hearth is a modular monolith with a clear separation between the API layer, database layer, and presentation layer. The frontend is a mobile-first PWA; the backend is a Fastify API with PostgreSQL.

```mermaid
graph TD
    subgraph Client
        PWA[Mobile PWA\nReact + Vite]
    end

    subgraph API
        FAST[Fastify API\nPort 3000]
        AUTH[Household auth middleware]
        ROUTES[API routes]
    end

    subgraph Data
        DRIZZLE[Drizzle ORM]
        PG_DEV[(PostgreSQL Dev\n:5432 hearth_dev)]
        PG_TEST[(PostgreSQL Test\n:5433 hearth_test)]
    end

    PWA -->|REST| FAST
    FAST --> AUTH
    AUTH --> ROUTES
    ROUTES --> DRIZZLE
    DRIZZLE --> PG_DEV
    DRIZZLE --> PG_TEST
```

## Architecture Decision Records

### ADR-001: npm workspaces monorepo

**Decision:** Use npm workspaces with a single root `package-lock.json`.

**Rationale:** Simple, no extra tooling. The directive explicitly rejects pnpm/Yarn. A single lockfile prevents version drift.

**Consequences:**
- + Fewer dependencies to manage than separate repos
- + `npm run` scripts work across workspaces
- - npm workspaces are less mature than pnpm/Yarn; some edge cases may need workarounds

### ADR-002: PostgreSQL 16 for persistence

**Decision:** PostgreSQL 16 via Docker Compose for both dev and test.

**Rationale:** Relational integrity for household scoping, foreign keys, unique constraints, and transactions. The directive emphasizes household boundaries and idempotent operations — both benefit from SQL constraints.

**Consequences:**
- + Strong referential integrity via FKs
- + Transactional support for inventory changes
- - Requires Docker; if unavailable, DB tests are blocked (documented)

### ADR-003: Drizzle ORM

**Decision:** Drizzle ORM for type-safe database access and migrations.

**Rationale:** SQL-first approach aligns with the directive's preference for functional logic. Type-safe schema DSL maps to household-scoped FKs. Migrations are explicit and reviewable.

**Consequences:**
- + Types generated from schema; compile-time safety
- + Drizzle migrations are SQL files — reviewable
- - Not an active-record ORM; requires explicit queries

### ADR-004: Fastify + Zod

**Decision:** Fastify for the API with Zod for request/response validation.

**Rationale:** Fastify's schema-based validation pairs naturally with Zod. The directive emphasizes functional business logic without AI — Fastify's lightweight approach fits.

**Consequences:**
- + Runtime validation at API boundaries
- + Schema types flow to TypeScript types
- - Zod schemas must be maintained in sync with Drizzle schema

### ADR-005: Mobile-first PWA with warm neutral + sage design

**Decision:** React + Vite with a mobile-first design system using warm neutrals and muted sage/green accents.

**Rationale:** The directive specifies one-handed Galaxy use, offline support, and a specific visual direction. PWA enables offline caching; mobile-first ensures touch targets and safe areas are correct.

**Consequences:**
- + Works on Galaxy phone one-handed
- + PWA shell caches for offline access
- - PWA features (service worker, cache) add complexity

### ADR-006: Household-scoped data model

**Decision:** All business entities are scoped to a household via foreign key. Operations include `operation_id` for idempotency.

**Rationale:** The directive requires household boundaries, client-generated UUIDs, and replay-safe operations.

**Consequences:**
- + FK constraints enforce household boundaries
- + operation_id prevents duplicate completions
- - Queries always require household filter

### ADR-007: Balance derivation from movements

**Decision:** Stock balances are derived from signed `stock_movements`, not stored as cached columns.

**Rationale:** The directive explicitly states "derive or reconcile balances from signed movements" and "distinguish calendar dates from UTC instants."

**Consequences:**
- + Single source of truth; no stale balance risk
- + Historical reconstruction is possible
- - Balance queries require aggregation (indexed)

---

## Database Schema (Stage 1)

### Core Tables

| Table | Purpose | Key Columns |
|---|---|---|
| `households` | Household registry | id, name, timezone, created_at |
| `locations` | Physical locations (rooms, zones) | id, household_id, name, parent_id |
| `products` | Inventory items | id, household_id, name, category, barcode |
| `stock_balances` | Current stock per product per location | id, product_id, location_id, quantity, in_stock |
| `stock_movements` | Immutable inventory history | id, product_id, location_id, quantity, type, reason, operation_id |

### Key Constraints

- All tables (except `households`) have `household_id` FK
- `stock_movements.operation_id` is UNIQUE for idempotency
- `stock_balances` has UNIQUE(product_id, location_id)
- Foreign keys cascade on delete within household
- `quantity` in movements: positive = receive, negative = consume

### Idempotency

Every client action includes a client-generated `operation_id` (UUID). The database enforces uniqueness of `operation_id` in `stock_movements`. Duplicate submissions are silently deduplicated.

### Offline Support

- Client-generated UUIDs for all entities
- Stable occurrence IDs across sync
- `stock_movements` captures `recorded_at` (UTC) vs `occurred_at` (local date)
- Pending actions stored client-side with replay queue
