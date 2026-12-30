/**
 * Stage 2A.1B-WP4B-1B — PostgreSQL catalog capture and SEMANTIC comparison
 * for the isolated WP4 occurrence-integrity verification runner.
 *
 * The existing capture helpers (run-upgrade-verification.mjs snapshot()) do
 * NOT expose every constraint detail the WP4 assignment requires (ordered
 * source/target columns, FK update/delete actions, validated status, unique
 * constraint membership and supporting-index identity). This module adds
 * targeted, deterministic catalog queries and pure comparison functions with
 * INDEPENDENTLY PINNED expectations — the expectations are explicit literals,
 * never derived from the rows being verified, and never from aggregate counts
 * alone.
 *
 * This module:
 *   - never connects to a database on its own; capture functions receive the
 *     caller's checked-out client (dependency injection);
 *   - never reads process.env, never prints credentials;
 *   - has NO import-time side effects (no fs reads, no env access).
 *
 * PostgreSQL catalog facts relied on (documented, deterministic):
 *   - pg_constraint.contype: 'f' = foreign key, 'u' = unique constraint,
 *     'p' = primary key. R2-01 correction: the 'p' rows are now captured and
 *     verified explicitly (the previous contype IN ('f','u') filter silently
 *     dropped the nine <table>_pkey constraints).
 *   - confdeltype/confupdtype codes: a = NO ACTION, r = RESTRICT,
 *     c = CASCADE, n = SET NULL, d = SET DEFAULT.
 *   - convalidated: true when the constraint is validated (all constraints
 *     created by these migrations are validated).
 *   - UNIQUE and PRIMARY KEY constraints carry confrelid = 0 (no referenced
 *     relation). R2-01 correction: the referenced relation is captured with a
 *     LEFT JOIN so those rows are PRESERVED (referenced relation NULL) instead
 *     of being silently dropped by an inner join.
 *   - A UNIQUE constraint creates a supporting unique index named after the
 *     constraint; pg_index.indisunique/indisvalid/indisready describe it,
 *     indnkeyatts separates ordered KEY columns from INCLUDE positions and
 *     indkey describes every key position. R2-01 correction: the previous
 *     `attnum > 0` filter silently dropped expression key columns (indkey
 *     entries of 0); the full ordered projection keeps every position, with
 *     expression keys projected as the explicit '<<expression>>' placeholder.
 *   - Driver asymmetry (demonstrated offline in
 *     tests/wp4-integrity-verification.test.mjs against the INSTALLED
 *     node-postgres): the type parser passes OID 1003 (name[]) through as a
 *     raw string while OID 1009 (text[]) parses into a real JS array. The
 *     catalog SQL therefore casts every ordered column array to ::text[]
 *     EXPLICITLY, so the driver result shape is independent of the catalog
 *     type.
 */
import {
  FIXTURES,
  FIXTURE_INSERT_ORDER,
  BASELINE_COLUMNS,
  TIMESTAMP_COLUMNS,
  EXPECTED_OCCURRENCE_OWNERSHIP,
} from '../fixtures.mjs';

// ---------------------------------------------------------------------------
// Catalog capture SQL (read-only; executed on the caller's checked-out client)
// ---------------------------------------------------------------------------

export const TABLES_SQL =
  `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`;

export const HISTORY_EXISTS_SQL =
  `SELECT to_regclass('drizzle.__drizzle_migrations') AS reg`;

export const HISTORY_SQL =
  `SELECT id, hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id`;

export const COLUMNS_SQL =
  `SELECT table_name, column_name, data_type, character_maximum_length, ` +
  `column_default, is_nullable FROM information_schema.columns ` +
  `WHERE table_schema = 'public' ORDER BY table_name, ordinal_position`;

// Ordered source/target columns via WITH ORDINALITY preserve the declared
// column ORDER of every constraint (the composite FK column order is a
// verified property, not an incidental one).
//
// R2-01 corrections (WP4B-1B-R2):
//  1. The referenced relation is a LEFT JOIN: unique/primary-key constraints
//     carry confrelid = 0, and the previous INNER JOIN silently DROPPED those
//     rows. They are now PRESERVED with a NULL referenced relation.
//  2. contype 'p' (PRIMARY KEY constraints) is included: the previous
//     contype IN ('f', 'u') filter dropped the nine <table>_pkey rows.
//  3. The ordered column arrays are cast EXPLICITLY to ::text[]. The installed
//     node-postgres type parser passes OID 1003 (name[]) through as a raw
//     string while OID 1009 (text[]) parses into a real JS array (demonstrated
//     offline in tests/wp4-integrity-verification.test.mjs); the explicit cast
//     makes the driver result shape independent of the catalog type.
//  4. conindid is projected for constraint <-> backing-index linkage.
export const CONSTRAINTS_SQL =
  `SELECT con.conname, con.contype, con.convalidated, ` +
  `s.relname AS source_table, t.relname AS target_table, ` +
  `(SELECT array_agg(a.attname::text ORDER BY k.ord)::text[] ` +
  `   FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord) ` +
  `   JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum) AS source_columns, ` +
  `(SELECT array_agg(a.attname::text ORDER BY k.ord)::text[] ` +
  `   FROM unnest(con.confkey) WITH ORDINALITY AS k(attnum, ord) ` +
  `   JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.attnum) AS target_columns, ` +
  `con.confdeltype, con.confupdtype, con.conindid ` +
  `FROM pg_constraint con ` +
  `JOIN pg_class s ON con.conrelid = s.oid ` +
  `LEFT JOIN pg_class t ON con.confrelid = t.oid ` +
  `JOIN pg_namespace ns ON con.connamespace = ns.oid ` +
  `WHERE ns.nspname = 'public' AND con.contype IN ('f', 'u', 'p') ` +
  `ORDER BY con.conname`;

// R2-01 correction: the previous `attnum > 0` filter SILENTLY DROPPED
// expression key columns (indkey entries of 0) and every INCLUDE position
// beyond indnkeyatts. The full ordered projection now keeps every indkey
// entry: expression keys are projected as the explicit '<<expression>>'
// placeholder, INCLUDE columns keep their names, and indnkeyatts separates key
// from INCLUDE positions. index_oid (pg_class.oid of the index) supports
// conindid linkage. The ordered array is cast EXPLICITLY to ::text[] (see
// CONSTRAINTS_SQL — the driver result shape must not depend on the catalog
// type).
export const INDEXES_SQL =
  `SELECT ic.relname AS index_name, tc.relname AS table_name, ` +
  `ic.oid AS index_oid, i.indisunique, i.indisvalid, i.indisready, ` +
  `i.indnkeyatts, ` +
  `(SELECT array_agg( ` +
  `    CASE WHEN k.attnum = 0 THEN '<<expression>>' ELSE a.attname::text END ` +
  `    ORDER BY k.ord)::text[] ` +
  `   FROM unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord) ` +
  `   LEFT JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum) AS index_columns ` +
  `FROM pg_index i ` +
  `JOIN pg_class ic ON i.indexrelid = ic.oid ` +
  `JOIN pg_class tc ON i.indrelid = tc.oid ` +
  `JOIN pg_namespace ns ON tc.relnamespace = ns.oid ` +
  `WHERE ns.nspname = 'public' ` +
  `ORDER BY ic.relname`;
// ---------------------------------------------------------------------------
// Action-code normalization
// ---------------------------------------------------------------------------

const ACTION_CODES = Object.freeze({
  a: 'no action',
  r: 'restrict',
  c: 'cascade',
  n: 'set null',
  d: 'set default',
});

export function normalizeAction(code) {
  if (typeof code !== 'string') return `<invalid:${String(code)}>`;
  return ACTION_CODES[code] ?? `<unknown-code:${code}>`;
}

// ---------------------------------------------------------------------------
// Pinned expectations (explicit literals; NOT derived from verified rows)
// ---------------------------------------------------------------------------

/**
 * The complete approved foreign-key set after the WP4 chain (0000 + 0001 +
 * 0003). Every entry: constraint name, source/target tables, ORDERED source
 * and target columns, delete and update rules. The 16 baseline/0001 entries
 * mirror the preserved 0000/0001 SQL; the final two are the WP4A 0003
 * additions. Update rule is 'no action' for every entry (0000, 0001 and 0003
 * all declare ON UPDATE no action). WP4B-2-D2 (defect WP4B-2-J-01): the
 * direct FK occurrences_household_fk has deleteRule 'cascade' (the reviewed
 * Scenario J remedy); the composite FK occurrences_task_household_fk remains
 * 'no action' on both delete and update.
 */
