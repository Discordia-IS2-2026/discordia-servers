import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { prisma } from '../../src/infra/database/prisma.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { ChannelsRepository } from '../../src/modules/channels/channels.repository.js';
import { ChannelsService } from '../../src/modules/channels/channels.service.js';

test('channel deletion rolls back the channel and position changes if outbox fails', async (t) => {
  const serverId = randomUUID();
  const ownerId = randomUUID();
  t.after(async () => {
    await prisma.channel.deleteMany({ where: { serverId } });
    await prisma.server.deleteMany({ where: { id: serverId } });
    await prisma.outboxEvent.deleteMany({
      where: { payload: { path: ['serverId'], equals: serverId } },
    });
    await prisma.$disconnect();
  });
  await prisma.server.create({ data: { id: serverId, ownerId, name: 'Deletion fixture' } });
  const first = await prisma.channel.create({
    data: { serverId, name: 'first', type: 'TEXT', position: 0 },
  });
  const second = await prisma.channel.create({
    data: { serverId, name: 'second', type: 'TEXT', position: 1 },
  });
  const failingDb = prisma.$extends({
    query: {
      outboxEvent: {
        async createMany() {
          throw new Error('outbox unavailable');
        },
      },
    },
  });
  const failingService = new ChannelsService(
    new ChannelsRepository(failingDb as unknown as PrismaClient),
  );
  await assert.rejects(failingService.delete(serverId, first.id, ownerId), /outbox unavailable/);
  assert.ok(await prisma.channel.findUnique({ where: { id: first.id } }));
  assert.equal((await prisma.channel.findUniqueOrThrow({ where: { id: second.id } })).position, 1);
  const service = new ChannelsService(new ChannelsRepository(prisma));
  await service.delete(serverId, first.id, ownerId);
  assert.equal(await prisma.channel.findUnique({ where: { id: first.id } }), null);
  assert.equal((await prisma.channel.findUniqueOrThrow({ where: { id: second.id } })).position, 0);
  const events = await prisma.outboxEvent.findMany({
    where: { type: 'channel.deleted', payload: { path: ['channelId'], equals: first.id } },
  });
  assert.equal(events.length, 1);
  assert.equal(events[0]?.publishedAt, null);
  assert.deepEqual(events[0]?.payload, {
    serverId,
    channelId: first.id,
    deletedBy: ownerId,
    deletedAt: events[0]?.occurredAt.toISOString(),
    channelCreatedAt: first.createdAt.toISOString(),
  });
});
