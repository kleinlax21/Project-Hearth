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
 *     'p' = primary key (primary keys are checked separately via table shape).
 *   - confdeltype/confupdtype codes: a = NO ACTION, r = RESTRICT,
 *     c = CASCADE, n = SET NULL, d = SET DEFAULT.
 *   - convalidated: true when the constraint is validated (all constraints
 *     created by these migrations are validated).
 *   - A UNIQUE constraint creates a supporting unique index named after the
 *     constraint; pg_index.indisunique/indisvalid/indisready describe it and
 *     indkey (filtered attnum > 0) describes its ordered key columns.
 */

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
export const CONSTRAINTS_SQL =
  `SELECT con.conname, con.contype, con.convalidated, ` +
  `s.relname AS source_table, t.relname AS target_table, ` +
  `(SELECT array_agg(a.attname ORDER BY k.ord) ` +
  `   FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord) ` +
  `   JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum) AS source_columns, ` +
  `(SELECT array_agg(a.attname ORDER BY k.ord) ` +
  `   FROM unnest(con.confkey) WITH ORDINALITY AS k(attnum, ord) ` +
  `   JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.attnum) AS target_columns, ` +
  `con.confdeltype, con.confupdtype ` +
  `FROM pg_constraint con ` +
  `JOIN pg_class s ON con.conrelid = s.oid ` +
  `JOIN pg_class t ON con.confrelid = t.oid ` +
  `JOIN pg_namespace ns ON con.connamespace = ns.oid ` +
  `WHERE ns.nspname = 'public' AND con.contype IN ('f', 'u') ` +
  `ORDER BY con.conname`;

// indkey entries of 0 denote INCLUDED (non-key) columns; attnum > 0 keeps
// only the ordered KEY columns.
export const INDEXES_SQL =
  `SELECT ic.relname AS index_name, tc.relname AS table_name, ` +
  `i.indisunique, i.indisvalid, i.indisready, ` +
  `(SELECT array_agg(a.attname ORDER BY k.ord) ` +
  `   FROM unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord) ` +
  `   JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum AND a.attnum > 0) AS index_columns ` +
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
 * all declare ON UPDATE no action).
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
  Object.freeze({ conname: 'occurrences_household_fk', sourceTable: 'task_occurrences', targetTable: 'households', sourceColumns: Object.freeze(['household_id']), targetColumns: Object.freeze(['id']), deleteRule: 'no action', updateRule: 'no action' }),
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
    contype: contype === 'f' ? 'f' : contype === 'u' ? 'u' : `<unexpected:${String(contype)}>`,
    sourceTable: String(row?.source_table ?? ''),
    targetTable: String(row?.target_table ?? ''),
    sourceColumns: normArray(row?.source_columns),
    targetColumns: normArray(row?.target_columns),
    deleteRule: row && 'confdeltype' in row ? normalizeAction(row.confdeltype) : null,
    updateRule: row && 'confupdtype' in row ? normalizeAction(row.confupdtype) : null,
    validated: row?.convalidated === true,
  };
}

/** Normalize one captured pg_index row. */
export function normalizeIndexRow(row) {
  return {
    indexName: String(row?.index_name ?? ''),
    table: String(row?.table_name ?? ''),
    unique: row?.indisunique === true,
    valid: row?.indisvalid === true,
    ready: row?.indisready === true,
    columns: normArray(row?.index_columns),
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
export function checkConstraintSet(constraintRows) {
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
  for (const expected of EXPECTED_WP4_FOREIGN_KEYS) {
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
    if (r.contype === 'f' && !EXPECTED_WP4_FOREIGN_KEYS.some((e) => e.conname === r.conname)) {
      fkProblems.push(`${r.conname}: unexpected foreign key`);
    }
  }
  if (duplicates > 0) fkProblems.push(`${duplicates} duplicate constraint name(s)`);
  add(`catalog: exactly ${EXPECTED_WP4_FOREIGN_KEYS.length} foreign keys (names, tables, ordered columns, actions, validated)`,
    fkProblems.length === 0, fkProblems.join('; '));

  // Unique constraints: exactly the pinned set, with ordered membership.
  const uqProblems = [];
  for (const expected of EXPECTED_WP4_UNIQUE_CONSTRAINTS) {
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
    if (r.contype === 'u' && !EXPECTED_WP4_UNIQUE_CONSTRAINTS.some((e) => e.conname === r.conname)) {
      uqProblems.push(`${r.conname}: unexpected unique constraint`);
    }
  }
  add(`catalog: exactly ${EXPECTED_WP4_UNIQUE_CONSTRAINTS.length} unique constraint(s) (${EXPECTED_WP4_UNIQUE_CONSTRAINTS.map((e) => e.conname).join(', ')})`,
    uqProblems.length === 0, uqProblems.join('; '));

  return results;
}
/**
 * Compare captured index rows against the pinned approved index set:
 * presence, table association, uniqueness, validity/readiness and — for the
 * supporting unique index of recurring_tasks_id_household_uq — ordered key
 * column membership.
 */
export function checkIndexSet(indexRows) {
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
  for (const expected of EXPECTED_WP4_EXPLICIT_INDEXES) {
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
  for (const name of EXPECTED_PKEY_INDEXES) {
    const row = byName.get(name);
    if (!row) problems.push(`${name}: missing`);
    else if (!row.valid) problems.push(`${name}: not valid`);
  }
  for (const r of actual) {
    if (!EXPECTED_WP4_EXPLICIT_INDEXES.some((e) => e.indexName === r.indexName)
      && !EXPECTED_PKEY_INDEXES.includes(r.indexName)) {
      problems.push(`${r.indexName}: unexpected index`);
    }
  }
  if (duplicates > 0) problems.push(`${duplicates} duplicate index name(s)`);
  add(`catalog: exactly ${EXPECTED_WP4_EXPLICIT_INDEXES.length} explicit + ${EXPECTED_PKEY_INDEXES.length} primary-key indexes (identity, uniqueness, validity)`,
    problems.length === 0, problems.join('; '));

  // Supporting unique index for the 0003 unique constraint: identity,
  // uniqueness, validity and ordered key columns (id, household_id).
  const supporting = byName.get('recurring_tasks_id_household_uq');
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