export const EXPECTED_WP4_FOREIGN_KEYS = Object.freeze([
  // --- 0000 baseline -----------------------------------------------------
  Object.freeze({ conname: 'locations_household_id_households_id_fk', sourceTable: 'locations', targetTable: 'households', sourceColumns: Object.freeze(['household_id']), targetColumns: Object.freeze(['id']), deleteRule: 'cascade', updateRule: 'no action' }),
  Object.freeze({ conname: 'locations_parent_id_fk', sourceTable: 'locations', targetTable: 'locations', sourceColumns: Object.freeze(['parent_id']), targetColumns: Object.freeze(['id']), deleteRule: 'no action', updateRule: 'no action' }),
  Object.freeze({ conname: 'products_household_id_households_id_fk', sourceTable: 'products', targetTable: 'households', sourceColumns: Object.freeze(['household_id']), targetColumns: Object.freeze(['id']), deleteRule: 'cascade', updateRule: 'no action' }),
  Object.freeze({ conname: 'purchase_receipts_household_id_households_id_fk', sourceTable: 'purchase_receipts', targetTable: 'households', sourceColumns: Object.freeze(['household_id']), targetColumns: Object.freeze(['id']), deleteRule: 'cascade', updateRule: 'no action' }),
  Object.freeze({ conname: 'purchase_receipts_shopping_line_id_shopping_lines_id_fk', sourceTable: 'purchase_receipts', targetTable: 'shopping_lines', sourceColumns: Object.freeze(['shopping_line_id']), targetColumns: Object.freeze(['id']), deleteRule: 'cascade', updateRule: 'no action' }),
  Object.freeze({ conname: 'recurring_tasks_household_id_households_id_fk', sourceTable: 'recurring_tasks', targetTable: 'households', sourceColumns: Object.freeze(['household_id']), targetColumns: Object.freeze(['id']), deleteRule: 'cascade', updateRule: 'no action' }),
  Object.freeze({ conname: 'shopping_lines_household_id_households_id_fk', sourceTable: 'shopping_lines', targetTable: 'households', sourceColumns: Object.freeze(['household_id']), targetColumns: Object.freeze(['id']), deleteRule: 'cascade', updateRule: 'no action' }),
  Object.freeze({ conname: 'shopping_lines_product_id_products_id_fk', sourceTable: 'shopping_lines', targetTable: 'products', sourceColumns: Object.freeze(['product_id']), targetColumns: Object.freeze(['id']), deleteRule: 'set null', updateRule: 'no action' }),
  Object.freeze({ conname: 'stock_balances_product_id_products_id_fk', sourceTable: 'stock_balances', targetTable: 'products', sourceColumns: Object.freeze(['product_id']), targetColumns: Object.freeze(['id']), deleteRule: 'cascade', updateRule: 'no action' }),
  Object.freeze({ conname: 'stock_balances_location_id_locations_id_fk', sourceTable: 'stock_balances', targetTable: 'locations', sourceColumns: Object.freeze(['location_id']), targetColumns: Object.freeze(['id']), deleteRule: 'cascade', updateRule: 'no action' }),
  Object.freeze({ conname: 'stock_movements_household_id_households_id_fk', sourceTable: 'stock_movements', targetTable: 'households', sourceColumns: Object.freeze(['household_id']), targetColumns: Object.freeze(['id']), deleteRule: 'cascade', updateRule: 'no action' }),
  Object.freeze({ conname: 'stock_movements_product_id_products_id_fk', sourceTable: 'stock_movements', targetTable: 'products', sourceColumns: Object.freeze(['product_id']), targetColumns: Object.freeze(['id']), deleteRule: 'cascade', updateRule: 'no action' }),
  Object.freeze({ conname: 'stock_movements_location_id_locations_id_fk', sourceTable: 'stock_movements', targetTable: 'locations', sourceColumns: Object.freeze(['location_id']), targetColumns: Object.freeze(['id']), deleteRule: 'set null', updateRule: 'no action' }),
  Object.freeze({ conname: 'task_occurrences_task_id_recurring_tasks_id_fk', sourceTable: 'task_occurrences', targetTable: 'recurring_tasks', sourceColumns: Object.freeze(['task_id']), targetColumns: Object.freeze(['id']), deleteRule: 'cascade', updateRule: 'no action' }),
  // --- 0001 additive -------------------------------------------------------
  Object.freeze({ conname: 'recurring_tasks_supply_product_fk', sourceTable: 'recurring_tasks', targetTable: 'products', sourceColumns: Object.freeze(['supply_product_id']), targetColumns: Object.freeze(['id']), deleteRule: 'set null', updateRule: 'no action' }),
  Object.freeze({ conname: 'recurring_tasks_supply_location_fk', sourceTable: 'recurring_tasks', targetTable: 'locations', sourceColumns: Object.freeze(['supply_location_id']), targetColumns: Object.freeze(['id']), deleteRule: 'set null', updateRule: 'no action' }),
  // --- 0003 WP4 occurrence integrity -----------------------------------------
  Object.freeze({ conname: 'occurrences_household_fk', sourceTable: 'task_occurrences', targetTable: 'households', sourceColumns: Object.freeze(['household_id']), targetColumns: Object.freeze(['id']), deleteRule: 'cascade', updateRule: 'no action' }),
  Object.freeze({ conname: 'occurrences_task_household_fk', sourceTable: 'task_occurrences', targetTable: 'recurring_tasks', sourceColumns: Object.freeze(['task_id', 'household_id']), targetColumns: Object.freeze(['id', 'household_id']), deleteRule: 'no action', updateRule: 'no action' }),
].map(Object.freeze));

/**
 * The complete approved UNIQUE CONSTRAINT set after 0003. The baseline schema
 * declares unique INDEXES but no unique CONSTRAINTS; 0003 adds exactly one:
 * recurring_tasks_id_household_uq on recurring_tasks(id, household_id) — the
 * unique target required by occurrences_task_household_fk.
 */
export const EXPECTED_WP4_UNIQUE_CONSTRAINTS = Object.freeze([
  Object.freeze({ conname: 'recurring_tasks_id_household_uq', sourceTable: 'recurring_tasks', sourceColumns: Object.freeze(['id', 'household_id']) }),
].map(Object.freeze));

/**
 * The complete approved EXPLICIT index set after 0003 (15 explicit indexes;
 * the 9 primary-key indexes are checked separately). The unique flag is part
 * of the expectation — a missing or non-unique supporting index for
 * recurring_tasks_id_household_uq fails.
 */
export const EXPECTED_WP4_EXPLICIT_INDEXES = Object.freeze([
  Object.freeze({ indexName: 'households_name_idx', table: 'households', unique: false }),
  Object.freeze({ indexName: 'locations_household_idx', table: 'locations', unique: false }),
  Object.freeze({ indexName: 'products_household_idx', table: 'products', unique: false }),
  Object.freeze({ indexName: 'products_barcode_idx', table: 'products', unique: false }),
  Object.freeze({ indexName: 'purchase_receipts_household_idx', table: 'purchase_receipts', unique: false }),
  Object.freeze({ indexName: 'recurring_tasks_household_idx', table: 'recurring_tasks', unique: false }),
  Object.freeze({ indexName: 'shopping_lines_household_idx', table: 'shopping_lines', unique: false }),
  Object.freeze({ indexName: 'stock_balances_product_location', table: 'stock_balances', unique: true }),
  Object.freeze({ indexName: 'stock_movements_household_idx', table: 'stock_movements', unique: false }),
  Object.freeze({ indexName: 'stock_movements_product_idx', table: 'stock_movements', unique: false }),
  Object.freeze({ indexName: 'stock_movements_operation_idx', table: 'stock_movements', unique: true }),
  Object.freeze({ indexName: 'task_occurrences_task_idx', table: 'task_occurrences', unique: false }),
  Object.freeze({ indexName: 'task_occurrences_operation_idx', table: 'task_occurrences', unique: true }),
  Object.freeze({ indexName: 'task_occurrences_household_idx', table: 'task_occurrences', unique: false }),
  // 0003: supporting unique index created by the unique constraint.
  Object.freeze({ indexName: 'recurring_tasks_id_household_uq', table: 'recurring_tasks', unique: true }),
].map(Object.freeze));

/** The 9 primary-key index names (one per application table). */
export const EXPECTED_PKEY_INDEXES = Object.freeze(
  [
    'households', 'locations', 'products', 'purchase_receipts',
    'recurring_tasks', 'shopping_lines', 'stock_balances',
    'stock_movements', 'task_occurrences',
  ].map((t) => `${t}_pkey`),
);

// ---------------------------------------------------------------------------
// R2-01/R2-02 — additional pinned expectations, derived ONLY from the
// approved migration SQL (never from verified rows): the primary-key
// constraint set, the staged constraint/index sets, the pinned ORDERED key
// columns of every approved index, and the COMPLETE information_schema
// metadata of the 63 baseline columns.
// ---------------------------------------------------------------------------

