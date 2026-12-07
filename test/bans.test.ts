import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { OwnershipTransfer, PrismaClient, ServerBan } from '../src/generated/prisma/client.js';
import {
  BAN_TARGET_ROLE_TOO_HIGH_DETAIL,
  type BanPermissionChecker,
} from '../src/modules/bans/index.js';
import { OwnerOnlyBanPermissionChecker } from '../src/modules/bans/owner-only-ban-permission-checker.js';
import { assertProblemDetails } from './helpers/problem-details.js';

process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';
process.env.RABBITMQ_URL ??= 'amqp://localhost';
const { createApp } = await import('../src/app.js');

type Where = { serverId_userId: { serverId: string; userId: string } };
type OutboxRow = { id: string; type: string; payload: Record<string, unknown>; occurredAt: Date };
type FakeRole = { position: number; permissions: string[] };
type FakeMembership = { id: string; roles?: FakeRole[] };

const createFakeDb = (serverId: string, ownerId: string) => {
  const state = {
    serverExists: true,
    bans: [] as ServerBan[],
    memberships: new Map<string, FakeMembership>(),
    transfers: [] as OwnershipTransfer[],
    outbox: [] as OutboxRow[],
    banQueries: [] as unknown[],
    moderationActions: [] as Record<string, unknown>[],
  };
  const findBan = (userId: string) =>
    state.bans.find((ban) => ban.serverId === serverId && ban.userId === userId) ?? null;
  const tx = {
    userModerationAction: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        state.moderationActions.push(data);
        return data;
      },
    },
    server: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        state.serverExists && where.id === serverId ? { id: serverId, ownerId } : null,
    },
    serverBan: {
      createMany: async ({
        data,
      }: {
        data: { serverId: string; userId: string; bannedBy: string; reason: string | null };
      }) => {
        if (findBan(data.userId)) return { count: 0 };
        state.bans.push({ id: randomUUID(), createdAt: new Date(), ...data });
        return { count: 1 };
      },
      findUniqueOrThrow: async ({ where }: { where: Where }) => {
        const ban = findBan(where.serverId_userId.userId);
        if (!ban) throw new Error('ban not found');
        return ban;
      },
      deleteMany: async ({ where }: { where: { serverId: string; userId: string } }) => {
        const before = state.bans.length;
        state.bans = state.bans.filter(
          (ban) => !(ban.serverId === where.serverId && ban.userId === where.userId),
        );
        return { count: before - state.bans.length };
      },
      findMany: async (query: { take: number }) => {
        state.banQueries.push(query);
        return state.bans.slice(0, query.take);
      },
    },
    membership: {
      findUnique: async ({ where }: { where: Where }) => {
        const membership = state.memberships.get(where.serverId_userId.userId);
        return membership
          ? { id: membership.id, roles: (membership.roles ?? []).map((role) => ({ role })) }
          : null;
      },
      deleteMany: async ({ where }: { where: { id: string } }) => {
        for (const [userId, membership] of state.memberships) {
          if (membership.id === where.id) {
            state.memberships.delete(userId);
            return { count: 1 };
          }
        }
        return { count: 0 };
      },
    },
    ownershipTransfer: {
      updateManyAndReturn: async ({
        where,
        data,
      }: {
        where: { serverId: string; toUserId: string; status: 'PENDING' };
        data: { status: 'CANCELLED'; resolvedAt: Date };
      }) => {
        const cancelled = [];
        for (const transfer of state.transfers) {
          if (
            transfer.serverId === where.serverId &&
            transfer.toUserId === where.toUserId &&
            transfer.status === where.status
          ) {
            Object.assign(transfer, data);
            cancelled.push({ ...transfer });
          }
        }
        return cancelled;
      },
    },
    outboxEvent: {
      createMany: async ({ data }: { data: OutboxRow[] }) => {
        state.outbox.push(...data);
        return { count: data.length };
      },
    },
  };
  const db = {
    ...tx,
    $transaction: async (work: (transaction: typeof tx) => unknown) => work(tx),
  } as unknown as PrismaClient;
  return { db, state };
};

