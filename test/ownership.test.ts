import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { OwnershipTransfer, PrismaClient } from '../src/generated/prisma/client.js';
import { assertProblemDetails } from './helpers/problem-details.js';

process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';
process.env.RABBITMQ_URL ??= 'amqp://localhost';
const { createApp } = await import('../src/app.js');

test('POST /servers/{serverId}/ownership-transfers HTTP contract & business rules', async (t) => {
  const serverId = randomUUID();
  const ownerId = randomUUID();
  const memberId = randomUUID();
  const anotherMemberId = randomUUID();
  const outsiderId = randomUUID();

  const transfers: OwnershipTransfer[] = [];
  let serverExists = true;
  const outboxEvents: Array<{ type: string; payload: Record<string, unknown> }> = [];
  let currentServerOwnerId = ownerId;

  const tx = {
    server: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        if (!serverExists || where.id !== serverId) return null;
        return {
          id: serverId,
          ownerId: currentServerOwnerId,
          name: 'Test Server',
          iconUrl: 'http://icon.png',
        };
      },
      update: async ({ where, data }: { where: { id: string }; data: { ownerId: string } }) => {
        if (where.id === serverId) {
          currentServerOwnerId = data.ownerId;
        }
        return { id: serverId, ownerId: currentServerOwnerId };
      },
    },
    membership: {
      findUnique: async ({
        where,
      }: {
        where: { serverId_userId: { serverId: string; userId: string } };
      }) => {
        const { userId } = where.serverId_userId;
        if (([ownerId, memberId, anotherMemberId] as string[]).includes(userId)) {
          return { id: randomUUID() as string, serverId, userId, joinedAt: new Date() };
        }
        return null;
      },
    },
    ownershipTransfer: {
      findFirst: async ({ where }: { where: { serverId: string; status: string } }) => {
        return (
          transfers.find((t) => t.serverId === where.serverId && t.status === where.status) ?? null
        );
      },
      findUnique: async ({ where }: { where: { id: string } }) => {
        return transfers.find((t) => t.id === where.id) ?? null;
      },
      create: async ({
        data,
      }: {
        data: { serverId: string; fromOwnerId: string; toUserId: string; status: 'PENDING' };
      }) => {
        const transfer: OwnershipTransfer = {
          id: randomUUID(),
          serverId: data.serverId,
          fromOwnerId: data.fromOwnerId,
          toUserId: data.toUserId,
          status: 'PENDING',
          createdAt: new Date('2026-09-25T00:00:00.000Z'),
          resolvedAt: null,
        };
        transfers.push(transfer);
        return transfer;
      },
      update: async ({
        where,
        data,
      }: {
        where: { id: string };
        data: { status: 'ACCEPTED' | 'REJECTED' | 'CANCELLED'; resolvedAt: Date };
      }) => {
        const transfer = transfers.find((t) => t.id === where.id);
        if (transfer) {
          transfer.status = data.status;
          transfer.resolvedAt = data.resolvedAt;
        }
        return transfer!;
      },
    },
    outboxEvent: {
      createMany: async ({
        data,
      }: {
        data: Array<{ type: string; payload: Record<string, unknown> }>;
      }) => {
        outboxEvents.push(...data);
        return { count: data.length };
      },
    },
  };

  const db = {
    $transaction: async (work: (repository: typeof tx, outbox: typeof tx.outboxEvent) => unknown) =>
      work(tx, tx.outboxEvent),
    ownershipTransfer: {
      findMany: async ({
        where,
      }: {
        where: { status: string; OR: Array<{ fromOwnerId?: string; toUserId?: string }> };
      }) => {
        const userId = where.OR[0]?.fromOwnerId ?? where.OR[1]?.toUserId;
        return transfers
          .filter(
            (t) => t.status === where.status && (t.fromOwnerId === userId || t.toUserId === userId),
          )
          .map((t) => ({ ...t, server: { name: 'Test Server', iconUrl: 'http://icon.png' } }));
      },
    },
  } as unknown as PrismaClient;

  const app = createApp(db);
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');

  t.after(
    () =>
      new Promise<void>((resolve, reject) =>
        app.close((error) => (error ? reject(error) : resolve())),
      ),
  );

  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const path = `/servers/${serverId}/ownership-transfers`;

  const request = (
    method: string,
    body?: unknown,
    userHeader: string | null = ownerId,
    target = path,
  ) =>
    fetch(base + target, {
      method,
      headers: {
        ...(userHeader ? { 'x-user-id': userHeader } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  await t.test(
    'owner creates ownership transfer request to a member without modifying server owner',
    async () => {
      const res = await request('POST', { recipientId: memberId });
      assert.equal(res.status, 201);
      const body = await res.json();
      assert.equal(body.serverId, serverId);
      assert.equal(body.fromOwnerId, ownerId);
      assert.equal(body.toUserId, memberId);
      assert.equal(body.status, 'PENDING');
      assert.equal(body.resolvedAt, null);
      assert.equal(transfers.length, 1);
      // Solo al crearla de verdad: ownership.transfer.requested con la transferencia completa.
      assert.equal(outboxEvents.length, 1);
      assert.equal(outboxEvents[0]!.type, 'ownership.transfer.requested');
      assert.deepEqual(outboxEvents[0]!.payload, {
        transferId: body.id,
        serverId,
        fromOwnerId: ownerId,
        toUserId: memberId,
        requestedAt: '2026-09-25T00:00:00.000Z',
      });
    },
  );

  await t.test(
    'GET /ownership-transfers/me lists pending transfers for owner and recipient',
    async () => {
      for (const u of [ownerId, memberId]) {
        const res = await request('GET', undefined, u, '/ownership-transfers/me');
        assert.equal(res.status, 200);
        const body = await res.json();
        assert.equal(body.data.length, 1);
        assert.equal(body.data[0].id, transfers[0]!.id);
        assert.equal(body.data[0].serverName, 'Test Server');
      }
    },
  );

  await t.test(
    'repeating request to the same recipient returns 200 with existing transfer',
    async () => {
      const res = await request('POST', { recipientId: memberId });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.id, transfers[0]!.id);
      assert.equal(body.toUserId, memberId);
      assert.equal(transfers.length, 1);
      assert.equal(outboxEvents.length, 1, 'the idempotent 200 does not emit again');
    },
  );

  await t.test(
    'attempting transfer to a different recipient when one is pending returns 409',
    async () => {
      const res = await request('POST', { recipientId: anotherMemberId });
      assert.equal(res.status, 409);
      await assertProblemDetails(res, {
        status: 409,
        detail: 'another ownership transfer is already pending',
        instance: path,
      });
    },
  );

  await t.test('non-owner cannot initiate ownership transfer (403)', async () => {
    const res = await request('POST', { recipientId: anotherMemberId }, memberId);
    assert.equal(res.status, 403);
    await assertProblemDetails(res, {
      status: 403,
      detail: 'only the server owner can transfer ownership',
      instance: path,
    });
  });

  await t.test('transferring to oneself returns 400', async () => {
    const res = await request('POST', { recipientId: ownerId });
    assert.equal(res.status, 400);
    await assertProblemDetails(res, {
      status: 400,
      detail: 'recipientId must be different from the current owner',
      instance: path,
    });
  });

  await t.test('transferring to non-member returns 409', async () => {
    const res = await request('POST', { recipientId: outsiderId });
    assert.equal(res.status, 409);
    await assertProblemDetails(res, {
      status: 409,
      detail: 'recipient must be a current server member',
      instance: path,
    });
  });

  await t.test(
    'non-owner or non-recipient authorization checks for resolution endpoints',
    async () => {
      const transferId = transfers[0]!.id;
      const acceptTarget = `${path}/${transferId}/accept`;
      const rejectTarget = `${path}/${transferId}/reject`;
      const cancelTarget = `${path}/${transferId}/cancel`;

      // Accept by non-recipient -> 403
      const resAccept = await request('POST', undefined, ownerId, acceptTarget);
      assert.equal(resAccept.status, 403);

      // Reject by non-recipient -> 403
      const resReject = await request('POST', undefined, ownerId, rejectTarget);
      assert.equal(resReject.status, 403);

      // Cancel by non-owner -> 403
      const resCancel = await request('POST', undefined, memberId, cancelTarget);
      assert.equal(resCancel.status, 403);
    },
  );

  await t.test(
    'recipient accepts transfer: updates server owner, marks ACCEPTED and emits outbox event',
    async () => {
      const transferId = transfers[0]!.id;
      const acceptTarget = `${path}/${transferId}/accept`;

      const res = await request('POST', undefined, memberId, acceptTarget);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.status, 'ACCEPTED');
      assert.ok(body.resolvedAt);

      // Server owner updated
      assert.equal(currentServerOwnerId, memberId);

      // Outbox event appended (after the requested one)
      assert.equal(outboxEvents.length, 2);
      assert.equal(outboxEvents[1]!.type, 'ownership.transferred');
      assert.equal(outboxEvents[1]!.payload.previousOwnerId, ownerId);
      assert.equal(outboxEvents[1]!.payload.newOwnerId, memberId);
      assert.equal(outboxEvents[1]!.payload.requestedAt, '2026-09-25T00:00:00.000Z');
    },
  );

  await t.test(
    'repeating accept on an ACCEPTED transfer is idempotent (200) without extra outbox events',
    async () => {
      const transferId = transfers[0]!.id;
      const acceptTarget = `${path}/${transferId}/accept`;

      const res = await request('POST', undefined, memberId, acceptTarget);
      assert.equal(res.status, 200);
      assert.equal(outboxEvents.length, 2);
    },
  );

  await t.test('attempting to reject an ACCEPTED transfer returns 409 Conflict', async () => {
    const transferId = transfers[0]!.id;
    const rejectTarget = `${path}/${transferId}/reject`;

    const resReject = await request('POST', undefined, memberId, rejectTarget);
    assert.equal(resReject.status, 409);
  });

  await t.test(
    'cancelling an ACCEPTED transfer returns 403 (previous owner is no longer owner, and new owner is not initiator)',
    async () => {
      const transferId = transfers[0]!.id;
      const cancelTarget = `${path}/${transferId}/cancel`;

      // Previous owner is no longer current owner -> 403
      const resPreviousOwner = await request('POST', undefined, ownerId, cancelTarget);
      assert.equal(resPreviousOwner.status, 403);

      // New owner was not the initiator -> 403
      const resNewOwner = await request('POST', undefined, memberId, cancelTarget);
      assert.equal(resNewOwner.status, 403);
    },
  );

  await t.test(
    'rejecting and cancelling PENDING transfers work idempotently and release slot',
    async () => {
      // Reset server owner to ownerId for new tests
      currentServerOwnerId = ownerId;
      transfers.length = 0;
      outboxEvents.length = 0;

      // Create new transfer
      const resCreate = await request('POST', { recipientId: memberId });
      assert.equal(resCreate.status, 201);
      const newTransferId = (await resCreate.json()).id;

      // Reject transfer by member
      const resReject = await request(
        'POST',
        undefined,
        memberId,
        `${path}/${newTransferId}/reject`,
      );
      assert.equal(resReject.status, 200);
      const rejectedBody = await resReject.json();
      assert.equal(rejectedBody.status, 'REJECTED');
      assert.equal(currentServerOwnerId, ownerId); // owner unchanged
      // requested + rejected, sin ownership.transferred
      assert.deepEqual(
        outboxEvents.map((event) => event.type),
        ['ownership.transfer.requested', 'ownership.transfer.rejected'],
      );
      assert.deepEqual(outboxEvents[1]!.payload, {
        transferId: newTransferId,
        serverId,
        fromOwnerId: ownerId,
        toUserId: memberId,
        requestedAt: '2026-09-25T00:00:00.000Z',
        resolvedAt: rejectedBody.resolvedAt,
      });

      // Repeating reject -> 200
      const resRejectRepeat = await request(
        'POST',
        undefined,
        memberId,
        `${path}/${newTransferId}/reject`,
      );
      assert.equal(resRejectRepeat.status, 200);
      assert.equal(outboxEvents.length, 2, 'repeating the rejection does not emit again');

      // Owner attempting to cancel a REJECTED transfer returns 409 Conflict
      const resCancelRejected = await request(
        'POST',
        undefined,
        ownerId,
        `${path}/${newTransferId}/cancel`,
      );
      assert.equal(resCancelRejected.status, 409);

      // Create another transfer after reject freed the slot
      const resCreate2 = await request('POST', { recipientId: anotherMemberId });
      assert.equal(resCreate2.status, 201);
      const cancelTransferId = (await resCreate2.json()).id;

      // Cancel transfer by owner
      const resCancel = await request(
        'POST',
        undefined,
        ownerId,
        `${path}/${cancelTransferId}/cancel`,
      );
      assert.equal(resCancel.status, 200);
      const cancelledBody = await resCancel.json();
      assert.equal(cancelledBody.status, 'CANCELLED');
      assert.equal(currentServerOwnerId, ownerId);
      assert.equal(outboxEvents.length, 4);
      assert.equal(outboxEvents[3]!.type, 'ownership.transfer.cancelled');
      assert.deepEqual(outboxEvents[3]!.payload, {
        transferId: cancelTransferId,
        serverId,
        fromOwnerId: ownerId,
        toUserId: anotherMemberId,
        requestedAt: '2026-09-25T00:00:00.000Z',
        resolvedAt: cancelledBody.resolvedAt,
        reason: 'OWNER',
      });

      // Repeating cancel -> 200 for authorized initiator and current owner
      const resCancelRepeat = await request(
        'POST',
        undefined,
        ownerId,
        `${path}/${cancelTransferId}/cancel`,
      );
      assert.equal(resCancelRepeat.status, 200);
      assert.equal(outboxEvents.length, 4, 'repeating the cancellation does not emit again');

      // Subsequent user attempting to cancel a CANCELLED transfer returns 403
      const resCancelUnauthorized = await request(
        'POST',
        undefined,
        memberId,
        `${path}/${cancelTransferId}/cancel`,
      );
      assert.equal(resCancelUnauthorized.status, 403);
    },
  );

  await t.test(
    'accepting a CANCELLED transfer returns 409 and leaves the owner unchanged',
    async () => {
      currentServerOwnerId = ownerId;
      transfers.length = 0;
      outboxEvents.length = 0;

      const resCreate = await request('POST', { recipientId: memberId });
      assert.equal(resCreate.status, 201);
      const transferId = (await resCreate.json()).id;

      const resCancel = await request('POST', undefined, ownerId, `${path}/${transferId}/cancel`);
      assert.equal(resCancel.status, 200);
      assert.equal((await resCancel.json()).status, 'CANCELLED');

      const acceptTarget = `${path}/${transferId}/accept`;
      const resAccept = await request('POST', undefined, memberId, acceptTarget);
      assert.equal(resAccept.status, 409);
      await assertProblemDetails(resAccept, {
        status: 409,
        detail: 'ownership transfer is no longer pending',
        instance: acceptTarget,
      });

      assert.equal(currentServerOwnerId, ownerId);
      // requested + cancelled; la aceptación fallida no agrega ownership.transferred
      assert.deepEqual(
        outboxEvents.map((event) => event.type),
        ['ownership.transfer.requested', 'ownership.transfer.cancelled'],
      );
      assert.equal(transfers[0]!.status, 'CANCELLED');
    },
  );

  await t.test('non-existent server returns 404', async () => {
    serverExists = false;
    const res = await request('POST', { recipientId: memberId });
    assert.equal(res.status, 404);
    await assertProblemDetails(res, {
      status: 404,
      detail: 'server not found',
      instance: path,
    });
    serverExists = true;
  });

  await t.test('missing identity returns 401', async () => {
    const res = await request('POST', { recipientId: memberId }, null);
    assert.equal(res.status, 401);
  });

  await t.test('non-POST method returns 405 with Allow header', async () => {
    const res = await request('GET');
    assert.equal(res.status, 405);
    assert.equal(res.headers.get('allow'), 'POST');
  });
});