/**
 * R2-01: the nine PRIMARY KEY constraints (contype 'p'), one per application
 * table. The previous CONSTRAINTS_SQL dropped these rows (contype filter plus
 * the inner join on the referenced relation); they are now captured and
 * verified explicitly: name, source table, ordered key columns, validated
 * status and NO referenced relation (confrelid = 0 -> LEFT JOIN NULL).
 */
export const EXPECTED_PRIMARY_KEYS = Object.freeze(
  EXPECTED_PKEY_INDEXES.map((pkeyName) => Object.freeze({
    conname: pkeyName,
    sourceTable: pkeyName.replace(/_pkey$/, ''),
    sourceColumns: Object.freeze(['id']),
  })),
);

/**
 * R2-02: the staged constraint/index expectation sets, derived ONLY from the
 * approved migration SQL:
 *  - after 0000 (baseline): 14 foreign keys, 0 unique constraints,
 *    9 primary keys, 13 explicit indexes;
 *  - after 0001 (additive): 16 foreign keys, 0 unique constraints,
 *    9 primary keys, 14 explicit indexes;
 *  - after 0003 (integrity): 18 foreign keys, 1 unique constraint,
 *    9 primary keys, 15 explicit indexes (the EXPECTED_WP4_* sets).
 */
export const EXPECTED_BASELINE_FOREIGN_KEYS = Object.freeze(
  EXPECTED_WP4_FOREIGN_KEYS.slice(0, 14),
);
export const EXPECTED_STAGE0001_FOREIGN_KEYS = Object.freeze(
  EXPECTED_WP4_FOREIGN_KEYS.slice(0, 16),
);
export const EXPECTED_BASELINE_EXPLICIT_INDEXES = Object.freeze(
  EXPECTED_WP4_EXPLICIT_INDEXES.slice(0, 13),
);
export const EXPECTED_STAGE0001_EXPLICIT_INDEXES = Object.freeze(
  EXPECTED_WP4_EXPLICIT_INDEXES.slice(0, 14),
);

/**
 * R2-01: pinned ORDERED key columns for every approved index, derived ONLY
 * from the approved migration SQL. An expression key column would appear as
 * the explicit '<<expression>>' placeholder (the approved set declares none);
 * INCLUDE positions are rejected by checkIndexSet (the approved set declares
 * none). The complete ordered projection makes wrong key order, expression
 * keys and unexpected INCLUDE columns detectable.
 */
export const EXPECTED_WP4_INDEX_KEY_COLUMNS = Object.freeze({
  households_name_idx: Object.freeze(['name']),
  locations_household_idx: Object.freeze(['household_id']),
  products_household_idx: Object.freeze(['household_id']),
  products_barcode_idx: Object.freeze(['barcode']),
  purchase_receipts_household_idx: Object.freeze(['household_id']),
  recurring_tasks_household_idx: Object.freeze(['household_id']),
  shopping_lines_household_idx: Object.freeze(['household_id']),
  stock_balances_product_location: Object.freeze(['product_id', 'location_id']),
  stock_movements_household_idx: Object.freeze(['household_id']),
  stock_movements_product_idx: Object.freeze(['product_id']),
  stock_movements_operation_idx: Object.freeze(['operation_id']),
  task_occurrences_task_idx: Object.freeze(['task_id']),
  task_occurrences_operation_idx: Object.freeze(['operation_id']),
  task_occurrences_household_idx: Object.freeze(['household_id']),
  recurring_tasks_id_household_uq: Object.freeze(['id', 'household_id']),
  households_pkey: Object.freeze(['id']),
  locations_pkey: Object.freeze(['id']),
  products_pkey: Object.freeze(['id']),
  purchase_receipts_pkey: Object.freeze(['id']),
  recurring_tasks_pkey: Object.freeze(['id']),
  shopping_lines_pkey: Object.freeze(['id']),
  stock_balances_pkey: Object.freeze(['id']),
  stock_movements_pkey: Object.freeze(['id']),
  task_occurrences_pkey: Object.freeze(['id']),
});

/**
 * R2-02: the COMPLETE information_schema metadata of the 63 baseline columns
 * (0000_mean_spectrum.sql), derived ONLY from the approved SQL: data_type,
 * character_maximum_length, nullability and the information_schema rendering
 * of the column default. checkExactColumnSet verifies the staged column set
 * EXACTLY at every stage (no missing, extra or changed columns). The
 * information_schema default renderings are the documented PostgreSQL
 * representations: function defaults verbatim ('gen_random_uuid()', 'now()'),
 * literal defaults cast to their type (''America/Chicago''::character
 * varying, 'false', '0', '1').
 */