const startApp = async (
  t: test.TestContext,
  db: PrismaClient,
  permissionChecker?: BanPermissionChecker,
) => {
  const app = createApp(db, {}, permissionChecker ? { permissionChecker } : {});
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(
    () =>
      new Promise<void>((resolve, reject) =>
        app.close((error) => (error ? reject(error) : resolve())),
      ),
  );
  return `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
};

test('POST /servers/{serverId}/bans bans a member atomically and idempotently', async (t) => {
  const serverId = randomUUID();
  const ownerId = randomUUID();
  const memberId = randomUUID();
  const membershipId = randomUUID();
  const { db, state } = createFakeDb(serverId, ownerId);
  state.memberships.set(memberId, { id: membershipId });
  state.transfers.push({
    id: randomUUID(),
    serverId,
    fromOwnerId: ownerId,
    toUserId: memberId,
    status: 'PENDING',
    createdAt: new Date(),
    resolvedAt: null,
  });
  const base = await startApp(t, db);
  const path = `/servers/${serverId}/bans`;
  const ban = (body: unknown, userId: string | null = ownerId) =>
    fetch(base + path, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(userId ? { 'x-user-id': userId } : {}),
      },
      body: JSON.stringify(body),
    });

  await t.test('owner bans a member: 201, membership removed, transfer cancelled', async () => {
    const response = await ban({ userId: memberId, reason: '  spam  ' });
    assert.equal(response.status, 201);
    const body = await response.json();
    assert.deepEqual(Object.keys(body).sort(), [
      'bannedBy',
      'createdAt',
      'id',
      'reason',
      'serverId',
      'userId',
    ]);
    assert.equal(body.serverId, serverId);
    assert.equal(body.userId, memberId);
    assert.equal(body.bannedBy, ownerId);
    assert.equal(body.reason, 'spam');
    assert.equal(state.moderationActions.length, 1);
    assert.equal(state.moderationActions[0]?.action, 'SERVER_BANNED');
    assert.equal(state.moderationActions[0]?.reason, 'spam');
    assert.equal(state.moderationActions[0]?.actorId, ownerId);
    assert.equal(state.memberships.has(memberId), false);
    assert.equal(state.transfers[0]?.status, 'CANCELLED');
    assert.ok(state.transfers[0]?.resolvedAt);
    assert.equal(state.outbox.length, 2);
    assert.equal(state.outbox[0]?.type, 'membership.revoked');
    assert.deepEqual(state.outbox[0]?.payload, {
      membershipId,
      serverId,
      userId: memberId,
      revokedAt: body.createdAt,
      reason: 'BANNED',
    });
    // Un evento por transferencia cancelada, con la transferencia completa.
    const transfer = state.transfers[0]!;
    assert.equal(state.outbox[1]?.type, 'ownership.transfer.cancelled');
    assert.deepEqual(state.outbox[1]?.payload, {
      transferId: transfer.id,
      serverId,
      fromOwnerId: ownerId,
      toUserId: memberId,
      requestedAt: transfer.createdAt.toISOString(),
      resolvedAt: body.createdAt,
      reason: 'RECIPIENT_BANNED',
    });
  });

  await t.test('repeating the ban returns 200 with the existing ban and no new event', async () => {
    const response = await ban({ userId: memberId, reason: 'other reason' });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.id, state.bans[0]?.id);
    assert.equal(body.reason, 'spam');
    assert.equal(state.bans.length, 1);
    assert.equal(state.outbox.length, 2);
    assert.equal(state.moderationActions.length, 1);
  });

  await t.test('banning a non-member creates the ban without emitting events', async () => {
    const outsiderId = randomUUID();
    const response = await ban({ userId: outsiderId });
    assert.equal(response.status, 201);
    assert.equal((await response.json()).reason, null);
    assert.equal(state.outbox.length, 2);
  });

  await t.test(
    'banning a non-member with a pending transfer only emits its cancellation',
    async () => {
      const formerId = randomUUID();
      const transferId = randomUUID();
      state.transfers.push({
        id: transferId,
        serverId,
        fromOwnerId: ownerId,
        toUserId: formerId,
        status: 'PENDING',
        createdAt: new Date(),
        resolvedAt: null,
      });
      const response = await ban({ userId: formerId });
      assert.equal(response.status, 201);
      assert.equal(state.outbox.length, 3);
      assert.equal(state.outbox[2]?.type, 'ownership.transfer.cancelled');
      assert.equal(state.outbox[2]?.payload.transferId, transferId);
      assert.equal(state.outbox[2]?.payload.reason, 'RECIPIENT_BANNED');
    },
  );

  await t.test('empty reason is stored as null', async () => {
    const response = await ban({ userId: randomUUID(), reason: '   ' });
    assert.equal(response.status, 201);
    assert.equal((await response.json()).reason, null);
  });

  await t.test('non-owner without permission receives 403 and nothing changes', async () => {
    const otherMember = randomUUID();
    state.memberships.set(otherMember, { id: randomUUID() });
    const bansBefore = state.bans.length;
    await assertProblemDetails(await ban({ userId: otherMember }, memberId), {
      status: 403,
      detail: 'missing permission to ban members of this server',
      instance: path,
    });
    assert.equal(state.bans.length, bansBefore);
    assert.equal(state.memberships.has(otherMember), true);
  });

  await t.test('owner cannot ban themselves', async () => {
    await assertProblemDetails(await ban({ userId: ownerId }), {
      status: 400,
      detail: 'users cannot ban themselves',
      instance: path,
    });
  });

  await t.test('missing server returns 404', async () => {
    state.serverExists = false;
    await assertProblemDetails(await ban({ userId: memberId }), {
      status: 404,
      detail: 'server not found',
      instance: path,
    });
    state.serverExists = true;
  });

  await t.test('validates body, identity, UUIDs and content type', async () => {
    for (const [body, detail] of [
      [[], 'body must be a JSON object'],
      [{ userId: memberId, extra: true }, 'body contains unknown fields'],
      [{}, 'userId must be a UUID'],
      [{ userId: 'not-a-uuid' }, 'userId must be a UUID'],
      [{ userId: memberId, reason: 7 }, 'reason must be a string or null'],
      [{ userId: memberId, reason: 'x'.repeat(513) }, 'reason must be at most 512 characters'],
    ] as const) {
      await assertProblemDetails(await ban(body), { status: 400, detail, instance: path });
    }
    await assertProblemDetails(await ban({ userId: memberId }, null), { status: 401 });
    const invalidServer = await fetch(`${base}/servers/not-a-uuid/bans`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-user-id': ownerId },
      body: JSON.stringify({ userId: memberId }),
    });
    await assertProblemDetails(invalidServer, { status: 400, detail: 'serverId must be a UUID' });
    const wrongType = await fetch(base + path, {
      method: 'POST',
      headers: { 'x-user-id': ownerId },
      body: 'userId',
    });
    await assertProblemDetails(wrongType, { status: 415 });
    const notAllowed = await fetch(base + path, {
      method: 'PUT',
      headers: { 'x-user-id': ownerId },
    });
    await assertProblemDetails(notAllowed, { status: 405 });
    assert.equal(notAllowed.headers.get('allow'), 'GET, POST');
  });
});

test('ban invariants hold even when the permission checker allows the action', async (t) => {
  const serverId = randomUUID();
  const ownerId = randomUUID();
  const moderatorId = randomUUID();
  const { db, state } = createFakeDb(serverId, ownerId);
  const calls: unknown[][] = [];
  const allowAll: BanPermissionChecker = {
    canBan: async (...args) => {
      calls.push(['canBan', ...args]);
      return { allowed: true };
    },
    canListBans: async () => true,
    canRevoke: async () => true,
  };
  const base = await startApp(t, db, allowAll);
  const path = `/servers/${serverId}/bans`;
  const ban = (userId: string) =>
    fetch(base + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-user-id': moderatorId },
      body: JSON.stringify({ userId }),
    });

  await assertProblemDetails(await ban(ownerId), {
    status: 409,
    detail: 'the server owner cannot be banned',
    instance: path,
  });
  await assertProblemDetails(await ban(moderatorId), {
    status: 400,
    detail: 'users cannot ban themselves',
    instance: path,
  });
  assert.equal(state.bans.length, 0);
  assert.deepEqual(calls[0]?.slice(0, 4), [
    'canBan',
    moderatorId,
    ownerId,
    { id: serverId, ownerId },
  ]);
  // El checker recibe el repositorio de la transacción para leer roles.
  assert.equal(typeof (calls[0]?.[4] as { findMemberRoles?: unknown }).findMemberRoles, 'function');

  const target = randomUUID();
  assert.equal((await ban(target)).status, 201);
  assert.equal(state.bans[0]?.bannedBy, moderatorId);
});

test('DELETE /servers/{serverId}/bans/{userId} revokes bans', async (t) => {
  const serverId = randomUUID();
  const ownerId = randomUUID();
  const bannedId = randomUUID();
  const { db, state } = createFakeDb(serverId, ownerId);
  state.bans.push({
    id: randomUUID(),
    serverId,
    userId: bannedId,
    bannedBy: ownerId,
    reason: null,
    createdAt: new Date(),
  });
  const base = await startApp(t, db);
  const path = `/servers/${serverId}/bans/${bannedId}`;
  const revoke = (userId: string | null = ownerId, target = path, method = 'DELETE') =>
    fetch(base + target, { method, headers: userId ? { 'x-user-id': userId } : {} });

  await t.test('without permission returns 403 and keeps the ban', async () => {
    await assertProblemDetails(await revoke(randomUUID()), {
      status: 403,
      detail: 'missing permission to revoke bans of this server',
      instance: path,
    });
    assert.equal(state.bans.length, 1);
  });

  await t.test('owner revokes: 204 without re-adding the membership', async () => {
    const response = await revoke();
    assert.equal(response.status, 204);
    assert.equal(await response.text(), '');
    assert.equal(state.bans.length, 0);
    assert.equal(state.memberships.has(bannedId), false);
    assert.equal(state.outbox.length, 0);
    assert.equal(state.moderationActions[0]?.action, 'SERVER_UNBANNED');
    assert.equal(state.moderationActions[0]?.actorId, ownerId);
  });

  await t.test('missing ban or server returns 404', async () => {
    await assertProblemDetails(await revoke(), {
      status: 404,
      detail: 'ban not found',
      instance: path,
    });
    state.serverExists = false;
    await assertProblemDetails(await revoke(), { status: 404, detail: 'server not found' });
    state.serverExists = true;
  });

  await t.test('validates UUIDs, identity and method', async () => {
    await assertProblemDetails(await revoke(ownerId, `/servers/${serverId}/bans/nope`), {
      status: 400,
      detail: 'userId must be a UUID',
    });
    await assertProblemDetails(await revoke(ownerId, `/servers/nope/bans/${bannedId}`), {
      status: 400,
      detail: 'serverId must be a UUID',
    });
    await assertProblemDetails(await revoke(null), { status: 401 });
    const notAllowed = await revoke(ownerId, path, 'GET');
    await assertProblemDetails(notAllowed, { status: 405 });
    assert.equal(notAllowed.headers.get('allow'), 'DELETE');
  });
});

test('GET /servers/{serverId}/bans lists bans with cursor pagination', async (t) => {
  const serverId = randomUUID();
  const ownerId = randomUUID();
  const { db, state } = createFakeDb(serverId, ownerId);
  const createdAt = new Date('2026-09-30T00:00:00.000Z');
  for (let index = 0; index < 3; index++) {
    state.bans.push({
      id: randomUUID(),
      serverId,
      userId: randomUUID(),
      bannedBy: ownerId,
      reason: index === 0 ? 'spam' : null,
      createdAt: new Date(createdAt.getTime() + index),
    });
  }
  const base = await startApp(t, db);
  const path = `/servers/${serverId}/bans`;
  const list = (query = '', userId: string | null = ownerId) =>
    fetch(`${base}${path}${query}`, { headers: userId ? { 'x-user-id': userId } : {} });

  const first = await list('?limit=2');
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('cache-control'), 'private, no-store');
  const page = await first.json();
  assert.equal(page.data.length, 2);
  assert.equal(page.data[0].reason, 'spam');
  assert.equal(page.data[0].createdAt, createdAt.toISOString());
  assert.equal(
    Buffer.from(page.nextCursor, 'base64url').toString(),
    JSON.stringify({ createdAt: state.bans[1]!.createdAt.toISOString(), id: state.bans[1]!.id }),
  );

  const second = await list(`?limit=2&cursor=${page.nextCursor}`);
  assert.equal(second.status, 200);
  assert.deepEqual(state.banQueries.at(-1), {
    where: {
      serverId,
      OR: [
        { createdAt: { gt: state.bans[1]!.createdAt } },
        { createdAt: state.bans[1]!.createdAt, id: { gt: state.bans[1]!.id } },
      ],
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: 3,
  });

  const all = await (await list()).json();
  assert.equal(all.data.length, 3);
  assert.equal(all.nextCursor, null);

  await assertProblemDetails(await list('', randomUUID()), {
    status: 403,
    detail: 'missing permission to view bans of this server',
    instance: path,
  });
  await assertProblemDetails(await list('?cursor=nope'), {
    status: 400,
    detail: 'cursor must be a valid opaque ban cursor',
  });
  await assertProblemDetails(await list('?limit=101'), {
    status: 400,
    detail: 'limit must be an integer between 1 and 100',
  });
  await assertProblemDetails(await list('?sort=asc'), {
    status: 400,
    detail: 'query contains unknown fields',
  });
  await assertProblemDetails(await list('', null), { status: 401 });
  state.serverExists = false;
  await assertProblemDetails(await list(), { status: 404, detail: 'server not found' });
});

test('OwnerOnlyBanPermissionChecker only authorizes the server owner', async () => {
  const checker = new OwnerOnlyBanPermissionChecker();
  const server = { id: randomUUID(), ownerId: randomUUID() };
  const other = randomUUID();
  assert.deepEqual(await checker.canBan(server.ownerId, other, server), { allowed: true });
  assert.deepEqual(await checker.canBan(other, randomUUID(), server), {
    allowed: false,
    reason: 'MISSING_PERMISSION',
  });
  assert.equal(await checker.canListBans(server.ownerId, server), true);
  assert.equal(await checker.canListBans(other, server), false);
  assert.equal(await checker.canRevoke(server.ownerId, server), true);
  assert.equal(await checker.canRevoke(other, server), false);
});

test('members with an ADMINISTRATOR role moderate within the role hierarchy', async (t) => {
  const serverId = randomUUID();
  const ownerId = randomUUID();
  const adminId = randomUUID();
  const { db, state } = createFakeDb(serverId, ownerId);
  const admin: FakeRole = { position: 5, permissions: ['ADMINISTRATOR'] };
  state.memberships.set(adminId, { id: randomUUID(), roles: [admin] });
  const base = await startApp(t, db);
  const path = `/servers/${serverId}/bans`;
  const ban = (userId: string) =>
    fetch(base + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-user-id': adminId },
      body: JSON.stringify({ userId }),
    });
  const member = (roles: FakeRole[] = []) => {
    const userId = randomUUID();
    state.memberships.set(userId, { id: randomUUID(), roles });
    return userId;
  };

  await t.test('bans a member without roles or with a lower role', async () => {
    const plain = member();
    const lower = member([{ position: 4, permissions: ['MANAGE_ROLES'] }]);
    assert.equal((await ban(plain)).status, 201);
    assert.equal((await ban(lower)).status, 201);
    assert.equal(state.memberships.has(plain), false);
    assert.equal(state.memberships.has(lower), false);
    assert.equal(state.bans.at(-1)?.bannedBy, adminId);
    assert.equal(state.outbox.at(-1)?.type, 'membership.revoked');
  });

  await t.test('rejects a target with an equal or higher role', async () => {
    for (const position of [5, 6]) {
      const target = member([{ position, permissions: [] }]);
      const bansBefore = state.bans.length;
      await assertProblemDetails(await ban(target), {
        status: 403,
        detail: BAN_TARGET_ROLE_TOO_HIGH_DETAIL,
        instance: path,
      });
      assert.equal(state.bans.length, bansBefore);
      assert.equal(state.memberships.has(target), true);
    }
  });

  await t.test('never bans the owner', async () => {
    await assertProblemDetails(await ban(ownerId), {
      status: 403,
      detail: BAN_TARGET_ROLE_TOO_HIGH_DETAIL,
      instance: path,
    });
  });

  await t.test('lists and revokes bans', async () => {
    const list = await fetch(base + path, { headers: { 'x-user-id': adminId } });
    assert.equal(list.status, 200);
    const unbanned = state.bans[0]!.userId;
    const revoke = await fetch(`${base}${path}/${unbanned}`, {
      method: 'DELETE',
      headers: { 'x-user-id': adminId },
    });
    assert.equal(revoke.status, 204);
  });

  await t.test('losing the ADMINISTRATOR permission removes the authority', async () => {
    admin.permissions = ['MANAGE_ROLES'];
    await assertProblemDetails(await ban(member()), {
      status: 403,
      detail: 'missing permission to ban members of this server',
      instance: path,
    });
    const list = await fetch(base + path, { headers: { 'x-user-id': adminId } });
    assert.equal(list.status, 403);
  });
});
