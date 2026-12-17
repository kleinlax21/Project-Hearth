/**
 * Stage 2A.1B-WP2B-1 — Deterministic synthetic household fixtures.
 *
 * Clearly synthetic, fixed UUIDs and timestamps. Data matches the ACTUAL
 * preserved Stage 1 baseline schema (tools/migration-recovery/migrations/
 * 0000_mean_spectrum.sql): task_occurrences has NO household_id column at
 * this stage (it is added nullable by candidate 0001), recurring_tasks has
 * only baseline columns, stock_balances has no threshold column yet.
 *
 * Two independent households with overlapping product NAMES and overlapping
 * location NAMES across households but distinct IDs, so ownership cannot be
 * inferred from display names. Stock movement totals reconcile exactly with
 * fixture balances. All operation IDs are unique.
 *
 * R1-01 correction: every UUID-typed fixture value uses canonical lowercase
 * 8-4-4-4-12 formatting (the nine stock_movements.id and five
 * task_occurrences.operation_id values previously carried 14-character final
 * groups). UUID_COLUMNS / NULLABLE_UUID_COLUMNS mirror the preserved 0000
 * schema, and checkFixtureIntegrity() validates EVERY non-null UUID field
 * against the canonical pattern BEFORE any migration execution.
 */

// --- Canonical UUID validation (R1-01) --------------------------------------
// Canonical lowercase UUID formatting: 8-4-4-4-12 hex groups. Every UUID-typed
// fixture field is validated against this pattern before any migration runs.
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isValidUuid(value) {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

// UUID-typed columns per the preserved 0000_mean_spectrum.sql schema.
export const UUID_COLUMNS = Object.freeze({
  households: ['id'],
  locations: ['id', 'household_id', 'parent_id'],
  products: ['id', 'household_id'],
  purchase_receipts: ['id', 'household_id', 'shopping_line_id'],
  recurring_tasks: ['id', 'household_id', 'supply_requirement_id'],
  shopping_lines: ['id', 'household_id', 'product_id', 'source_task_occurrence_id'],
  stock_balances: ['id', 'product_id', 'location_id'],
  stock_movements: ['id', 'household_id', 'product_id', 'location_id', 'operation_id'],
  task_occurrences: ['id', 'task_id', 'completed_by', 'operation_id'],
});

// UUID columns the baseline schema declares NULLable; a null value is only
// permitted for these columns.
export const NULLABLE_UUID_COLUMNS = Object.freeze({
  locations: ['parent_id'],
  recurring_tasks: ['supply_requirement_id'],
  shopping_lines: ['product_id', 'source_task_occurrence_id'],
  stock_movements: ['location_id'],
  task_occurrences: ['completed_by'],
});

// --- Stable identifiers -------------------------------------------------
export const HOUSEHOLD_A = 'aaaaaaaa-0000-4000-8000-000000000001';
export const HOUSEHOLD_B = 'bbbbbbbb-0000-4000-8000-000000000001';

export const FIXTURE_TIMESTAMP = '2026-01-01 00:00:00';

// Explicit baseline column order per table (mirrors 0000_mean_spectrum.sql).
// 'id' is always first — data comparison keys rows on it.
export const BASELINE_COLUMNS = Object.freeze({
  households: ['id', 'name', 'timezone', 'created_at'],
  locations: ['id', 'household_id', 'name', 'parent_id', 'created_at'],
  products: ['id', 'household_id', 'name', 'category', 'barcode', 'created_at'],
  purchase_receipts: ['id', 'household_id', 'shopping_line_id', 'quantity_received', 'recorded_at'],
  recurring_tasks: ['id', 'household_id', 'name', 'frequency', 'due_date', 'next_due_date', 'supply_requirement_id', 'created_at'],
  shopping_lines: ['id', 'household_id', 'product_id', 'name', 'quantity', 'unit', 'purchased', 'purchased_at', 'received', 'received_at', 'source_task_occurrence_id', 'created_at'],
  stock_balances: ['id', 'product_id', 'location_id', 'quantity', 'in_stock', 'last_movement_at'],
  stock_movements: ['id', 'household_id', 'product_id', 'location_id', 'quantity', 'type', 'reason', 'operation_id', 'occurred_at', 'recorded_at', 'created_at'],
  task_occurrences: ['id', 'task_id', 'due_date', 'completed_at', 'completed_by', 'operation_id'],
});

// R2A-02: timestamp WITHOUT time zone columns per the preserved
// 0000_mean_spectrum.sql (every baseline timestamp column is declared
// `timestamp`, i.e. timestamp without time zone). R2B-01: candidate
// 0001 adds ONE further timestamp WITHOUT time zone column —
// recurring_tasks.start_date (see the preserved
// 0001_additive_stage2a.sql: ADD COLUMN "start_date" timestamp) — which is
// therefore also losslessly formatted by the capture queries. Capture queries
// format these columns with to_char(col, 'YYYY-MM-DD HH24:MI:SS.US') so the
// full PostgreSQL microsecond precision survives into the comparison strings;
// JavaScript Date (millisecond precision) is never used for these values.
// The complete expected set after 0001 is 17 timestamp columns; the
// regression suite derives that set INDEPENDENTLY from the preserved 0000
// and 0001 SQL definitions (tests/r2b-hardening.test.mjs).
export const TIMESTAMP_COLUMNS = Object.freeze({
  households: ['created_at'],
  locations: ['created_at'],
  products: ['created_at'],
  purchase_receipts: ['recorded_at'],
  recurring_tasks: ['due_date', 'next_due_date', 'created_at', 'start_date'],
  shopping_lines: ['purchased_at', 'received_at', 'created_at'],
  stock_balances: ['last_movement_at'],
  stock_movements: ['occurred_at', 'recorded_at', 'created_at'],
  task_occurrences: ['due_date', 'completed_at'],
});

// Foreign-key-safe insertion order.
export const FIXTURE_INSERT_ORDER = Object.freeze([
  'households', 'locations', 'products', 'stock_movements', 'stock_balances',
  'recurring_tasks', 'task_occurrences', 'shopping_lines', 'purchase_receipts',
]);

// --- Location identifiers ------------------------------------------------
export const LOC = {
  A_GARAGE: 'aaaaaaaa-0001-4000-8000-0000000000a1',
  A_PANTRY: 'aaaaaaaa-0001-4000-8000-0000000000a2',
  A_TRUCK: 'aaaaaaaa-0001-4000-8000-0000000000a3',
  A_TRUCK_DRAWER: 'aaaaaaaa-0001-4000-8000-0000000000a4',
  B_KITCHEN: 'bbbbbbbb-0001-4000-8000-0000000000b1',
  B_SHED: 'bbbbbbbb-0001-4000-8000-0000000000b2',
};

// --- Product identifiers --------------------------------------------------
export const PROD = {
  A_FILTER: 'aaaaaaaa-0002-4000-8000-0000000000a1',
  A_DETERGENT: 'aaaaaaaa-0002-4000-8000-0000000000a2',
  A_BULB: 'aaaaaaaa-0002-4000-8000-0000000000a3',
  B_FILTER: 'bbbbbbbb-0002-4000-8000-0000000000b1',
  B_DETERGENT: 'bbbbbbbb-0002-4000-8000-0000000000b2',
};

// --- Task / occurrence / other identifiers ----------------------------------
export const TASK = {
  A_FILTER: 'aaaaaaaa-0003-4000-8000-0000000000a1',
  A_VACUUM: 'aaaaaaaa-0003-4000-8000-0000000000a2',
  B_FILTER: 'bbbbbbbb-0003-4000-8000-0000000000b1',
};
export const OCC = {
  A_FILTER_DONE: 'dddddddd-0006-4000-8000-0000000000d1',
  A_FILTER_PENDING: 'dddddddd-0006-4000-8000-0000000000d2',
  A_VACUUM_DONE: 'dddddddd-0006-4000-8000-0000000000d3',
  B_FILTER_DONE: 'dddddddd-0006-4000-8000-0000000000d4',
  B_FILTER_PENDING: 'dddddddd-0006-4000-8000-0000000000d5',
};
export const SHOP = {
  A_FILTER_LINE: 'cccccccc-0004-4000-8000-0000000000c1',
  A_DETERGENT_LINE: 'cccccccc-0004-4000-8000-0000000000c2',
  B_OUTSTANDING_LINE: 'cccccccc-0004-4000-8000-0000000000c3',
};
export const MOV_OP = {
  A_FILTER_PANTRY_IN: 'eeeeeeee-0005-4000-8000-0000000000e1',
  A_FILTER_PANTRY_OUT: 'eeeeeeee-0005-4000-8000-0000000000e2',
  A_FILTER_TRUCK_IN: 'eeeeeeee-0005-4000-8000-0000000000e3',
  A_DETERGENT_IN: 'eeeeeeee-0005-4000-8000-0000000000e4',
  A_DETERGENT_OUT: 'eeeeeeee-0005-4000-8000-0000000000e5',
  B_FILTER_IN: 'eeeeeeee-0005-4000-8000-0000000000e6',
  B_FILTER_OUT: 'eeeeeeee-0005-4000-8000-0000000000e7',
  B_DETERGENT_IN: 'eeeeeeee-0005-4000-8000-0000000000e8',
  B_DETERGENT_OUT: 'eeeeeeee-0005-4000-8000-0000000000e9',
};
export const BAL = {
  A_FILTER_PANTRY: 'aaaaaaaa-0007-4000-8000-0000000000a7',
  A_FILTER_TRUCK: 'aaaaaaaa-0007-4000-8000-0000000000a8',
  A_DETERGENT_PANTRY: 'aaaaaaaa-0007-4000-8000-0000000000a9',
  B_FILTER_KITCHEN: 'bbbbbbbb-0007-4000-8000-0000000000b7',
  B_DETERGENT_SHED: 'bbbbbbbb-0007-4000-8000-0000000000b8',
};
export const MOV = {
  // R1-01 correction: canonical 8-4-4-4-12 UUID formatting (final group is
  // exactly 12 hex characters; the previous values carried 14).
  A_FILTER_PANTRY_IN: 'aaaaaaaa-0006-4000-8000-00000000a601',
  A_FILTER_PANTRY_OUT: 'aaaaaaaa-0006-4000-8000-00000000a602',
  A_FILTER_TRUCK_IN: 'aaaaaaaa-0006-4000-8000-00000000a603',
  A_DETERGENT_IN: 'aaaaaaaa-0006-4000-8000-00000000a604',
  A_DETERGENT_OUT: 'aaaaaaaa-0006-4000-8000-00000000a605',
  B_FILTER_IN: 'bbbbbbbb-0006-4000-8000-00000000b601',
  B_FILTER_OUT: 'bbbbbbbb-0006-4000-8000-00000000b602',
  B_DETERGENT_IN: 'bbbbbbbb-0006-4000-8000-00000000b603',
  B_DETERGENT_OUT: 'bbbbbbbb-0006-4000-8000-00000000b604',
};
// R1-01 correction: task_occurrence operation IDs were previously inline
// literals with 14-character final UUID groups; canonicalised here.
export const OCC_OP = {
  A_FILTER_DONE: 'dddddddd-0007-4000-8000-00000000dd01',
  A_FILTER_PENDING: 'dddddddd-0007-4000-8000-00000000dd02',
  A_VACUUM_DONE: 'dddddddd-0007-4000-8000-00000000dd03',
  B_FILTER_DONE: 'dddddddd-0007-4000-8000-00000000dd04',
  B_FILTER_PENDING: 'dddddddd-0007-4000-8000-00000000dd05',
};
export const RECEIPT = {
  A_FILTER_RECEIPT: 'ffffffff-0008-4000-8000-0000000000f1',
};
export const LEGACY = {
  B_TASK_SUPPLY_REQUIREMENT: 'ffffffff-0009-4000-8000-0000000000f9',
  OCC_COMPLETED_BY: 'ffffffff-0010-4000-8000-0000000000fa',
};

// --- Fixture data (baseline schema only) ------------------------------------

export const FIXTURES = Object.freeze({
  households: [
    { id: HOUSEHOLD_A, name: 'Synthetic Household A', timezone: 'America/Chicago', created_at: FIXTURE_TIMESTAMP },
    { id: HOUSEHOLD_B, name: 'Synthetic Household B', timezone: 'America/New_York', created_at: FIXTURE_TIMESTAMP },
  ],

  locations: [
    { id: LOC.A_GARAGE, household_id: HOUSEHOLD_A, name: 'Garage', parent_id: null, created_at: FIXTURE_TIMESTAMP },
    { id: LOC.A_PANTRY, household_id: HOUSEHOLD_A, name: 'Pantry', parent_id: null, created_at: FIXTURE_TIMESTAMP },
    { id: LOC.A_TRUCK, household_id: HOUSEHOLD_A, name: 'Truck', parent_id: LOC.A_GARAGE, created_at: FIXTURE_TIMESTAMP },
    { id: LOC.A_TRUCK_DRAWER, household_id: HOUSEHOLD_A, name: 'Truck Drawer', parent_id: LOC.A_TRUCK, created_at: FIXTURE_TIMESTAMP },
    { id: LOC.B_KITCHEN, household_id: HOUSEHOLD_B, name: 'Kitchen', parent_id: null, created_at: FIXTURE_TIMESTAMP },
    // R1-01/assignment correction: overlapping LOCATION name across households
    // (distinct IDs; the 39-row dataset is preserved by renaming this synthetic
    // location instead of adding a row). The truck hierarchy is untouched.
    { id: LOC.B_SHED, household_id: HOUSEHOLD_B, name: 'Garage', parent_id: null, created_at: FIXTURE_TIMESTAMP },
  ],

  products: [
    // Overlapping product NAMES across households with distinct IDs.
    { id: PROD.A_FILTER, household_id: HOUSEHOLD_A, name: 'A/C Filter 20x25', category: 'Home Maintenance', barcode: 'SYNTHETIC-A-FILTER-001', created_at: FIXTURE_TIMESTAMP },
    { id: PROD.A_DETERGENT, household_id: HOUSEHOLD_A, name: 'Laundry Detergent', category: 'Household', barcode: null, created_at: FIXTURE_TIMESTAMP },
    { id: PROD.A_BULB, household_id: HOUSEHOLD_A, name: 'LED Bulb 60W Equivalent', category: null, barcode: null, created_at: FIXTURE_TIMESTAMP },
    { id: PROD.B_FILTER, household_id: HOUSEHOLD_B, name: 'A/C Filter 20x25', category: 'Home Maintenance', barcode: null, created_at: FIXTURE_TIMESTAMP },
    { id: PROD.B_DETERGENT, household_id: HOUSEHOLD_B, name: 'Laundry Detergent', category: null, barcode: null, created_at: FIXTURE_TIMESTAMP },
  ],

  stock_movements: [
    // Household A: positive and negative movements; totals reconcile with balances.
    { id: MOV.A_FILTER_PANTRY_IN, household_id: HOUSEHOLD_A, product_id: PROD.A_FILTER, location_id: LOC.A_PANTRY, quantity: 6, type: 'receipt', reason: 'Synthetic receipt of filters', operation_id: MOV_OP.A_FILTER_PANTRY_IN, occurred_at: '2026-01-05 09:00:00', recorded_at: '2026-01-05 09:00:00', created_at: FIXTURE_TIMESTAMP },
    { id: MOV.A_FILTER_PANTRY_OUT, household_id: HOUSEHOLD_A, product_id: PROD.A_FILTER, location_id: LOC.A_PANTRY, quantity: -2, type: 'usage', reason: 'Synthetic filter replacement', operation_id: MOV_OP.A_FILTER_PANTRY_OUT, occurred_at: '2026-01-20 09:00:00', recorded_at: '2026-01-20 09:00:00', created_at: FIXTURE_TIMESTAMP },
    { id: MOV.A_FILTER_TRUCK_IN, household_id: HOUSEHOLD_A, product_id: PROD.A_FILTER, location_id: LOC.A_TRUCK_DRAWER, quantity: 1, type: 'adjustment', reason: 'Synthetic transfer to truck stock', operation_id: MOV_OP.A_FILTER_TRUCK_IN, occurred_at: '2026-01-21 09:00:00', recorded_at: '2026-01-21 09:00:00', created_at: FIXTURE_TIMESTAMP },
    { id: MOV.A_DETERGENT_IN, household_id: HOUSEHOLD_A, product_id: PROD.A_DETERGENT, location_id: LOC.A_PANTRY, quantity: 4, type: 'receipt', reason: 'Synthetic receipt', operation_id: MOV_OP.A_DETERGENT_IN, occurred_at: '2026-01-10 09:00:00', recorded_at: '2026-01-10 09:00:00', created_at: FIXTURE_TIMESTAMP },
    { id: MOV.A_DETERGENT_OUT, household_id: HOUSEHOLD_A, product_id: PROD.A_DETERGENT, location_id: LOC.A_PANTRY, quantity: -1, type: 'usage', reason: 'Synthetic consumption', operation_id: MOV_OP.A_DETERGENT_OUT, occurred_at: '2026-01-22 09:00:00', recorded_at: '2026-01-22 09:00:00', created_at: FIXTURE_TIMESTAMP },
    // Household B: distinct movements; totals reconcile with balances.
    { id: MOV.B_FILTER_IN, household_id: HOUSEHOLD_B, product_id: PROD.B_FILTER, location_id: LOC.B_KITCHEN, quantity: 3, type: 'receipt', reason: 'Synthetic receipt', operation_id: MOV_OP.B_FILTER_IN, occurred_at: '2026-01-15 09:00:00', recorded_at: '2026-01-15 09:00:00', created_at: FIXTURE_TIMESTAMP },
    { id: MOV.B_FILTER_OUT, household_id: HOUSEHOLD_B, product_id: PROD.B_FILTER, location_id: LOC.B_KITCHEN, quantity: -1, type: 'usage', reason: 'Synthetic consumption', operation_id: MOV_OP.B_FILTER_OUT, occurred_at: '2026-01-25 09:00:00', recorded_at: '2026-01-25 09:00:00', created_at: FIXTURE_TIMESTAMP },
    { id: MOV.B_DETERGENT_IN, household_id: HOUSEHOLD_B, product_id: PROD.B_DETERGENT, location_id: LOC.B_SHED, quantity: 2, type: 'receipt', reason: 'Synthetic receipt', operation_id: MOV_OP.B_DETERGENT_IN, occurred_at: '2026-01-18 09:00:00', recorded_at: '2026-01-18 09:00:00', created_at: FIXTURE_TIMESTAMP },
    { id: MOV.B_DETERGENT_OUT, household_id: HOUSEHOLD_B, product_id: PROD.B_DETERGENT, location_id: LOC.B_SHED, quantity: -2, type: 'adjustment', reason: 'Synthetic full consumption', operation_id: MOV_OP.B_DETERGENT_OUT, occurred_at: '2026-01-28 09:00:00', recorded_at: '2026-01-28 09:00:00', created_at: FIXTURE_TIMESTAMP },
  ],

  stock_balances: [
    // A/C filters (Household A): pantry 6-2=4; truck drawer +1.
    { id: BAL.A_FILTER_PANTRY, product_id: PROD.A_FILTER, location_id: LOC.A_PANTRY, quantity: 4, in_stock: true, last_movement_at: '2026-01-20 09:00:00' },
    { id: BAL.A_FILTER_TRUCK, product_id: PROD.A_FILTER, location_id: LOC.A_TRUCK_DRAWER, quantity: 1, in_stock: true, last_movement_at: null },
    // Laundry detergent (Household A): pantry 4-1=3.
    { id: BAL.A_DETERGENT_PANTRY, product_id: PROD.A_DETERGENT, location_id: LOC.A_PANTRY, quantity: 3, in_stock: true, last_movement_at: '2026-01-22 09:00:00' },
    // Household B: kitchen filters 3-1=2; shed detergent 2-2=0 (out of stock).
    { id: BAL.B_FILTER_KITCHEN, product_id: PROD.B_FILTER, location_id: LOC.B_KITCHEN, quantity: 2, in_stock: true, last_movement_at: '2026-01-25 09:00:00' },
    { id: BAL.B_DETERGENT_SHED, product_id: PROD.B_DETERGENT, location_id: LOC.B_SHED, quantity: 0, in_stock: false, last_movement_at: '2026-01-28 09:00:00' },
  ],

  recurring_tasks: [
    // Household A: filter maintenance task (populated legacy dates) and a
    // supply-free chore (NULL legacy dates).
    { id: TASK.A_FILTER, household_id: HOUSEHOLD_A, name: 'Replace A/C Filter', frequency: 'monthly', due_date: '2026-02-01 08:00:00', next_due_date: '2026-03-01 08:00:00', supply_requirement_id: null, created_at: FIXTURE_TIMESTAMP },
    { id: TASK.A_VACUUM, household_id: HOUSEHOLD_A, name: 'Monthly Vacuuming', frequency: 'monthly', due_date: null, next_due_date: null, supply_requirement_id: null, created_at: FIXTURE_TIMESTAMP },
    // Household B: weekly filter task with a plain-uuid legacy supply reference
    // (no FK exists on supply_requirement_id in the baseline schema).
    { id: TASK.B_FILTER, household_id: HOUSEHOLD_B, name: 'Replace A/C Filter', frequency: 'weekly', due_date: null, next_due_date: '2026-01-15 07:00:00', supply_requirement_id: LEGACY.B_TASK_SUPPLY_REQUIREMENT, created_at: FIXTURE_TIMESTAMP },
  ],

  task_occurrences: [
    // Baseline schema: NO household_id column. Ownership is derivable only via
    // task_id -> recurring_tasks.household_id (verified to remain NULL after 0001).
    // R1-01 correction: operation IDs use the canonical OCC_OP map.
    { id: OCC.A_FILTER_DONE, task_id: TASK.A_FILTER, due_date: '2026-01-05 08:00:00', completed_at: '2026-01-05 08:30:00', completed_by: null, operation_id: OCC_OP.A_FILTER_DONE },
    { id: OCC.A_FILTER_PENDING, task_id: TASK.A_FILTER, due_date: '2026-02-01 08:00:00', completed_at: null, completed_by: null, operation_id: OCC_OP.A_FILTER_PENDING },
    { id: OCC.A_VACUUM_DONE, task_id: TASK.A_VACUUM, due_date: '2026-01-10 09:00:00', completed_at: '2026-01-10 09:15:00', completed_by: LEGACY.OCC_COMPLETED_BY, operation_id: OCC_OP.A_VACUUM_DONE },
    { id: OCC.B_FILTER_DONE, task_id: TASK.B_FILTER, due_date: '2026-01-08 07:00:00', completed_at: '2026-01-08 07:20:00', completed_by: null, operation_id: OCC_OP.B_FILTER_DONE },
    { id: OCC.B_FILTER_PENDING, task_id: TASK.B_FILTER, due_date: '2026-01-15 07:00:00', completed_at: null, completed_by: null, operation_id: OCC_OP.B_FILTER_PENDING },
  ],

  shopping_lines: [
    // Household A: purchased/received filter line with a purchase receipt;
    // an outstanding line with a NULL product_id (nullable legacy value).
    { id: SHOP.A_FILTER_LINE, household_id: HOUSEHOLD_A, product_id: PROD.A_FILTER, name: 'A/C Filter 20x25', quantity: 6, unit: 'each', purchased: true, purchased_at: '2026-01-04 10:00:00', received: true, received_at: '2026-01-05 09:00:00', source_task_occurrence_id: null, created_at: FIXTURE_TIMESTAMP },
    { id: SHOP.A_DETERGENT_LINE, household_id: HOUSEHOLD_A, product_id: null, name: 'Laundry Detergent', quantity: 1, unit: 'bottle', purchased: false, purchased_at: null, received: false, received_at: null, source_task_occurrence_id: null, created_at: FIXTURE_TIMESTAMP },
    // Household B: outstanding line referencing its own filter product and a
    // same-household source occurrence.
    { id: SHOP.B_OUTSTANDING_LINE, household_id: HOUSEHOLD_B, product_id: PROD.B_FILTER, name: 'A/C Filter 20x25', quantity: 2, unit: 'each', purchased: false, purchased_at: null, received: false, received_at: null, source_task_occurrence_id: OCC.B_FILTER_DONE, created_at: FIXTURE_TIMESTAMP },
  ],

  purchase_receipts: [
    // Household A: receipt for the purchased/received filter line (6 received,
    // matching the +6 stock movement).
    { id: RECEIPT.A_FILTER_RECEIPT, household_id: HOUSEHOLD_A, shopping_line_id: SHOP.A_FILTER_LINE, quantity_received: 6, recorded_at: '2026-01-05 09:05:00' },
  ],
});

/** Expected row counts per table (used for post-insertion verification). */
export const FIXTURE_ROW_COUNTS = Object.freeze({
  households: 2,
  locations: 6,
  products: 5,
  stock_movements: 9,
  stock_balances: 5,
  recurring_tasks: 3,
  task_occurrences: 5,
  shopping_lines: 3,
  purchase_receipts: 1,
});

// --- Independent expected-ownership mapping (R1-04) ---------------------------
// Derived ONLY from the deterministic fixture definitions (occurrence -> its
// fixture task -> that task's household). The upgrade verification compares
// actual database join results against this mapping; it is never derived from
// the database results being verified.
export const EXPECTED_TASK_IDS = Object.freeze(
  FIXTURES.recurring_tasks.map((t) => t.id),
);
export const EXPECTED_BALANCE_IDS = Object.freeze(
  FIXTURES.stock_balances.map((b) => b.id),
);
export const EXPECTED_OCCURRENCE_IDS = Object.freeze(
  FIXTURES.task_occurrences.map((o) => o.id),
);
export const EXPECTED_OCCURRENCE_OWNERSHIP = Object.freeze(
  Object.fromEntries(FIXTURES.task_occurrences.map((o) => {
    const task = FIXTURES.recurring_tasks.find((t) => t.id === o.task_id);
    return [
      o.id,
      Object.freeze({ taskId: o.task_id, householdId: task ? task.household_id : null }),
    ];
  })),
);

/**
 * Pure fixture integrity checks (no database involved). Returns an array of
 * { label, ok, detail }. The runner turns ANY failure into a mandatory
 * precondition failure BEFORE fixture insertion and before any upgrade.
 *
 * @param {Record<string, Array<Record<string, unknown>>>} fixtures
 *   defaults to the production fixtures; tests may inject corrupted variants.
 */
export function checkFixtureIntegrity(fixtures = FIXTURES) {
  const results = [];
  const add = (label, ok, detail = '') => results.push({ label, ok: !!ok, detail });
  const rowsOf = (table) => fixtures[table] ?? [];
  const mapById = (table) => new Map(rowsOf(table).map((r) => [r.id, r]));

  // 1. All nine tables present with the expected counts.
  for (const table of FIXTURE_INSERT_ORDER) {
    const expected = FIXTURE_ROW_COUNTS[table];
    const actual = rowsOf(table).length;
    add(`fixtures: ${table} has ${expected} rows`, actual === expected, `found ${actual}`);
  }

  // 2. Unique primary keys per table.
  for (const table of FIXTURE_INSERT_ORDER) {
    const ids = rowsOf(table).map((r) => r.id);
    add(`fixtures: ${table} ids are unique`, new Set(ids).size === ids.length);
  }

  // 3. Unique operation IDs (stock_movements + task_occurrences).
  const opIds = [
    ...rowsOf('stock_movements').map((r) => r.operation_id),
    ...rowsOf('task_occurrences').map((r) => r.operation_id),
  ];
  add('fixtures: operation IDs are unique across movements and occurrences',
    new Set(opIds).size === opIds.length);

  // 3b. R1-01: every UUID-typed field matches the canonical 8-4-4-4-12
  //     format; null values are only permitted for schema-NULLable UUID
  //     columns. Covers primary keys, foreign keys, operation IDs,
  //     completed_by, legacy UUID columns and nullable UUID references.
  let malformedUuids = 0;
  const malformedDetail = [];
  for (const table of FIXTURE_INSERT_ORDER) {
    const uuidCols = UUID_COLUMNS[table] ?? [];
    const nullable = new Set(NULLABLE_UUID_COLUMNS[table] ?? []);
    for (const row of rowsOf(table)) {
      for (const col of uuidCols) {
        const value = row[col];
        if (value === null || value === undefined) {
          if (!nullable.has(col)) {
            malformedUuids += 1;
            malformedDetail.push(`${table}.${col} (null in a NOT NULL UUID column)`);
          }
          continue;
        }
        if (!isValidUuid(value)) {
          malformedUuids += 1;
          malformedDetail.push(`${table}.${col}=${String(value)}`);
        }
      }
    }
  }
  add('fixtures: every UUID-typed field uses canonical 8-4-4-4-12 formatting',
    malformedUuids === 0, malformedDetail.join('; '));

  const households = mapById('households');
  const locations = mapById('locations');
  const products = mapById('products');
  const tasks = mapById('recurring_tasks');
  const shopping = mapById('shopping_lines');
  const movements = mapById('stock_movements');

  // 4. Every household reference resolves to a fixture household.
  for (const [table, map] of [
    ['locations', locations], ['products', products],
    ['stock_movements', movements], ['recurring_tasks', tasks],
    ['shopping_lines', shopping],
    ['purchase_receipts', mapById('purchase_receipts')],
  ]) {
    const unresolved = [...map.values()].filter((r) => !households.has(r.household_id));
    add(`fixtures: ${table}.household_id references resolve`, unresolved.length === 0,
      unresolved.length ? `${unresolved.length} unresolved` : '');
  }

  // 5. Location parent references resolve within the same household; nested
  //    chain exists (Household A: garage -> truck -> truck drawer).
  const badParents = [...locations.values()].filter((r) => {
    if (r.parent_id === null || r.parent_id === undefined) return false;
    const parent = locations.get(r.parent_id);
    return !parent || parent.household_id !== r.household_id;
  });
  add('fixtures: location parent references resolve within the same household', badParents.length === 0);
  add('fixtures: nested location chain exists (truck -> truck drawer)',
    locations.get(LOC.A_TRUCK_DRAWER)?.parent_id === LOC.A_TRUCK &&
    locations.get(LOC.A_TRUCK)?.parent_id === LOC.A_GARAGE);

  // 6. Product and location references resolve.
  const badProductRefs = [
    ...rowsOf('shopping_lines').filter((r) => r.product_id !== null && r.product_id !== undefined && !products.has(r.product_id)),
    ...rowsOf('stock_balances').filter((r) => !products.has(r.product_id)),
    ...rowsOf('stock_movements').filter((r) => !products.has(r.product_id)),
  ];
  add('fixtures: product references resolve', badProductRefs.length === 0);
  const badLocationRefs = [
    ...rowsOf('stock_balances').filter((r) => !locations.has(r.location_id)),
    ...rowsOf('stock_movements').filter((r) => r.location_id !== null && r.location_id !== undefined && !locations.has(r.location_id)),
  ];
  add('fixtures: balance/movement location references resolve', badLocationRefs.length === 0);

  // 6b. R2A-01 household consistency: a stock movement's referenced product
  //     must belong to the movement's household, and a POPULATED location must
  //     belong to the movement's household (NULL locations remain permitted
  //     where the preserved 0000 schema allows them: stock_movements.location_id
  //     is nullable). Unresolvable references also fail here, so malformed
  //     fixtures produce failed checks rather than exceptions.
  const badMovementProductHousehold = rowsOf('stock_movements').filter((m) => {
    const product = products.get(m.product_id);
    return !product || product.household_id !== m.household_id;
  });
  add('fixtures: stock movement products belong to the movement household',
    badMovementProductHousehold.length === 0,
    badMovementProductHousehold.length
      ? `offending movement ids: ${badMovementProductHousehold.map((m) => String(m.id)).join(', ')}`
      : '');
  const badMovementLocationHousehold = rowsOf('stock_movements').filter((m) => {
    if (m.location_id === null || m.location_id === undefined) return false;
    const location = locations.get(m.location_id);
    return !location || location.household_id !== m.household_id;
  });
  add('fixtures: stock movement locations belong to the movement household (NULL permitted)',
    badMovementLocationHousehold.length === 0,
    badMovementLocationHousehold.length
      ? `offending movement ids: ${badMovementLocationHousehold.map((m) => String(m.id)).join(', ')}`
      : '');

  // 6c. R2A-01: a stock balance's referenced product and location must belong
  //     to the SAME household (stock_balances has no household_id column in
  //     the baseline schema; its household is derived from product+location).
  const badBalanceHousehold = rowsOf('stock_balances').filter((b) => {
    const product = products.get(b.product_id);
    const location = locations.get(b.location_id);
    if (!product || !location) return true; // unresolved references fail here too
    return product.household_id !== location.household_id;
  });
  add('fixtures: stock balance product and location belong to the same household',
    badBalanceHousehold.length === 0,
    badBalanceHousehold.length
      ? `offending balance ids: ${badBalanceHousehold.map((b) => String(b.id)).join(', ')}`
      : '');

  // 6d. R2A-01: a POPULATED shopping_lines.product_id must resolve to a
  //     product belonging to the shopping line's household. NULL product_id
  //     remains permitted (nullable legacy value in 0000).
  const badShoppingProductHousehold = rowsOf('shopping_lines').filter((l) => {
    if (l.product_id === null || l.product_id === undefined) return false;
    const product = products.get(l.product_id);
    return !product || product.household_id !== l.household_id;
  });
  add('fixtures: shopping line products belong to the shopping line household (NULL permitted)',
    badShoppingProductHousehold.length === 0,
    badShoppingProductHousehold.length
      ? `offending line ids: ${badShoppingProductHousehold.map((l) => String(l.id)).join(', ')}`
      : '');

  // 7. Stock movement totals reconcile with fixture balances per
  //    (product, location); in_stock matches quantity > 0.
  for (const bal of rowsOf('stock_balances')) {
    const sum = rowsOf('stock_movements')
      .filter((m) => m.product_id === bal.product_id && m.location_id === bal.location_id)
      .reduce((acc, m) => acc + m.quantity, 0);
    add(`fixtures: balance ${bal.id} reconciles with movements (sum=${sum}, balance=${bal.quantity})`,
      sum === bal.quantity);
    add(`fixtures: balance ${bal.id} in_stock matches quantity`, bal.in_stock === (bal.quantity > 0));
  }

  // 8. Overlapping product names across households with distinct IDs.
  const nameA = rowsOf('products').filter((p) => p.household_id === HOUSEHOLD_A).map((p) => p.name);
  const nameB = rowsOf('products').filter((p) => p.household_id === HOUSEHOLD_B).map((p) => p.name);
  const overlap = nameA.filter((n) => nameB.includes(n));
  add('fixtures: overlapping product names exist across households', overlap.length >= 1,
    `overlap: ${overlap.join(', ') || '(none)'}`);
  add('fixtures: overlapping names have distinct IDs per household',
    overlap.every((n) => {
      const a = rowsOf('products').find((p) => p.name === n && p.household_id === HOUSEHOLD_A);
      const b = rowsOf('products').find((p) => p.name === n && p.household_id === HOUSEHOLD_B);
      return a && b && a.id !== b.id;
    }));

  // 8b. Overlapping LOCATION names across households with distinct IDs
  //     (assignment correction: products overlapped but location names did
  //     not; one synthetic Household B location was renamed to create the
  //     overlap without adding rows).
  const locNameA = rowsOf('locations').filter((l) => l.household_id === HOUSEHOLD_A).map((l) => l.name);
  const locNameB = rowsOf('locations').filter((l) => l.household_id === HOUSEHOLD_B).map((l) => l.name);
  const locOverlap = locNameA.filter((n) => locNameB.includes(n));
  add('fixtures: overlapping location names exist across households', locOverlap.length >= 1,
    `overlap: ${locOverlap.join(', ') || '(none)'}`);
  add('fixtures: overlapping location names have distinct IDs per household',
    locOverlap.every((n) => {
      const a = rowsOf('locations').find((l) => l.name === n && l.household_id === HOUSEHOLD_A);
      const b = rowsOf('locations').find((l) => l.name === n && l.household_id === HOUSEHOLD_B);
      return a && b && a.id !== b.id;
    }));

  // 9. Occurrences reference existing tasks; both households represented;
  //    completed and pending occurrences exist for Household A.
  const badOccurrences = rowsOf('task_occurrences').filter((o) => !tasks.has(o.task_id));
  add('fixtures: occurrences reference existing tasks', badOccurrences.length === 0);
  const occHouseholds = new Set(
    rowsOf('task_occurrences').map((o) => tasks.get(o.task_id)?.household_id).filter(Boolean),
  );
  add('fixtures: both households represented through occurrences',
    occHouseholds.has(HOUSEHOLD_A) && occHouseholds.has(HOUSEHOLD_B));
  // 9b. Household consistency: every populated source_task_occurrence_id
  //     resolves to an occurrence of the SAME household.
  const occurrences = mapById('task_occurrences');
  const badSourceOccurrences = rowsOf('shopping_lines').filter((l) => {
    if (l.source_task_occurrence_id === null || l.source_task_occurrence_id === undefined) return false;
    const occ = occurrences.get(l.source_task_occurrence_id);
    return !occ || !tasks.has(occ.task_id) || tasks.get(occ.task_id).household_id !== l.household_id;
  });
  add('fixtures: shopping_lines.source_task_occurrence_id resolves within the same household',
    badSourceOccurrences.length === 0);
  const occA = rowsOf('task_occurrences')
    .filter((o) => tasks.get(o.task_id)?.household_id === HOUSEHOLD_A);
  add('fixtures: Household A has completed and pending occurrences',
    occA.some((o) => o.completed_at !== null && o.completed_at !== undefined) &&
    occA.some((o) => o.completed_at === null || o.completed_at === undefined));

  // 10. Receipts reference existing shopping lines of the same household.
  const badReceipts = rowsOf('purchase_receipts').filter((r) => {
    const line = shopping.get(r.shopping_line_id);
    return !line || line.household_id !== r.household_id;
  });
  add('fixtures: receipts reference same-household shopping lines', badReceipts.length === 0);

  // 11. Nullable legacy values: both NULL and populated where the schema
  //     permits.
  add('fixtures: shopping_lines.product_id includes NULL and populated values',
    rowsOf('shopping_lines').some((r) => r.product_id === null) &&
    rowsOf('shopping_lines').some((r) => r.product_id !== null));
  add('fixtures: recurring_tasks legacy dates include NULL and populated values',
    rowsOf('recurring_tasks').some((r) => r.due_date === null) &&
    rowsOf('recurring_tasks').some((r) => r.due_date !== null));
  add('fixtures: recurring_tasks.supply_requirement_id includes NULL and populated values',
    rowsOf('recurring_tasks').some((r) => r.supply_requirement_id === null) &&
    rowsOf('recurring_tasks').some((r) => r.supply_requirement_id !== null));
  add('fixtures: stock_balances.last_movement_at includes NULL and populated values',
    rowsOf('stock_balances').some((r) => r.last_movement_at === null) &&
    rowsOf('stock_balances').some((r) => r.last_movement_at !== null));
  add('fixtures: products nullable legacy fields include NULL and populated values',
    rowsOf('products').some((r) => r.category === null && r.barcode === null) &&
    rowsOf('products').some((r) => r.category !== null && r.barcode !== null));

  return results;
}