export const EXPECTED_BASELINE_COLUMN_METADATA = Object.freeze({
  'households.id': Object.freeze({ dataType: 'uuid', maxLength: null, nullable: 'NO', defaultText: 'gen_random_uuid()' }),
  'households.name': Object.freeze({ dataType: 'character varying', maxLength: '100', nullable: 'NO', defaultText: null }),
  'households.timezone': Object.freeze({ dataType: 'character varying', maxLength: '50', nullable: 'NO', defaultText: "'America/Chicago'::character varying" }),
  'households.created_at': Object.freeze({ dataType: 'timestamp without time zone', maxLength: null, nullable: 'NO', defaultText: 'now()' }),
  'locations.id': Object.freeze({ dataType: 'uuid', maxLength: null, nullable: 'NO', defaultText: 'gen_random_uuid()' }),
  'locations.household_id': Object.freeze({ dataType: 'uuid', maxLength: null, nullable: 'NO', defaultText: null }),
  'locations.name': Object.freeze({ dataType: 'character varying', maxLength: '100', nullable: 'NO', defaultText: null }),
  'locations.parent_id': Object.freeze({ dataType: 'uuid', maxLength: null, nullable: 'YES', defaultText: null }),
  'locations.created_at': Object.freeze({ dataType: 'timestamp without time zone', maxLength: null, nullable: 'NO', defaultText: 'now()' }),
  'products.id': Object.freeze({ dataType: 'uuid', maxLength: null, nullable: 'NO', defaultText: 'gen_random_uuid()' }),
  'products.household_id': Object.freeze({ dataType: 'uuid', maxLength: null, nullable: 'NO', defaultText: null }),
  'products.name': Object.freeze({ dataType: 'character varying', maxLength: '200', nullable: 'NO', defaultText: null }),
  'products.category': Object.freeze({ dataType: 'character varying', maxLength: '100', nullable: 'YES', defaultText: null }),
  'products.barcode': Object.freeze({ dataType: 'character varying', maxLength: '50', nullable: 'YES', defaultText: null }),
  'products.created_at': Object.freeze({ dataType: 'timestamp without time zone', maxLength: null, nullable: 'NO', defaultText: 'now()' }),
  'purchase_receipts.id': Object.freeze({ dataType: 'uuid', maxLength: null, nullable: 'NO', defaultText: 'gen_random_uuid()' }),
  'purchase_receipts.household_id': Object.freeze({ dataType: 'uuid', maxLength: null, nullable: 'NO', defaultText: null }),
  'purchase_receipts.shopping_line_id': Object.freeze({ dataType: 'uuid', maxLength: null, nullable: 'NO', defaultText: null }),
  'purchase_receipts.quantity_received': Object.freeze({ dataType: 'integer', maxLength: null, nullable: 'NO', defaultText: null }),
  'purchase_receipts.recorded_at': Object.freeze({ dataType: 'timestamp without time zone', maxLength: null, nullable: 'NO', defaultText: 'now()' }),
  'recurring_tasks.id': Object.freeze({ dataType: 'uuid', maxLength: null, nullable: 'NO', defaultText: 'gen_random_uuid()' }),
  'recurring_tasks.household_id': Object.freeze({ dataType: 'uuid', maxLength: null, nullable: 'NO', defaultText: null }),
  'recurring_tasks.name': Object.freeze({ dataType: 'character varying', maxLength: '200', nullable: 'NO', defaultText: null }),
  'recurring_tasks.frequency': Object.freeze({ dataType: 'character varying', maxLength: '50', nullable: 'NO', defaultText: null }),
  'recurring_tasks.due_date': Object.freeze({ dataType: 'timestamp without time zone', maxLength: null, nullable: 'YES', defaultText: null }),
  'recurring_tasks.next_due_date': Object.freeze({ dataType: 'timestamp without time zone', maxLength: null, nullable: 'YES', defaultText: null }),
  'recurring_tasks.supply_requirement_id': Object.freeze({ dataType: 'uuid', maxLength: null, nullable: 'YES', defaultText: null }),
  'recurring_tasks.created_at': Object.freeze({ dataType: 'timestamp without time zone', maxLength: null, nullable: 'NO', defaultText: 'now()' }),
  'shopping_lines.id': Object.freeze({ dataType: 'uuid', maxLength: null, nullable: 'NO', defaultText: 'gen_random_uuid()' }),
  'shopping_lines.household_id': Object.freeze({ dataType: 'uuid', maxLength: null, nullable: 'NO', defaultText: null }),
  'shopping_lines.product_id': Object.freeze({ dataType: 'uuid', maxLength: null, nullable: 'YES', defaultText: null }),
  'shopping_lines.name': Object.freeze({ dataType: 'character varying', maxLength: '200', nullable: 'NO', defaultText: null }),
  'shopping_lines.quantity': Object.freeze({ dataType: 'integer', maxLength: null, nullable: 'NO', defaultText: null }),
  'shopping_lines.unit': Object.freeze({ dataType: 'character varying', maxLength: '20', nullable: 'NO', defaultText: "'each'::character varying" }),
  'shopping_lines.purchased': Object.freeze({ dataType: 'boolean', maxLength: null, nullable: 'NO', defaultText: 'false' }),
  'shopping_lines.purchased_at': Object.freeze({ dataType: 'timestamp without time zone', maxLength: null, nullable: 'YES', defaultText: null }),
  'shopping_lines.received': Object.freeze({ dataType: 'boolean', maxLength: null, nullable: 'NO', defaultText: 'false' }),
  'shopping_lines.received_at': Object.freeze({ dataType: 'timestamp without time zone', maxLength: null, nullable: 'YES', defaultText: null }),
  'shopping_lines.source_task_occurrence_id': Object.freeze({ dataType: 'uuid', maxLength: null, nullable: 'YES', defaultText: null }),
  'shopping_lines.created_at': Object.freeze({ dataType: 'timestamp without time zone', maxLength: null, nullable: 'NO', defaultText: 'now()' }),
  'stock_balances.id': Object.freeze({ dataType: 'uuid', maxLength: null, nullable: 'NO', defaultText: 'gen_random_uuid()' }),
  'stock_balances.product_id': Object.freeze({ dataType: 'uuid', maxLength: null, nullable: 'NO', defaultText: null }),
  'stock_balances.location_id': Object.freeze({ dataType: 'uuid', maxLength: null, nullable: 'NO', defaultText: null }),
  'stock_balances.quantity': Object.freeze({ dataType: 'integer', maxLength: null, nullable: 'NO', defaultText: '0' }),
  'stock_balances.in_stock': Object.freeze({ dataType: 'boolean', maxLength: null, nullable: 'NO', defaultText: 'false' }),
  'stock_balances.last_movement_at': Object.freeze({ dataType: 'timestamp without time zone', maxLength: null, nullable: 'YES', defaultText: null }),
  'stock_movements.id': Object.freeze({ dataType: 'uuid', maxLength: null, nullable: 'NO', defaultText: 'gen_random_uuid()' }),
  'stock_movements.household_id': Object.freeze({ dataType: 'uuid', maxLength: null, nullable: 'NO', defaultText: null }),
  'stock_movements.product_id': Object.freeze({ dataType: 'uuid', maxLength: null, nullable: 'NO', defaultText: null }),
  'stock_movements.location_id': Object.freeze({ dataType: 'uuid', maxLength: null, nullable: 'YES', defaultText: null }),
  'stock_movements.quantity': Object.freeze({ dataType: 'integer', maxLength: null, nullable: 'NO', defaultText: null }),
  'stock_movements.type': Object.freeze({ dataType: 'character varying', maxLength: '20', nullable: 'NO', defaultText: null }),
  'stock_movements.reason': Object.freeze({ dataType: 'character varying', maxLength: '255', nullable: 'YES', defaultText: null }),
  'stock_movements.operation_id': Object.freeze({ dataType: 'uuid', maxLength: null, nullable: 'NO', defaultText: null }),
  'stock_movements.occurred_at': Object.freeze({ dataType: 'timestamp without time zone', maxLength: null, nullable: 'NO', defaultText: null }),
  'stock_movements.recorded_at': Object.freeze({ dataType: 'timestamp without time zone', maxLength: null, nullable: 'NO', defaultText: 'now()' }),
  'stock_movements.created_at': Object.freeze({ dataType: 'timestamp without time zone', maxLength: null, nullable: 'NO', defaultText: 'now()' }),
  'task_occurrences.id': Object.freeze({ dataType: 'uuid', maxLength: null, nullable: 'NO', defaultText: 'gen_random_uuid()' }),
  'task_occurrences.task_id': Object.freeze({ dataType: 'uuid', maxLength: null, nullable: 'NO', defaultText: null }),
  'task_occurrences.due_date': Object.freeze({ dataType: 'timestamp without time zone', maxLength: null, nullable: 'NO', defaultText: null }),
  'task_occurrences.completed_at': Object.freeze({ dataType: 'timestamp without time zone', maxLength: null, nullable: 'YES', defaultText: null }),
  'task_occurrences.completed_by': Object.freeze({ dataType: 'uuid', maxLength: null, nullable: 'YES', defaultText: null }),
  'task_occurrences.operation_id': Object.freeze({ dataType: 'uuid', maxLength: null, nullable: 'NO', defaultText: null }),
});

/**
 * R2-02: the eight additive 0001 columns with their EXACT information_schema
 * renderings (derived ONLY from the approved 0001 SQL; the literal defaults
 * are the documented PostgreSQL information_schema representations —
 * confirmed against the preserved WP2A/WP2B live evidence). task_occurrences
 * .household_id is NULLable after 0001 and becomes NOT NULL only in 0003.
 */
export const EXPECTED_ADDITIVE_COLUMN_DEFAULT_TEXT = Object.freeze({
  'recurring_tasks.interval_days': Object.freeze({ dataType: 'integer', maxLength: null, nullable: 'NO', defaultText: '1' }),
  'recurring_tasks.start_mode': Object.freeze({ dataType: 'character varying', maxLength: '20', nullable: 'NO', defaultText: "'date'::character varying" }),
  'recurring_tasks.start_date': Object.freeze({ dataType: 'timestamp without time zone', maxLength: null, nullable: 'YES', defaultText: null }),
  'recurring_tasks.supply_product_id': Object.freeze({ dataType: 'uuid', maxLength: null, nullable: 'YES', defaultText: null }),
  'recurring_tasks.supply_location_id': Object.freeze({ dataType: 'uuid', maxLength: null, nullable: 'YES', defaultText: null }),
  'recurring_tasks.supply_quantity': Object.freeze({ dataType: 'integer', maxLength: null, nullable: 'NO', defaultText: '1' }),
  'stock_balances.threshold': Object.freeze({ dataType: 'integer', maxLength: null, nullable: 'NO', defaultText: '0' }),
  'task_occurrences.household_id': Object.freeze({ dataType: 'uuid', maxLength: null, nullable: 'YES', defaultText: null }),
});

/** R2-02: the exact 71-column metadata after 0001 (63 baseline + 8 additive). */
export const EXPECTED_STAGE0001_COLUMN_METADATA = Object.freeze({
  ...EXPECTED_BASELINE_COLUMN_METADATA,
  ...EXPECTED_ADDITIVE_COLUMN_DEFAULT_TEXT,
});

/**
 * R2-02: the exact 71-column metadata after 0003 — identical to the 0001
 * stage except task_occurrences.household_id transitions NULLable -> NOT NULL.
 */
export const EXPECTED_STAGE0003_COLUMN_METADATA = Object.freeze({
  ...EXPECTED_STAGE0001_COLUMN_METADATA,
  'task_occurrences.household_id': Object.freeze({ dataType: 'uuid', maxLength: null, nullable: 'NO', defaultText: null }),
});
/**
 * Expected nullability transition of task_occurrences.household_id: the column
 * is introduced NULLable (YES) by 0001 and 0003 sets it NOT NULL (NO).
 */
export const EXPECTED_HOUSEHOLD_ID_NULLABILITY = Object.freeze({
  after0001: 'YES',
  after0003: 'NO',
});

// ---------------------------------------------------------------------------
// Capture (client injected; read-only)
// ---------------------------------------------------------------------------

/**
 * Capture the complete relevant catalog state on the caller's checked-out
 * client. Returns raw row shapes straight from PostgreSQL (no expectation
 * logic here).
 */
export async function captureCatalog(client) {
  const tables = (await client.query(TABLES_SQL)).rows.map((r) => r.tablename);
  const columns = (await client.query(COLUMNS_SQL)).rows;
  const constraints = (await client.query(CONSTRAINTS_SQL)).rows;
  const indexes = (await client.query(INDEXES_SQL)).rows;
  const history = (await client.query(HISTORY_SQL)).rows;
  return { tables, columns, constraints, indexes, history };
}

// ---------------------------------------------------------------------------
// Pure semantic comparison helpers
// ---------------------------------------------------------------------------

function normArray(value) {
  return Array.isArray(value) ? value.map((v) => String(v)) : null;
}

function sameOrderedStrings(actual, expected) {
  const a = normArray(actual);
  return a !== null && a.length === expected.length && a.every((v, i) => v === expected[i]);
}

