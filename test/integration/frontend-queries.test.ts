import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/infra/database/prisma.js';

test('frontend read endpoints against PostgreSQL', async (t) => {
  const userId = randomUUID();
  const otherUserId = randomUUID();
  const first = await prisma.server.create({
    data: { name: 'First membership', ownerId: userId },
  });
  const second = await prisma.server.create({
    data: {
      name: 'Second membership',
      ownerId: otherUserId,
      iconUrl: 'https://media.discordia.test/second.png',
    },
  });
  const foreign = await prisma.server.create({ data: { name: 'Foreign', ownerId: otherUserId } });
  await prisma.membership.createMany({
    data: [
      {
        serverId: second.id,
        userId,
        joinedAt: new Date('2026-09-17T12:00:01.000Z'),
      },
      {
        serverId: first.id,
        userId,
        joinedAt: new Date('2026-09-17T12:00:00.000Z'),
      },
      { serverId: foreign.id, userId: otherUserId },
    ],
  });
  const code = randomBytes(24).toString('base64url');
  const invitation = await prisma.invitation.create({
    data: {
      serverId: second.id,
      createdBy: otherUserId,
      code,
      maxUses: 2,
      uses: 1,
    },
  });
  const app = createApp();
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const baseUrl = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;

  t.after(async () => {
    try {
      if (app.listening) {
        await new Promise<void>((resolve, reject) =>
          app.close((error) => (error ? reject(error) : resolve())),
        );
      }
      await prisma.server.deleteMany({ where: { id: { in: [first.id, second.id, foreign.id] } } });
    } finally {
      await prisma.$disconnect();
    }
  });

  const outboxBefore = await prisma.outboxEvent.count({
    where: { payload: { path: ['serverId'], equals: second.id } },
  });
  const membershipsBefore = await prisma.membership.count({ where: { serverId: second.id } });
  const preview = await fetch(`${baseUrl}/invites/${code}`, {
    headers: { 'x-user-id': userId },
  });
  assert.equal(preview.status, 200);
  assert.deepEqual(await preview.json(), {
    serverId: second.id,
    serverName: second.name,
    serverIconUrl: second.iconUrl,
  });
  assert.equal(
    (await prisma.invitation.findUniqueOrThrow({ where: { id: invitation.id } })).uses,
    1,
  );
  assert.equal(
    await prisma.membership.count({ where: { serverId: second.id } }),
    membershipsBefore,
  );
  assert.equal(
    await prisma.outboxEvent.count({
      where: { payload: { path: ['serverId'], equals: second.id } },
    }),
    outboxBefore,
  );

  const list = await fetch(`${baseUrl}/servers/me`, { headers: { 'x-user-id': userId } });
  assert.equal(list.status, 200);
  assert.deepEqual(await list.json(), {
    data: [
      {
        id: first.id,
        name: first.name,
        iconUrl: null,
        bannerUrl: null,
        ownerId: first.ownerId,
        status: 'active',
      },
      {
        id: second.id,
        name: second.name,
        iconUrl: second.iconUrl,
        bannerUrl: null,
        ownerId: second.ownerId,
        status: 'active',
      },
    ],
  });

  const empty = await fetch(`${baseUrl}/servers/me`, {
    headers: { 'x-user-id': randomUUID() },
  });
  assert.deepEqual(await empty.json(), { data: [] });
});
