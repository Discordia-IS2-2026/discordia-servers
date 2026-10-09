import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { ConflictError, ForbiddenError } from '../../src/http/errors.js';
import { prisma } from '../../src/infra/database/prisma.js';
import { OwnershipRepository } from '../../src/modules/ownership/ownership.repository.js';
import { OwnershipService } from '../../src/modules/ownership/ownership.service.js';

test('ownership transfer resolution is serializable against PostgreSQL', async (t) => {
  const serverIds: string[] = [];
  t.after(async () => {
    try {
      if (serverIds.length) {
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

  const setup = async (name: string) => {
    const ownerId = randomUUID();
    const recipientId = randomUUID();
    const server = await prisma.server.create({ data: { name, ownerId } });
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
    return { ownerId, recipientId, serverId: server.id, transferId: transfer.id };
  };

  const ownership = new OwnershipService(new OwnershipRepository(prisma));

  await t.test('accepting after cancellation is rejected and keeps the owner', async () => {
    const { ownerId, recipientId, serverId, transferId } = await setup('Cancel then accept');

    await ownership.cancel(serverId, transferId, ownerId);
    await assert.rejects(ownership.accept(serverId, transferId, recipientId), ConflictError);

    const finalServer = await prisma.server.findUniqueOrThrow({ where: { id: serverId } });
    const finalTransfer = await prisma.ownershipTransfer.findUniqueOrThrow({
      where: { id: transferId },
    });
    const transferredEvents = await prisma.outboxEvent.count({
      where: { type: 'ownership.transferred', payload: { path: ['serverId'], equals: serverId } },
    });
    assert.equal(finalServer.ownerId, ownerId);
    assert.equal(finalTransfer.status, 'CANCELLED');
    assert.equal(transferredEvents, 0);
  });

  await t.test('concurrent cancel and accept resolve the transfer exactly once', async () => {
    const { ownerId, recipientId, serverId, transferId } = await setup('Cancel accept race');

    const [cancelResult, acceptResult] = await Promise.allSettled([
      ownership.cancel(serverId, transferId, ownerId),
      ownership.accept(serverId, transferId, recipientId),
    ]);
    assert.equal(
      [cancelResult, acceptResult].filter((result) => result.status === 'fulfilled').length,
      1,
    );
    const loser = [cancelResult, acceptResult].find((result) => result.status === 'rejected');
    // Si accept gana, cancel lo rechaza con 403 (el iniciador ya no es owner);
    // si cancel gana, accept lo rechaza con 409 (ya no está pendiente).
    assert.ok(loser);

    const finalServer = await prisma.server.findUniqueOrThrow({ where: { id: serverId } });
    const finalTransfer = await prisma.ownershipTransfer.findUniqueOrThrow({
      where: { id: transferId },
    });
    const transferredEvents = await prisma.outboxEvent.count({
      where: { type: 'ownership.transferred', payload: { path: ['serverId'], equals: serverId } },
    });

    if (cancelResult.status === 'fulfilled') {
      assert.ok(loser.reason instanceof ConflictError);
      assert.equal(finalServer.ownerId, ownerId);
      assert.equal(finalTransfer.status, 'CANCELLED');
      assert.equal(transferredEvents, 0);
    } else {
      assert.ok(loser.reason instanceof ForbiddenError);
      assert.equal(finalServer.ownerId, recipientId);
      assert.equal(finalTransfer.status, 'ACCEPTED');
      assert.equal(transferredEvents, 1);
    }
  });
});
