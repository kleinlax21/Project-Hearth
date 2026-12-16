import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const path = require('path');

const migrations = require(path.resolve(__dirname, './migrations/index.ts')).migrations;

async function seed() {
  const { createDbPool, createDb, schema } = await import('./index.js');
  const url = process.env.DATABASE_URL || 'postgresql://hearth@localhost:5432/hearth_dev';
  const pool = createDbPool(url);
  const db = createDb(pool);

  try {
    // Create a household
    const household = await db
      .insert(schema.households)
      .values({ name: 'Main Household', timezone: 'America/Chicago' })
      .returning()
      .then((rows) => rows[0]);

    if (!household) {
      console.error('Failed to create seed household');
      process.exit(1);
    }

    console.log(`Created household: ${household.name} (${household.id})`);

    // Create locations
    const garage = await db
      .insert(schema.locations)
      .values({ householdId: household.id, name: 'Garage' })
      .returning()
      .then((rows) => rows[0]);

    const kitchen = await db
      .insert(schema.locations)
      .values({ householdId: household.id, name: 'Kitchen' })
      .returning()
      .then((rows) => rows[0]);

    console.log(`Created locations: Garage (${garage.id}), Kitchen (${kitchen.id})`);

    // Create products
    const filterProduct = await db
      .insert(schema.products)
      .values({
        householdId: household.id,
        name: 'HVAC Air Filter 20x20x1',
        category: 'HVAC',
        barcode: '885998012345',
      })
      .returning()
      .then((rows) => rows[0]);

    const paperProduct = await db
      .insert(schema.products)
      .values({
        householdId: household.id,
        name: 'Bath Tissue 12-Pack',
        category: 'Paper',
        barcode: '012345678901',
      })
      .returning()
      .then((rows) => rows[0]);

    console.log(`Created products: Filter (${filterProduct.id}), Paper (${paperProduct.id})`);

    // Create initial stock balances
    await db.insert(schema.stockBalances).values([
      { productId: filterProduct.id, locationId: garage.id, quantity: 3, inStock: true },
      { productId: paperProduct.id, locationId: kitchen.id, quantity: 2, inStock: true },
    ]);

    console.log('Created initial stock balances');

    // Create a stock movement for the initial balance
    const filterMovementId = 'a0000000-0000-0000-0000-000000000001';
    const paperMovementId = 'a0000000-0000-0000-0000-000000000002';
    const now = new Date().toISOString();

    await db.insert(schema.stockMovements).values([
      {
        householdId: household.id,
        productId: filterProduct.id,
        locationId: garage.id,
        quantity: 3,
        type: 'adjust_in',
        reason: 'Seed data — initial inventory',
        operationId: filterMovementId,
        occurredAt: now,
        recordedAt: now,
      },
      {
        householdId: household.id,
        productId: paperProduct.id,
        locationId: kitchen.id,
        quantity: 2,
        type: 'adjust_in',
        reason: 'Seed data — initial inventory',
        operationId: paperMovementId,
        occurredAt: now,
        recordedAt: now,
      },
    ]);

    console.log('Created seed stock movements');
    console.log('Seed data complete.');
  } catch (err) {
    console.error('Seed failed:', err);
    process.exit(1);
  } finally {
    await pool.end();
  }
}

seed();
