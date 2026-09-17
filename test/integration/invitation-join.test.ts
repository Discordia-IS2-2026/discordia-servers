import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/infra/database/prisma.js';
import { InvitationsRepository } from '../../src/modules/invitations/invitations.repository.js';
import { assertProblemDetails } from '../helpers/problem-details.js';

const invitationCode = (): string => randomBytes(24).toString('base64url');

test('invitation join against PostgreSQL', async (t) => {
  const ownerId = randomUUID();
  const server = await prisma.server.create({ data: { name: 'Invitation join', ownerId } });
  const app = createApp();
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const baseUrl = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const join = (code: string, userId: string) =>
    fetch(`${baseUrl}/invites/${code}/join`, {
      method: 'POST',
      headers: { 'x-user-id': userId },
    });

  t.after(async () => {
    try {
      if (app.listening) {
        await new Promise<void>((resolve, reject) =>
          app.close((error) => (error ? reject(error) : resolve())),
        );
      }
      await prisma.outboxEvent.deleteMany({
        where: { payload: { path: ['serverId'], equals: server.id } },
      });
      await prisma.server.deleteMany({ where: { id: server.id } });
    } finally {
      await prisma.$disconnect();
    }
  });

  await t.test('persists membership, use and outbox once and then stays idempotent', async () => {
    const code = invitationCode();
    const userId = randomUUID();
    const invitation = await prisma.invitation.create({
      data: { serverId: server.id, createdBy: ownerId, code, maxUses: 1 },
    });

    const first = await join(code, userId);
    assert.equal(first.status, 200);
    assert.deepEqual(await first.json(), { serverId: server.id, alreadyMember: false });
    const membership = await prisma.membership.findUniqueOrThrow({
      where: { serverId_userId: { serverId: server.id, userId } },
    });
    assert.equal(
      (await prisma.invitation.findUniqueOrThrow({ where: { id: invitation.id } })).uses,
      1,
    );
    const events = await prisma.outboxEvent.findMany({
      where: {
        type: 'membership.added',
        payload: { path: ['membershipId'], equals: membership.id },
      },
    });
    assert.equal(events.length, 1);
    assert.deepEqual(events[0]?.payload, {
      membershipId: membership.id,
      serverId: server.id,
      userId,
      joinedAt: membership.joinedAt.toISOString(),
    });
    assert.equal(events[0]?.occurredAt.toISOString(), membership.joinedAt.toISOString());
    assert.equal(events[0]?.publishedAt, null);
    assert.equal(events[0]?.attempts, 0);

    await prisma.invitation.update({
      where: { id: invitation.id },
      data: { revokedAt: new Date() },
    });
    const repeated = await join(code, userId);
    assert.equal(repeated.status, 200);
    assert.deepEqual(await repeated.json(), { serverId: server.id, alreadyMember: true });
    assert.equal(
      (await prisma.invitation.findUniqueOrThrow({ where: { id: invitation.id } })).uses,
      1,
    );
    assert.equal(
      await prisma.outboxEvent.count({
        where: {
          type: 'membership.added',
          payload: { path: ['membershipId'], equals: membership.id },
        },
      }),
      1,
    );
  });

  await t.test('returns the same generic error for every unavailable invitation', async () => {
    const fixtures = [
      await prisma.invitation.create({
        data: {
          serverId: server.id,
          createdBy: ownerId,
          code: invitationCode(),
          expiresAt: new Date(Date.now() - 1_000),
        },
      }),
      await prisma.invitation.create({
        data: {
          serverId: server.id,
          createdBy: ownerId,
          code: invitationCode(),
          revokedAt: new Date(),
        },
      }),
      await prisma.invitation.create({
        data: {
          serverId: server.id,
          createdBy: ownerId,
          code: invitationCode(),
          maxUses: 1,
          uses: 1,
        },
      }),
    ];
    const attempts = [...fixtures.map(({ code }) => code), invitationCode()];

    for (const code of attempts) {
      const userId = randomUUID();
      await assertProblemDetails(await join(code, userId), {
        status: 404,
        detail: 'invitation is invalid or unavailable',
        instance: `/invites/${code}/join`,
      });
      assert.equal(await prisma.membership.count({ where: { serverId: server.id, userId } }), 0);
    }
  });

  await t.test('rolls back membership and use when a real outbox write fails', async () => {
    const code = invitationCode();
    const userId = randomUUID();
    const invitation = await prisma.invitation.create({
      data: { serverId: server.id, createdBy: ownerId, code },
    });
    const duplicateEventId = randomUUID();
    await prisma.outboxEvent.create({
      data: {
        id: duplicateEventId,
        type: 'test.existing',
        payload: { serverId: server.id },
        occurredAt: new Date(),
      },
    });
    const repository = new InvitationsRepository(prisma);

    await assert.rejects(
      repository.transaction(async (transaction, outbox) => {
        const locked = await transaction.lockByCode(code);
        assert.ok(locked);
        const { membership, created } = await transaction.createMembershipIfAbsent(
          server.id,
          userId,
        );
        assert.equal(created, true);
        await transaction.incrementUses(invitation.id);
        await outbox.append([
          {
            eventId: duplicateEventId,
            type: 'membership.added',
            occurredAt: membership.joinedAt,
            payload: {
              membershipId: membership.id,
              serverId: server.id,
              userId,
              joinedAt: membership.joinedAt.toISOString(),
            },
          },
        ]);
      }),
      (error: unknown) =>
        typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002',
    );

    assert.equal(await prisma.membership.count({ where: { serverId: server.id, userId } }), 0);
    assert.equal(
      (await prisma.invitation.findUniqueOrThrow({ where: { id: invitation.id } })).uses,
      0,
    );
    assert.equal(await prisma.outboxEvent.count({ where: { id: duplicateEventId } }), 1);
  });

  await t.test('allows exactly one of two users competing for the final use', async () => {
    const code = invitationCode();
    const invitation = await prisma.invitation.create({
      data: { serverId: server.id, createdBy: ownerId, code, maxUses: 1 },
    });
    const users = [randomUUID(), randomUUID()];
    const responses = await Promise.all(users.map((userId) => join(code, userId)));
    assert.deepEqual(responses.map(({ status }) => status).sort(), [200, 404]);
    assert.equal(
      (await prisma.invitation.findUniqueOrThrow({ where: { id: invitation.id } })).uses,
      1,
    );
    const memberships = await prisma.membership.findMany({
      where: { serverId: server.id, userId: { in: users } },
    });
    assert.equal(memberships.length, 1);
    assert.equal(
      await prisma.outboxEvent.count({
        where: {
          type: 'membership.added',
          payload: { path: ['membershipId'], equals: memberships[0]!.id },
        },
      }),
      1,
    );
  });

  await t.test(
    'does not duplicate membership across concurrent different invitations',
    async () => {
      const userId = randomUUID();
      const invitations = await Promise.all(
        [invitationCode(), invitationCode()].map((code) =>
          prisma.invitation.create({ data: { serverId: server.id, createdBy: ownerId, code } }),
        ),
      );
      const responses = await Promise.all(invitations.map(({ code }) => join(code, userId)));
      assert.deepEqual(
        responses.map(({ status }) => status),
        [200, 200],
      );
      const bodies = await Promise.all(responses.map((response) => response.json()));
      assert.deepEqual(bodies.map(({ alreadyMember }) => alreadyMember).sort(), [false, true]);
      assert.equal(await prisma.membership.count({ where: { serverId: server.id, userId } }), 1);
      const persistedInvitations = await prisma.invitation.findMany({
        where: { id: { in: invitations.map(({ id }) => id) } },
      });
      assert.equal(
        persistedInvitations.reduce((total, invitation) => total + invitation.uses, 0),
        1,
      );
      assert.equal(
        await prisma.outboxEvent.count({
          where: {
            type: 'membership.added',
            payload: { path: ['userId'], equals: userId },
          },
        }),
        1,
      );
    },
  );
});
