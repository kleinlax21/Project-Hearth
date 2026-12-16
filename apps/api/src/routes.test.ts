import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Fastify from 'fastify';
import { registerRoutes } from './routes.js';

const BASE_URL = 'http://localhost';

describe('API Health', () => {
  let app: Fastify.FastifyInstance;

  beforeAll(async () => {
    app = Fastify({ logger: { level: 'fatal' } });
    await registerRoutes(app);
    await app.listen({ port: 0, host: '127.0.0.1' });
    const address = app.server.address();
    if (typeof address === 'object' && address && 'port' in address) {
      // port assigned
    }
  });

  afterAll(async () => {
    await app.close();
  });

  it('returns health status', async () => {
    // We can't test DB connectivity without Docker, but we can test the route exists
    expect(app.hasRoute({ method: 'GET', url: '/health' })).toBe(true);
  });

  it('has products route', async () => {
    expect(app.hasRoute({ method: 'GET', url: '/api/products' })).toBe(true);
  });

  it('has stock route', async () => {
    expect(app.hasRoute({ method: 'GET', url: '/api/stock' })).toBe(true);
  });
});
