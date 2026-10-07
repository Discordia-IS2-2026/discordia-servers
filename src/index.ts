import { createApp } from './app.js';
import { config } from './config/index.js';
import { disconnectPrisma, prisma } from './infra/database/prisma.js';
import { loggerFor } from './logging/logger.js';
import { OutboxRelay } from './modules/outbox/outbox-relay.js';
import { RabbitMQOutboxPublisher } from './modules/outbox/rabbitmq-outbox-publisher.js';
import { createServerOrderSocket } from './realtime/server-order.js';
import { ServerOrderConsumer } from './realtime/order-consumer.js';

const logger = loggerFor('bootstrap');
const bootstrapServer = createApp();
const publisher = new RabbitMQOutboxPublisher(config.rabbitmq.url, config.rabbitmq.exchange);
const relay = new OutboxRelay(prisma, publisher);
const io = createServerOrderSocket(bootstrapServer, prisma, config.jwtSecret);
const consumer = new ServerOrderConsumer(io, config.rabbitmq.url, config.rabbitmq.exchange);

// Bind the RabbitMQ queue before publishing any pending outbox events.
await consumer.start();

bootstrapServer.listen(config.port, () => {
  relay.start();
  logger.info(
    {
      nodeEnv: config.nodeEnv,
      port: config.port,
      healthPort: config.healthPort,
    },
    'discordia-servers listening',
  );
});

let shuttingDown = false;
const shutdown = (signal: NodeJS.Signals): void => {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutting down');

  io.close(async () => {
    await relay.stop();
    await consumer.stop();
    publisher.close();
    await disconnectPrisma();
    process.exit(0);
  });
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
