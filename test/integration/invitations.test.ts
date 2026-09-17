import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/infra/database/prisma.js';
import { InvitationsRepository } from '../../src/modules/invitations/invitations.repository.js';

test('invitation creation and revocation against PostgreSQL', async (t) => {
  const ownerId = randomUUID();
  const server = await prisma.server.create({ data: { name: 'Invitation integration', ownerId } });
  const outboxEventIds: string[] = [];
  const app = createApp();

  t.after(async () => {
    try {
      if (app.listening) {
        await new Promise<void>((resolve, reject) =>
          app.close((error) => (error ? reject(error) : resolve())),
        );
      }
      if (outboxEventIds.length) {
        await prisma.outboxEvent.deleteMany({ where: { id: { in: outboxEventIds } } });
      }
      await prisma.server.deleteMany({ where: { id: server.id } });
    } finally {
      await prisma.$disconnect();
    }
  });

  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const baseUrl = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const createResponse = await fetch(`${baseUrl}/servers/${server.id}/invites`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-user-id': ownerId },
    body: JSON.stringify({ expiresAt, maxUses: 2 }),
  });
  const created = await createResponse.json();
  assert.equal(createResponse.status, 201, JSON.stringify(created));
  assert.match(created.code, /^[A-Za-z0-9_-]{32}$/);
  assert.equal(created.expiresAt, expiresAt);
  assert.equal(created.maxUses, 2);
  assert.equal(created.uses, 0);
  assert.equal(created.revokedAt, null);

  const persisted = await prisma.invitation.findUniqueOrThrow({ where: { id: created.id } });
  assert.equal(persisted.serverId, server.id);
  assert.equal(persisted.createdBy, ownerId);
  assert.equal(persisted.code, created.code);
  assert.equal(persisted.expiresAt?.toISOString(), expiresAt);
  assert.equal(persisted.maxUses, 2);
  assert.equal(persisted.uses, 0);
  assert.equal(persisted.revokedAt, null);

  const createdEvents = await prisma.outboxEvent.findMany({
    where: {
      type: 'invitation.created',
      payload: { path: ['invitationId'], equals: created.id },
    },
  });
  outboxEventIds.push(...createdEvents.map((event) => event.id));
  assert.equal(createdEvents.length, 1);
  assert.deepEqual(createdEvents[0]?.payload, {
    invitationId: created.id,
    serverId: server.id,
    createdBy: ownerId,
    expiresAt,
    maxUses: 2,
    createdAt: persisted.createdAt.toISOString(),
  });
  assert.equal('code' in (createdEvents[0]?.payload as object), false);
  assert.equal(createdEvents[0]?.publishedAt, null);
  assert.equal(createdEvents[0]?.attempts, 0);

  const revokeResponse = await fetch(`${baseUrl}/servers/${server.id}/invites/${created.id}`, {
    method: 'DELETE',
    headers: { 'x-user-id': ownerId },
  });
  const revoked = await revokeResponse.json();
  assert.equal(revokeResponse.status, 200, JSON.stringify(revoked));
  assert.ok(revoked.revokedAt);
  assert.equal(
    (
      await prisma.invitation.findUniqueOrThrow({ where: { id: created.id } })
    ).revokedAt?.toISOString(),
    revoked.revokedAt,
  );

  const revokedEvents = await prisma.outboxEvent.findMany({
    where: {
      type: 'invitation.revoked',
      payload: { path: ['invitationId'], equals: created.id },
    },
  });
  outboxEventIds.push(...revokedEvents.map((event) => event.id));
  assert.equal(revokedEvents.length, 1);
  assert.deepEqual(revokedEvents[0]?.payload, {
    invitationId: created.id,
    serverId: server.id,
    revokedBy: ownerId,
    revokedAt: revoked.revokedAt,
  });

  const secondRevoke = await fetch(`${baseUrl}/servers/${server.id}/invites/${created.id}`, {
    method: 'DELETE',
    headers: { 'x-user-id': ownerId },
  });
  assert.equal(secondRevoke.status, 200);
  assert.equal((await secondRevoke.json()).revokedAt, revoked.revokedAt);
  assert.equal(
    await prisma.outboxEvent.count({
      where: {
        type: 'invitation.revoked',
        payload: { path: ['invitationId'], equals: created.id },
      },
    }),
    1,
  );

  const concurrentCreateResponse = await fetch(`${baseUrl}/servers/${server.id}/invites`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-user-id': ownerId },
    body: JSON.stringify({}),
  });
  const concurrentInvitation = await concurrentCreateResponse.json();
  assert.equal(concurrentCreateResponse.status, 201, JSON.stringify(concurrentInvitation));
  const concurrentCreatedEvents = await prisma.outboxEvent.findMany({
    where: { payload: { path: ['invitationId'], equals: concurrentInvitation.id } },
  });
  outboxEventIds.push(...concurrentCreatedEvents.map((event) => event.id));

  const concurrentResponses = await Promise.all([
    fetch(`${baseUrl}/servers/${server.id}/invites/${concurrentInvitation.id}`, {
      method: 'DELETE',
      headers: { 'x-user-id': ownerId },
    }),
    fetch(`${baseUrl}/servers/${server.id}/invites/${concurrentInvitation.id}`, {
      method: 'DELETE',
      headers: { 'x-user-id': ownerId },
    }),
  ]);
  assert.deepEqual(
    concurrentResponses.map((response) => response.status),
    [200, 200],
  );
  const concurrentBodies = await Promise.all(
    concurrentResponses.map((response) => response.json()),
  );
  assert.equal(concurrentBodies[0].revokedAt, concurrentBodies[1].revokedAt);
  const concurrentRevokedEvents = await prisma.outboxEvent.findMany({
    where: {
      type: 'invitation.revoked',
      payload: { path: ['invitationId'], equals: concurrentInvitation.id },
    },
  });
  outboxEventIds.push(...concurrentRevokedEvents.map((event) => event.id));
  assert.equal(concurrentRevokedEvents.length, 1);

  const repository = new InvitationsRepository(prisma);
  const businessRollbackEventId = randomUUID();
  const businessRollbackCode = randomUUID();
  await assert.rejects(
    repository.transaction(async (transaction, outbox) => {
      const invitation = await transaction.create(server.id, ownerId, businessRollbackCode, {
        expiresAt: null,
        maxUses: null,
      });
      await outbox.append([
        {
          eventId: businessRollbackEventId,
          type: 'invitation.created',
          occurredAt: invitation.createdAt,
          payload: { invitationId: invitation.id },
        },
      ]);
      throw new Error('fail after both writes');
    }),
  );
  assert.equal(await prisma.invitation.count({ where: { code: businessRollbackCode } }), 0);
  assert.equal(await prisma.outboxEvent.count({ where: { id: businessRollbackEventId } }), 0);

  const outboxRollbackEventId = randomUUID();
  await assert.rejects(
    repository.transaction(async (transaction, outbox) => {
      await outbox.append([
        {
          eventId: outboxRollbackEventId,
          type: 'invitation.created',
          occurredAt: new Date(),
          payload: { invitationId: randomUUID() },
        },
      ]);
      await transaction.create(randomUUID(), ownerId, randomUUID(), {
        expiresAt: null,
        maxUses: null,
      });
    }),
  );
  assert.equal(await prisma.outboxEvent.count({ where: { id: outboxRollbackEventId } }), 0);
});