/** Normalize one captured pg_constraint row into the comparison shape. */
export function normalizeConstraintRow(row) {
  const contype = row?.contype;
  return {
    conname: String(row?.conname ?? ''),
    contype: contype === 'f' ? 'f' : contype === 'u' ? 'u' : contype === 'p' ? 'p' : `<unexpected:${String(contype)}>`,
    // R2-01: the raw catalog contype is preserved for the unexpected-contype
    // defense-in-depth check.
    rawContype: String(contype ?? ''),
    sourceTable: String(row?.source_table ?? ''),
    // R2-01: unique/primary-key constraints carry confrelid = 0; the LEFT
    // JOIN yields a NULL referenced relation, normalized to ''.
    targetTable: String(row?.target_table ?? ''),
    sourceColumns: normArray(row?.source_columns),
    targetColumns: normArray(row?.target_columns),
    deleteRule: row && 'confdeltype' in row ? normalizeAction(row.confdeltype) : null,
    updateRule: row && 'confupdtype' in row ? normalizeAction(row.confupdtype) : null,
    validated: row?.convalidated === true,
    // R2-01: constraint <-> backing-index linkage (conindid).
    conindid: row?.conindid === null || row?.conindid === undefined ? null : String(row.conindid),
  };
}

/** Normalize one captured pg_index row. */
export function normalizeIndexRow(row) {
  const columns = normArray(row?.index_columns);
  // R2-01: indnkeyatts separates the ordered KEY columns from the INCLUDE
  // positions. node-postgres may deliver int2 as a number or a string; both
  // canonicalize to a number here.
  const keyAtts = row?.indnkeyatts === null || row?.indnkeyatts === undefined
    ? null
    : Number(row.indnkeyatts);
  return {
    indexName: String(row?.index_name ?? ''),
    table: String(row?.table_name ?? ''),
    unique: row?.indisunique === true,
    valid: row?.indisvalid === true,
    ready: row?.indisready === true,
    columns,
    keyAtts,
    keyColumns: columns !== null && keyAtts !== null ? columns.slice(0, keyAtts) : columns,
    includeColumns: columns !== null && keyAtts !== null && columns.length > keyAtts
      ? columns.slice(keyAtts)
      : [],
    indexOid: row?.index_oid === null || row?.index_oid === undefined ? null : String(row.index_oid),
  };
}
/**
 * Compare captured constraint rows against the pinned approved FK + unique
 * sets SEMANTICALLY: constraint name, type, source/target table identity,
 * ORDERED source and target columns, delete/update actions and validated
 * status. Aggregate counts alone are never sufficient.
 *
 * @param {Array<Record<string, unknown>>} constraintRows raw pg_constraint rows
 * @returns {Array<{label: string, ok: boolean, detail: string}>}
 */
export function checkConstraintSet(constraintRows, expectations = null) {
  // R2-01/R2-02: the expectation sets are parameterizable so the SAME
  // semantic comparison proves the staged constraint sets (after 0000: 14 FK
  // + 9 PK + 0 unique; after 0001: 16 FK + 9 PK + 0 unique; after 0003:
  // 18 FK + 9 PK + 1 unique). The production default remains the complete
  // approved WP4 set.
  const exp = expectations ?? {
    foreignKeys: EXPECTED_WP4_FOREIGN_KEYS,
    uniqueConstraints: EXPECTED_WP4_UNIQUE_CONSTRAINTS,
    primaryKeys: EXPECTED_PRIMARY_KEYS,
  };
  const results = [];
  const add = (label, ok, detail = '') => results.push({ label, ok: !!ok, detail });
  if (!Array.isArray(constraintRows)) {
    add('catalog: constraint rows are an array', false, 'not an array');
    return results;
  }
  const actual = constraintRows.map(normalizeConstraintRow);
  const byName = new Map();
  let duplicates = 0;
  for (const row of actual) {
    if (byName.has(row.conname)) duplicates += 1;
    else byName.set(row.conname, row);
  }

  // Foreign keys: every pinned expectation must match EXACTLY; nothing
  // unexpected may exist.
  const fkProblems = [];
  for (const expected of exp.foreignKeys) {
    const row = byName.get(expected.conname);
    if (!row) {
      fkProblems.push(`${expected.conname}: missing`);
      continue;
    }
    if (row.contype !== 'f') fkProblems.push(`${expected.conname}: contype is not 'f'`);
    if (row.sourceTable !== expected.sourceTable) fkProblems.push(`${expected.conname}: source table ${row.sourceTable} != ${expected.sourceTable}`);
    if (row.targetTable !== expected.targetTable) fkProblems.push(`${expected.conname}: target table ${row.targetTable} != ${expected.targetTable}`);
    if (!sameOrderedStrings(row.sourceColumns, expected.sourceColumns)) {
      fkProblems.push(`${expected.conname}: source columns ${JSON.stringify(row.sourceColumns)} != ${JSON.stringify(expected.sourceColumns)}`);
    }
    if (!sameOrderedStrings(row.targetColumns, expected.targetColumns)) {
      fkProblems.push(`${expected.conname}: target columns ${JSON.stringify(row.targetColumns)} != ${JSON.stringify(expected.targetColumns)}`);
    }
    if (row.deleteRule !== expected.deleteRule) fkProblems.push(`${expected.conname}: delete rule ${row.deleteRule} != ${expected.deleteRule}`);
    if (row.updateRule !== expected.updateRule) fkProblems.push(`${expected.conname}: update rule ${row.updateRule} != ${expected.updateRule}`);
    if (!row.validated) fkProblems.push(`${expected.conname}: not validated`);
  }
  for (const r of actual) {
    if (r.contype === 'f' && !exp.foreignKeys.some((e) => e.conname === r.conname)) {
      fkProblems.push(`${r.conname}: unexpected foreign key`);
    }
  }
  if (duplicates > 0) fkProblems.push(`${duplicates} duplicate constraint name(s)`);
  add(`catalog: exactly ${exp.foreignKeys.length} foreign keys (names, tables, ordered columns, actions, validated)`,
    fkProblems.length === 0, fkProblems.join('; '));

  // Unique constraints: exactly the pinned set, with ordered membership.
  const uqProblems = [];
  for (const expected of exp.uniqueConstraints) {
    const row = byName.get(expected.conname);
    if (!row) {
      uqProblems.push(`${expected.conname}: missing`);
      continue;
    }
    if (row.contype !== 'u') uqProblems.push(`${expected.conname}: contype is not 'u'`);
    if (row.sourceTable !== expected.sourceTable) uqProblems.push(`${expected.conname}: source table ${row.sourceTable} != ${expected.sourceTable}`);
    if (!sameOrderedStrings(row.sourceColumns, expected.sourceColumns)) {
      uqProblems.push(`${expected.conname}: columns ${JSON.stringify(row.sourceColumns)} != ${JSON.stringify(expected.sourceColumns)}`);
    }
    if (!row.validated) uqProblems.push(`${expected.conname}: not validated`);
  }
  for (const r of actual) {
    if (r.contype === 'u' && !exp.uniqueConstraints.some((e) => e.conname === r.conname)) {
      uqProblems.push(`${r.conname}: unexpected unique constraint`);
    }
  }
  add(`catalog: exactly ${exp.uniqueConstraints.length} unique constraint(s) (${exp.uniqueConstraints.map((e) => e.conname).join(', ') || '(none)'})`,
    uqProblems.length === 0, uqProblems.join('; '));

  // R2-01: primary-key constraints — exactly the pinned set. The previous
  // capture DROPPED these rows entirely; they are now verified by name, type,
  // source table, ordered key columns, validated status and NO referenced
  // relation (confrelid = 0 -> LEFT JOIN NULL).
  const pkProblems = [];
  for (const expected of exp.primaryKeys) {
    const row = byName.get(expected.conname);
    if (!row) {
      pkProblems.push(`${expected.conname}: missing`);
      continue;
    }
    if (row.contype !== 'p') pkProblems.push(`${expected.conname}: contype is not 'p'`);
    if (row.sourceTable !== expected.sourceTable) pkProblems.push(`${expected.conname}: source table ${row.sourceTable} != ${expected.sourceTable}`);
    if (!sameOrderedStrings(row.sourceColumns, expected.sourceColumns)) {
      pkProblems.push(`${expected.conname}: columns ${JSON.stringify(row.sourceColumns)} != ${JSON.stringify(expected.sourceColumns)}`);
    }
    if (!row.validated) pkProblems.push(`${expected.conname}: not validated`);
    if (row.targetTable !== '') pkProblems.push(`${expected.conname}: expected NO referenced relation (confrelid = 0), got '${row.targetTable}'`);
  }
  for (const r of actual) {
    if (r.contype === 'p' && !exp.primaryKeys.some((e) => e.conname === r.conname)) {
      pkProblems.push(`${r.conname}: unexpected primary key constraint`);
    }
  }
  add(`catalog: exactly ${exp.primaryKeys.length} primary-key constraint(s) (${exp.primaryKeys.map((e) => e.conname).join(', ') || '(none)'})`,
    pkProblems.length === 0, pkProblems.join('; '));

  // R2-01: defense in depth — every captured constraint row must carry one of
  // the approved contypes. The capture query filters contype IN ('f','u','p');
  // anything else indicates a catalog/driver mismatch.
  const contypeProblems = [];
  for (const r of actual) {
    if (!['f', 'u', 'p'].includes(r.rawContype)) {
      contypeProblems.push(`${r.conname}: contype '${r.rawContype}'`);
    }
  }
  add('catalog: every constraint row carries an approved contype (f/u/p)',
    contypeProblems.length === 0, contypeProblems.join('; '));

  return results;
}
/**
 * R2-01 follow-up (WP4B-1B-R2, Codex CORRECTION REQUIRED on 6b2446f;
 * corrected again after Codex review of c7992a3): verify the constraint <->
 * backing-index LINKAGE (conindid -> index_oid) WITHIN THE SAME CAPTURE.
 *
 * The previous verification normalized conindid/index_oid but NEVER matched
 * them, so a wrong conindid (e.g. 9999999) or a non-unique backing PK index
 * passed. PostgreSQL 16 catalog semantics relied on
 * (pg_constraint.conindid — documented, deterministic):
 *   - a PRIMARY KEY / UNIQUE constraint's conindid identifies its OWN
 *     backing index (the <table>_pkey / constraint-named unique index);
 *   - a FOREIGN KEY's conindid identifies the backing index of the
 *     REFERENCED key — the referenced PK/UQ constraint's supporting index.
 *     An FK does not create a child index of its own; that has no bearing
 *     on conindid. A missing/zero FK conindid is a divergence and MUST be
 *     rejected (no null/zero fallback);
 *   - server-generated OIDs are never pinned: the linkage is proven by
 *     MATCHING conindid against the index_oid values captured in the SAME
 *     result set, not against fixed OID literals.
 *
 * For every approved unique constraint (PK + UQ) this check verifies, in one
 * capture: the constraint exists and is validated; its conindid resolves to an
 * index present in the same capture; that index is on the constraint's source
 * table, is unique, valid and ready, carries exactly the approved ORDERED key
 * columns (exact key arity — no INCLUDE positions, no expression keys).
 * For every approved FK this check verifies, in one capture: the constraint
 * exists; its conindid is NON-ZERO; the approved referenced PK/UQ constraint
 * (target table + ordered target columns) is captured in the same capture, is
 * validated and carries the SAME conindid as the FK; and that conindid
 * resolves, by OID, to an index in the same capture that is on the FK's TARGET
 * relation, is unique, valid and ready, and carries exactly the FK's approved
 * ORDERED target columns (exact key arity — no INCLUDE positions, no
 * expression keys). Missing or mismatched linkage is rejected.
 *
 * @param {Array<Record<string, unknown>>} constraintRows raw pg_constraint rows
 * @param {Array<Record<string, unknown>>} indexRows raw pg_index rows
 * @param {object|null} expectations { foreignKeys, uniqueConstraints, primaryKeys }
 * @returns {Array<{label: string, ok: boolean, detail: string}>}
 */
