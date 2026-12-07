import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { assertProblemDetails } from './helpers/problem-details.js';

process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';
process.env.RABBITMQ_URL ??= 'amqp://localhost';
const { createApp } = await import('../src/app.js');

test('GET /servers/{serverId}/members HTTP contract', async (t) => {
  const serverId = randomUUID();
  const ownerId = randomUUID();
  const memberId = randomUUID();
  const joinedAt = new Date('2026-09-25T00:00:00.000Z');
  let serverExists = true;
  let rows = [
    { id: randomUUID(), userId: ownerId, joinedAt },
    { id: randomUUID(), userId: memberId, joinedAt: new Date(joinedAt.getTime() + 1) },
  ];
  const authorizedMembers = new Set([memberId]);
  const membershipQueries: unknown[] = [];
  const db = {
    memberTimeout: { findMany: async () => [] },
    server: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        serverExists && where.id === serverId ? { id: serverId, ownerId } : null,
    },
    membership: {
      findUnique: async ({
        where,
      }: {
        where: { serverId_userId: { serverId: string; userId: string } };
      }) => {
        const identity = where.serverId_userId;
        if (identity.serverId !== serverId || !authorizedMembers.has(identity.userId)) return null;
        return { id: randomUUID(), serverId, userId: identity.userId };
      },
      findMany: async (query: unknown) => {
        membershipQueries.push(query);
        return rows;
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
  const path = `/servers/${serverId}/members`;
  const request = (target = path, userId: string | null = ownerId, method = 'GET') =>
    fetch(base + target, { method, headers: userId ? { 'x-user-id': userId } : {} });

  await t.test('owner receives membership identifiers and the default page', async () => {
    const response = await request();
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      data: rows.map((row) => ({
        membershipId: row.id,
        userId: row.userId,
        joinedAt: row.joinedAt.toISOString(),
        timedOutUntil: null,
      })),
      nextCursor: null,
    });
    assert.deepEqual(membershipQueries.at(-1), {
      where: { serverId },
      orderBy: [{ joinedAt: 'asc' }, { id: 'asc' }],
      take: 51,
      select: { id: true, userId: true, joinedAt: true },
    });

    rows = [];
    assert.deepEqual(await (await request()).json(), { data: [], nextCursor: null });
  });

  await t.test('server members may list and authenticated outsiders receive 403', async () => {
    assert.equal((await request(path, memberId)).status, 200);

    const response = await request(path, randomUUID());
    await assertProblemDetails(response, {
      status: 403,
      detail: 'only server members can view members',
      instance: path,
    });
  });

  await t.test('missing server and identity use Problem Details', async () => {
    await assertProblemDetails(await request(path, null), { status: 401, instance: path });
    serverExists = false;
    await assertProblemDetails(await request(), {
      status: 404,
      detail: 'server not found',
      instance: path,
    });
    serverExists = true;
  });

  await t.test('invalid UUID, limit, cursor and unknown query fields return 400', async () => {
    for (const target of [
      '/servers/not-a-uuid/members',
      `${path}?limit=0`,
      `${path}?limit=101`,
      `${path}?limit=1&limit=2`,
      `${path}?cursor=not-an-opaque-cursor`,
      `${path}?extra=value`,
    ]) {
      await assertProblemDetails(await request(target), {
        status: 400,
        instance: target.split('?')[0],
      });
    }
  });

  await t.test('wrong methods return 405 with Allow GET', async () => {
    const response = await request(path, ownerId, 'POST');
    await assertProblemDetails(response, {
      status: 405,
      detail: 'method not allowed',
      instance: path,
    });
    assert.equal(response.headers.get('allow'), 'GET');
  });
});
