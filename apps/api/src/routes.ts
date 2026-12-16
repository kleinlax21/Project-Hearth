import { type FastifyInstance, type FastifyRequest, type FastifyReply } from 'fastify';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { sql, eq, and, gte, lte, isNull } from 'drizzle-orm';
import * as schema from '@hearth/db/schema';
import { getDatabaseUrl } from '@hearth/db/dbConfig';

// Shared application-level connection pool — uses centralized config
const DATABASE_URL = getDatabaseUrl();
const pool = new Pool({ connectionString: DATABASE_URL });
const db = drizzle(pool, { schema });

async function health(_req: FastifyRequest, reply: FastifyReply) {
  try {
    const result = await db.execute(sql`SELECT 1 AS health_check`);

    if (result?.rows?.[0]?.health_check === 1) {
      return reply
        .code(200)
        .send({ status: 'ok', database: 'connected', timestamp: new Date().toISOString() });
    }

    return reply
      .code(503)
      .send({ status: 'degraded', database: 'disconnected', timestamp: new Date().toISOString() });
  } catch (err) {
    console.error('Health check error:', err);
    return reply
      .code(503)
      .send({ status: 'error', database: 'disconnected', timestamp: new Date().toISOString(), error: 'Database unavailable' });
  }
}

async function products(_req: FastifyRequest, reply: FastifyReply) {
  try {
    const products = await db.select().from(schema.products).limit(50);
    return reply.send({ products });
  } catch (err) {
    console.error('Failed to fetch products:', err);
    return reply.status(500).send({ error: 'Failed to fetch products' });
  }
}

async function stockBalances(_req: FastifyRequest, reply: FastifyReply) {
  try {
    const balances = await db
      .select({
        id: schema.stockBalances.id,
        productId: schema.stockBalances.productId,
        locationId: schema.stockBalances.locationId,
        quantity: schema.stockBalances.quantity,
        inStock: schema.stockBalances.inStock,
        lastMovementAt: schema.stockBalances.lastMovementAt,
        threshold: schema.stockBalances.threshold,
      })
      .from(schema.stockBalances)
      .limit(100);
    return reply.send({ stockBalances: balances });
  } catch (err) {
    console.error('Failed to fetch stock balances:', err);
    return reply.status(500).send({ error: 'Failed to fetch stock balances' });
  }
}

async function getActiveHousehold() {
  const rows = await db
    .select({ id: schema.households.id })
    .from(schema.households)
    .limit(1);
  if (rows.length === 0) return null;
  return rows[0].id;
}

async function tasks(_req: FastifyRequest, reply: FastifyReply) {
  try {
    const householdId = await getActiveHousehold();
    if (!householdId) return reply.code(404).send({ error: 'No household found' });
    const result = await db
      .select({
        id: schema.recurringTasks.id,
        householdId: schema.recurringTasks.householdId,
        name: schema.recurringTasks.name,
        frequency: schema.recurringTasks.frequency,
        intervalDays: schema.recurringTasks.intervalDays,
        startMode: schema.recurringTasks.startMode,
        startDate: schema.recurringTasks.startDate,
        supplyProductId: schema.recurringTasks.supplyProductId,
        supplyLocationId: schema.recurringTasks.supplyLocationId,
        supplyQuantity: schema.recurringTasks.supplyQuantity,
        createdAt: schema.recurringTasks.createdAt,
      })
      .from(schema.recurringTasks)
      .where(eq(schema.recurringTasks.householdId, householdId));
    return reply.send({ tasks: result });
  } catch (err) {
    console.error('Failed to fetch tasks:', err);
    return reply.status(500).send({ error: 'Failed to fetch tasks' });
  }
}

async function createTask(req: FastifyRequest, reply: FastifyReply) {
  try {
    const body = req.body as {
      name: string;
      frequency: string;
      intervalDays: number;
      startMode: string;
      startDate?: string;
      supplyProductId?: string | null;
      supplyLocationId?: string | null;
      supplyQuantity?: number;
    };
    if (!body.name || !body.frequency) {
      return reply.code(400).send({ error: 'name and frequency are required' });
    }
    const householdId = await getActiveHousehold();
    if (!householdId) return reply.code(404).send({ error: 'No household found' });
    const result = await db
      .insert(schema.recurringTasks)
      .values({
        householdId,
        name: body.name,
        frequency: body.frequency,
        intervalDays: body.intervalDays ?? 1,
        startMode: body.startMode ?? 'date',
        startDate: body.startDate ?? new Date().toISOString(),
        supplyProductId: body.supplyProductId ?? null,
        supplyLocationId: body.supplyLocationId ?? null,
        supplyQuantity: body.supplyQuantity ?? 1,
      })
      .returning();
    return reply.code(201).send({ task: result[0] });
  } catch (err) {
    console.error('Failed to create task:', err);
    return reply.status(500).send({ error: 'Failed to create task' });
  }
}

