import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { connect } from 'amqplib';
import { config } from '../../src/config/index.js';
import { ChannelsRepository } from '../../src/modules/channels/channels.repository.js';
import { ChannelsService } from '../../src/modules/channels/channels.service.js';
import { ServersRepository } from '../../src/modules/servers/servers.repository.js';
import { ServersService } from '../../src/modules/servers/servers.service.js';
import { OutboxRelay } from '../../src/modules/outbox/outbox-relay.js';
import { RabbitMQOutboxPublisher } from '../../src/modules/outbox/rabbitmq-outbox-publisher.js';
import { createIsolatedPrisma } from '../helpers/isolated-schema.js';

test(
  'real PostgreSQL outbox delivers channel and server deletion through RabbitMQ',
  { timeout: 60_000 },
  async (t) => {
    const prisma = await createIsolatedPrisma(t);
    const serverId = randomUUID();
    const ownerId = randomUUID();
    const exchange = `discordia.servers.test.${randomUUID()}`;
    const connection = await connect(config.rabbitmq.url);
    const channel = await connection.createChannel();
    const publisher = new RabbitMQOutboxPublisher(config.rabbitmq.url, exchange);
    const secondPublisher = new RabbitMQOutboxPublisher(config.rabbitmq.url, exchange);
    t.after(async () => {
      publisher.close();
      secondPublisher.close();
      await channel.deleteExchange(exchange);
      await connection.close();
    });

    await prisma.server.create({ data: { id: serverId, ownerId, name: 'Messaging fixture' } });
    const channels = await Promise.all(
      ['TEXT', 'VOICE', 'TEXT'].map((type, position) =>
        prisma.channel.create({
          data: {
            serverId,
            name: `channel-${position}`,
            type: type as 'TEXT' | 'VOICE',
            position,
          },
        }),
      ),
    );
    await new ChannelsService(new ChannelsRepository(prisma)).delete(
      serverId,
      channels[0]!.id,
      ownerId,
    );
    await new ServersService(new ServersRepository(prisma)).delete(
      serverId,
      ownerId,
      'Messaging fixture',
    );
    const events = await prisma.outboxEvent.findMany({
      where: { payload: { path: ['serverId'], equals: serverId } },
    });
    assert.equal(events.length, 4);
    assert.ok(events.every(({ publishedAt }) => publishedAt === null));

    const sample = events[0]!;
    // A confirmed but unroutable publish must NOT be reported as delivered.
    await assert.rejects(
      publisher.publish({
        eventId: sample.id,
        type: sample.type,
        occurredAt: sample.occurredAt,
        payload: sample.payload as Record<string, string>,
      }),
      /No RabbitMQ queue/,
    );

    const { queue } = await channel.assertQueue('', { exclusive: true });
    await channel.bindQueue(queue, exchange, '#');
    const relays = [new OutboxRelay(prisma, publisher), new OutboxRelay(prisma, secondPublisher)];
    const ids = events.map(({ id }) => id);
    for (let attempt = 0; attempt < 4; attempt++) {
      await Promise.all(relays.map((relay) => relay.publishNext()));
      const pending = await prisma.outboxEvent.count({
        where: { id: { in: ids }, publishedAt: null },
      });
      if (pending === 0) break;
    }
    assert.equal(
      await prisma.outboxEvent.count({ where: { id: { in: ids }, publishedAt: null } }),
      0,
    );
    const received: Array<Record<string, unknown>> = [];
    for (;;) {
      const message = await channel.get(queue, { noAck: true });
      if (!message) break;
      const body = JSON.parse(message.content.toString());
      if (!ids.includes(body.eventId)) continue;
      assert.equal(message.fields.routingKey, body.type);
      assert.equal(message.properties.deliveryMode, 2);
      assert.equal(body.serverId, serverId);
      assert.equal(body.deletedBy, ownerId);
      assert.deepEqual(body.payload, {
        serverId,
        deletedBy: ownerId,
        deletedAt: body.deletedAt,
        // channelCreatedAt es aditivo: messaging lo usa para acotar los buckets que purga.
        ...(body.type === 'channel.deleted'
          ? {
              channelId: body.channelId,
              channelCreatedAt: channels
                .find(({ id }) => id === body.channelId)
                ?.createdAt.toISOString(),
            }
          : {}),
      });
      received.push(body);
    }
    assert.equal(received.length, 4);
    assert.equal(new Set(received.map(({ eventId }) => eventId)).size, 4);
    assert.deepEqual(
      received
        .filter(({ type }) => type === 'channel.deleted')
        .map(({ channelId }) => channelId)
        .sort(),
      channels.map(({ id }) => id).sort(),
    );
    assert.equal(received.filter(({ type }) => type === 'server.deleted').length, 1);
  },
);