export function checkIndexLinkage(constraintRows, indexRows, expectations = null) {
  const exp = expectations ?? {
    foreignKeys: EXPECTED_WP4_FOREIGN_KEYS,
    uniqueConstraints: EXPECTED_WP4_UNIQUE_CONSTRAINTS,
    primaryKeys: EXPECTED_PRIMARY_KEYS,
  };
  const results = [];
  const add = (label, ok, detail = '') => results.push({ label, ok: !!ok, detail });
  if (!Array.isArray(constraintRows) || !Array.isArray(indexRows)) {
    add('catalog: linkage inputs are arrays', false, 'constraint or index rows missing');
    return results;
  }

  const constraints = constraintRows.map(normalizeConstraintRow);
  const indexes = indexRows.map(normalizeIndexRow);
  const constraintByName = new Map();
  for (const row of constraints) {
    if (!constraintByName.has(row.conname)) constraintByName.set(row.conname, row);
  }
  const indexByOid = new Map();
  for (const row of indexes) {
    if (row.indexOid !== null && !indexByOid.has(row.indexOid)) {
      indexByOid.set(row.indexOid, row);
    }
  }
  // --- 1. Every approved unique constraint (PK + UQ) must carry a conindid
  // that resolves to ITS OWN approved backing index within the same capture.
  const uniqueExpectations = [
    ...exp.primaryKeys.map((e) => ({ ...e, contype: 'p' })),
    ...exp.uniqueConstraints.map((e) => ({ ...e, contype: 'u' })),
  ];
  const uniqueProblems = [];
  for (const expected of uniqueExpectations) {
    const constraint = constraintByName.get(expected.conname);
    if (!constraint) {
      uniqueProblems.push(`${expected.conname}: missing`);
      continue;
    }
    if (constraint.validated !== true) {
      uniqueProblems.push(`${expected.conname}: constraint not validated`);
    }
    if (constraint.conindid === null) {
      uniqueProblems.push(`${expected.conname}: missing conindid linkage`);
      continue;
    }
    const backing = indexByOid.get(constraint.conindid);
    if (!backing) {
      uniqueProblems.push(`${expected.conname}: conindid ${constraint.conindid} does not resolve to an index within the same capture`);
      continue;
    }
    // Wrong-existing-index defense: the resolved backing index must be the
    // approved index for this constraint — expected table, ordered key
    // columns, unique/valid/ready, exact key arity (no INCLUDE positions, no
    // expression keys). Server-generated OIDs are never pinned: the linkage is
    // proven by matching conindid against the captured index_oid values.
    if (backing.table !== expected.sourceTable) {
      uniqueProblems.push(`${expected.conname}: backing index is on table ${backing.table} != ${expected.sourceTable}`);
    }
    if (backing.unique !== true) uniqueProblems.push(`${expected.conname}: backing index is not unique`);
    if (backing.valid !== true) uniqueProblems.push(`${expected.conname}: backing index not valid`);
    if (backing.ready !== true) uniqueProblems.push(`${expected.conname}: backing index not ready`);
    if (backing.keyAtts === null || backing.columns === null) {
      uniqueProblems.push(`${expected.conname}: backing index key projection missing`);
    } else {
      const expectedOrder = expected.sourceColumns ?? null;
      if (expectedOrder && !sameOrderedStrings(backing.keyColumns, expectedOrder)) {
        uniqueProblems.push(`${expected.conname}: backing index key columns ${JSON.stringify(backing.keyColumns)} != ${JSON.stringify(expectedOrder)}`);
      }
      if (backing.includeColumns.length > 0) {
        uniqueProblems.push(`${expected.conname}: backing index has unexpected INCLUDE positions ${JSON.stringify(backing.includeColumns)}`);
      }
      if (backing.keyColumns.some((c) => c === '<<expression>>')) {
        uniqueProblems.push(`${expected.conname}: backing index has expression key columns`);
      }
    }
  }
  add('catalog: every unique constraint (PK/UQ) conindid resolves to its own approved backing index within the same capture (table, ordered key columns, unique, valid, ready, exact key arity, no INCLUDE/expression keys)',
    uniqueProblems.length === 0, uniqueProblems.join('; '));

  // --- 2. Every approved FK must carry a NON-ZERO conindid that identifies
  // the backing index of its REFERENCED key (PostgreSQL 16
  // pg_constraint.conindid): an FK creates no child index of its own — the
  // field points at the referenced PK/UQ constraint's supporting index. Within
  // the same capture the FK's conindid must match the referenced constraint's
  // conindid and resolve, BY OID, to an index on the FK's TARGET relation
  // carrying exactly the approved ordered target columns. Null/zero FK conindid
  // is rejected (no fallback); wrong existing indexes (e.g. a composite FK
  // pointed at a single-column <table>_pkey) are rejected by the ordered key
  // arity match.
  const fkProblems = [];
  const referencedKeyCandidates = [...exp.primaryKeys, ...exp.uniqueConstraints];
  for (const expected of exp.foreignKeys) {
    const constraint = constraintByName.get(expected.conname);
    if (!constraint) {
      fkProblems.push(`${expected.conname}: missing`);
      continue;
    }
    // (a) The FK's conindid must be present and non-zero — a missing/zero FK
    // conindid is a catalog divergence, never an accepted fallback.
    if (constraint.conindid === null || constraint.conindid === '0') {
      fkProblems.push(`${expected.conname}: foreign key reports ${constraint.conindid === null ? 'a missing conindid' : 'conindid 0'} — PostgreSQL 16 identifies the referenced key's backing index by OID (zero/null is rejected, never accepted)`);
      continue;
    }
    // (b) The approved referenced PK/UQ constraint (target table + ordered
    // target columns) must be captured in the same capture, validated and
    // carry the SAME conindid as the FK.
    const candidates = referencedKeyCandidates.filter(
      (e) => e.sourceTable === expected.targetTable
        && Array.isArray(e.sourceColumns)
        && e.sourceColumns.length === expected.targetColumns.length
        && e.sourceColumns.every((col, i) => col === expected.targetColumns[i]),
    );
    if (candidates.length === 0) {
      fkProblems.push(`${expected.conname}: no approved referenced unique constraint on ${expected.targetTable}(${expected.targetColumns.join(', ')})`);
    }
    for (const candidate of candidates) {
      const capturedReferenced = constraintByName.get(candidate.conname);
      if (!capturedReferenced) {
        fkProblems.push(`${expected.conname}: referenced constraint ${candidate.conname} missing from the same capture`);
        continue;
      }
      if (capturedReferenced.validated !== true) {
        fkProblems.push(`${expected.conname}: referenced constraint ${candidate.conname} not validated`);
      }
      if (capturedReferenced.conindid !== constraint.conindid) {
        fkProblems.push(`${expected.conname}: conindid ${constraint.conindid} != referenced constraint ${candidate.conname} conindid ${capturedReferenced.conindid ?? 'null'}`);
      }
    }
    // (c) The FK's conindid resolves, by OID within the same capture, to an
    // index on the FK's TARGET relation carrying exactly the approved ordered
    // target columns (exact key arity — no INCLUDE positions, no expression
    // keys; unique, valid and ready). Server-generated OIDs are never pinned:
    // the match is against the index_oid values captured in the same capture.
    const backing = indexByOid.get(constraint.conindid);
    if (!backing) {
      fkProblems.push(`${expected.conname}: conindid ${constraint.conindid} does not resolve to an index within the same capture`);
      continue;
    }
    if (backing.table !== expected.targetTable) {
      fkProblems.push(`${expected.conname}: backing index is on table ${backing.table} != ${expected.targetTable}`);
    }
    if (backing.unique !== true) fkProblems.push(`${expected.conname}: backing index is not unique`);
    if (backing.valid !== true) fkProblems.push(`${expected.conname}: backing index not valid`);
    if (backing.ready !== true) fkProblems.push(`${expected.conname}: backing index not ready`);
    if (backing.keyAtts === null || backing.keyColumns === null) {
      fkProblems.push(`${expected.conname}: backing index key projection missing`);
    } else {
      if (!sameOrderedStrings(backing.keyColumns, expected.targetColumns)) {
        fkProblems.push(`${expected.conname}: backing index key columns ${JSON.stringify(backing.keyColumns)} != ${JSON.stringify(expected.targetColumns)}`);
      }
      if (backing.includeColumns.length > 0) {
        fkProblems.push(`${expected.conname}: backing index has unexpected INCLUDE positions ${JSON.stringify(backing.includeColumns)}`);
      }
      if (backing.keyColumns.some((c) => c === '<<expression>>')) {
        fkProblems.push(`${expected.conname}: backing index has expression key columns`);
      }
    }
  }
  add('catalog: every foreign key conindid linkage matches the referenced key backing index by OID within the same capture (non-zero, target relation, ordered target columns, validated referenced constraint, unique/valid/ready, exact key arity)',
    fkProblems.length === 0, fkProblems.join('; '));
  return results;
}

