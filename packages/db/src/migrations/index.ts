export const migrations = {
  '0001_initial': {
    up: [
      `CREATE TABLE IF NOT EXISTS households (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name VARCHAR(100) NOT NULL,
        timezone VARCHAR(50) NOT NULL DEFAULT 'America/Chicago',
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );`,
      `CREATE INDEX IF NOT EXISTS households_name_idx ON households(name);`,
      `CREATE TABLE IF NOT EXISTS locations (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        household_id UUID NOT NULL REFERENCES households(id) ON DELETE CASCADE,
        name VARCHAR(100) NOT NULL,
        parent_id UUID REFERENCES locations(id),
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );`,
      `CREATE INDEX IF NOT EXISTS locations_household_idx ON locations(household_id);`,
      `CREATE TABLE IF NOT EXISTS products (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        household_id UUID NOT NULL REFERENCES households(id) ON DELETE CASCADE,
        name VARCHAR(200) NOT NULL,
        category VARCHAR(100),
        barcode VARCHAR(50),
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );`,
      `CREATE INDEX IF NOT EXISTS products_household_idx ON products(household_id);`,
      `CREATE INDEX IF NOT EXISTS products_barcode_idx ON products(barcode) WHERE barcode IS NOT NULL;`,
      `CREATE TABLE IF NOT EXISTS stock_balances (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
        location_id UUID NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
        quantity INTEGER NOT NULL DEFAULT 0,
        in_stock BOOLEAN NOT NULL DEFAULT false,
        last_movement_at TIMESTAMPTZ,
        UNIQUE(product_id, location_id)
      );`,
      `CREATE INDEX IF NOT EXISTS stock_balances_product_location ON stock_balances(product_id, location_id);`,
      `CREATE TABLE IF NOT EXISTS stock_movements (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        household_id UUID NOT NULL REFERENCES households(id) ON DELETE CASCADE,
        product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
        location_id UUID REFERENCES locations(id) ON DELETE SET NULL,
        quantity INTEGER NOT NULL,
        type VARCHAR(20) NOT NULL,
        reason VARCHAR(255),
        operation_id UUID NOT NULL,
        occurred_at TIMESTAMPTZ NOT NULL,
        recorded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );`,
      `CREATE INDEX IF NOT EXISTS stock_movements_household_idx ON stock_movements(household_id);`,
      `CREATE INDEX IF NOT EXISTS stock_movements_product_idx ON stock_movements(product_id);`,
      `CREATE UNIQUE INDEX IF NOT EXISTS stock_movements_operation_idx ON stock_movements(operation_id);`,
      `CREATE TABLE IF NOT EXISTS shopping_lines (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        household_id UUID NOT NULL REFERENCES households(id) ON DELETE CASCADE,
        product_id UUID REFERENCES products(id) ON DELETE SET NULL,
        name VARCHAR(200) NOT NULL,
        quantity INTEGER NOT NULL,
        unit VARCHAR(20) NOT NULL DEFAULT 'each',
        purchased BOOLEAN NOT NULL DEFAULT false,
        purchased_at TIMESTAMPTZ,
        received BOOLEAN NOT NULL DEFAULT false,
        received_at TIMESTAMPTZ,
        source_task_occurrence_id UUID,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );`,
      `CREATE INDEX IF NOT EXISTS shopping_lines_household_idx ON shopping_lines(household_id);`,
      `CREATE TABLE IF NOT EXISTS purchase_receipts (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        household_id UUID NOT NULL REFERENCES households(id) ON DELETE CASCADE,
        shopping_line_id UUID NOT NULL REFERENCES shopping_lines(id) ON DELETE CASCADE,
        quantity_received INTEGER NOT NULL,
        recorded_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );`,
      `CREATE INDEX IF NOT EXISTS purchase_receipts_household_idx ON purchase_receipts(household_id);`,
      `CREATE TABLE IF NOT EXISTS recurring_tasks (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        household_id UUID NOT NULL REFERENCES households(id) ON DELETE CASCADE,
        name VARCHAR(200) NOT NULL,
        frequency VARCHAR(50) NOT NULL,
        due_date TIMESTAMPTZ,
        next_due_date TIMESTAMPTZ,
        supply_requirement_id UUID,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );`,
      `CREATE INDEX IF NOT EXISTS recurring_tasks_household_idx ON recurring_tasks(household_id);`,
      `CREATE TABLE IF NOT EXISTS task_occurrences (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        task_id UUID NOT NULL REFERENCES recurring_tasks(id) ON DELETE CASCADE,
        due_date TIMESTAMPTZ NOT NULL,
        completed_at TIMESTAMPTZ,
        completed_by UUID,
        operation_id UUID NOT NULL
      );`,
      `CREATE INDEX IF NOT EXISTS task_occurrences_task_idx ON task_occurrences(task_id);`,
      `CREATE UNIQUE INDEX IF NOT EXISTS task_occurrences_operation_idx ON task_occurrences(operation_id);`,
    ],
    down: [
      `DROP TABLE IF EXISTS task_occurrences;`,
      `DROP TABLE IF EXISTS recurring_tasks;`,
      `DROP TABLE IF EXISTS purchase_receipts;`,
      `DROP TABLE IF EXISTS shopping_lines;`,
      `DROP TABLE IF EXISTS stock_movements;`,
      `DROP TABLE IF EXISTS stock_balances;`,
      `DROP TABLE IF EXISTS products;`,
      `DROP TABLE IF EXISTS locations;`,
      `DROP TABLE IF EXISTS households;`,
    ],
  },
};
