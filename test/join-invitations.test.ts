import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { assertProblemDetails } from './helpers/problem-details.js';

process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';
process.env.RABBITMQ_URL ??= 'amqp://localhost';
const { createApp } = await import('../src/app.js');

const code = 'a'.repeat(32);
const serverId = '11111111-1111-4111-8111-111111111111';
const userId = '22222222-2222-4222-8222-222222222222';
const otherUserId = '33333333-3333-4333-8333-333333333333';
const invitationId = '44444444-4444-4444-8444-444444444444';
const joinedAt = new Date('2026-09-18T12:00:00.000Z');

test('POST invitation join HTTP contract', async (t) => {
  let uses = 0;
  let membership: { id: string; serverId: string; userId: string; joinedAt: Date } | null = null;
  let bannedUser: string | null = null;
  let transactionCalls = 0;
  const outboxEvents: Array<{ type: string; payload: Record<string, unknown> }> = [];
  const invitation = {
    id: invitationId,
    serverId,
    code,
    createdBy: userId,
    expiresAt: null,
    maxUses: 1 as number | null,
    uses,
    revokedAt: null as Date | null,
    createdAt: joinedAt,
  };
  const tx = {
    membership: {
      findUnique: async ({ where }: { where: { serverId_userId: { userId: string } } }) =>
        membership?.userId === where.serverId_userId.userId ? membership : null,
      createMany: async ({ data }: { data: { serverId: string; userId: string } }) => {
        if (membership) return { count: 0 };
        membership = {
          id: '55555555-5555-4555-8555-555555555555',
          serverId: data.serverId,
          userId: data.userId,
          joinedAt,
        };
        return { count: 1 };
      },
      findUniqueOrThrow: async () => {
        assert.ok(membership);
        return membership;
      },
    },
    invitation: {
      findUnique: async () => ({ ...invitation, uses }),
      update: async () => {
        uses++;
        return { ...invitation, uses };
      },
    },
    outboxEvent: {
      createMany: async ({ data }: { data: typeof outboxEvents }) => {
        outboxEvents.push(...structuredClone(data));
        return { count: data.length };
      },
    },
  };
  const db = {
    $transaction: async (work: (transaction: typeof tx) => unknown) => {
      transactionCalls++;
      return work(tx);
    },
  } as unknown as PrismaClient;
  const app = createApp(db, {
    banChecker: { isBanned: async (candidate) => candidate === bannedUser },
  });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(
    () =>
      new Promise<void>((resolve, reject) =>
        app.close((error) => (error ? reject(error) : resolve())),
      ),
  );
  const path = `/invites/${code}/join`;
  const baseUrl = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const join = (candidate = userId, target = path, method = 'POST') =>
    fetch(baseUrl + target, { method, headers: { 'x-user-id': candidate } });

  const first = await join();
  assert.equal(first.status, 200);
  assert.deepEqual(await first.json(), { serverId, alreadyMember: false });
  assert.equal(uses, 1);
  assert.equal(outboxEvents.length, 1);
  assert.deepEqual(outboxEvents[0]?.payload, {
    membershipId: '55555555-5555-4555-8555-555555555555',
    serverId,
    userId,
    joinedAt: joinedAt.toISOString(),
  });

  invitation.revokedAt = joinedAt;
  const repeated = await join();
  assert.equal(repeated.status, 200);
  assert.deepEqual(await repeated.json(), { serverId, alreadyMember: true });
  assert.equal(uses, 1);
  assert.equal(outboxEvents.length, 1);

  bannedUser = otherUserId;
  await assertProblemDetails(await join(otherUserId), {
    status: 404,
    detail: 'invitation is invalid or unavailable',
    instance: path,
  });
  invitation.revokedAt = null;
  uses = 0;
  await assertProblemDetails(await join(otherUserId), {
    status: 403,
    detail: 'user is banned from this server',
    instance: path,
  });
  assert.equal(membership?.userId, userId);

  const beforeMalformed = transactionCalls;
  await assertProblemDetails(await join(userId, '/invites/invalid/join'), {
    status: 404,
    detail: 'invitation is invalid or unavailable',
    instance: '/invites/invalid/join',
  });
  assert.equal(transactionCalls, beforeMalformed);

  const wrongMethod = await join(userId, path, 'GET');
  await assertProblemDetails(wrongMethod, {
    status: 405,
    detail: 'method not allowed',
    instance: path,
  });
  assert.equal(wrongMethod.headers.get('allow'), 'POST');

  await assertProblemDetails(await fetch(baseUrl + path, { method: 'POST' }), {
    status: 401,
    instance: path,
  });
});
