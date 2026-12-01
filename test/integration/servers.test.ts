import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/infra/database/prisma.js';
import { SERVER_NAME_MAX_LENGTH } from '../../src/modules/servers/servers.constants.js';
import { ServersRepository } from '../../src/modules/servers/servers.repository.js';
import { mediaUrl } from '../helpers/media.js';

test('server creation against PostgreSQL', async (t) => {
  const ownerId = randomUUID();
  const fixture: { serverId?: string; serverIds: string[]; outboxEventIds: string[] } = {
    serverIds: [],
    outboxEventIds: [],
  };
  const app = createApp();
  t.after(async () => {
    try {
      if (app.listening) {
        await new Promise<void>((resolve, reject) =>
          app.close((error) => (error ? reject(error) : resolve())),
        );
      }
      if (fixture.outboxEventIds.length) {
        await prisma.outboxEvent.deleteMany({ where: { id: { in: fixture.outboxEventIds } } });
      }
      if (fixture.serverIds.length) {
        await prisma.channel.deleteMany({ where: { serverId: { in: fixture.serverIds } } });
        await prisma.server.deleteMany({ where: { id: { in: fixture.serverIds } } });
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const baseUrl = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const request = (body: unknown, userId = ownerId) =>
    fetch(`${baseUrl}/servers`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-user-id': userId },
      body: JSON.stringify(body),
    });
  const response = await request({ name: ' Integration server ' });
  const body = await response.json();
  assert.equal(response.status, 201, JSON.stringify(body));
  fixture.serverId = body.id;
  fixture.serverIds.push(body.id);
  assert.equal(body.iconUrl, null);

  const server = await prisma.server.findUniqueOrThrow({ where: { id: fixture.serverId } });
  assert.equal(server.name, 'Integration server');
  assert.equal(server.iconUrl, null);
  assert.equal(server.ownerId, ownerId);
  const memberships = await prisma.membership.findMany({
    where: { serverId: fixture.serverId },
  });
  assert.equal(memberships.length, 1);
  assert.equal(memberships[0]?.serverId, fixture.serverId);
  assert.equal(memberships[0]?.userId, ownerId);
  const join = await prisma.membershipJoin.findUnique({ where: { id: memberships[0]!.id } });
  assert.equal(join?.serverId, fixture.serverId);
  assert.equal(join?.userId, ownerId);
  assert.equal(join?.joinedAt.toISOString(), memberships[0]?.joinedAt.toISOString());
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

  const outboxEvents = await prisma.outboxEvent.findMany({
    where: { payload: { path: ['serverId'], equals: fixture.serverId } },
    orderBy: { type: 'asc' },
  });
  fixture.outboxEventIds.push(...outboxEvents.map((event) => event.id));
  assert.deepEqual(
    outboxEvents.map((event) => event.type),
    ['membership.added', 'server.created'],
  );
  assert.equal(new Set(outboxEvents.map((event) => event.id)).size, 2);
  for (const event of outboxEvents) {
    assert.match(event.id, /^[0-9a-f-]{36}$/);
    assert.equal(event.publishedAt, null);
    assert.equal(event.attempts, 0);
    assert.equal(event.nextRetryAt, null);
  }
  const serverCreated = outboxEvents.find((event) => event.type === 'server.created');
  const membershipAdded = outboxEvents.find((event) => event.type === 'membership.added');
  assert.ok(serverCreated);
  assert.ok(membershipAdded);
  assert.deepEqual(serverCreated.payload, {
    serverId: fixture.serverId,
    name: 'Integration server',
    iconUrl: null,
    ownerId,
    createdAt: server.createdAt.toISOString(),
  });
  assert.deepEqual(membershipAdded.payload, {
    membershipId: memberships[0]?.id,
    serverId: fixture.serverId,
    userId: ownerId,
    joinedAt: memberships[0]?.joinedAt.toISOString(),
  });
  assert.equal(serverCreated.occurredAt.toISOString(), server.createdAt.toISOString());
  assert.equal(membershipAdded.occurredAt.toISOString(), memberships[0]?.joinedAt.toISOString());
  assert.ok(serverCreated.createdAt instanceof Date);
  assert.ok(membershipAdded.createdAt instanceof Date);

  const iconUrl = mediaUrl('server_icon/4636bbb8-904d-48cc-a0e8-2c9a1508d621.png');
  const iconResponse = await request({ name: 'Server with icon', iconUrl });
  const iconBody = await iconResponse.json();
  assert.equal(iconResponse.status, 201, JSON.stringify(iconBody));
  fixture.serverIds.push(iconBody.id);
  assert.equal(iconBody.iconUrl, iconUrl);
  assert.equal(
    (await prisma.server.findUniqueOrThrow({ where: { id: iconBody.id } })).iconUrl,
    iconUrl,
  );
  const iconEvents = await prisma.outboxEvent.findMany({
    where: { payload: { path: ['serverId'], equals: iconBody.id } },
  });
  fixture.outboxEventIds.push(...iconEvents.map((event) => event.id));
  const iconServerCreated = iconEvents.find((event) => event.type === 'server.created');
  assert.ok(iconServerCreated);
  assert.equal((iconServerCreated.payload as { iconUrl?: unknown }).iconUrl, iconUrl);

  // D3: an icon outside our media storage is 400 and creates nothing.
  const serversBefore = await prisma.server.count({ where: { ownerId } });
  const externalIcon = await request({
    name: 'Server with external icon',
    iconUrl: 'https://evil.example/icon.png',
  });
  assert.equal(externalIcon.status, 400);
  assert.equal(await prisma.server.count({ where: { ownerId } }), serversBefore);

  const maximumName = 'm'.repeat(SERVER_NAME_MAX_LENGTH);
  const maximumResponse = await request({ name: maximumName });
  const maximumBody = await maximumResponse.json();
  assert.equal(maximumResponse.status, 201, JSON.stringify(maximumBody));
  fixture.serverIds.push(maximumBody.id);
  const maximumEvents = await prisma.outboxEvent.findMany({
    where: { payload: { path: ['serverId'], equals: maximumBody.id } },
  });
  fixture.outboxEventIds.push(...maximumEvents.map((event) => event.id));

  const invalidOwnerId = randomUUID();
  const tooLongResponse = await request({ name: `${maximumName}x` }, invalidOwnerId);
  assert.equal(tooLongResponse.status, 400);
  assert.equal(await prisma.server.count({ where: { ownerId: invalidOwnerId } }), 0);

  const rollbackOwnerId = randomUUID();
  const rollbackEventId = randomUUID();
  const repository = new ServersRepository(prisma);
  await assert.rejects(
    repository.transaction(async (transaction, outbox) => {
      const rollbackServer = await transaction.createServer(
        'Atomic rollback fixture',
        rollbackOwnerId,
        null,
      );
      await transaction.createMembership(rollbackServer.id, rollbackOwnerId);
      await outbox.append([
        {
          eventId: rollbackEventId,
          type: 'server.created',
          occurredAt: rollbackServer.createdAt,
          payload: {
            serverId: rollbackServer.id,
            name: rollbackServer.name,
            iconUrl: rollbackServer.iconUrl,
            ownerId: rollbackServer.ownerId,
            createdAt: rollbackServer.createdAt.toISOString(),
          },
        },
      ]);
      await transaction.createChannels(rollbackServer.id, [
        {
          name: 'invalid-position',
          type: 'TEXT',
          position: 2_147_483_648,
          categoryId: null,
        },
      ]);
    }),
  );
  assert.equal(await prisma.server.count({ where: { ownerId: rollbackOwnerId } }), 0);
  assert.equal(await prisma.membership.count({ where: { userId: rollbackOwnerId } }), 0);
  assert.equal(await prisma.outboxEvent.count({ where: { id: rollbackEventId } }), 0);
});
