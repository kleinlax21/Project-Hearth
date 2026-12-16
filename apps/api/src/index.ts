import Fastify from 'fastify';
import { registerRoutes } from './routes.js';

const PORT = parseInt(process.env.API_PORT || '3000', 10);
const HOST = process.env.API_HOST || '0.0.0.0';

const app = Fastify({
  logger: {
    level: process.env.NODE_ENV === 'test' ? 'fatal' : 'info',
  },
});

// Register routes
await registerRoutes(app);

// Graceful shutdown
const shutdown = async () => {
  app.log.info('Shutting down...');
  await app.close();
  process.exit(0);
};

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

try {
  await app.listen({ port: PORT, host: HOST });
  app.log.info(`API listening on http://${HOST}:${PORT}`);
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
