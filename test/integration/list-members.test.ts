import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/infra/database/prisma.js';

test('member listing uses a stable PostgreSQL cursor and has no side effects', async (t) => {
  const ownerId = randomUUID();
  const server = await prisma.server.create({ data: { name: 'Paginated members', ownerId } });
  const tiedJoinedAt = new Date('2026-09-25T12:00:00.000Z');
  const memberships = [
    { id: randomUUID(), serverId: server.id, userId: ownerId, joinedAt: tiedJoinedAt },
    { id: randomUUID(), serverId: server.id, userId: randomUUID(), joinedAt: tiedJoinedAt },
    { id: randomUUID(), serverId: server.id, userId: randomUUID(), joinedAt: tiedJoinedAt },
    {
      id: randomUUID(),
      serverId: server.id,
      userId: randomUUID(),
      joinedAt: new Date(tiedJoinedAt.getTime() + 1),
    },
  ];
  await prisma.membership.createMany({ data: memberships });

  const expected = [...memberships].sort(
    (first, second) =>
      first.joinedAt.getTime() - second.joinedAt.getTime() || first.id.localeCompare(second.id),
  );
  const membershipsBefore = await prisma.membership.findMany({
    where: { serverId: server.id },
    orderBy: [{ joinedAt: 'asc' }, { id: 'asc' }],
  });
  const outboxBefore = await prisma.outboxEvent.count({
    where: { payload: { path: ['serverId'], equals: server.id } },
  });

  const app = createApp();
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  t.after(async () => {
    try {
      if (app.listening) {
        await new Promise<void>((resolve, reject) =>
          app.close((error) => (error ? reject(error) : resolve())),
        );
      }
      await prisma.server.delete({ where: { id: server.id } });
    } finally {
      await prisma.$disconnect();
    }
  });

  const firstResponse = await fetch(`${base}/servers/${server.id}/members?limit=2`, {
    headers: { 'x-user-id': ownerId },
  });
  assert.equal(firstResponse.status, 200);
  const first = (await firstResponse.json()) as {
    data: Array<{ membershipId: string; userId: string; joinedAt: string }>;
    nextCursor: string | null;
  };
  assert.deepEqual(
    first.data.map(({ membershipId }) => membershipId),
    expected.slice(0, 2).map(({ id }) => id),
  );
  assert.equal(typeof first.nextCursor, 'string');

  const secondResponse = await fetch(
    `${base}/servers/${server.id}/members?limit=2&cursor=${encodeURIComponent(first.nextCursor!)}`,
    { headers: { 'x-user-id': ownerId } },
  );
  assert.equal(secondResponse.status, 200);
  const second = (await secondResponse.json()) as typeof first;
  assert.deepEqual(
    second.data.map(({ membershipId }) => membershipId),
    expected.slice(2).map(({ id }) => id),
  );
  assert.equal(second.nextCursor, null);
  assert.deepEqual(
    [...first.data, ...second.data].map(({ membershipId }) => membershipId),
    expected.map(({ id }) => id),
  );

  assert.deepEqual(
    await prisma.membership.findMany({
      where: { serverId: server.id },
      orderBy: [{ joinedAt: 'asc' }, { id: 'asc' }],
    }),
    membershipsBefore,
  );
  assert.equal(
    await prisma.outboxEvent.count({
      where: { payload: { path: ['serverId'], equals: server.id } },
    }),
    outboxBefore,
  );
});
