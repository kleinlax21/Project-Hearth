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
          category: 'Home Maintenance',
          barcode: '885998012345',
        })
        .returning()) as Array<{ id: string; householdId: string; name: string; category: string | null; barcode: string | null; createdAt: string }>;
      const filterProduct = filterProductRows[0];

      const paperProductRows = (await tx
        .insert(schema.products)
        .values({
          householdId: household.id,
          name: 'Bath Tissue 12-Pack',
          category: 'Paper Products',
          barcode: '012345678901',
        })
        .returning()) as Array<{ id: string; householdId: string; name: string; category: string | null; barcode: string | null; createdAt: string }>;
      const paperProduct = paperProductRows[0];

      console.log(`Created products: Filter (${filterProduct.id}), Paper (${paperProduct.id})`);

      await tx.insert(schema.stockBalances).values([
        { productId: filterProduct.id, locationId: garage.id, quantity: 3, inStock: true, threshold: 1 },
        { productId: paperProduct.id, locationId: kitchen.id, quantity: 2, inStock: true, threshold: 0 },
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

      // Create HVAC filter replacement task: 90-day interval, completion-based start, 1 filter from garage
      const filterTaskRows = (await tx
        .insert(schema.recurringTasks)
        .values({
          householdId: household.id,
          name: 'HVAC Filter Replacement',
          frequency: 'days',
          intervalDays: 90,
          startMode: 'completion',
          startDate: null,
          supplyProductId: filterProduct.id,
          supplyLocationId: garage.id,
          supplyQuantity: 1,
        })
        .returning()) as Array<{ id: string; householdId: string; name: string; frequency: string; intervalDays: number; startMode: string; startDate: string | null; supplyProductId: string | null; supplyLocationId: string | null; supplyQuantity: number; createdAt: string }>;
      const filterTask = filterTaskRows[0];

      // Create monthly vacuuming task: no supply
      const vacuumTaskRows = (await tx
        .insert(schema.recurringTasks)
        .values({
          householdId: household.id,
          name: 'Vacuum Living Room',
          frequency: 'months',
          intervalDays: 1,
          startMode: 'date',
          startDate: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString(),
          supplyProductId: null,
          supplyLocationId: null,
          supplyQuantity: 1,
        })
        .returning()) as Array<{ id: string; householdId: string; name: string; frequency: string; intervalDays: number; startMode: string; startDate: string | null; supplyProductId: string | null; supplyLocationId: string | null; supplyQuantity: number; createdAt: string }>;
      const vacuumTask = vacuumTaskRows[0];

      // Create first occurrence for the filter task (due today)
      const today = new Date().toISOString();
      await tx.insert(schema.taskOccurrences).values({
        householdId: household.id,
        taskId: filterTask.id,
        dueDate: today,
        completedAt: null,
        completedBy: null,
        operationId: 'c0000000-0000-0000-0000-000000000001',
      });

      // Create first occurrence for the vacuum task (due today)
      await tx.insert(schema.taskOccurrences).values({
        householdId: household.id,
        taskId: vacuumTask.id,
        dueDate: today,
        completedAt: null,
        completedBy: null,
        operationId: 'c0000000-0000-0000-0000-000000000002',
      });

      console.log(`Created tasks: Filter (${filterTask.id}), Vacuum (${vacuumTask.id})`);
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
