# Hearth — Ticket Backlog

Prioritized backlog organized by stage.

## Stage 1: Foundation and First Executable Proof

- [x] **T001** — Workspace scaffold and monorepo setup
- [x] **T002** — Docker Compose with dev/test PostgreSQL
- [x] **T003** — Drizzle schema and migration (core tables)
- [x] **T004** — Fastify API with health endpoint
- [x] **T005** — Mobile-first PWA with design system
- [x] **T006** — Database-backed inventory page
- [x] **T007** — Automated round-trip test
- [x] **T008** — Seed data and verification script

## Stage 2: First Useful Household Workflow

- [x] **2A.0** — Recovery and checkpoint (preserve existing Stage 2A work)
- [ ] **2A.1A** — Database connection and test isolation — **COMPLETE**
  - Centralized `dbConfig.ts` with environment-aware URL selection
  - `NODE_ENV=test` enforcement with parsed database name validation
  - Configuration tests: 15 test cases covering all environments
- [ ] **2A.1B** — Migration journal integrity
  - Verify migration journal timestamp ordering between 0000 and 0001
  - Confirm migration can execute sequentially on clean database
- [ ] **2A.1C** — Active household selection
  - Replace `getActiveHousehold()` first-record shortcut with explicit selection
  - Add session/header-based household context
- [ ] **2A.2** — Maintenance scheduling
  - Test month-end recurrence edge cases
  - Test leap day recurrence edge cases
  - Verify intervalDays calculation for all frequency modes
- [ ] **2A.3** — Inventory deduction and transaction integrity
  - Verify stock deduction amounts match supplyQuantity exactly
  - Implement shopping list workflow (schema, API, UI)
  - Implement purchase receipt workflow
  - Test rollback on insufficient stock
- [ ] **2A.4** — Dashboard and category filtering
  - Complete Today page category filtering
  - Implement stock reconciliation UI flow
  - Verify inventoryHealth and maintenanceHealth calculations
- [ ] **2A.5** — Dark theme and mobile usability
  - Dark theme QA on Galaxy device
  - Verify touch targets meet minimum 44px
  - Verify safe area insets on notched devices
- [ ] **2A.6** — End-to-end verification
  - Complete maintenance workflow: task → complete → deduct → next occurrence
  - Verify idempotent completion under race conditions
  - Verify vacuuming task produces no stock movement
  - Full mobile browser flow test

## Stage 3: Galaxy, Offline Use, and Reminders

- [ ] **T020** — PWA shell and IndexedDB cache layer
- [ ] **T021** — Pending actions queue and replay
- [ ] **T022** — Conflict detection and resolution UI
- [ ] **T023** — Web Push for reminders
- [ ] **T024** — Barcode camera entry
- [ ] **T025** — Private Tailscale HTTPS access
- [ ] **T026** — Backup and restore instructions

## Stage 4: Future Features (Deferred)

- [ ] **T300** — Monthly vacuuming / preventive maintenance
- [ ] **T301** — Warranty and manual tracking
- [ ] **T302** — Receipt OCR
- [ ] **T303** — Voice and typed requests
- [ ] **T304** — Home Assistant integration
- [ ] **T305** — Local speech recognition
- [ ] **T306** — Calendar and birthdays
- [ ] **T307** — Vehicle upkeep
- [ ] **T308** — Workout and nutrition tracking
- [ ] **T309** — Multi-household support
