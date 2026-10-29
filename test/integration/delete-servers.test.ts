import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { prisma } from '../../src/infra/database/prisma.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { ServersRepository } from '../../src/modules/servers/servers.repository.js';
import { ServersService } from '../../src/modules/servers/servers.service.js';

test('server deletion is permanent, isolated and atomic against PostgreSQL', async (t) => {
  const ownerId = randomUUID();
  const memberId = randomUUID();
  const serverId = randomUUID();
  const otherId = randomUUID();
  const ids = [serverId, otherId];
  t.after(async () => {
    try {
      await prisma.channel.deleteMany({ where: { serverId: { in: ids } } });
      await prisma.category.deleteMany({ where: { serverId: { in: ids } } });
      await prisma.server.deleteMany({ where: { id: { in: ids } } });
      for (const id of ids)
        await prisma.outboxEvent.deleteMany({
          where: { payload: { path: ['serverId'], equals: id } },
        });
    } finally {
      await prisma.$disconnect();
    }
  });
  for (const id of ids) {
    await prisma.server.create({ data: { id, ownerId, name: 'Study' } });
    await prisma.membership.createMany({
      data: [
        { serverId: id, userId: ownerId },
        { serverId: id, userId: memberId },
      ],
    });
    const category = await prisma.category.create({
      data: { serverId: id, name: 'Topic', position: 0 },
    });
    await prisma.channel.createMany({
      data: [
        { serverId: id, name: 'text', type: 'TEXT', position: 0, categoryId: category.id },
        { serverId: id, name: 'voice', type: 'VOICE', position: 0, categoryId: null },
      ],
    });
    await prisma.invitation.create({
      data: { serverId: id, createdBy: ownerId, code: randomUUID() },
    });
  }
  const counts = async (id: string) =>
    Promise.all([
      prisma.server.count({ where: { id } }),
      prisma.channel.count({ where: { serverId: id } }),
      prisma.category.count({ where: { serverId: id } }),
      prisma.membership.count({ where: { serverId: id } }),
      prisma.invitation.count({ where: { serverId: id } }),
    ]);
  const service = new ServersService(new ServersRepository(prisma));
  for (const userId of [memberId, randomUUID()]) {
    await assert.rejects(service.delete(serverId, userId, 'Study'), { status: 403 });
  }
  for (const name of ['', 'study', ' Study ']) {
    await assert.rejects(service.delete(serverId, ownerId, name), { status: 400 });
  }
  assert.deepEqual(await counts(serverId), [1, 2, 1, 2, 1]);
  const channels = await prisma.channel.findMany({ where: { serverId }, orderBy: { id: 'asc' } });
  const failingDb = prisma.$extends({
    query: {
      outboxEvent: {
        async createMany() {
          throw new Error('outbox unavailable');
        },
      },
    },
  });
  const failingService = new ServersService(
    new ServersRepository(failingDb as unknown as PrismaClient),
  );
  await assert.rejects(failingService.delete(serverId, ownerId, 'Study'), /outbox unavailable/);
  assert.deepEqual(await counts(serverId), [1, 2, 1, 2, 1]);
  assert.equal(
    await prisma.outboxEvent.count({
      where: { payload: { path: ['serverId'], equals: serverId } },
    }),
    0,
  );
  const results = await Promise.allSettled([
    service.delete(serverId, ownerId, 'Study'),
    service.delete(serverId, ownerId, 'Study'),
  ]);
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
  const rejected = results.find((result) => result.status === 'rejected');
  assert.equal(rejected?.reason.status, 404);
  assert.deepEqual(await counts(serverId), [0, 0, 0, 0, 0]);
  assert.deepEqual(await counts(otherId), [1, 2, 1, 2, 1]);
  assert.deepEqual(await service.listForUser(memberId), {
    data: [
      { id: otherId, ownerId, name: 'Study', iconUrl: null, bannerUrl: null, status: 'active' },
    ],
  });
  const events = await prisma.outboxEvent.findMany({
    where: { type: 'server.deleted', payload: { path: ['serverId'], equals: serverId } },
  });
  assert.equal(events.length, 1);
  assert.equal(events[0]?.publishedAt, null);
  assert.deepEqual(events[0]?.payload, {
    serverId,
    deletedBy: ownerId,
    deletedAt: events[0]?.occurredAt.toISOString(),
  });
  const channelEvents = await prisma.outboxEvent.findMany({
    where: { type: 'channel.deleted', payload: { path: ['serverId'], equals: serverId } },
  });
  assert.equal(channelEvents.length, channels.length);
  assert.deepEqual(
    channelEvents.map((event) => (event.payload as { channelId: string }).channelId).sort(),
    channels.map(({ id }) => id),
  );
  for (const event of channelEvents) {
    assert.equal(event.publishedAt, null);
    assert.deepEqual(event.payload, {
      serverId,
      channelId: (event.payload as { channelId: string }).channelId,
      deletedBy: ownerId,
      deletedAt: events[0]?.occurredAt.toISOString(),
      channelCreatedAt: channels
        .find(({ id }) => id === (event.payload as { channelId: string }).channelId)
        ?.createdAt.toISOString(),
    });
  }
});