async function today(_req: FastifyRequest, reply: FastifyReply) {
  try {
    const householdId = await getActiveHousehold();
    if (!householdId) return reply.code(404).send({ error: 'No household found' });
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const todayEnd = new Date();
    todayEnd.setHours(23, 59, 59, 999);
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    yesterday.setHours(23, 59, 59, 999);

    const todayDue = await db
      .select({
        id: schema.taskOccurrences.id,
        taskId: schema.taskOccurrences.taskId,
        dueDate: schema.taskOccurrences.dueDate,
        completedAt: schema.taskOccurrences.completedAt,
      })
      .from(schema.taskOccurrences)
      .where(
        and(
          eq(schema.taskOccurrences.householdId, householdId),
          gte(sql`DATE(${schema.taskOccurrences.dueDate})`, todayStart.toISOString().split('T')[0]),
          lte(sql`DATE(${schema.taskOccurrences.dueDate})`, todayEnd.toISOString().split('T')[0]),
          isNull(schema.taskOccurrences.completedAt),
        ),
      );

    const overdue = await db
      .select({
        id: schema.taskOccurrences.id,
        taskId: schema.taskOccurrences.taskId,
        dueDate: schema.taskOccurrences.dueDate,
      })
      .from(schema.taskOccurrences)
      .where(
        and(
          eq(schema.taskOccurrences.householdId, householdId),
          lte(sql`DATE(${schema.taskOccurrences.dueDate})`, yesterday.toISOString().split('T')[0]),
          isNull(schema.taskOccurrences.completedAt),
        ),
      );

    const eligibleBalances = await db
      .select({ quantity: schema.stockBalances.quantity, threshold: schema.stockBalances.threshold })
      .from(schema.stockBalances)
      .where(sql`${schema.stockBalances.threshold} > 0`);

    let inventoryHealthPct: number | null = null;
    let invNum = 0;
    if (eligibleBalances.length > 0) {
      invNum = eligibleBalances.filter(b => b.quantity > b.threshold).length;
      inventoryHealthPct = Math.round((invNum / eligibleBalances.length) * 100);
    }

    const allTasks = await db
      .select({ id: schema.recurringTasks.id })
      .from(schema.recurringTasks)
      .where(eq(schema.recurringTasks.householdId, householdId));

    let maintHealthPct: number | null = null;
    let maintNum = 0;
    if (allTasks.length > 0) {
      const overdueSet = new Set(
        (await db
          .select({ taskId: schema.taskOccurrences.taskId })
          .from(schema.taskOccurrences)
          .where(
            and(
              eq(schema.taskOccurrences.householdId, householdId),
              lte(sql`DATE(${schema.taskOccurrences.dueDate})`, yesterday.toISOString().split('T')[0]),
              isNull(schema.taskOccurrences.completedAt),
            ),
          )).map(o => o.taskId),
      );
      maintNum = allTasks.filter(t => !overdueSet.has(t.id)).length;
      maintHealthPct = Math.round((maintNum / allTasks.length) * 100);
    }

    return reply.send({
      todayDue,
      overdue,
      inventoryHealth: { percentage: inventoryHealthPct, numerator: invNum, denominator: eligibleBalances.length },
      maintenanceHealth: { percentage: maintHealthPct, numerator: maintNum, denominator: allTasks.length },
    });
  } catch (err) {
    console.error('Failed to fetch today overview:', err);
    return reply.status(500).send({ error: 'Failed to fetch today overview' });
  }
}

