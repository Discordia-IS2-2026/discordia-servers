import { createApp } from './app.js';
import { config } from './config/index.js';
import { disconnectPrisma } from './infra/database/prisma.js';
import { loggerFor } from './logging/logger.js';

const logger = loggerFor('bootstrap');
const bootstrapServer = createApp();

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
