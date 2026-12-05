import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { ConflictError, ForbiddenError } from '../../src/http/errors.js';
import { prisma } from '../../src/infra/database/prisma.js';
import { ChannelsRepository } from '../../src/modules/channels/channels.repository.js';
import { ChannelsService } from '../../src/modules/channels/channels.service.js';
import { MembershipsRepository } from '../../src/modules/memberships/memberships.repository.js';
import { MembershipsService } from '../../src/modules/memberships/memberships.service.js';
import { OwnershipRepository } from '../../src/modules/ownership/ownership.repository.js';
import { OwnershipService } from '../../src/modules/ownership/ownership.service.js';

test('leaving a server is atomic, idempotent and serializable against PostgreSQL', async (t) => {
  const serverIds: string[] = [];
  t.after(async () => {
    try {
      if (serverIds.length) {
        await prisma.channel.deleteMany({ where: { serverId: { in: serverIds } } });
        await prisma.server.deleteMany({ where: { id: { in: serverIds } } });
        for (const serverId of serverIds) {
          await prisma.outboxEvent.deleteMany({
            where: { payload: { path: ['serverId'], equals: serverId } },
          });
        }
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  await t.test(
    'successful leave cancels the recipient transfer, emits once and removes channel access',
    async () => {
      const ownerId = randomUUID();
      const memberId = randomUUID();
      const nextRecipientId = randomUUID();
      const server = await prisma.server.create({
        data: { name: 'Leave server integration', ownerId },
      });
      serverIds.push(server.id);
      const membership = await prisma.membership.create({
        data: { serverId: server.id, userId: memberId },
      });
      await prisma.membership.createMany({
        data: [
          { serverId: server.id, userId: ownerId },
          { serverId: server.id, userId: nextRecipientId },
        ],
      });
      const channel = await prisma.channel.create({
        data: { serverId: server.id, name: 'general', type: 'TEXT', position: 0 },
      });
      const transfer = await prisma.ownershipTransfer.create({
        data: { serverId: server.id, fromOwnerId: ownerId, toUserId: memberId },
      });

      const service = new MembershipsService(new MembershipsRepository(prisma));
      assert.deepEqual(await service.leave(server.id, memberId), {
        serverId: server.id,
        leftNow: true,
      });
      assert.deepEqual(await service.leave(server.id, memberId), {
        serverId: server.id,
        leftNow: false,
      });
      await assert.rejects(service.leave(server.id, ownerId), ConflictError);

      assert.equal(
        await prisma.membership.count({ where: { serverId: server.id, userId: memberId } }),
        0,
      );
      const cancelled = await prisma.ownershipTransfer.findUniqueOrThrow({
        where: { id: transfer.id },
      });
      assert.equal(cancelled.status, 'CANCELLED');
      assert.ok(cancelled.resolvedAt);

      const events = await prisma.outboxEvent.findMany({
        where: {
          type: 'membership.revoked',
          payload: { path: ['membershipId'], equals: membership.id },
        },
      });
      assert.equal(events.length, 1);
      assert.deepEqual(events[0]?.payload, {
        membershipId: membership.id,
        serverId: server.id,
        userId: memberId,
        revokedAt: events[0]?.occurredAt.toISOString(),
        reason: 'LEFT',
      });

      const [cancelledEvent, ...extra] = await prisma.outboxEvent.findMany({
        where: {
          type: 'ownership.transfer.cancelled',
          payload: { path: ['transferId'], equals: transfer.id },
        },
      });
      assert.equal(extra.length, 0);
      assert.deepEqual(cancelledEvent?.payload, {
        transferId: transfer.id,
        serverId: server.id,
        fromOwnerId: ownerId,
        toUserId: memberId,
        requestedAt: transfer.createdAt.toISOString(),
        resolvedAt: cancelledEvent?.occurredAt.toISOString(),
        reason: 'RECIPIENT_LEFT',
      });

      const channels = new ChannelsService(new ChannelsRepository(prisma));
      await assert.rejects(channels.list(server.id, memberId), ForbiddenError);
      assert.deepEqual(
        await channels.checkMembership({ channelId: channel.id, userId: memberId }),
        {
          allowed: false,
          serverId: server.id,
          channelType: channel.type,
          permissions: [],
          blockedWords: [],
        },
      );

      const replacement = await prisma.ownershipTransfer.create({
        data: {
          serverId: server.id,
          fromOwnerId: ownerId,
          toUserId: nextRecipientId,
        },
      });
      assert.equal(replacement.status, 'PENDING');
    },
  );

  await t.test(
    'outbox failure rolls back membership deletion and transfer cancellation',
    async () => {
      const ownerId = randomUUID();
      const memberId = randomUUID();
      const server = await prisma.server.create({ data: { name: 'Leave rollback', ownerId } });
      serverIds.push(server.id);
      await prisma.membership.create({ data: { serverId: server.id, userId: memberId } });
      const transfer = await prisma.ownershipTransfer.create({
        data: { serverId: server.id, fromOwnerId: ownerId, toUserId: memberId },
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
      const service = new MembershipsService(
        new MembershipsRepository(failingDb as unknown as PrismaClient),
      );

      await assert.rejects(service.leave(server.id, memberId), /outbox unavailable/);
      assert.equal(
        await prisma.membership.count({ where: { serverId: server.id, userId: memberId } }),
        1,
      );
      assert.deepEqual(
        await prisma.ownershipTransfer.findUnique({
          where: { id: transfer.id },
          select: { status: true, resolvedAt: true },
        }),
        { status: 'PENDING', resolvedAt: null },
      );
      assert.equal(
        await prisma.outboxEvent.count({
          where: { type: 'membership.revoked', payload: { path: ['serverId'], equals: server.id } },
        }),
        0,
      );
    },
  );

  await t.test('two concurrent leaves produce true/false and exactly one event', async () => {
    const ownerId = randomUUID();
    const memberId = randomUUID();
    const server = await prisma.server.create({ data: { name: 'Concurrent leave', ownerId } });
    serverIds.push(server.id);
    const membership = await prisma.membership.create({
      data: { serverId: server.id, userId: memberId },
    });
    const service = new MembershipsService(new MembershipsRepository(prisma));

    const results = await Promise.all([
      service.leave(server.id, memberId),
      service.leave(server.id, memberId),
    ]);
    assert.deepEqual(results.map((result) => result.leftNow).sort(), [false, true]);
    assert.equal(
      await prisma.outboxEvent.count({
        where: {
          type: 'membership.revoked',
          payload: { path: ['membershipId'], equals: membership.id },
        },
      }),
      1,
    );
  });

  await t.test('concurrent leave and acceptance preserve owner membership', async () => {
    const ownerId = randomUUID();
    const recipientId = randomUUID();
    const server = await prisma.server.create({ data: { name: 'Leave accept race', ownerId } });
    serverIds.push(server.id);
    await prisma.membership.createMany({
      data: [
        { serverId: server.id, userId: ownerId },
        { serverId: server.id, userId: recipientId },
      ],
    });
    const transfer = await prisma.ownershipTransfer.create({
      data: { serverId: server.id, fromOwnerId: ownerId, toUserId: recipientId },
    });
    const memberships = new MembershipsService(new MembershipsRepository(prisma));
    const ownership = new OwnershipService(new OwnershipRepository(prisma));

    const [leaveResult, acceptResult] = await Promise.allSettled([
      memberships.leave(server.id, recipientId),
      ownership.accept(server.id, transfer.id, recipientId),
    ]);
    assert.equal(
      [leaveResult, acceptResult].filter((result) => result.status === 'fulfilled').length,
      1,
    );
    const loser = [leaveResult, acceptResult].find((result) => result.status === 'rejected');
    assert.ok(loser && loser.reason instanceof ConflictError);

    const finalServer = await prisma.server.findUniqueOrThrow({ where: { id: server.id } });
    const finalTransfer = await prisma.ownershipTransfer.findUniqueOrThrow({
      where: { id: transfer.id },
    });
    const recipientMemberships = await prisma.membership.count({
      where: { serverId: server.id, userId: recipientId },
    });
    const revokedEvents = await prisma.outboxEvent.count({
      where: { type: 'membership.revoked', payload: { path: ['serverId'], equals: server.id } },
    });
    const transferredEvents = await prisma.outboxEvent.count({
      where: { type: 'ownership.transferred', payload: { path: ['serverId'], equals: server.id } },
    });

    if (leaveResult.status === 'fulfilled') {
      assert.equal(leaveResult.value.leftNow, true);
      assert.equal(finalServer.ownerId, ownerId);
      assert.equal(finalTransfer.status, 'CANCELLED');
      assert.equal(recipientMemberships, 0);
      assert.equal(revokedEvents, 1);
      assert.equal(transferredEvents, 0);
    } else {
      assert.equal(finalServer.ownerId, recipientId);
      assert.equal(finalTransfer.status, 'ACCEPTED');
      assert.equal(recipientMemberships, 1);
      assert.equal(revokedEvents, 0);
      assert.equal(transferredEvents, 1);
    }
  });
});
