import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { connect } from 'amqplib';
import { config } from '../../src/config/index.js';
import { OutboxRelay } from '../../src/modules/outbox/outbox-relay.js';
import { RabbitMQOutboxPublisher } from '../../src/modules/outbox/rabbitmq-outbox-publisher.js';
import { ServersRepository } from '../../src/modules/servers/servers.repository.js';
import { ServersService } from '../../src/modules/servers/servers.service.js';
import { createIsolatedPrisma } from '../helpers/isolated-schema.js';

test(
  'a saved server settings edit publishes server.updated through the outbox',
  { timeout: 60_000 },
  async (t) => {
    const prisma = await createIsolatedPrisma(t);
    const ownerId = randomUUID();
    const exchange = `discordia.servers.test.${randomUUID()}`;
    const connection = await connect(config.rabbitmq.url);
    const channel = await connection.createChannel();
    const publisher = new RabbitMQOutboxPublisher(config.rabbitmq.url, exchange);
    t.after(async () => {
      publisher.close();
      await channel.deleteExchange(exchange);
      await connection.close();
    });

    const server = await prisma.server.create({ data: { ownerId, name: 'Settings fixture' } });
    // Nivel 2 de boost: habilita el banner personalizado.
    await prisma.serverBoost.createMany({
      data: Array.from({ length: 15 }, () => ({
        serverId: server.id,
        userId: randomUUID(),
        status: 'ACTIVE' as const,
        pricePoints: 100,
      })),
    });
    const service = new ServersService(new ServersRepository(prisma));
    const banner =
      'https://media.discordia.test/server_banner/ded7b316-261d-4549-ad41-953f977e5a03.png';
    const updated = await service.update(server.id, ownerId, {
      name: 'Renamed',
      bannerUrl: banner,
    });
    // Same values again: nothing saved, so nothing queued.
    await service.update(server.id, ownerId, { name: 'Renamed' });
    const [event, ...extra] = await prisma.outboxEvent.findMany();
    assert.ok(event);
    assert.deepEqual(extra, []);
    assert.equal(event.type, 'server.updated');

    await channel.assertExchange(exchange, 'topic', { durable: true });
    const { queue } = await channel.assertQueue('', { exclusive: true });
    await channel.bindQueue(queue, exchange, 'server.updated');
    assert.equal(await new OutboxRelay(prisma, publisher).publishNext(), true);

    const message = await channel.get(queue, { noAck: true });
    assert.ok(message, 'server.updated was not routed');
    assert.equal(message.fields.routingKey, 'server.updated');
    assert.equal(message.properties.messageId, event.id);
    const payload = {
      serverId: server.id,
      name: 'Renamed',
      iconUrl: null,
      bannerUrl: banner,
      changedFields: ['name', 'bannerUrl'],
      updatedBy: ownerId,
      updatedAt: updated.updatedAt,
    };
    assert.deepEqual(JSON.parse(message.content.toString()), {
      ...payload,
      eventId: event.id,
      type: 'server.updated',
      occurredAt: updated.updatedAt,
      payload,
    });
    assert.equal(await channel.get(queue, { noAck: true }), false);
  },
);
