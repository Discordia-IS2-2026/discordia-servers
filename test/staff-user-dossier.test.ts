import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { createApp } from '../src/app.js';
import { bearer, signAccessToken, TEST_JWT_SECRET } from './helpers/tokens.js';

const userId = '11111111-1111-4111-8111-111111111111';
const staffId = '22222222-2222-4222-8222-222222222222';
const server = {
  id: '33333333-3333-4333-8333-333333333333',
  name: 'Comunidad',
  ownerId: staffId,
  suspendedAt: new Date(),
};

test('staff user dossier: authorization, target filtering and context across servers', async (t) => {
  const queries: { source: string; query: Record<string, unknown> }[] = [];
  const rows = {
    membership: [{ id: 'member-1', joinedAt: new Date(), server }],
    serverReport: [
      {
        id: 'report-1',
        targetType: 'MESSAGE',
        reason: 'Acoso',
        messageContent: 'Evidencia',
        status: 'PENDING',
        server,
      },
    ],
    membershipJoin: [{ id: 'join-1', joinedAt: new Date(), leftAt: null, server }],
    userModerationAction: [
      {
        id: 'action-1',
        serverId: server.id,
        action: 'SERVER_BANNED',
        actorId: staffId,
        reason: 'Abuso',
        occurredAt: new Date(),
        until: null,
      },
    ],
  };
  const db = Object.fromEntries(
    Object.entries(rows).map(([source, data]) => [
      source,
      {
        findMany: async (query: Record<string, unknown>) => {
          queries.push({ source, query });
          return data;
        },
      },
    ]),
  ) as unknown as PrismaClient;
  db.server = {
    findMany: async () => [{ id: server.id, name: server.name }],
  } as unknown as PrismaClient['server'];
  const revoked = new Set<string>();
  const app = createApp(
    db,
    {},
    {},
    {},
    {
      secret: TEST_JWT_SECRET,
      isSessionRevoked: async (id) => revoked.has(id),
    },
  );
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(() => new Promise<void>((resolve) => app.close(() => resolve())));
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}/staff/users`;
  const get = (id = userId, token: string | null = signAccessToken(staffId)) =>
    fetch(`${base}/${id}/dossier`, { headers: token ? bearer(token) : {} });

  await t.test('no authentication or a regular user cannot read any source', async () => {
    assert.equal((await get(userId, null)).status, 401);
    assert.equal((await get(userId, signAccessToken(staffId, 'user'))).status, 403);
    assert.equal((await get('invalid', signAccessToken(staffId, 'user'))).status, 403);
    assert.equal(queries.length, 0);
  });
  await t.test('revoked staff and malformed target are rejected before reads', async () => {
    revoked.add(staffId);
    assert.equal((await get()).status, 401);
    revoked.clear();
    assert.equal((await get('invalid')).status, 400);
    assert.equal(queries.length, 0);
  });
  await t.test('staff gets reports and measures even for a suspended server', async () => {
    const response = await get();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    const data = await response.json();
    assert.equal(data.memberships[0].server.name, 'Comunidad');
    assert.equal(data.reports[0].messageContent, 'Evidencia');
    assert.equal(data.moderationActions[0].serverName, 'Comunidad');
    assert.equal(data.recentJoins.length, 1);
    for (const { source, query } of queries) {
      assert.deepEqual(
        query.where,
        source === 'serverReport' ? { targetUserId: userId } : { userId },
      );
    }
  });
  await t.test('historical measures remain identifiable after server deletion', async () => {
    db.server = { findMany: async () => [] } as unknown as PrismaClient['server'];
    const data = await (await get()).json();
    assert.equal(data.moderationActions[0].serverId, server.id);
    assert.equal(data.moderationActions[0].serverName, null);
  });
});
