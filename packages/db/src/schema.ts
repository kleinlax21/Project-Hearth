import { pgTable, varchar, uuid, integer, timestamp, boolean, index, uniqueIndex, foreignKey } from 'drizzle-orm/pg-core';

export const households = pgTable('households', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: varchar('name', { length: 100 }).notNull(),
  timezone: varchar('timezone', { length: 50 }).notNull().default('America/Chicago'),
  createdAt: timestamp('created_at', { mode: 'string' }).notNull().defaultNow(),
}, (t) => [index('households_name_idx').on(t.name)]);

// Self-referencing FK: TypeScript cannot infer type of a const referenced in its own initializer.
// This is a known limitation — no workaround without restructuring the schema.
// @ts-ignore — self-referencing FK requires circular table reference
export const locations = pgTable(
  'locations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    householdId: uuid('household_id').notNull().references(() => households.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 100 }).notNull(),
    parentId: uuid('parent_id'),
    createdAt: timestamp('created_at', { mode: 'string' }).notNull().defaultNow(),
  },
  // @ts-ignore — self-referencing FK callback references the table being defined
  (t) => [
    index('locations_household_idx').on(t.householdId),
    foreignKey({
      columns: [t.parentId],
      foreignColumns: [locations.id],
      name: 'locations_parent_id_fk',
    }),
  ],
);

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

export const stockBalances = pgTable('stock_balances', {
  id: uuid('id').primaryKey().defaultRandom(),
  productId: uuid('product_id').notNull().references(() => products.id, { onDelete: 'cascade' }),
  locationId: uuid('location_id').notNull().references(() => locations.id, { onDelete: 'cascade' }),
  quantity: integer('quantity').notNull().default(0),
  inStock: boolean('in_stock').notNull().default(false),
  lastMovementAt: timestamp('last_movement_at', { mode: 'string' }),
}, (t) => [
  uniqueIndex('stock_balances_product_location').on(t.productId, t.locationId),
]);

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

export const purchaseReceipts = pgTable('purchase_receipts', {
  id: uuid('id').primaryKey().defaultRandom(),
  householdId: uuid('household_id').notNull().references(() => households.id, { onDelete: 'cascade' }),
  shoppingLineId: uuid('shopping_line_id').notNull().references(() => shoppingLines.id, { onDelete: 'cascade' }),
  quantityReceived: integer('quantity_received').notNull(),
  recordedAt: timestamp('recorded_at', { mode: 'string' }).notNull().defaultNow(),
}, (t) => [index('purchase_receipts_household_idx').on(t.householdId)]);

export const recurringTasks = pgTable('recurring_tasks', {
  id: uuid('id').primaryKey().defaultRandom(),
  householdId: uuid('household_id').notNull().references(() => households.id, { onDelete: 'cascade' }),
  name: varchar('name', { length: 200 }).notNull(),
  frequency: varchar('frequency', { length: 50 }).notNull(),
  dueDate: timestamp('due_date', { mode: 'string' }),
  nextDueDate: timestamp('next_due_date', { mode: 'string' }),
  supplyRequirementId: uuid('supply_requirement_id'),
  createdAt: timestamp('created_at', { mode: 'string' }).notNull().defaultNow(),
}, (t) => [index('recurring_tasks_household_idx').on(t.householdId)]);

export const taskOccurrences = pgTable('task_occurrences', {
  id: uuid('id').primaryKey().defaultRandom(),
  taskId: uuid('task_id').notNull().references(() => recurringTasks.id, { onDelete: 'cascade' }),
  dueDate: timestamp('due_date', { mode: 'string' }).notNull(),
  completedAt: timestamp('completed_at', { mode: 'string' }),
  completedBy: uuid('completed_by'),
  operationId: uuid('operation_id').notNull(),
}, (t) => [
  index('task_occurrences_task_idx').on(t.taskId),
  uniqueIndex('task_occurrences_operation_idx').on(t.operationId),
]);


