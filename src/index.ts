import { createApp } from './app.js';
import { config } from './config/index.js';
import { disconnectPrisma, prisma } from './infra/database/prisma.js';
import { loggerFor } from './logging/logger.js';
import { OutboxRelay } from './modules/outbox/outbox-relay.js';
import { RabbitMQOutboxPublisher } from './modules/outbox/rabbitmq-outbox-publisher.js';
import { createRabbitAuthorizationServer } from './realtime/authorization.js';
import { createRevocationChecker } from './realtime/revocation.js';
import { RabbitSubscriptions } from './realtime/subscriptions.js';
import { ServerEventsPublisher } from './realtime/publisher.js';
import { REALTIME_EXCHANGE, orderRoutingKey } from './realtime/protocol.js';

const logger = loggerFor('bootstrap');
if (!config.jwtSecret) throw new Error('JWT_SECRET is required for RabbitMQ client authorization');
const revocation = createRevocationChecker(config.redisUrl);
await revocation.connect();
const bootstrapServer = createApp(
  prisma,
  {},
  {},
  { secret: config.jwtSecret, isRevoked: revocation.isRevoked },
  { secret: config.jwtSecret, isSessionRevoked: revocation.isSessionRevoked },
);
const authorizationServer = createRabbitAuthorizationServer(
  prisma,
  config.jwtSecret,
  revocation.isRevoked,
);
const publisher = new RabbitMQOutboxPublisher(config.rabbitmq.url, config.rabbitmq.exchange);
const clientPublisher = new RabbitMQOutboxPublisher(
  config.rabbitmq.url,
  REALTIME_EXCHANGE,
  10_000,
  undefined,
  {
    routingKey: (event) => orderRoutingKey(event.payload.serverId as string),
    mandatory: false,
  },
);
const subscriptions = new RabbitSubscriptions(
  config.rabbitmq.managementUrl,
  config.rabbitmq.url,
  prisma,
  revocation.isRevoked,
);
const relay = new OutboxRelay(
  prisma,
  new ServerEventsPublisher(publisher, clientPublisher, (serverId) =>
    subscriptions.beforePublish(serverId),
  ),
);
await new Promise<void>((resolve) => authorizationServer.listen(config.rabbitAuthPort, resolve));
await clientPublisher.start();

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

  bootstrapServer.close(async () => {
    await relay.stop();
    authorizationServer.close();
    publisher.close();
    clientPublisher.close();
    await revocation.close();
    await disconnectPrisma();
    process.exit(0);
  });
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
