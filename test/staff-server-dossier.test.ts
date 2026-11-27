import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { createApp } from '../src/app.js';
import { bearer, signAccessToken, TEST_JWT_SECRET } from './helpers/tokens.js';

const serverId = '33333333-3333-4333-8333-333333333333';
const staffId = '22222222-2222-4222-8222-222222222222';
const ownerId = '11111111-1111-4111-8111-111111111111';
const channelId = '44444444-4444-4444-8444-444444444444';
const now = new Date();

test('staff server dossier: authorization, suspended servers and isolated messaging activity', async (t) => {
  let reads = 0;
  let messagingCalls = 0;
  let unavailable = false;
  let lastInput: Record<string, unknown> = {};
  const server = {
    id: serverId,
    name: 'Comunidad suspendida',
    iconUrl: null,
    ownerId,
    createdAt: new Date('2026-01-01T12:00:00Z'),
    suspendedAt: now,
    _count: { memberships: 3 },
    suspensions: [],
  };
  const db = {
    server: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        reads++;
        return where.id === serverId ? server : null;
      },
    },
    serverReport: {
      findMany: async (query: { where: unknown; orderBy: unknown }) => {
        reads++;
        assert.deepEqual(query.where, { serverId });
        assert.deepEqual(query.orderBy, [{ createdAt: 'desc' }, { id: 'desc' }]);
        return [
          {
            id: 'report',
            targetType: 'MESSAGE',
            targetUserId: ownerId,
            reason: 'Acoso',
            messageContent: 'Evidencia',
            status: 'DISMISSED',
            createdAt: now,
          },
        ];
      },
    },
    serverSuspension: {
      findMany: async ({ where }: { where: unknown }) => {
        reads++;
        assert.deepEqual(where, { serverId });
        return [
          {
            id: 'suspension',
            reason: 'Abuso',
            suspendedBy: staffId,
            suspendedAt: now,
            reactivatedBy: null,
            reactivatedAt: null,
          },
        ];
      },
    },
    userModerationAction: {
      findMany: async ({ where }: { where: unknown }) => {
        reads++;
        assert.deepEqual(where, { serverId });
        return [
          {
            id: 'ban',
            userId: ownerId,
            action: 'SERVER_BANNED',
            actorId: staffId,
            reason: 'Spam',
            occurredAt: now,
            until: null,
          },
        ];
      },
    },
    channel: {
      findMany: async ({ where }: { where: unknown }) => {
        assert.deepEqual(where, { serverId, type: { in: ['TEXT', 'THREAD'] } });
        return [{ id: channelId }];
      },
    },
    $queryRaw: async () => [],
  } as unknown as PrismaClient;
  const oldUrl = process.env.MESSAGING_SERVICE_URL;
  const oldToken = process.env.ACTIVITY_SERVICE_TOKEN;
  process.env.MESSAGING_SERVICE_URL = 'http://messaging.test';
  process.env.ACTIVITY_SERVICE_TOKEN = 'internal-test-token';
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, options: RequestInit) => {
    messagingCalls++;
    assert.equal(url, 'http://messaging.test/internal/activity-messages');
    assert.equal(new Headers(options.headers).get('x-internal-token'), 'internal-test-token');
    lastInput = JSON.parse(options.body as string);
    if (unavailable) throw new Error('messaging offline');
    return Response.json({
      messagesSent: 2,
      messageIds: ['message-1', 'message-2'],
      activeUserIds: [ownerId],
      messageDates: {
        'message-1': now.toISOString().slice(0, 10),
        'message-2': now.toISOString().slice(0, 10),
      },
      activeUserIdsByDate: { [now.toISOString().slice(0, 10)]: [ownerId] },
    });
  }) as typeof fetch;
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
  globalThis.fetch = originalFetch;
  t.after(() => {
    if (oldUrl === undefined) delete process.env.MESSAGING_SERVICE_URL;
    else process.env.MESSAGING_SERVICE_URL = oldUrl;
    if (oldToken === undefined) delete process.env.ACTIVITY_SERVICE_TOKEN;
    else process.env.ACTIVITY_SERVICE_TOKEN = oldToken;
  });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(() => new Promise<void>((resolve) => app.close(() => resolve())));
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}/staff/servers`;
  const get = (path: string, token: string | null = signAccessToken(staffId)) =>
    fetch(`${base}/${path}`, { headers: token ? bearer(token) : {} });

  await t.test(
    'CA3: rejects anonymous, common, forged and revoked staff before reads',
    async () => {
      for (const path of [`${serverId}/dossier`, `${serverId}/activity-metrics?period=7d`]) {
        assert.equal((await get(path, null)).status, 401);
        assert.equal((await get(path, signAccessToken(ownerId, 'user'))).status, 403);
        const forged = await fetch(`${base}/${path}`, {
          headers: { ...bearer(signAccessToken(ownerId, 'user')), 'x-user-role': 'staff' },
        });
        assert.equal(forged.status, 403);
        revoked.add(staffId);
        assert.equal((await get(path)).status, 401);
        revoked.clear();
      }
      assert.equal(reads, 0);
      assert.equal(messagingCalls, 0);
    },
  );
  await t.test('validates UUID, existence, methods and activity query', async () => {
    assert.equal((await get('bad/dossier')).status, 400);
    assert.equal((await get('bad/activity-metrics?period=7d')).status, 400);
    assert.equal((await get(`${ownerId}/dossier`)).status, 404);
    assert.equal((await get(`${ownerId}/activity-metrics?period=7d`)).status, 404);
    for (const query of ['', '?period=1d', '?period=7d&period=30d', '?period=7d&extra=x'])
      assert.equal((await get(`${serverId}/activity-metrics${query}`)).status, 400);
    assert.equal(
      (
        await fetch(`${base}/${serverId}/dossier`, {
          method: 'POST',
          headers: bearer(signAccessToken(staffId)),
        })
      ).status,
      405,
    );
    assert.equal(messagingCalls, 0);
  });
  await t.test(
    'CA2: exposes creation, member count, all reports and moderation for suspended servers',
    async () => {
      const response = await get(`${serverId}/dossier`);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      const body = await response.json();
      assert.equal(body.server.createdAt, '2026-01-01T12:00:00.000Z');
      assert.equal(body.server.memberCount, 3);
      assert.equal(body.server.status, 'suspended');
      assert.equal(body.reports[0].status, 'DISMISSED');
      assert.equal(body.reports[0].messageContent, 'Evidencia');
      assert.equal(body.suspensions[0].reason, 'Abuso');
      assert.equal(body.moderationActions[0].action, 'SERVER_BANNED');
    },
  );
  await t.test(
    'staff needs no server membership to read recent messaging, including archive',
    async () => {
      const response = await get(`${serverId}/activity-metrics?period=7d`);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      const body = await response.json();
      assert.equal(body.messagesSent, 2);
      assert.equal(body.activeMembers, 1);
      assert.equal(
        body.daily.reduce(
          (sum: number, point: { messagesSent: number }) => sum + point.messagesSent,
          0,
        ),
        2,
      );
      assert.equal(lastInput.serverId, serverId);
      assert.equal(lastInput.includeArchive, true);
      assert.deepEqual(lastInput.channelIds, [channelId]);
      assert.equal(
        Date.parse(lastInput.to as string) - Date.parse(lastInput.from as string),
        7 * 86400000,
      );
    },
  );
  await t.test(
    'messaging failure is explicit and the remaining dossier stays available',
    async () => {
      unavailable = true;
      assert.equal((await get(`${serverId}/activity-metrics?period=7d`)).status, 503);
      assert.equal((await get(`${serverId}/dossier`)).status, 200);
    },
  );
});
