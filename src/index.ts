import http from 'node:http';

import { config } from './config/index.js';
import { disconnectPrisma } from './infra/database/prisma.js';
import { loggerFor } from './logging/logger.js';
import { prisma } from './infra/database/prisma.js';

const logger = loggerFor('bootstrap');

const bootstrapServer = http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/livez') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok' }));
    return;
  }

  if (req.method === 'GET' && req.url === '/readyz') {
    try {
      await prisma.$queryRaw`SELECT 1`;

      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'ready' }));
    } catch (error) {
      logger.error({ error }, 'readiness check failed');

      res.writeHead(503, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'not ready' }));
    }

    return;
  }

  res.writeHead(404, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: 'not found' }));
});

bootstrapServer.listen(config.port, () => {
  logger.info(
    {
      nodeEnv: config.nodeEnv,
      port: config.port,
      healthPort: config.healthPort,
    },
    'discordia-servers listening',
  );
});

const shutdown = (signal: NodeJS.Signals): void => {
  logger.info({ signal }, 'shutting down');

  bootstrapServer.close(async () => {
    await disconnectPrisma();
    process.exit(0);
  });
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
