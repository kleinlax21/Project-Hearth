import { type FastifyInstance, type FastifyRequest, type FastifyReply } from 'fastify';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import * as schema from '@hearth/db/schema';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://hearth@127.0.0.1:5432/hearth_dev';

// Shared application-level connection pool
const pool = new Pool({ connectionString: DATABASE_URL });
const db = drizzle(pool, { schema });

// Graceful shutdown
const shutdown = async (app: FastifyInstance) => {
  app.log.info('Shutting down...');
  await pool.end();
  await app.close();
  process.exit(0);
};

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
      })
      .from(schema.stockBalances)
      .limit(100);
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

  // Register graceful shutdown lifecycle hooks
  app.addHook('onClose', async () => {
    await shutdown(app);
  });
}
