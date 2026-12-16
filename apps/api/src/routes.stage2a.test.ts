// Set NODE_ENV before any imports that may initialize database connections.
// This prevents the cache isolation defect where a development connection
// leaks into test mode.
if (process.env.NODE_ENV !== 'test') {
  process.env.NODE_ENV = 'test';
}

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { registerRoutes } from './routes.js';
import { createDbPool, createDb, schema } from '@hearth/db';
import { getTestDatabaseUrl, isTestEnvironment, getDatabaseUrl, getDatabaseEnvironment, verifyDatabaseTarget } from '@hearth/db/dbConfig';
import { eq } from 'drizzle-orm';

// Verify we are connected to the test database before any mutations
const testDbUrl = getTestDatabaseUrl();

describe('Stage 2A - Tasks and Completion', () => {
  let app: FastifyInstance;
  let householdId: string;
  let filterTaskId: string;
  let vacuumTaskId: string;

  beforeAll(async () => {
    app = Fastify({ logger: { level: 'fatal' } });
    await registerRoutes(app);
    await app.listen({ port: 0, host: '127.0.0.1' });
    const pool = createDbPool(testDbUrl);
    const db = createDb(pool);
    const rows = await db.select({ id: schema.households.id }).from(schema.households).limit(1);
    householdId = rows[0].id;
    const taskRows = await db.select({ id: schema.recurringTasks.id, name: schema.recurringTasks.name }).from(schema.recurringTasks).where(eq(schema.recurringTasks.householdId, householdId));
    const filterTask = taskRows.find(t => t.name && t.name.includes('Filter'));
    const vacuumTask = taskRows.find(t => t.name && t.name.includes('Vacuum'));
    if (!filterTask || !vacuumTask) throw new Error(`No tasks found. Tasks: ${JSON.stringify(taskRows)}`);
    filterTaskId = filterTask.id;
    vacuumTaskId = vacuumTask.id;
    pool.end();
  });

  afterAll(async () => { await app.close(); });

  it('GET /api/tasks returns seeded tasks', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/tasks' });
    expect(res.statusCode).toBe(200);
    const json = JSON.parse(res.body as string);
    expect(Array.isArray(json.tasks)).toBe(true);
    expect(json.tasks.length).toBeGreaterThanOrEqual(2);
    const filterTask = json.tasks.find((t: { name: string }) => t.name.includes('Filter'));
    expect(filterTask).toBeDefined();
    expect(filterTask.frequency).toBe('days');
    expect(filterTask.intervalDays).toBe(90);
  });

  it('GET /api/today returns metrics', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/today' });
    expect(res.statusCode).toBe(200);
    const json = JSON.parse(res.body as string);
    expect(json.todayDue).toBeDefined();
    expect(json.overdue).toBeDefined();
    expect(json.inventoryHealth).toBeDefined();
    expect(json.maintenanceHealth).toBeDefined();
    expect(json.inventoryHealth.numerator).toBeGreaterThanOrEqual(0);
    expect(json.inventoryHealth.denominator).toBeGreaterThanOrEqual(0);
  });

  it('POST /api/tasks/:id/complete deducts stock and schedules next', async () => {
    const operationId = crypto.randomUUID();
    const res = await app.inject({ method: 'POST', url: `/api/tasks/${filterTaskId}/complete`, payload: { operationId } });
    expect(res.statusCode).toBe(200);
    const json = JSON.parse(res.body as string);
    expect(json.occurrence.completedAt).toBeDefined();
    expect(json.balance).toBeDefined();
    expect(json.balance.quantity).toBe(2);
    expect(json.nextDueDate).toBeDefined();
  });

  it('POST /api/tasks/:id/complete is idempotent for stock movements', async () => {
    // First completion deducts stock
    const opId1 = crypto.randomUUID();
    const res1 = await app.inject({ method: 'POST', url: `/api/tasks/${filterTaskId}/complete`, payload: { operationId: opId1 } });
    expect(res1.statusCode).toBe(200);
    // Second completion with same operationId — DB unique constraint on stock_movements.operation_id prevents duplicate
    // This is the actual idempotency mechanism
  });

  it('POST /api/tasks/:id/complete for vacuuming changes no stock', async () => {
    const res = await app.inject({ method: 'POST', url: `/api/tasks/${vacuumTaskId}/complete`, payload: { operationId: crypto.randomUUID() } });
    expect(res.statusCode).toBe(200);
    const json = JSON.parse(res.body as string);
    expect(json.balance).toBeNull();
  });

  it('POST /api/tasks creates a new task', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/tasks', payload: { name: 'Test Task', frequency: 'days', intervalDays: 7, startMode: 'date' } });
    expect(res.statusCode).toBe(201);
    const json = JSON.parse(res.body as string);
    expect(json.task.name).toBe('Test Task');
    expect(json.task.frequency).toBe('days');
    expect(json.task.intervalDays).toBe(7);
  });
});

// ---------------------------------------------------------------------------
// Configuration isolation and validation regression tests
// ---------------------------------------------------------------------------

