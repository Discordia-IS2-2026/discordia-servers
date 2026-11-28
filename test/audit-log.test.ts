import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { createApp } from '../src/app.js';
import { BadRequestError } from '../src/http/errors.js';
import { bearer, signAccessToken, TEST_JWT_SECRET } from './helpers/tokens.js';
import {
  auditLogCursor,
  parseListAuditLog,
} from '../src/modules/audit-log/dtos/list-audit-log.dto.js';

test('audit log validates bounded pagination and opaque cursors', () => {
  assert.deepEqual(parseListAuditLog(new URLSearchParams()), {
    limit: 50,
    cursor: null,
    order: 'desc',
  });
  const timestamp = new Date('2026-11-27T12:00:00.000Z');
  const id = randomUUID();
  const cursor = auditLogCursor.encode(timestamp, id);
  assert.deepEqual(parseListAuditLog(new URLSearchParams({ limit: '1', cursor })), {
    limit: 1,
    cursor: { timestamp, id },
    order: 'desc',
  });
  for (const query of [
    'limit=0',
    'limit=101',
    'limit=1&limit=2',
    'cursor=',
    'cursor=nope',
    'other=1',
    `cursor=${cursor}&cursor=${cursor}`,
    'action=UNKNOWN',
    'action=',
    'action=SERVER_BANNED&action=SERVER_KICKED',
    'actorId=invalid',
    'actorId=',
    'actorId=none&actorId=none',
    'userId=none',
    'userId=',
    'order=oldest',
    'order=asc&order=desc',
  ]) {
    assert.throws(() => parseListAuditLog(new URLSearchParams(query)), BadRequestError);
  }
  assert.deepEqual(
    parseListAuditLog(
      new URLSearchParams({ action: 'SERVER_BANNED', actorId: 'none', userId: id, order: 'asc' }),
    ),
    {
      limit: 50,
      cursor: null,
      order: 'asc',
      action: 'SERVER_BANNED',
      actorId: null,
      userId: id,
    },
  );
});

