import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { prisma } from '../../src/infra/database/prisma.js';
import { ServersRepository } from '../../src/modules/servers/servers.repository.js';

const isPrismaCode = (expected: string) => (error: unknown) =>
  typeof error === 'object' && error !== null && 'code' in error && error.code === expected;

test('PostgreSQL enforces domain constraints and transactional rollback', async (t) => {
  const serverIds: string[] = [];
  const outboxIds: string[] = [];

  t.after(async () => {
    try {
      if (outboxIds.length) {
        await prisma.outboxEvent.deleteMany({ where: { id: { in: outboxIds } } });
      }
      if (serverIds.length) {
        await prisma.server.deleteMany({ where: { id: { in: serverIds } } });
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  await t.test('Membership(serverId, userId) is unique', async () => {
    const ownerId = randomUUID();
    const server = await prisma.server.create({ data: { name: 'Membership constraint', ownerId } });
    serverIds.push(server.id);
    await prisma.membership.create({ data: { serverId: server.id, userId: ownerId } });

    await assert.rejects(
      prisma.membership.create({ data: { serverId: server.id, userId: ownerId } }),
      isPrismaCode('P2002'),
    );
    assert.equal(
      await prisma.membership.count({ where: { serverId: server.id, userId: ownerId } }),
      1,
    );
  });

  await t.test('Invitation.code is unique', async () => {
    const ownerId = randomUUID();
    const server = await prisma.server.create({ data: { name: 'Invitation constraint', ownerId } });
    serverIds.push(server.id);
    const code = randomUUID();
    await prisma.invitation.create({ data: { serverId: server.id, createdBy: ownerId, code } });

    await assert.rejects(
      prisma.invitation.create({ data: { serverId: server.id, createdBy: ownerId, code } }),
      isPrismaCode('P2002'),
    );
    assert.equal(await prisma.invitation.count({ where: { code } }), 1);
  });

  await t.test(
    'OwnershipTransfer partial unique index allows only 1 PENDING per server',
    async () => {
      const ownerId = randomUUID();
      const recipient1 = randomUUID();
      const recipient2 = randomUUID();
      const server = await prisma.server.create({
        data: { name: 'Ownership transfer constraint', ownerId },
      });
      serverIds.push(server.id);

      await prisma.ownershipTransfer.create({
        data: {
          serverId: server.id,
          fromOwnerId: ownerId,
          toUserId: recipient1,
          status: 'PENDING',
        },
      });

      await assert.rejects(
        prisma.ownershipTransfer.create({
          data: {
            serverId: server.id,
            fromOwnerId: ownerId,
            toUserId: recipient2,
            status: 'PENDING',
          },
        }),
        isPrismaCode('P2002'),
      );

      assert.equal(
        await prisma.ownershipTransfer.count({ where: { serverId: server.id, status: 'PENDING' } }),
        1,
      );
    },
  );

  await t.test(
    'OwnershipTransfer acceptance updates owner, sets ACCEPTED, appends outbox and retains memberships in PostgreSQL',
    async () => {
      const ownerId = randomUUID();
      const recipientId = randomUUID();

      const server = await prisma.server.create({
        data: { name: 'Accept Transfer DB Test', ownerId },
      });
      serverIds.push(server.id);

      await prisma.membership.createMany({
        data: [
          { serverId: server.id, userId: ownerId },
          { serverId: server.id, userId: recipientId },
        ],
      });

      const transfer = await prisma.ownershipTransfer.create({
        data: {
          serverId: server.id,
          fromOwnerId: ownerId,
          toUserId: recipientId,
          status: 'PENDING',
        },
      });

      const { OwnershipService } = await import('../../src/modules/ownership/ownership.service.js');
      const { OwnershipRepository } =
        await import('../../src/modules/ownership/ownership.repository.js');

      const service = new OwnershipService(new OwnershipRepository(prisma));

      const accepted = await service.accept(server.id, transfer.id, recipientId);

      assert.equal(accepted.status, 'ACCEPTED');
      assert.ok(accepted.resolvedAt);

      const updatedServer = await prisma.server.findUnique({ where: { id: server.id } });
      assert.equal(updatedServer?.ownerId, recipientId);

      const ownerMemberships = await prisma.membership.count({
        where: { serverId: server.id, userId: { in: [ownerId, recipientId] } },
      });
      assert.equal(ownerMemberships, 2);

      const events = await prisma.outboxEvent.findMany({
        where: { type: 'ownership.transferred' },
      });
      const event = events.find(
        (e) => (e.payload as Record<string, unknown>).transferId === transfer.id,
      );
      assert.ok(event);
      if (event) outboxIds.push(event.id);
    },
  );

  await t.test(
    'concurrent accept and reject race condition: exactly one prevails, loser receives 409 Conflict',
    async () => {
      const ownerId = randomUUID();
      const recipientId = randomUUID();

      const server = await prisma.server.create({
        data: { name: 'Accept Reject Race Test', ownerId },
      });
      serverIds.push(server.id);

      await prisma.membership.createMany({
        data: [
          { serverId: server.id, userId: ownerId },
          { serverId: server.id, userId: recipientId },
        ],
      });

      const transfer = await prisma.ownershipTransfer.create({
        data: {
          serverId: server.id,
          fromOwnerId: ownerId,
          toUserId: recipientId,
          status: 'PENDING',
        },
      });

      const { OwnershipService } = await import('../../src/modules/ownership/ownership.service.js');
      const { OwnershipRepository } =
        await import('../../src/modules/ownership/ownership.repository.js');
      const { ConflictError } = await import('../../src/http/errors.js');

      const service = new OwnershipService(new OwnershipRepository(prisma));

      const [acceptResult, rejectResult] = await Promise.allSettled([
        service.accept(server.id, transfer.id, recipientId),
        service.reject(server.id, transfer.id, recipientId),
      ]);

      const fulfilled = [acceptResult, rejectResult].filter((r) => r.status === 'fulfilled');
      const rejected = [acceptResult, rejectResult].filter((r) => r.status === 'rejected');

      assert.equal(fulfilled.length, 1);
      assert.equal(rejected.length, 1);

      const rejectedError = (rejected[0] as PromiseRejectedResult).reason;
      assert.ok(
        rejectedError instanceof ConflictError,
        `Expected ConflictError, got: ${rejectedError}`,
      );

      const finalTransfer = await prisma.ownershipTransfer.findUnique({
        where: { id: transfer.id },
      });
      assert.ok(finalTransfer);

      const finalServer = await prisma.server.findUnique({
        where: { id: server.id },
      });
      assert.ok(finalServer);

      const outboxEvents = await prisma.outboxEvent.findMany({
        where: { type: 'ownership.transferred' },
      });
      const transferEvents = outboxEvents.filter(
        (e) => (e.payload as Record<string, unknown>).transferId === transfer.id,
      );

      if (acceptResult.status === 'fulfilled') {
        assert.equal(finalTransfer.status, 'ACCEPTED');
        assert.equal(finalServer.ownerId, recipientId);
        assert.equal(transferEvents.length, 1);
        outboxIds.push(transferEvents[0]!.id);
      } else {
        assert.equal(finalTransfer.status, 'REJECTED');
        assert.equal(finalServer.ownerId, ownerId);
        assert.equal(transferEvents.length, 0);
      }
    },
  );

  await t.test('Server.name rejects more than 100 characters in PostgreSQL itself', async () => {
    const id = randomUUID();
    await assert.rejects(
      prisma.server.create({ data: { id, name: 's'.repeat(101), ownerId: randomUUID() } }),
    );
    assert.equal(await prisma.server.count({ where: { id } }), 0);
  });

  await t.test(
    'a real outbox constraint failure rolls back preceding business writes',
    async () => {
      const duplicateEventId = randomUUID();
      outboxIds.push(duplicateEventId);
      await prisma.outboxEvent.create({
        data: {
          id: duplicateEventId,
          type: 'test.existing',
          payload: {},
          occurredAt: new Date(),
        },
      });
      const ownerId = randomUUID();
      const repository = new ServersRepository(prisma);

      await assert.rejects(
        repository.transaction(async (transaction, outbox) => {
          const server = await transaction.createServer('Outbox rollback', ownerId, null);
          await transaction.createMembership(server.id, ownerId);
          await outbox.append([
            {
              eventId: duplicateEventId,
              type: 'server.created',
              occurredAt: server.createdAt,
              payload: { serverId: server.id },
            },
          ]);
        }),
        isPrismaCode('P2002'),
      );

      assert.equal(await prisma.server.count({ where: { ownerId } }), 0);
      assert.equal(await prisma.membership.count({ where: { userId: ownerId } }), 0);
      assert.equal(await prisma.outboxEvent.count({ where: { id: duplicateEventId } }), 1);
    },
  );
});
