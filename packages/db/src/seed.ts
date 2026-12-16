async function seed() {
  const { createDbPool, createDb, schema } = await import('./index.js');
  const testUrl = process.env.DATABASE_TEST_URL || 'postgresql://hearth@127.0.0.1:5433/hearth_test';

  // Fail closed: never seed against a development database
  const effectiveTestUrl = process.env.DATABASE_TEST_URL;
  if (effectiveTestUrl && (effectiveTestUrl.includes('hearth_dev') || effectiveTestUrl.includes(':5432/'))) {
    console.error('ERROR: DATABASE_TEST_URL points to a development database.');
    console.error('Set DATABASE_TEST_URL to point to the test service (port 5433).');
    process.exit(1);
  }

  const pool = createDbPool(testUrl);
  const db = createDb(pool);

  try {
    // Check if household already exists to avoid double-seeding
    const existing = await db
      .select({ id: schema.households.id })
      .from(schema.households)
      .limit(1);

    if (existing.length > 0) {
      console.log('Seed data already exists — skipping.');
      return;
    }

    // Transactional seed
    await db.transaction(async (tx) => {
      const householdRows = (await tx
        .insert(schema.households)
        .values({ name: 'Main Household', timezone: 'America/Chicago' })
        .returning()) as Array<{ id: string; name: string; timezone: string; createdAt: string }>;
      const household = householdRows[0];

      if (!household) {
        throw new Error('Failed to create seed household');
      }

      console.log(`Created household: ${household.name} (${household.id})`);

      const garageRows = (await tx
        .insert(schema.locations)
        .values({ householdId: household.id, name: 'Garage' })
        .returning()) as Array<{ id: string; householdId: string; name: string; createdAt: string }>;
      const garage = garageRows[0];

      const kitchenRows = (await tx
        .insert(schema.locations)
        .values({ householdId: household.id, name: 'Kitchen' })
        .returning()) as Array<{ id: string; householdId: string; name: string; createdAt: string }>;
      const kitchen = kitchenRows[0];

      console.log(`Created locations: Garage (${garage.id}), Kitchen (${kitchen.id})`);

      const filterProductRows = (await tx
        .insert(schema.products)
        .values({
          householdId: household.id,
          name: 'HVAC Air Filter 20x20x1',
          category: 'HVAC',
          barcode: '885998012345',
        })
        .returning()) as Array<{ id: string; householdId: string; name: string; category: string | null; barcode: string | null; createdAt: string }>;
      const filterProduct = filterProductRows[0];

      const paperProductRows = (await tx
        .insert(schema.products)
        .values({
          householdId: household.id,
          name: 'Bath Tissue 12-Pack',
          category: 'Paper',
          barcode: '012345678901',
        })
        .returning()) as Array<{ id: string; householdId: string; name: string; category: string | null; barcode: string | null; createdAt: string }>;
      const paperProduct = paperProductRows[0];

      console.log(`Created products: Filter (${filterProduct.id}), Paper (${paperProduct.id})`);

      await tx.insert(schema.stockBalances).values([
        { productId: filterProduct.id, locationId: garage.id, quantity: 3, inStock: true },
        { productId: paperProduct.id, locationId: kitchen.id, quantity: 2, inStock: true },
      ]);

      console.log('Created initial stock balances');

      const filterMovementId = 'a0000000-0000-0000-0000-000000000001';
      const paperMovementId = 'a0000000-0000-0000-0000-000000000002';
      const now = new Date().toISOString();

      await tx.insert(schema.stockMovements).values([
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
    });
  } catch (err) {
    console.error('Seed failed:', err);
    process.exit(1);
  } finally {
    await pool.end();
  }
}

seed();
