import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { connect } from 'amqplib';
import { config } from '../../src/config/index.js';
import { BansRepository } from '../../src/modules/bans/bans.repository.js';
import { BansService } from '../../src/modules/bans/bans.service.js';
import { OwnerOnlyBanPermissionChecker } from '../../src/modules/bans/owner-only-ban-permission-checker.js';
import { OutboxRelay } from '../../src/modules/outbox/outbox-relay.js';
import { RabbitMQOutboxPublisher } from '../../src/modules/outbox/rabbitmq-outbox-publisher.js';
import { createIsolatedPrisma } from '../helpers/isolated-schema.js';

test(
  'a ban publishes membership.revoked with reason BANNED through the outbox',
  { timeout: 60_000 },
  async (t) => {
    const prisma = await createIsolatedPrisma(t);
    const ownerId = randomUUID();
    const memberId = randomUUID();
    const exchange = `discordia.servers.test.${randomUUID()}`;
    const connection = await connect(config.rabbitmq.url);
    const channel = await connection.createChannel();
    const publisher = new RabbitMQOutboxPublisher(config.rabbitmq.url, exchange);
    t.after(async () => {
      publisher.close();
      await channel.deleteExchange(exchange);
      await connection.close();
    });

    const server = await prisma.server.create({ data: { ownerId, name: 'Ban fixture' } });
    const membership = await prisma.membership.create({
      data: { serverId: server.id, userId: memberId },
    });
    const service = new BansService(
      new BansRepository(prisma),
      new OwnerOnlyBanPermissionChecker(),
    );
    const { ban } = await service.create(server.id, ownerId, { userId: memberId, reason: null });
    // El reintento idempotente no debe encolar un segundo evento.
    assert.equal(
      (await service.create(server.id, ownerId, { userId: memberId, reason: null })).created,
      false,
    );
    const [event, ...extra] = await prisma.outboxEvent.findMany();
    assert.ok(event);
    assert.deepEqual(extra, []);
    assert.equal(event.type, 'membership.revoked');

    await channel.assertExchange(exchange, 'topic', { durable: true });
    const { queue } = await channel.assertQueue('', { exclusive: true });
    await channel.bindQueue(queue, exchange, 'membership.revoked');
    assert.equal(await new OutboxRelay(prisma, publisher).publishNext(), true);
    assert.ok(
      (await prisma.outboxEvent.findUniqueOrThrow({ where: { id: event.id } })).publishedAt,
    );

    const message = await channel.get(queue, { noAck: true });
    assert.ok(message, 'membership.revoked was not routed');
    assert.equal(message.fields.routingKey, 'membership.revoked');
    assert.equal(message.properties.messageId, event.id);
    assert.equal(message.properties.deliveryMode, 2);
    const payload = {
      membershipId: membership.id,
      serverId: server.id,
      userId: memberId,
      revokedAt: ban.createdAt,
      reason: 'BANNED',
    };
    // Messaging lee eventId y userId del nivel superior del envelope.
    assert.deepEqual(JSON.parse(message.content.toString()), {
      ...payload,
      eventId: event.id,
      type: 'membership.revoked',
      occurredAt: ban.createdAt,
      payload,
    });
    assert.equal(await channel.get(queue, { noAck: true }), false);
  },
);
