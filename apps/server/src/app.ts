import Fastify from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import { config } from './config';
import { Realtime } from './realtime';
import { registerRoutes } from './routes';

export async function buildApp() {
  const app = Fastify({
    logger: process.env.NODE_ENV !== 'test' && {
      // Never log tokens or request bodies.
      redact: ['req.headers.authorization', 'req.headers.cookie'],
    },
    bodyLimit: 64 * 1024,
    trustProxy: config.trustProxy,
  });
  await app.register(helmet, { contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: 'cross-origin' } });
  await app.register(cors, { origin: config.corsOrigins, credentials: true });
  await app.register(rateLimit, { max: config.rateLimitPerMinute, timeWindow: '1 minute' });
  const rt = new Realtime(app.server);
  registerRoutes(app, rt);
  return { app, rt };
}
