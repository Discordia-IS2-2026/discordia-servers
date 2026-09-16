import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/infra/database/prisma.js';
import { ServersRepository } from '../../src/modules/servers/servers.repository.js';

test('server creation against PostgreSQL', async (t) => {
  const ownerId = randomUUID();
  const fixture: { serverId?: string } = {};
  const app = createApp();
  t.after(async () => {
    try {
      if (app.listening) {
        await new Promise<void>((resolve, reject) =>
          app.close((error) => (error ? reject(error) : resolve())),
        );
      }
      if (fixture.serverId) {
        await prisma.channel.deleteMany({ where: { serverId: fixture.serverId } });
        await prisma.server.delete({ where: { id: fixture.serverId } });
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const baseUrl = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const response = await fetch(`${baseUrl}/servers`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-user-id': ownerId },
    body: JSON.stringify({ name: ' Integration server ' }),
  });
  const body = await response.json();
  assert.equal(response.status, 201, JSON.stringify(body));
  fixture.serverId = body.id;

  const server = await prisma.server.findUniqueOrThrow({ where: { id: fixture.serverId } });
  assert.equal(server.name, 'Integration server');
  assert.equal(server.ownerId, ownerId);
  const memberships = await prisma.membership.findMany({
    where: { serverId: fixture.serverId },
  });
  assert.equal(memberships.length, 1);
  assert.equal(memberships[0]?.serverId, fixture.serverId);
  assert.equal(memberships[0]?.userId, ownerId);
  assert.deepEqual(
    (
      await prisma.channel.findMany({
        where: { serverId: fixture.serverId },
        orderBy: { position: 'asc' },
      })
    ).map(({ name, type, position, categoryId }) => ({ name, type, position, categoryId })),
    [
      { name: 'general', type: 'TEXT', position: 0, categoryId: null },
      { name: 'general-voice', type: 'VOICE', position: 1, categoryId: null },
    ],
  );

  const rollbackOwnerId = randomUUID();
  const repository = new ServersRepository(prisma);
  await assert.rejects(
    repository.createWithOwnerAndChannels({
      name: 'Atomic rollback fixture',
      ownerId: rollbackOwnerId,
      channels: [
        {
          name: 'invalid-position',
          type: 'TEXT',
          position: 2_147_483_648,
          categoryId: null,
        },
      ],
    }),
  );
  assert.equal(await prisma.server.count({ where: { ownerId: rollbackOwnerId } }), 0);
  assert.equal(await prisma.membership.count({ where: { userId: rollbackOwnerId } }), 0);
});
