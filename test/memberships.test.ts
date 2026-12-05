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

test('DELETE /servers/{serverId}/members/me contract and business rules', async (t) => {
  const serverId = randomUUID();
  const ownerId = randomUUID();
  const memberId = randomUUID();
  const membershipId = randomUUID();
  let serverExists = true;
  const memberships = new Map([[memberId, { id: membershipId, serverId, userId: memberId }]]);
  const transfer: OwnershipTransfer = {
    id: randomUUID(),
    serverId,
    fromOwnerId: ownerId,
    toUserId: memberId,
    status: 'PENDING',
    createdAt: new Date(),
    resolvedAt: null,
  };
  const outboxEvents: Array<{
    id: string;
    type: string;
    payload: Record<string, unknown>;
    occurredAt: Date;
  }> = [];

  const tx = {
    server: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        serverExists && where.id === serverId ? { id: serverId, ownerId } : null,
    },
    membership: {
      findUnique: async ({
        where,
      }: {
        where: { serverId_userId: { serverId: string; userId: string } };
      }) => memberships.get(where.serverId_userId.userId) ?? null,
      deleteMany: async ({ where }: { where: { id: string } }) => {
        const current = memberships.get(memberId);
        if (!current || current.id !== where.id) return { count: 0 };
        memberships.delete(memberId);
        return { count: 1 };
      },
    },
    ownershipTransfer: {
      updateManyAndReturn: async ({
        where,
        data,
      }: {
        where: { serverId: string; toUserId: string; status: string };
        data: { status: 'CANCELLED'; resolvedAt: Date };
      }) => {
        if (
          transfer.serverId !== where.serverId ||
          transfer.toUserId !== where.toUserId ||
          transfer.status !== where.status
        ) {
          return [];
        }
        transfer.status = data.status;
        transfer.resolvedAt = data.resolvedAt;
        return [{ ...transfer }];
      },
    },
    outboxEvent: {
      createMany: async ({ data }: { data: typeof outboxEvents }) => {
        outboxEvents.push(...data);
        return { count: data.length };
      },
    },
  };
  const db = {
    $transaction: async (work: (transaction: typeof tx) => unknown) => work(tx),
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
  const path = `/servers/${serverId}/members/me`;
  const request = (method: string, userId: string | null = memberId, target = path) =>
    fetch(base + target, {
      method,
      headers: userId ? { 'x-user-id': userId } : {},
    });

  await t.test(
    'member leaves once, pending transfer is cancelled and retry is idempotent',
    async () => {
      const first = await request('DELETE');
      assert.equal(first.status, 200);
      assert.deepEqual(await first.json(), { serverId, leftNow: true });
      assert.equal(memberships.has(memberId), false);
      assert.equal(transfer.status, 'CANCELLED');
      assert.ok(transfer.resolvedAt);
      assert.equal(outboxEvents.length, 2);
      assert.equal(outboxEvents[0]?.type, 'membership.revoked');
      assert.deepEqual(outboxEvents[0]?.payload, {
        membershipId,
        serverId,
        userId: memberId,
        revokedAt: outboxEvents[0]?.occurredAt.toISOString(),
        reason: 'LEFT',
      });
      // La transferencia cancelada, en la misma transacción.
      assert.equal(outboxEvents[1]?.type, 'ownership.transfer.cancelled');
      assert.deepEqual(outboxEvents[1]?.payload, {
        transferId: transfer.id,
        serverId,
        fromOwnerId: ownerId,
        toUserId: memberId,
        requestedAt: transfer.createdAt.toISOString(),
        resolvedAt: transfer.resolvedAt?.toISOString(),
        reason: 'RECIPIENT_LEFT',
      });

      const repeated = await request('DELETE');
      assert.equal(repeated.status, 200);
      assert.deepEqual(await repeated.json(), { serverId, leftNow: false });
      assert.equal(outboxEvents.length, 2);
    },
  );

  await t.test('owner receives Problem Details 409', async () => {
    const response = await request('DELETE', ownerId);
    await assertProblemDetails(response, {
      status: 409,
      detail: 'the server owner must transfer ownership or delete the server before leaving',
      instance: path,
    });
  });

  await t.test('missing server receives 404', async () => {
    serverExists = false;
    const response = await request('DELETE');
    await assertProblemDetails(response, {
      status: 404,
      detail: 'server not found',
      instance: path,
    });
    serverExists = true;
  });

  await t.test('UUID, identity and method validation use shared HTTP handling', async () => {
    const invalidUuid = await request('DELETE', memberId, '/servers/not-a-uuid/members/me');
    assert.equal(invalidUuid.status, 400);

    const missingIdentity = await request('DELETE', null);
    assert.equal(missingIdentity.status, 401);

    const wrongMethod = await request('POST');
    assert.equal(wrongMethod.status, 405);
    assert.equal(wrongMethod.headers.get('allow'), 'DELETE');
  });
});
