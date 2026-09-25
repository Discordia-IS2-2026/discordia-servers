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

  const tx = {
    server: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        if (!serverExists || where.id !== serverId) return null;
        return { id: serverId, ownerId };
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
          return { id: randomUUID(), serverId, userId, joinedAt: new Date() };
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
    },
  };

  const db = {
    $transaction: async (work: (repository: typeof tx) => unknown) => work(tx),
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
