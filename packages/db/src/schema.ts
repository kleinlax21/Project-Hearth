import { pgTable, varchar, uuid, integer, timestamp, boolean, index, uniqueIndex, foreignKey } from 'drizzle-orm/pg-core';

export const households = pgTable('households', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: varchar('name', { length: 100 }).notNull(),
  timezone: varchar('timezone', { length: 50 }).notNull().default('America/Chicago'),
  createdAt: timestamp('created_at', { mode: 'string' }).notNull().defaultNow(),
}, (t) => [index('households_name_idx').on(t.name)]);

// Self-referencing FK: use a two-step column definition to avoid circular type inference.
// The FK constraint is added via migration SQL (0000_mean_spectrum.sql).
const _parentIdCol = uuid('parent_id');
export const locations = pgTable(
  'locations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    householdId: uuid('household_id').notNull().references(() => households.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 100 }).notNull(),
    parentId: _parentIdCol,
    createdAt: timestamp('created_at', { mode: 'string' }).notNull().defaultNow(),
  },
  (t) => [
    index('locations_household_idx').on(t.householdId),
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
  threshold: integer('threshold').notNull().default(0),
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
  frequency: varchar('frequency', { length: 20 }).notNull(),
  intervalDays: integer('interval_days').notNull().default(1),
  startMode: varchar('start_mode', { length: 20 }).notNull().default('date'),
  startDate: timestamp('start_date', { mode: 'string' }),
  supplyProductId: uuid('supply_product_id'),
  supplyLocationId: uuid('supply_location_id'),
  supplyQuantity: integer('supply_quantity').notNull().default(1),
  createdAt: timestamp('created_at', { mode: 'string' }).notNull().defaultNow(),
}, (t) => [
  index('recurring_tasks_household_idx').on(t.householdId),
  foreignKey({ columns: [t.supplyProductId], foreignColumns: [products.id], name: 'recurring_tasks_supply_product_fk' }).onDelete('set null'),
  foreignKey({ columns: [t.supplyLocationId], foreignColumns: [locations.id], name: 'recurring_tasks_supply_location_fk' }).onDelete('set null'),
]);

export const taskOccurrences = pgTable('task_occurrences', {
  id: uuid('id').primaryKey().defaultRandom(),
  householdId: uuid('household_id').notNull().references(() => households.id, { onDelete: 'cascade' }),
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