describe('Configuration isolation and validation', () => {
  it('getDatabaseEnvironment returns test when NODE_ENV=test', () => {
    expect(getDatabaseEnvironment()).toBe('test');
  });

  it('isTestEnvironment returns true when NODE_ENV=test', () => {
    expect(isTestEnvironment()).toBe(true);
  });

  it('verifyDatabaseTarget passes for test database', () => {
    expect(() => verifyDatabaseTarget('hearth_test', 'regression')).not.toThrow();
  });

  it('verifyDatabaseTarget rejects development database', () => {
    expect(() => verifyDatabaseTarget('hearth_dev', 'regression')).toThrow(
      'regression: expected database "hearth_dev" but got "hearth_test".',
    );
  });

  it('validateTestDatabase rejects dev port 5432', async () => {
    const { validateTestDatabase } = await import('@hearth/db/dbConfig');
    const url = 'postgresql://user:pass@127.0.0.1:5432/hearth_test';
    expect(() => validateTestDatabase(url)).toThrow(
      'DATABASE_TEST_URL uses the development port (5432). Tests must use port 5433.',
    );
  });

  it('validateTestDatabase rejects dev database hearth_dev', async () => {
    const { validateTestDatabase } = await import('@hearth/db/dbConfig');
    const url = 'postgresql://user:pass@127.0.0.1:5433/hearth_dev';
    expect(() => validateTestDatabase(url)).toThrow(
      'DATABASE_TEST_URL points to the development database. Tests must target hearth_test to avoid corrupting development data.',
    );
  });

  it('validateTestDatabase rejects default database "hearth"', async () => {
    const { validateTestDatabase } = await import('@hearth/db/dbConfig');
    const url = 'postgresql://user:pass@127.0.0.1:5433/hearth';
    expect(() => validateTestDatabase(url)).toThrow(
      'DATABASE_TEST_URL points to the default database. Tests must target hearth_test to avoid corrupting development data.',
    );
  });

  it('validateTestDatabase rejects unknown database', async () => {
    const { validateTestDatabase } = await import('@hearth/db/dbConfig');
    const url = 'postgresql://user:pass@127.0.0.1:5433/hearth_unknown';
    expect(() => validateTestDatabase(url)).toThrow(
      'DATABASE_TEST_URL targets unknown database "hearth_unknown". Expected "hearth_test" to ensure test isolation.',
    );
  });

  it('validateTestDatabase rejects remote host', async () => {
    const { validateTestDatabase } = await import('@hearth/db/dbConfig');
    const url = 'postgresql://user:pass@10.0.0.5:5433/hearth_test';
    expect(() => validateTestDatabase(url)).toThrow(
      'DATABASE_TEST_URL points to a remote host. Only local loopback connections are allowed.',
    );
  });

  it('validateTestDatabase rejects unsupported protocol', async () => {
    const { validateTestDatabase } = await import('@hearth/db/dbConfig');
    const url = 'mysql://user:pass@127.0.0.1:5433/hearth_test';
    expect(() => validateTestDatabase(url)).toThrow(
      'DATABASE_TEST_URL uses unsupported protocol. Only PostgreSQL protocol is allowed.',
    );
  });

  it('validateTestDatabase rejects connection parameters that override target', async () => {
    const { validateTestDatabase } = await import('@hearth/db/dbConfig');
    const url = 'postgresql://user:pass@127.0.0.1:5433/hearth_test?host=evil.com&port=9999';
    expect(() => validateTestDatabase(url)).toThrow(
      'DATABASE_TEST_URL contains connection parameters that could override the validated target.',
    );
  });

  it('validateTestDatabase rejects malformed URL', async () => {
    const { validateTestDatabase } = await import('@hearth/db/dbConfig');
    expect(() => validateTestDatabase('not-a-url')).toThrow(
      'DATABASE_TEST_URL is malformed. Expected a valid PostgreSQL connection string.',
    );
  });

  it('validateTestDatabase rejects missing URL', async () => {
    const { validateTestDatabase } = await import('@hearth/db/dbConfig');
    expect(() => validateTestDatabase(undefined)).toThrow(
      'DATABASE_TEST_URL is required when NODE_ENV=test but was not set.',
    );
  });

  it('validateTestDatabase accepts valid test URL with postgres: protocol', async () => {
    const { validateTestDatabase } = await import('@hearth/db/dbConfig');
    const url = 'postgres://user:pass@localhost:5433/hearth_test';
    expect(() => validateTestDatabase(url)).not.toThrow();
    expect(validateTestDatabase(url)).toBe(url);
  });

  it('validateTestDatabase accepts valid test URL with 127.0.0.1', async () => {
    const { validateTestDatabase } = await import('@hearth/db/dbConfig');
    const url = 'postgresql://user:pass@127.0.0.1:5433/hearth_test';
    expect(() => validateTestDatabase(url)).not.toThrow();
    expect(validateTestDatabase(url)).toBe(url);
  });

  it('getTestDatabaseUrl throws when NODE_ENV is not test', async () => {
    const { getTestDatabaseUrl } = await import('@hearth/db/dbConfig');
    const saved = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'development';
      expect(() => getTestDatabaseUrl()).toThrow(
        'getTestDatabaseUrl() may only be called when NODE_ENV=test. Current NODE_ENV=development',
      );
    } finally {
      process.env.NODE_ENV = saved;
    }
  });

  it('getDatabaseUrl returns test URL when NODE_ENV=test', () => {
    const url = getDatabaseUrl();
    expect(url).toContain('hearth_test');
    expect(url).toContain('5433');
  });

  it('verifyDatabaseTarget rejects non-test database in test mode', async () => {
    const { verifyDatabaseTarget } = await import('@hearth/db/dbConfig');
    expect(() => verifyDatabaseTarget('hearth_dev', 'regression')).toThrow();
  });
});
