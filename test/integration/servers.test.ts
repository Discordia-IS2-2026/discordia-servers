import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/infra/database/prisma.js';
import { ServersRepository } from '../../src/modules/servers/servers.repository.js';

test('server creation against PostgreSQL', async (t) => {
  const ownerId = randomUUID();
  const fixture: { serverId?: string; outboxEventIds: string[] } = { outboxEventIds: [] };
  const app = createApp();
  t.after(async () => {
    try {
      if (app.listening) {
        await new Promise<void>((resolve, reject) =>
          app.close((error) => (error ? reject(error) : resolve())),
        );
      }
      if (fixture.outboxEventIds.length) {
        await prisma.outboxEvent.deleteMany({ where: { id: { in: fixture.outboxEventIds } } });
      }
      if (fixture.serverId) {
        await prisma.channel.deleteMany({ where: { serverId: fixture.serverId } });
        await prisma.server.delete({ where: { id: fixture.serverId } });
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const baseUrl = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const response = await fetch(`${baseUrl}/servers`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-user-id': ownerId },
    body: JSON.stringify({ name: ' Integration server ' }),
  });
  const body = await response.json();
  assert.equal(response.status, 201, JSON.stringify(body));
  fixture.serverId = body.id;

  const server = await prisma.server.findUniqueOrThrow({ where: { id: fixture.serverId } });
  assert.equal(server.name, 'Integration server');
  assert.equal(server.ownerId, ownerId);
  const memberships = await prisma.membership.findMany({
    where: { serverId: fixture.serverId },
  });
  assert.equal(memberships.length, 1);
  assert.equal(memberships[0]?.serverId, fixture.serverId);
  assert.equal(memberships[0]?.userId, ownerId);
  assert.deepEqual(
    (
      await prisma.channel.findMany({
        where: { serverId: fixture.serverId },
        orderBy: { position: 'asc' },
      })
    ).map(({ name, type, position, categoryId }) => ({ name, type, position, categoryId })),
    [
      { name: 'general', type: 'TEXT', position: 0, categoryId: null },
      { name: 'general-voice', type: 'VOICE', position: 1, categoryId: null },
    ],
  );

  const outboxEvents = await prisma.outboxEvent.findMany({
    where: { payload: { path: ['serverId'], equals: fixture.serverId } },
    orderBy: { type: 'asc' },
  });
  fixture.outboxEventIds.push(...outboxEvents.map((event) => event.id));
  assert.deepEqual(
    outboxEvents.map((event) => event.type),
    ['membership.added', 'server.created'],
  );
  assert.equal(new Set(outboxEvents.map((event) => event.id)).size, 2);
  for (const event of outboxEvents) {
    assert.match(event.id, /^[0-9a-f-]{36}$/);
    assert.equal(event.publishedAt, null);
    assert.equal(event.attempts, 0);
    assert.equal(event.nextRetryAt, null);
  }
  const serverCreated = outboxEvents.find((event) => event.type === 'server.created');
  const membershipAdded = outboxEvents.find((event) => event.type === 'membership.added');
  assert.ok(serverCreated);
  assert.ok(membershipAdded);
  assert.deepEqual(serverCreated.payload, {
    serverId: fixture.serverId,
    name: 'Integration server',
    ownerId,
    createdAt: server.createdAt.toISOString(),
  });
  assert.deepEqual(membershipAdded.payload, {
    membershipId: memberships[0]?.id,
    serverId: fixture.serverId,
    userId: ownerId,
    joinedAt: memberships[0]?.joinedAt.toISOString(),
  });
  assert.equal(serverCreated.occurredAt.toISOString(), server.createdAt.toISOString());
  assert.equal(membershipAdded.occurredAt.toISOString(), memberships[0]?.joinedAt.toISOString());
  assert.ok(serverCreated.createdAt instanceof Date);
  assert.ok(membershipAdded.createdAt instanceof Date);

  const rollbackOwnerId = randomUUID();
  const rollbackEventId = randomUUID();
  const repository = new ServersRepository(prisma);
  await assert.rejects(
    repository.transaction(async (transaction, outbox) => {
      const rollbackServer = await transaction.createServer(
        'Atomic rollback fixture',
        rollbackOwnerId,
      );
      await transaction.createMembership(rollbackServer.id, rollbackOwnerId);
      await outbox.append([
        {
          eventId: rollbackEventId,
          type: 'server.created',
          occurredAt: rollbackServer.createdAt,
          payload: {
            serverId: rollbackServer.id,
            name: rollbackServer.name,
            ownerId: rollbackServer.ownerId,
            createdAt: rollbackServer.createdAt.toISOString(),
          },
        },
      ]);
      await transaction.createChannels(rollbackServer.id, [
        {
          name: 'invalid-position',
          type: 'TEXT',
          position: 2_147_483_648,
          categoryId: null,
        },
      ]);
    }),
  );
  assert.equal(await prisma.server.count({ where: { ownerId: rollbackOwnerId } }), 0);
  assert.equal(await prisma.membership.count({ where: { userId: rollbackOwnerId } }), 0);
  assert.equal(await prisma.outboxEvent.count({ where: { id: rollbackEventId } }), 0);
});
