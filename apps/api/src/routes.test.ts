import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { registerRoutes } from './routes.js';

describe('API Round-Trip', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = Fastify({ logger: { level: 'fatal' } });
    await registerRoutes(app);
    await app.listen({ port: 0, host: '127.0.0.1' });
  });

  afterAll(async () => {
    await app.close();
  });

  it('returns 200 /health with database connected', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    const json = JSON.parse(res.body as string);
    expect(json.status).toBe('ok');
    expect(json.database).toBe('connected');
    expect(json.timestamp).toBeDefined();
  });

  it('returns 200 /api/products with seeded data', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/products' });
    expect(res.statusCode).toBe(200);
    const json = JSON.parse(res.body as string);
    expect(Array.isArray(json.products)).toBe(true);
    expect(json.products.length).toBeGreaterThan(0);
    // Verify seeded product
    const filter = json.products.find((p: { name: string }) => p.name === 'HVAC Air Filter 20x20x1');
    expect(filter).toBeDefined();
    expect(filter.category).toBe('Home Maintenance');
  });

  it('returns 200 /api/stock with stock balances', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/stock' });
    expect(res.statusCode).toBe(200);
    const json = JSON.parse(res.body as string);
    expect(Array.isArray(json.stockBalances)).toBe(true);
    expect(json.stockBalances.length).toBeGreaterThan(0);
    // Verify stock balance has productId and quantity
    const firstBalance = json.stockBalances[0];
    expect(typeof firstBalance.productId).toBe('string');
    expect(typeof firstBalance.quantity).toBe('number');
  });

  it('has all expected routes registered', async () => {
    expect(app.hasRoute({ method: 'GET', url: '/health' })).toBe(true);
    expect(app.hasRoute({ method: 'GET', url: '/api/products' })).toBe(true);
    expect(app.hasRoute({ method: 'GET', url: '/api/stock' })).toBe(true);
  });
});