test('audit log HTTP: moderator access, chronological pages and no reads for denied members', async (t) => {
  const serverId = randomUUID();
  const ownerId = randomUUID();
  const adminId = randomUUID();
  const memberId = randomUUID();
  const targetId = randomUUID();
  const revoked = new Set<string>();
  let administrator = true;
  let serverReads = 0;
  let server: { id: string; ownerId: string; suspendedAt: Date | null } | null = {
    id: serverId,
    ownerId,
    suspendedAt: null,
  };
  const queries: Record<string, unknown>[] = [];
  const rows = ['SERVER_UNBANNED', 'SERVER_BANNED'].map((action) => ({
    id: randomUUID(),
    action,
    actorId: adminId,
    userId: targetId,
    occurredAt: new Date('2026-11-27T12:00:00.000Z'),
    reason: 'Convivencia',
    until: null,
  }));
  const db = {
    server: {
      findUnique: async () => {
        serverReads++;
        return server;
      },
    },
    membership: {
      findUnique: async ({
        where,
        include,
      }: {
        where: { serverId_userId: { userId: string } };
        include: unknown;
      }) => {
        assert.deepEqual(include, {
          roles: { where: { role: { serverId } }, include: { role: true } },
        });
        const id = where.serverId_userId.userId;
        return id === adminId && administrator
          ? { roles: [{ role: { permissions: ['ADMINISTRATOR'] } }] }
          : id === memberId
            ? { roles: [{ role: { permissions: ['MANAGE_ROLES', 'MANAGE_MESSAGES'] } }] }
            : null;
      },
    },
    userModerationAction: {
      findMany: async (query: Record<string, unknown>) => {
        queries.push(query);
        if (Array.isArray(query.distinct))
          return query.distinct[0] === 'actorId'
            ? [{ actorId: adminId }, { actorId: null }]
            : [{ userId: targetId }];
        return rows;
      },
    },
  } as unknown as PrismaClient;
  const app = createApp(
    db,
    {},
    {},
    {},
    { secret: TEST_JWT_SECRET, isSessionRevoked: async (id) => revoked.has(id) },
  );
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(() => new Promise<void>((resolve) => app.close(() => resolve())));
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}/servers/${serverId}/audit-log`;
  const get = (userId?: string, query = '', method = 'GET') =>
    fetch(base + query, { method, headers: userId ? bearer(signAccessToken(userId, 'user')) : {} });

  assert.equal((await get()).status, 401);
  assert.equal((await get(memberId)).status, 403);
  assert.equal((await get(randomUUID())).status, 403);
  assert.equal(queries.length, 0);
  const readsBeforeInvalid = serverReads;
  for (const suffix of ['', '/participants']) {
    for (const headers of [
      { 'x-user-id': ownerId, 'x-user-role': 'staff' },
      { ...bearer('invalid'), 'x-user-id': ownerId },
      bearer(signAccessToken(ownerId, 'user', { type: 'refresh' })),
      bearer(signAccessToken(ownerId, 'user', { secret: 'wrong-secret' })),
      bearer(signAccessToken(ownerId, 'user', { iat: Math.floor(Date.now() / 1000) - 7200 })),
    ])
      assert.equal((await fetch(base + suffix, { headers })).status, 401);
    const forged = await fetch(base + suffix, {
      headers: {
        ...bearer(signAccessToken(memberId, 'staff')),
        'x-user-id': ownerId,
        'x-user-role': 'staff',
      },
    });
    assert.equal(forged.status, 403);
  }
  assert.equal(serverReads, readsBeforeInvalid + 2);
  assert.equal(queries.length, 0);
  revoked.add(ownerId);
  const readsBeforeRevocation = serverReads;
  for (const suffix of ['', '/participants']) {
    assert.equal(
      (await fetch(base + suffix, { headers: bearer(signAccessToken(ownerId, 'user')) })).status,
      401,
    );
  }
  assert.equal(serverReads, readsBeforeRevocation);
  revoked.clear();
  const participantRequest = (id?: string) =>
    fetch(base + '/participants', { headers: id ? bearer(signAccessToken(id, 'user')) : {} });
  assert.equal((await participantRequest()).status, 401);
  assert.equal((await participantRequest(memberId)).status, 403);
  assert.equal(queries.length, 0);
  const response = await get(ownerId, '?limit=1');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const first = await response.json();
  assert.equal(first.data.length, 1);
  assert.equal(first.data[0].actorId, adminId);
  assert.equal(first.data[0].userId, targetId);
  assert.equal(first.data[0].occurredAt, rows[0].occurredAt.toISOString());
  assert.equal(auditLogCursor.decode(first.nextCursor).id, rows[0].id);
  assert.equal(queries[0].take, 2);
  assert.deepEqual(queries[0].orderBy, [{ occurredAt: 'desc' }, { id: 'desc' }]);
  assert.equal((await get(adminId, `?cursor=${first.nextCursor}`)).status, 200);
  assert.deepEqual(queries[1].where, {
    serverId,
    OR: [
      { occurredAt: { lt: rows[0].occurredAt } },
      { occurredAt: rows[0].occurredAt, id: { lt: rows[0].id } },
    ],
  });
  const asc = await get(
    ownerId,
    `?limit=1&order=asc&action=SERVER_BANNED&actorId=${adminId}&userId=${targetId}&cursor=${first.nextCursor}`,
  );
  assert.equal(asc.status, 200);
  assert.deepEqual(queries[2].orderBy, [{ occurredAt: 'asc' }, { id: 'asc' }]);
  assert.deepEqual(queries[2].where, {
    serverId,
    action: 'SERVER_BANNED',
    actorId: adminId,
    userId: targetId,
    OR: [
      { occurredAt: { gt: rows[0].occurredAt } },
      { occurredAt: rows[0].occurredAt, id: { gt: rows[0].id } },
    ],
  });
  const participants = await participantRequest(ownerId);
  assert.equal(participants.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(await participants.json(), { actorIds: [adminId, null], userIds: [targetId] });
  const beforeDowngrade = queries.length;
  administrator = false;
  assert.equal((await get(adminId)).status, 403);
  assert.equal((await participantRequest(adminId)).status, 403);
  assert.equal(queries.length, beforeDowngrade);
  administrator = true;
  rows.length = 0;
  assert.deepEqual(await (await get(ownerId)).json(), { data: [], nextCursor: null });
  const reads = queries.length;
  assert.equal((await get(ownerId, '?limit=101')).status, 400);
  assert.equal((await get(ownerId, '', 'POST')).status, 405);
  server!.suspendedAt = new Date();
  assert.equal((await get(ownerId)).status, 403);
  server = null;
  assert.equal((await get(ownerId)).status, 404);
  assert.equal(queries.length, reads);
});
