// Stage 2A.1B-WP1 — ISOLATED intermediate schema for the migration recovery
// experiment (Option C). This file is NOT part of the active application.
//
// Baseline: the original Stage 1 structure exactly as captured by
//   packages/db/migrations/0000_mean_spectrum.sql
//   packages/db/migrations/meta/0000_snapshot.json
// Only additive Stage 2A changes are layered on top of that baseline.
//
// Deliberate divergences from the active app schema (packages/db/src/schema.ts):
// - recurring_tasks.frequency stays varchar(50) (baseline type). The active
//   schema declares varchar(20); this divergence is recorded, not corrected here.
// - recurring_tasks keeps baseline legacy columns due_date, next_due_date and
//   supply_requirement_id (preserved; removal is deferred).
// - locations.parent_id self-FK (locations_parent_id_fk) is declared here so
//   generation cannot drop the baseline constraint. The active app schema omits
//   it — recorded as schema drift, not corrected here.
// - task_occurrences.household_id is nullable (transitional state pending the
//   0002 household ownership backfill). The active schema declares it NOT NULL.
//
// No placeholder household identifiers, no zero-UUID defaults, no destructive
// transformations are introduced.

import { pgTable, varchar, uuid, integer, timestamp, boolean, index, uniqueIndex, foreignKey } from 'drizzle-orm/pg-core';

// Baseline table: households (unchanged from 0000_mean_spectrum.sql).
export const households = pgTable('households', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: varchar('name', { length: 100 }).notNull(),
  timezone: varchar('timezone', { length: 50 }).notNull().default('America/Chicago'),
  createdAt: timestamp('created_at', { mode: 'string' }).notNull().defaultNow(),
}, (t) => [index('households_name_idx').on(t.name)]);

// Baseline table: locations (unchanged from 0000_mean_spectrum.sql).
// The baseline self-referencing FK locations_parent_id_fk is declared explicitly
// so diff generation preserves it.
export const locations = pgTable('locations', {
  id: uuid('id').primaryKey().defaultRandom(),
  householdId: uuid('household_id').notNull().references(() => households.id, { onDelete: 'cascade' }),
  name: varchar('name', { length: 100 }).notNull(),
  parentId: uuid('parent_id'),
  createdAt: timestamp('created_at', { mode: 'string' }).notNull().defaultNow(),
}, (t) => [
  index('locations_household_idx').on(t.householdId),
  foreignKey({ name: 'locations_parent_id_fk', columns: [t.parentId], foreignColumns: [t.id] }).onDelete('no action'),
]);

// Baseline table: products (unchanged from 0000_mean_spectrum.sql).
export const products = pgTable('products', {
  id: uuid('id').primaryKey().defaultRandom(),
  householdId: uuid('household_id').notNull().references(() => households.id, { onDelete: 'cascade' }),
  name: varchar('name', { length: 200 }).notNull(),
  category: varchar('category', { length: 100 }),
  barcode: varchar('barcode', { length: 50 }),
  createdAt: timestamp('created_at', { mode: 'string' }).notNull().defaultNow(),
}, (t) => [
  index('products_household_idx').on(t.householdId),
  index('products_barcode_idx').on(t.barcode),
]);

// Baseline table: stock_balances + additive Stage 2A column (threshold).
export const stockBalances = pgTable('stock_balances', {
  id: uuid('id').primaryKey().defaultRandom(),
  productId: uuid('product_id').notNull().references(() => products.id, { onDelete: 'cascade' }),
  locationId: uuid('location_id').notNull().references(() => locations.id, { onDelete: 'cascade' }),
  quantity: integer('quantity').notNull().default(0),
  inStock: boolean('in_stock').notNull().default(false),
  lastMovementAt: timestamp('last_movement_at', { mode: 'string' }),
  // Additive (Stage 2A): inventory threshold. Safe default 0 for existing rows.
  threshold: integer('threshold').notNull().default(0),
}, (t) => [
  uniqueIndex('stock_balances_product_location').on(t.productId, t.locationId),
]);

// Baseline table: stock_movements (unchanged from 0000_mean_spectrum.sql).
export const stockMovements = pgTable('stock_movements', {
  id: uuid('id').primaryKey().defaultRandom(),
  householdId: uuid('household_id').notNull().references(() => households.id, { onDelete: 'cascade' }),
  productId: uuid('product_id').notNull().references(() => products.id, { onDelete: 'cascade' }),
  locationId: uuid('location_id').references(() => locations.id, { onDelete: 'set null' }),
  quantity: integer('quantity').notNull(),
  type: varchar('type', { length: 20 }).notNull(),
  reason: varchar('reason', { length: 255 }),
  operationId: uuid('operation_id').notNull(),
  occurredAt: timestamp('occurred_at', { mode: 'string' }).notNull(),
  recordedAt: timestamp('recorded_at', { mode: 'string' }).notNull().defaultNow(),
  createdAt: timestamp('created_at', { mode: 'string' }).notNull().defaultNow(),
}, (t) => [
  index('stock_movements_household_idx').on(t.householdId),
  index('stock_movements_product_idx').on(t.productId),
  uniqueIndex('stock_movements_operation_idx').on(t.operationId),
]);