// ---------------------------------------------------------------------------
// R2-02/R2-03: deterministic application-state comparison helpers
// ---------------------------------------------------------------------------

/**
 * Lenient scalar equality for captured application values — EXACT canonical
 * comparison, never numeric coercion: the installed node-postgres driver
 * returns integer columns as strings while the deterministic fixture dataset
 * stores them as JavaScript numbers, so only the exact canonical string
 * representation is accepted as equal. SQL NULL is never conflated with a
 * missing field or an empty string.
 */
export function sameScalarValue(a, b) {
  if (a === null && b === null) return true;
  if (a === null || b === null) return false;
  if (a === undefined || b === undefined) return a === b;
  return String(a) === String(b);
}

/**
 * R2-02/R2-03: compare two captured application states (per-table arrays of
 * value arrays keyed on the stable explicit 'id' first column) and report
 * missing / added / changed rows PER TABLE. `removedById` approves expected
 * removals by identity; `changedById` approves expected value changes by
 * identity. Anything else is a divergence. The comparison is between a
 * DETERMINISTICALLY BUILT expectation and a capture (or two independently
 * derived expectations) — never between two self-consistent observations of
 * the same corrupted state.
 *
 * @param {Record<string, Array<Array<unknown>>>} before
 * @param {Record<string, Array<Array<unknown>>>} after
 * @param {Record<string, Array<string>>|null} removedById approved removals per table
 * @param {Record<string, Array<string>>|null} changedById approved value changes per table
 * @returns {Array<{table: string, ok: boolean, missing: string[], added: string[], changed: string[]}>}
 */
export function compareApplicationState(before, after, removedById = null, changedById = null) {
  const results = [];
  for (const table of FIXTURE_INSERT_ORDER) {
    const b = before?.[table] ?? [];
    const a = after?.[table] ?? [];
    const bById = new Map(b.map((r) => [String(r[0]), r]));
    const aById = new Map(a.map((r) => [String(r[0]), r]));
    const removedApproved = new Set((removedById?.[table] ?? []).map(String));
    const changedApproved = new Set((changedById?.[table] ?? []).map(String));
    const missing = [...bById.keys()].filter((id) => !aById.has(id) && !removedApproved.has(id));
    const added = [...aById.keys()].filter((id) => !bById.has(id));
    const changed = [...bById.keys()].filter((id) => {
      if (!aById.has(id) || changedApproved.has(id)) return false;
      const br = bById.get(id);
      const ar = aById.get(id);
      if (br.length !== ar.length) return true;
      return br.some((value, i) => !sameScalarValue(value, ar[i]));
    });
    results.push({
      table,
      ok: missing.length === 0 && added.length === 0 && changed.length === 0,
      missing,
      added,
      changed,
    });
  }
  return results;
}

/** R2-01: the exact approved public application table set (9 tables). */
export const EXPECTED_APPLICATION_TABLES = Object.freeze(
  [...FIXTURE_INSERT_ORDER].sort(),
);

/**
 * R2-01: the exact application table set at every catalog proof stage — no
 * missing and no unexpected public table.
 */
export function checkApplicationTableSet(tableNames) {
  const actual = Array.isArray(tableNames) ? [...tableNames].sort() : null;
  const ok = actual !== null
    && actual.length === EXPECTED_APPLICATION_TABLES.length
    && actual.every((t, i) => t === EXPECTED_APPLICATION_TABLES[i]);
  return [{
    label: 'catalog: exact application table set (9 tables, no missing or unexpected)',
    ok,
    detail: ok ? '' : `found: ${JSON.stringify(tableNames ?? null)}`,
  }];
}
/**
 * Compare captured index rows against the pinned approved index set:
 * presence, table association, uniqueness, validity/readiness, ORDERED key
 * columns (R2-01) and absence of INCLUDE positions (the approved set declares
 * none).
 *
 * R2-02: the expectation set is parameterizable so the SAME semantic
 * comparison proves the staged index sets (after 0000: 13 explicit + 9 PK;
 * after 0001: 14 explicit + 9 PK; after 0003: 15 explicit + 9 PK).
 */
