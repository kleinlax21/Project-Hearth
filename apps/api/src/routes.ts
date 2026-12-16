import Fastify from 'fastify';
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { createDbPool, createDb, schema } from '@hearth/db';
import { sql } from 'drizzle-orm';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://hearth@127.0.0.1:5432/hearth_dev';

async function health(_req: FastifyRequest, reply: FastifyReply) {
  try {
    const pool = createDbPool(DATABASE_URL);
    const db = createDb(pool);
    const result = await db.execute(sql`SELECT 1 AS health_check`);
    await pool.end();

    const dbOk = result?.rows?.length >= 0 && result.rows[0]?.health_check === 1;

    return reply.send({
      status: dbOk ? 'ok' : 'degraded',
      database: dbOk ? 'connected' : 'disconnected',
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    console.error('Health check error:', err);
    return reply.status(503).send({
      status: 'error',
      database: 'disconnected',
      timestamp: new Date().toISOString(),
      error: 'Database unavailable',
    });
  }
}

async function products(_req: FastifyRequest, reply: FastifyReply) {
  try {
    const pool = createDbPool(DATABASE_URL);
    const db = createDb(pool);
    const products = await db.select().from(schema.products).limit(50);
    await pool.end();
    return reply.send({ products });
  } catch (err) {
    console.error('Failed to fetch products:', err);
    return reply.status(500).send({ error: 'Failed to fetch products' });
  }
}

async function stockBalances(_req: FastifyRequest, reply: FastifyReply) {
  try {
    const pool = createDbPool(DATABASE_URL);
    const db = createDb(pool);
    const balances = await db
      .select({
        id: schema.stockBalances.id,
        productId: schema.stockBalances.productId,
        locationId: schema.stockBalances.locationId,
        quantity: schema.stockBalances.quantity,
        inStock: schema.stockBalances.inStock,
        lastMovementAt: schema.stockBalances.lastMovementAt,
      })
      .from(schema.stockBalances)
      .limit(100);
    await pool.end();
    return reply.send({ stockBalances: balances });
  } catch (err) {
    console.error('Failed to fetch stock balances:', err);
    return reply.status(500).send({ error: 'Failed to fetch stock balances' });
  }
}

export async function registerRoutes(app: FastifyInstance) {
  app.get('/health', health);
  app.get('/api/products', products);
  app.get('/api/stock', stockBalances);
}