// Baseline table: shopping_lines (unchanged from 0000_mean_spectrum.sql).
// source_task_occurrence_id remains a plain uuid column (no FK) as in baseline.
export const shoppingLines = pgTable('shopping_lines', {
  id: uuid('id').primaryKey().defaultRandom(),
  householdId: uuid('household_id').notNull().references(() => households.id, { onDelete: 'cascade' }),
  productId: uuid('product_id').references(() => products.id, { onDelete: 'set null' }),
  name: varchar('name', { length: 200 }).notNull(),
  quantity: integer('quantity').notNull(),
  unit: varchar('unit', { length: 20 }).notNull().default('each'),
  purchased: boolean('purchased').notNull().default(false),
  purchasedAt: timestamp('purchased_at', { mode: 'string' }),
  received: boolean('received').notNull().default(false),
  receivedAt: timestamp('received_at', { mode: 'string' }),
  sourceTaskOccurrenceId: uuid('source_task_occurrence_id'),
  createdAt: timestamp('created_at', { mode: 'string' }).notNull().defaultNow(),
}, (t) => [index('shopping_lines_household_idx').on(t.householdId)]);

// Baseline table: purchase_receipts (unchanged from 0000_mean_spectrum.sql).
export const purchaseReceipts = pgTable('purchase_receipts', {
  id: uuid('id').primaryKey().defaultRandom(),
  householdId: uuid('household_id').notNull().references(() => households.id, { onDelete: 'cascade' }),
  shoppingLineId: uuid('shopping_line_id').notNull().references(() => shoppingLines.id, { onDelete: 'cascade' }),
  quantityReceived: integer('quantity_received').notNull(),
  recordedAt: timestamp('recorded_at', { mode: 'string' }).notNull().defaultNow(),
}, (t) => [index('purchase_receipts_household_idx').on(t.householdId)]);

// Baseline table: recurring_tasks + additive Stage 2A fields.
// Baseline legacy columns (frequency varchar(50), due_date, next_due_date,
// supply_requirement_id) are preserved. Additive scheduling/supply fields are
// appended; existing rows receive safe defaults.
export const recurringTasks = pgTable('recurring_tasks', {
  id: uuid('id').primaryKey().defaultRandom(),
  householdId: uuid('household_id').notNull().references(() => households.id, { onDelete: 'cascade' }),
  name: varchar('name', { length: 200 }).notNull(),
  // Baseline type preserved: varchar(50). Active app schema uses varchar(20);
  // length standardization is deferred.
  frequency: varchar('frequency', { length: 50 }).notNull(),
  // Baseline legacy columns preserved (removal deferred to a later stage).
  dueDate: timestamp('due_date', { mode: 'string' }),
  nextDueDate: timestamp('next_due_date', { mode: 'string' }),
  supplyRequirementId: uuid('supply_requirement_id'),
  // Additive (Stage 2A): maintenance scheduling fields.
  intervalDays: integer('interval_days').notNull().default(1),
  startMode: varchar('start_mode', { length: 20 }).notNull().default('date'),
  startDate: timestamp('start_date', { mode: 'string' }),
  // Additive (Stage 2A): supply references (nullable; no placeholder defaults).
  supplyProductId: uuid('supply_product_id'),
  supplyLocationId: uuid('supply_location_id'),
  supplyQuantity: integer('supply_quantity').notNull().default(1),
  createdAt: timestamp('created_at', { mode: 'string' }).notNull().defaultNow(),
}, (t) => [
  index('recurring_tasks_household_idx').on(t.householdId),
  foreignKey({ columns: [t.supplyProductId], foreignColumns: [products.id], name: 'recurring_tasks_supply_product_fk' }).onDelete('set null'),
  foreignKey({ columns: [t.supplyLocationId], foreignColumns: [locations.id], name: 'recurring_tasks_supply_location_fk' }).onDelete('set null'),
]);

// Baseline table: task_occurrences + additive Stage 2A household ownership field.
// household_id is intentionally NULLABLE here (transitional state): existing
// rows keep NULL until the 0002 controlled backfill. Final NOT NULL enforcement
// is deferred to 0003. No placeholder/zero-UUID defaults are introduced.
export const taskOccurrences = pgTable('task_occurrences', {
  id: uuid('id').primaryKey().defaultRandom(),
  householdId: uuid('household_id'),
  taskId: uuid('task_id').notNull().references(() => recurringTasks.id, { onDelete: 'cascade' }),
  dueDate: timestamp('due_date', { mode: 'string' }).notNull(),
  completedAt: timestamp('completed_at', { mode: 'string' }),
  completedBy: uuid('completed_by'),
  operationId: uuid('operation_id').notNull(),
}, (t) => [
  index('task_occurrences_task_idx').on(t.taskId),
  index('task_occurrences_household_idx').on(t.householdId),
  uniqueIndex('task_occurrences_operation_idx').on(t.operationId),
]);