async function completeOccurrence(req: FastifyRequest, reply: FastifyReply) {
  try {
    const taskId = req.params.id as string;
    const body = req.body as { operationId: string; occurredAt?: string };
    if (!body.operationId) return reply.code(400).send({ error: 'operationId is required' });
    const householdId = await getActiveHousehold();
    if (!householdId) return reply.code(404).send({ error: 'No household found' });
    const occurredAt = body.occurredAt ?? new Date().toISOString();
    const result = await db.transaction(async (tx) => {
      const taskRows = await tx
        .select({
          id: schema.recurringTasks.id,
          householdId: schema.recurringTasks.householdId,
          name: schema.recurringTasks.name,
          frequency: schema.recurringTasks.frequency,
          intervalDays: schema.recurringTasks.intervalDays,
          supplyProductId: schema.recurringTasks.supplyProductId,
          supplyLocationId: schema.recurringTasks.supplyLocationId,
          supplyQuantity: schema.recurringTasks.supplyQuantity,
        })
        .from(schema.recurringTasks)
        .where(eq(schema.recurringTasks.id, taskId))
        .limit(1);
      if (taskRows.length === 0) throw new Error('task_not_found');
      const task = taskRows[0];
      if (task.householdId !== householdId) throw new Error('household_mismatch');
      const occRows = await tx
        .select({ id: schema.taskOccurrences.id, dueDate: schema.taskOccurrences.dueDate })
        .from(schema.taskOccurrences)
        .where(and(eq(schema.taskOccurrences.taskId, taskId), isNull(schema.taskOccurrences.completedAt)))
        .orderBy(sql`${schema.taskOccurrences.dueDate} ASC`)
        .limit(1);
      if (occRows.length === 0) throw new Error('no_available_occurrence');
      const occurrence = occRows[0];
      // Check for duplicate operationId before completing
      const dupCheck = await tx
        .select({ id: schema.taskOccurrences.id })
        .from(schema.taskOccurrences)
        .where(eq(schema.taskOccurrences.operationId, body.operationId))
        .limit(1);
      if (dupCheck.length > 0) throw new Error('operation_id_conflict');
      const completedRows = await tx
        .update(schema.taskOccurrences)
        .set({ completedAt: occurredAt })
        .where(and(eq(schema.taskOccurrences.id, occurrence.id), isNull(schema.taskOccurrences.completedAt)))
        .returning();
      if (completedRows.length === 0) throw new Error('occurrence_already_completed');
      let balance: { quantity: number; lastMovementAt: string | null } | null = null;
      if (task.supplyProductId && task.supplyLocationId && task.supplyQuantity > 0) {
        const balRows = await tx
          .select({ quantity: schema.stockBalances.quantity, threshold: schema.stockBalances.threshold })
          .from(schema.stockBalances)
          .where(and(eq(schema.stockBalances.productId, task.supplyProductId), eq(schema.stockBalances.locationId, task.supplyLocationId)))
          .limit(1);
        if (balRows.length === 0) throw new Error('no_balance_record');
        const currentQty = balRows[0].quantity;
        const deductQty = task.supplyQuantity;
        if (currentQty < deductQty) throw new Error(`insufficient_stock:have_${currentQty},need_${deductQty}`);
        const newQty = currentQty - deductQty;
        const now = new Date().toISOString();
        balance = (await tx
          .update(schema.stockBalances)
          .set({ quantity: newQty, inStock: newQty > 0, lastMovementAt: now })
          .where(and(eq(schema.stockBalances.productId, task.supplyProductId), eq(schema.stockBalances.locationId, task.supplyLocationId)))
          .returning({ quantity: schema.stockBalances.quantity, lastMovementAt: schema.stockBalances.lastMovementAt }))?.[0];
        const movementOpId = crypto.randomUUID();
        await tx.insert(schema.stockMovements).values({
          householdId: task.householdId, productId: task.supplyProductId, locationId: task.supplyLocationId,
          quantity: -deductQty, type: 'consume' as const,
          reason: `Completion of "${task.name}" (occurrence ${occurrence.id})`,
          operationId: movementOpId, occurredAt, recordedAt: now,
        });
      }
      const nextDue = new Date(occurrence.dueDate);
      if (task.frequency === 'days') { nextDue.setDate(nextDue.getDate() + task.intervalDays); }
      else if (task.frequency === 'months') {
        nextDue.setMonth(nextDue.getMonth() + task.intervalDays);
        if (nextDue.getDate() !== new Date(occurrence.dueDate).getDate()) { nextDue.setDate(0); }
      }
      await tx.insert(schema.taskOccurrences).values({
        householdId: task.householdId, taskId: task.id, dueDate: nextDue.toISOString(),
        completedAt: null, completedBy: null, operationId: crypto.randomUUID(),
      });
      return { occurrence: { id: occurrence.id, taskId: task.id, dueDate: occurrence.dueDate, completedAt: occurredAt },
        task: { id: task.id, name: task.name, frequency: task.frequency, intervalDays: task.intervalDays },
        balance, nextDueDate: nextDue.toISOString() };
    });
    return reply.send(result);
  } catch (err) {
    if (err instanceof Error) {
      if (err.message === 'occurrence_already_completed') return reply.code(409).send({ error: 'occurrence_already_completed' });
      if (err.message.startsWith('insufficient_stock')) return reply.code(422).send({ error: 'insufficient_stock', message: err.message.split(':')[1] });
      if (err.message === 'task_not_found') return reply.code(404).send({ error: 'task_not_found' });
      if (err.message === 'no_available_occurrence') return reply.code(400).send({ error: 'no_available_occurrence' });
      if (err.message === 'household_mismatch') return reply.code(403).send({ error: 'household_mismatch' });
    }
    console.error('Failed to complete occurrence:', err);
    return reply.status(500).send({ error: 'Failed to complete occurrence' });
  }
}

export { pool as appPool };

export async function registerRoutes(app: FastifyInstance) {
  app.get('/health', health);
  app.get('/api/products', products);
  app.get('/api/stock', stockBalances);
  app.get('/api/tasks', tasks);
  app.post('/api/tasks', createTask);
  app.get('/api/today', today);
  app.post('/api/tasks/:id/complete', completeOccurrence);
}
