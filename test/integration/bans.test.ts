import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/infra/database/prisma.js';
import { assertProblemDetails } from '../helpers/problem-details.js';

const invitationCode = (): string => randomBytes(24).toString('base64url');

test('server bans against PostgreSQL', async (t) => {
  const ownerId = randomUUID();
  const server = await prisma.server.create({ data: { name: 'Bans integration', ownerId } });
  await prisma.membership.create({ data: { serverId: server.id, userId: ownerId } });
  const app = createApp();
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const baseUrl = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const bansPath = `/servers/${server.id}/bans`;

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

  const ban = (userId: string, actorId = ownerId, reason?: string) =>
    fetch(baseUrl + bansPath, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-user-id': actorId },
      body: JSON.stringify(reason === undefined ? { userId } : { userId, reason }),
    });
  const revoke = (userId: string, actorId = ownerId) =>
    fetch(`${baseUrl}${bansPath}/${userId}`, {
      method: 'DELETE',
      headers: { 'x-user-id': actorId },
    });
  const join = (code: string, userId: string) =>
    fetch(`${baseUrl}/invites/${code}/join`, {
      method: 'POST',
      headers: { 'x-user-id': userId },
    });
  const createInvitation = (maxUses: number | null = null) =>
    prisma.invitation.create({
      data: { serverId: server.id, createdBy: ownerId, code: invitationCode(), maxUses },
    });
  const isMember = async (userId: string) =>
    (await prisma.membership.count({ where: { serverId: server.id, userId } })) === 1;
  const usesOf = async (invitationId: string) =>
    (await prisma.invitation.findUniqueOrThrow({ where: { id: invitationId } })).uses;

  await t.test(
    'ban removes the member, cancels its transfer, emits BANNED and blocks every invitation',
    async () => {
      const memberId = randomUUID();
      const membership = await prisma.membership.create({
        data: { serverId: server.id, userId: memberId },
      });
      const transfer = await prisma.ownershipTransfer.create({
        data: { serverId: server.id, fromOwnerId: ownerId, toUserId: memberId },
      });

      const response = await ban(memberId, ownerId, 'spam');
      assert.equal(response.status, 201);
      const body = await response.json();
      assert.equal(body.reason, 'spam');
      assert.equal(body.bannedBy, ownerId);
      assert.equal(await isMember(memberId), false);
      const cancelled = await prisma.ownershipTransfer.findUniqueOrThrow({
        where: { id: transfer.id },
      });
      assert.equal(cancelled.status, 'CANCELLED');
      assert.ok(cancelled.resolvedAt);

      const events = await prisma.outboxEvent.findMany({
        where: {
          type: 'membership.revoked',
          payload: { path: ['membershipId'], equals: membership.id },
        },
      });
      assert.equal(events.length, 1);
      assert.deepEqual(events[0]?.payload, {
        membershipId: membership.id,
        serverId: server.id,
        userId: memberId,
        revokedAt: body.createdAt,
        reason: 'BANNED',
      });

      const [cancelledEvent, ...extra] = await prisma.outboxEvent.findMany({
        where: {
          type: 'ownership.transfer.cancelled',
          payload: { path: ['transferId'], equals: transfer.id },
        },
      });
      assert.equal(extra.length, 0);
      assert.deepEqual(cancelledEvent?.payload, {
        transferId: transfer.id,
        serverId: server.id,
        fromOwnerId: ownerId,
        toUserId: memberId,
        requestedAt: transfer.createdAt.toISOString(),
        resolvedAt: cancelledEvent?.occurredAt.toISOString(),
        reason: 'RECIPIENT_BANNED',
      });

      for (const invitation of [await createInvitation(), await createInvitation(3)]) {
        await assertProblemDetails(await join(invitation.code, memberId), {
          status: 403,
          detail: 'user is banned from this server',
        });
        assert.equal(await usesOf(invitation.id), 0);
      }
      assert.equal(await isMember(memberId), false);
    },
  );

  await t.test('ban → revoke → join with a valid invitation succeeds', async () => {
    const memberId = randomUUID();
    await prisma.membership.create({ data: { serverId: server.id, userId: memberId } });
    assert.equal((await ban(memberId)).status, 201);

    const revoked = await revoke(memberId);
    assert.equal(revoked.status, 204);
    assert.equal(
      await prisma.serverBan.count({ where: { serverId: server.id, userId: memberId } }),
      0,
    );
    assert.equal(await isMember(memberId), false, 'revoking must not re-add the user');

    const invitation = await createInvitation(1);
    const joined = await join(invitation.code, memberId);
    assert.equal(joined.status, 200);
    assert.deepEqual(await joined.json(), { serverId: server.id, alreadyMember: false });
    assert.equal(await isMember(memberId), true);
    assert.equal(await usesOf(invitation.id), 1);

    await assertProblemDetails(await revoke(memberId), { status: 404, detail: 'ban not found' });
  });

  await t.test('repeated POST is idempotent, also when concurrent', async () => {
    const memberId = randomUUID();
    await prisma.membership.create({ data: { serverId: server.id, userId: memberId } });

    const responses = await Promise.all(Array.from({ length: 5 }, () => ban(memberId)));
    const statuses = responses.map(({ status }) => status).sort();
    assert.deepEqual(statuses, [200, 200, 200, 200, 201]);
    const bodies = await Promise.all(responses.map((response) => response.json()));
    assert.equal(new Set(bodies.map(({ id }) => id)).size, 1);
    assert.equal(
      await prisma.serverBan.count({ where: { serverId: server.id, userId: memberId } }),
      1,
    );

    const repeated = await ban(memberId);
    assert.equal(repeated.status, 200);
    assert.equal((await repeated.json()).id, bodies[0].id);
    const events = await prisma.outboxEvent.count({
      where: { type: 'membership.revoked', payload: { path: ['userId'], equals: memberId } },
    });
    assert.equal(events, 1);
  });

  await t.test('a ban concurrent with a join never leaves the user inside', async () => {
    const invitation = await createInvitation();
    for (let round = 0; round < 15; round++) {
      const userId = randomUUID();
      const [banned, joined] = await Promise.all([ban(userId), join(invitation.code, userId)]);
      assert.equal(banned.status, 201);
      assert.ok([200, 403].includes(joined.status), `unexpected join status ${joined.status}`);
      assert.equal(await isMember(userId), false, `round ${round}: banned user is a member`);
      // Si el join commiteó primero, el ban tiene que haber revocado esa membership.
      const revokedEvents = await prisma.outboxEvent.count({
        where: { type: 'membership.revoked', payload: { path: ['userId'], equals: userId } },
      });
      assert.equal(revokedEvents, joined.status === 200 ? 1 : 0);
    }
  });

  await t.test('owner, self-ban and missing permissions are rejected', async () => {
    const memberId = randomUUID();
    await prisma.membership.create({ data: { serverId: server.id, userId: memberId } });

    await assertProblemDetails(await ban(ownerId), {
      status: 400,
      detail: 'users cannot ban themselves',
    });
    await assertProblemDetails(await ban(ownerId, memberId), {
      status: 403,
      detail: 'missing permission to ban members of this server',
    });
    await assertProblemDetails(await revoke(randomUUID(), memberId), { status: 403 });
    const list = await fetch(baseUrl + bansPath, { headers: { 'x-user-id': memberId } });
    await assertProblemDetails(list, { status: 403 });
    assert.equal(await isMember(memberId), true);
    assert.equal(await isMember(ownerId), true);
  });

  await t.test('lists bans with a stable cursor', async () => {
    const all = await prisma.serverBan.findMany({
      where: { serverId: server.id },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    assert.ok(all.length >= 3);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const query: string = cursor ? `?limit=2&cursor=${cursor}` : '?limit=2';
      const response = await fetch(`${baseUrl}${bansPath}${query}`, {
        headers: { 'x-user-id': ownerId },
      });
      assert.equal(response.status, 200);
      const page = (await response.json()) as {
        data: Array<{ id: string }>;
        nextCursor: string | null;
      };
      seen.push(...page.data.map(({ id }) => id));
      cursor = page.nextCursor;
    } while (cursor);
    assert.deepEqual(
      seen,
      all.map(({ id }) => id),
    );
  });

  await t.test('deleting the server cascades its bans', async () => {
    const other = await prisma.server.create({ data: { name: 'Cascade', ownerId } });
    await prisma.serverBan.create({
      data: { serverId: other.id, userId: randomUUID(), bannedBy: ownerId },
    });
    await prisma.server.delete({ where: { id: other.id } });
    assert.equal(await prisma.serverBan.count({ where: { serverId: other.id } }), 0);
  });
});