export function checkIndexSet(indexRows, expectations = null) {
  const exp = expectations ?? {
    explicitIndexes: EXPECTED_WP4_EXPLICIT_INDEXES,
    pkeyIndexes: EXPECTED_PKEY_INDEXES,
    keyColumns: EXPECTED_WP4_INDEX_KEY_COLUMNS,
    supportingUniqueIndex: 'recurring_tasks_id_household_uq',
  };
  const results = [];
  const add = (label, ok, detail = '') => results.push({ label, ok: !!ok, detail });
  if (!Array.isArray(indexRows)) {
    add('catalog: index rows are an array', false, 'not an array');
    return results;
  }
  const actual = indexRows.map(normalizeIndexRow);
  const byName = new Map();
  let duplicates = 0;
  for (const row of actual) {
    if (byName.has(row.indexName)) duplicates += 1;
    else byName.set(row.indexName, row);
  }

  const problems = [];
  for (const expected of exp.explicitIndexes) {
    const row = byName.get(expected.indexName);
    if (!row) {
      problems.push(`${expected.indexName}: missing`);
      continue;
    }
    if (row.table !== expected.table) problems.push(`${expected.indexName}: table ${row.table} != ${expected.table}`);
    if (row.unique !== expected.unique) problems.push(`${expected.indexName}: unique=${row.unique} != ${expected.unique}`);
    if (!row.valid) problems.push(`${expected.indexName}: not valid`);
    if (!row.ready) problems.push(`${expected.indexName}: not ready`);
  }
  for (const name of exp.pkeyIndexes) {
    const row = byName.get(name);
    if (!row) problems.push(`${name}: missing`);
    else if (!row.valid) problems.push(`${name}: not valid`);
  }
  for (const r of actual) {
    if (!exp.explicitIndexes.some((e) => e.indexName === r.indexName)
      && !exp.pkeyIndexes.includes(r.indexName)) {
      problems.push(`${r.indexName}: unexpected index`);
    }
  }
  if (duplicates > 0) problems.push(`${duplicates} duplicate index name(s)`);
  add(`catalog: exactly ${exp.explicitIndexes.length} explicit + ${exp.pkeyIndexes.length} primary-key indexes (identity, uniqueness, validity)`,
    problems.length === 0, problems.join('; '));

  // R2-01: ORDERED key columns for every approved index (explicit AND
  // primary-key). Wrong key order and expression key columns (the explicit
  // '<<expression>>' placeholder) are detectable through the complete ordered
  // projection; the approved set declares no INCLUDE columns, so any captured
  // INCLUDE position is rejected. When the driver does not deliver
  // indnkeyatts the comparison falls back to the full column list (lenient,
  // never fabricated).
  const orderProblems = [];
  for (const expectedName of [...exp.explicitIndexes.map((e) => e.indexName), ...exp.pkeyIndexes]) {
    const row = byName.get(expectedName);
    if (!row) {
      orderProblems.push(`${expectedName}: missing`);
      continue;
    }
    const expectedOrder = exp.keyColumns[expectedName];
    if (expectedOrder && !sameOrderedStrings(row.keyColumns, expectedOrder)) {
      orderProblems.push(`${expectedName}: key columns ${JSON.stringify(row.keyColumns)} != ${JSON.stringify(expectedOrder)}`);
    }
    if (row.includeColumns.length > 0) {
      orderProblems.push(`${expectedName}: unexpected INCLUDE positions ${JSON.stringify(row.includeColumns)}`);
    }
  }
  add(`catalog: ordered key columns match the approved projection for all ${exp.explicitIndexes.length + exp.pkeyIndexes.length} index(es) (no unexpected INCLUDE positions)`,
    orderProblems.length === 0, orderProblems.join('; '));

  // Supporting unique index for the 0003 unique constraint: identity,
  // uniqueness, validity and ordered key columns (id, household_id).
  if (exp.supportingUniqueIndex) {
    const supporting = byName.get(exp.supportingUniqueIndex);
    const supportingOk = !!supporting
      && supporting.table === 'recurring_tasks'
      && supporting.unique === true
      && supporting.valid === true
      && sameOrderedStrings(supporting.columns, ['id', 'household_id']);
    add('catalog: recurring_tasks_id_household_uq supporting unique index is unique, valid, on (id, household_id)',
      supportingOk,
      supporting
        ? `table=${supporting.table} unique=${supporting.unique} valid=${supporting.valid} columns=${JSON.stringify(supporting.columns)}`
        : 'supporting index missing');
  }

  return results;
}
/**
 * Compare captured information_schema column rows against an explicit expected
 * (table.column -> { dataType, maxLength, nullable, hasDefault }) map.
 * Missing and changed columns are detected independently of aggregate counts.
 */
export function checkColumnMetadata(columnRows, expectations) {
  const results = [];
  const add = (label, ok, detail = '') => results.push({ label, ok: !!ok, detail });
  if (!Array.isArray(columnRows)) {
    add('catalog: column rows are an array', false, 'not an array');
    return results;
  }
  const problems = [];
  for (const [name, expected] of Object.entries(expectations)) {
    const [table, column] = name.split('.');
    const actual = columnRows.find(
      (c) => c.table_name === table && c.column_name === column,
    );
    if (!actual) {
      problems.push(`${name}: missing`);
      continue;
    }
    if (expected.dataType !== undefined && actual.data_type !== expected.dataType) {
      problems.push(`${name}: data_type ${actual.data_type} != ${expected.dataType}`);
    }
    if (expected.maxLength !== undefined) {
      const actualLen = actual.character_maximum_length === null || actual.character_maximum_length === undefined
        ? null
        : String(actual.character_maximum_length);
      if (actualLen !== expected.maxLength) {
        problems.push(`${name}: max_length ${actualLen} != ${expected.maxLength}`);
      }
    }
    if (expected.nullable !== undefined && actual.is_nullable !== expected.nullable) {
      problems.push(`${name}: is_nullable ${actual.is_nullable} != ${expected.nullable}`);
    }
    if (expected.hasDefault !== undefined) {
      const hasDefault = actual.column_default !== null && actual.column_default !== undefined;
      if (hasDefault !== expected.hasDefault) {
        problems.push(`${name}: default presence ${hasDefault} != ${expected.hasDefault}`);
      }
    }
  }
  add(`catalog: ${Object.keys(expectations).length} expected column definition(s) match exactly`,
    problems.length === 0, problems.join('; '));
  return results;
}

/**
 * R2-02: exact-set verification of the staged column metadata against the
 * pinned COMPLETE baseline metadata (EXPECTED_BASELINE_COLUMN_METADATA).
 * Every captured information_schema column row must correspond to a pinned
 * baseline column (no missing, no extra) and every pinned column must match
 * exactly: data_type, character_maximum_length, is_nullable and the
 * information_schema rendering of the column default. Generated OIDs are
 * irrelevant here; the comparison is stable across regenerated OIDs.
 */
export function checkExactColumnSet(columnRows, expectations = EXPECTED_BASELINE_COLUMN_METADATA) {
  const results = [];
  const add = (label, ok, detail = '') => results.push({ label, ok: !!ok, detail });
  if (!Array.isArray(columnRows)) {
    add('catalog: column rows are an array', false, 'not an array');
    return results;
  }
  const byKey = new Map();
  let duplicates = 0;
  for (const row of columnRows) {
    const key = `${String(row?.table_name ?? '')}.${String(row?.column_name ?? '')}`;
    if (byKey.has(key)) duplicates += 1;
    else byKey.set(key, row);
  }
  const problems = [];
  for (const [name, expected] of Object.entries(expectations)) {
    const actual = byKey.get(name);
    if (!actual) {
      problems.push(`${name}: missing`);
      continue;
    }
    if (String(actual.data_type ?? '') !== expected.dataType) {
      problems.push(`${name}: data_type ${actual.data_type} != ${expected.dataType}`);
    }
    const actualLen = actual.character_maximum_length === null || actual.character_maximum_length === undefined
      ? null
      : String(actual.character_maximum_length);
    if (actualLen !== expected.maxLength) {
      problems.push(`${name}: max_length ${actualLen} != ${expected.maxLength}`);
    }
    if (String(actual.is_nullable ?? '') !== expected.nullable) {
      problems.push(`${name}: is_nullable ${actual.is_nullable} != ${expected.nullable}`);
    }
    const actualDefault = actual.column_default === null || actual.column_default === undefined
      ? null
      : String(actual.column_default);
    if (actualDefault !== expected.defaultText) {
      problems.push(`${name}: column_default ${actualDefault} != ${expected.defaultText}`);
    }
  }
  for (const key of byKey.keys()) {
    if (!Object.prototype.hasOwnProperty.call(expectations, key)) {
      problems.push(`${key}: unexpected column`);
    }
  }
  if (duplicates > 0) problems.push(`${duplicates} duplicate column row(s)`);
  add(`catalog: exactly ${Object.keys(expectations).length} baseline column definition(s) match exactly (data_type, max_length, nullability, default)`,
    problems.length === 0, problems.join('; '));
  return results;
}

/**
 * Migration history comparison: exactly the expected ordered (hash,
 * created_at) pairs. created_at is compared as a canonical string
 * (node-postgres returns bigint columns as strings).
 */
export function checkHistoryRows(actualRows, expectedEntries) {
  const results = [];
  const add = (label, ok, detail = '') => results.push({ label, ok: !!ok, detail });
  if (!Array.isArray(actualRows)) {
    add('history: rows are an array', false, 'not an array');
    return results;
  }
  const actual = actualRows.map((r) => ({
    hash: String(r.hash ?? ''),
    created_at: String(r.created_at ?? ''),
  }));
  const expected = expectedEntries.map((e) => ({
    hash: String(e.hash),
    created_at: String(e.created_at),
  }));
  add(`history: exactly ${expected.length} entr(ies) in journal order`,
    actual.length === expected.length, `found ${actual.length}`);
  add('history: ordered hashes and timestamps match the approved journal',
    JSON.stringify(actual) === JSON.stringify(expected),
    `expected created_at: ${expected.map((h) => h.created_at).join(', ')}`);
  return results;
}