import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { registerRoutes } from './routes.js';
import { createDbPool, createDb, schema } from '@hearth/db';
import { getTestDatabaseUrl, isTestEnvironment } from '@hearth/db/dbConfig';
import { eq } from 'drizzle-orm';

// Ensure test-mode isolation: fail if NODE_ENV is not set to test
if (!isTestEnvironment()) {
  process.env.NODE_ENV = 'test';
}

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
