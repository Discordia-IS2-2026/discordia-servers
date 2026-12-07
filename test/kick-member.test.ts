import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { createApp } from '../src/app.js';
import { assertProblemDetails } from './helpers/problem-details.js';

test('DELETE member: role moderation, identity, hierarchy and one revocation without a ban', async (t) => {
  const serverId = randomUUID();
  const owner = randomUUID();
  const admin = randomUUID();
  const manager = randomUUID();
  const regular = randomUUID();
  const target = randomUUID();
  const equal = randomUUID();
  const higher = randomUUID();
  const outsider = randomUUID();
  const members = new Map<
    string,
    {
      id: string;
      serverId: string;
      userId: string;
      roles: { role: { position: number; permissions: string[] } }[];
    }
  >(
    [owner, admin, manager, regular, target, equal, higher].map((userId) => [
      userId,
      {
        id: randomUUID(),
        serverId,
        userId,
        roles: [
          {
            role: {
              position: userId === admin || userId === equal ? 3 : userId === higher ? 4 : 0,
              permissions: [
                userId === admin
                  ? 'ADMINISTRATOR'
                  : userId === manager
                    ? 'MANAGE_ROLES'
                    : 'SEND_MESSAGES',
              ],
            },
          },
        ],
      },
    ]),
  );
  const targetMembership = members.get(target)!;
  const events: {
    type: string;
    payload: { reason: string; membershipId: string; userId: string };
  }[] = [];
  let cancelledTransfers = 0;
  const pendingTransferId = randomUUID();
  const requestedAt = new Date('2026-12-01T00:00:00.000Z');
  const moderationActions: Record<string, unknown>[] = [];
  const tx = {
    userModerationAction: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        moderationActions.push(data);
        return data;
      },
    },
    server: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        where.id === serverId ? { id: serverId, ownerId: owner, suspendedAt: null } : null,
    },
    membership: {
      findFirst: async ({ where }: { where: { id: string; serverId: string } }) =>
        [...members.values()].find((m) => m.id === where.id && m.serverId === where.serverId) ??
        null,
      findUnique: async ({
        where,
      }: {
        where: { serverId_userId: { serverId: string; userId: string } };
      }) => members.get(where.serverId_userId.userId) ?? null,
      deleteMany: async ({ where }: { where: { id: string } }) => {
        const row = [...members.values()].find((m) => m.id === where.id);
        if (!row) return { count: 0 };
        members.delete(row.userId);
        return { count: 1 };
      },
    },
    ownershipTransfer: {
      // El target tiene una transferencia pendiente hacia él; el resto, ninguna.
      updateManyAndReturn: async ({
        where,
        data,
      }: {
        where: { serverId: string; toUserId: string };
        data: { resolvedAt: Date };
      }) => {
        cancelledTransfers++;
        if (where.toUserId !== target) return [];
        return [
          {
            id: pendingTransferId,
            serverId: where.serverId,
            fromOwnerId: owner,
            toUserId: target,
            createdAt: requestedAt,
            resolvedAt: data.resolvedAt,
          },
        ];
      },
    },
    outboxEvent: {
      createMany: async ({ data }: { data: typeof events }) => {
        events.push(...data);
        return { count: data.length };
      },
    },
  };
  const db = {
    $transaction: async (
      work: (transaction: typeof tx) => unknown,
      options: { isolationLevel: string },
    ) => {
      assert.equal(options.isolationLevel, 'Serializable');
      return work(tx);
    },
  } as unknown as PrismaClient;
  const app = createApp(db);
  await new Promise<void>((resolve) => app.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => app.close(() => resolve())));
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const request = (
    actor: string | null,
    membershipId: string = targetMembership.id,
    sid: string = serverId,
    method = 'DELETE',
  ) =>
    fetch(`${base}/servers/${sid}/members/${membershipId}`, {
      method,
      headers: actor ? { 'x-user-id': actor } : {},
    });
  for (const [label, actor, membershipId, status] of [
    ['regular', regular, targetMembership.id, 403],
    ['manager', manager, targetMembership.id, 403],
    ['outsider', outsider, targetMembership.id, 403],
    ['equal', admin, members.get(equal)!.id, 403],
    ['higher', admin, members.get(higher)!.id, 403],
    ['owner protected', admin, members.get(owner)!.id, 409],
    ['self', admin, members.get(admin)!.id, 400],
    ['missing membership', owner, randomUUID(), 404],
  ] as const)
    await t.test(label, async () => {
      const response = await request(actor, membershipId);
      assert.equal(response.status, status);
      await assertProblemDetails(response, {
        status,
        ...(status === 409 ? { code: 'OWNER_CANNOT_BE_KICKED' } : {}),
      });
      assert.equal(events.length, 0);
      assert.equal(members.has(target), true);
    });
  await t.test('identity and validation', async () => {
    assert.equal((await request(null)).status, 401);
    assert.equal((await request(owner, 'invalid')).status, 400);
    assert.equal((await request(owner, targetMembership.id, randomUUID())).status, 404);
    assert.equal((await request(owner, targetMembership.id, serverId, 'POST')).status, 405);
  });
  await t.test('a membership belonging to another server is not removed', async () => {
    const otherUser = randomUUID();
    const foreign = {
      ...targetMembership,
      id: randomUUID(),
      userId: otherUser,
      serverId: randomUUID(),
    };
    members.set(otherUser, foreign);
    assert.equal((await request(owner, foreign.id)).status, 404);
    assert.equal(members.get(otherUser)?.id, foreign.id);
    assert.equal(events.length, 0);
  });
  await t.test(
    'administrator removes strictly below its role, duplicate returns 404 without events',
    async () => {
      const response = await request(admin);
      assert.equal(response.status, 204);
      assert.equal(await response.text(), '');
      assert.equal(members.has(target), false);
      assert.equal(events.length, 2);
      assert.equal(events[0]?.type, 'membership.revoked');
      assert.deepEqual(events[0]?.payload.reason, 'KICKED');
      assert.equal(events[0]?.payload.membershipId, targetMembership.id);
      assert.equal(cancelledTransfers, 1);
      assert.equal(events[1]?.type, 'ownership.transfer.cancelled');
      assert.deepEqual(events[1]?.payload, {
        transferId: pendingTransferId,
        serverId,
        fromOwnerId: owner,
        toUserId: target,
        requestedAt: requestedAt.toISOString(),
        resolvedAt: (events[0]?.payload as unknown as { revokedAt: string }).revokedAt,
        reason: 'RECIPIENT_KICKED',
      });
      assert.deepEqual(moderationActions, [
        { serverId, userId: target, actorId: admin, action: 'SERVER_KICKED' },
      ]);
      assert.equal((await request(owner)).status, 404);
      assert.equal(events.length, 2);
      assert.equal(moderationActions.length, 1);
    },
  );
  await t.test(
    'owner bypasses hierarchy but cannot expel itself, never deletes another membership',
    async () => {
      assert.equal((await request(owner, members.get(owner)!.id)).status, 400);
      assert.equal((await request(owner, members.get(higher)!.id)).status, 204);
      assert.equal(members.has(admin), true);
    },
  );
});
