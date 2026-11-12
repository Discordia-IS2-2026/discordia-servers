import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { createApp } from '../../src/app.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { ForbiddenError } from '../../src/http/errors.js';
import { MetricsService } from '../../src/modules/metrics/metrics.service.js';

const serverId = '11111111-1111-4111-8111-111111111111';
const ownerId = '22222222-2222-4222-8222-222222222222';
const channelIds = ['33333333-3333-4333-8333-333333333333', '44444444-4444-4444-8444-444444444444'];

test('daily activity fills empty days and deduplicates messages across batches', async () => {
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const db = {
    server: { findUnique: async () => ({ id: serverId, ownerId, suspendedAt: null }) },
    membership: { findUnique: async () => null },
    channel: { findMany: async () => Array.from({ length: 201 }, (_, id) => ({ id: String(id) })) },
    $queryRaw: async () => [{ date: yesterday, count: 2n }],
  } as unknown as PrismaClient;
  const request = (async () =>
    new Response(
      JSON.stringify({
        messagesSent: 1,
        messageIds: ['same-message'],
        activeUserIds: [ownerId],
        messageDates: { 'same-message': yesterday },
      }),
    )) as typeof fetch;
  const result = await new MetricsService(db, 'http://messaging', 'secret', request).get(
    serverId,
    ownerId,
    '7d',
  );
  assert.equal(result.messagesSent, 1);
  assert.equal(result.newMembers, 2);
  assert.deepEqual(
    result.daily?.find(({ date }) => date === yesterday),
    { date: yesterday, messagesSent: 1, newMembers: 2 },
  );
  assert.equal(
    result.daily?.reduce((sum, point) => sum + point.messagesSent, 0),
    1,
  );
  assert.equal(
    result.daily?.filter((point) => point.messagesSent === 0 && point.newMembers === 0).length,
    7,
  );
});

test('daily activity rejects message dates outside the requested window', async () => {
  const db = {
    server: { findUnique: async () => ({ id: serverId, ownerId, suspendedAt: null }) },
    membership: { findUnique: async () => null },
    channel: { findMany: async () => [] },
    $queryRaw: async () => [],
  } as unknown as PrismaClient;
  const request = (async () =>
    new Response(
      JSON.stringify({
        messagesSent: 1,
        messageIds: ['a'],
        activeUserIds: [],
        messageDates: { a: '2000-01-01' },
      }),
    )) as typeof fetch;
  await assert.rejects(
    new MetricsService(db, 'http://messaging', 'secret', request).get(serverId, ownerId, '7d'),
    /unavailable/,
  );
});

test('daily active members deduplicate authors across messages and channel batches', async () => {
  const date = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const db = {
    server: { findUnique: async () => ({ id: serverId, ownerId, suspendedAt: null }) },
    membership: { findUnique: async () => null },
    channel: { findMany: async () => Array.from({ length: 201 }, (_, id) => ({ id: String(id) })) },
    $queryRaw: async () => [],
  } as unknown as PrismaClient;
  let batch = 0;
  const request = (async () => {
    batch++;
    return new Response(
      JSON.stringify({
        messagesSent: 2,
        messageIds: [`${batch}-a`, `${batch}-b`],
        activeUserIds: ['alice', 'bob'],
        messageDates: { [`${batch}-a`]: date, [`${batch}-b`]: date },
        activeUserIdsByDate: { [date]: batch === 1 ? ['alice'] : ['alice', 'bob'] },
      }),
    );
  }) as typeof fetch;
  const result = await new MetricsService(db, 'http://messaging', 'secret', request).get(
    serverId,
    ownerId,
    '7d',
  );
  assert.equal(result.daily?.find((point) => point.date === date)?.activeMembers, 2);
  assert.equal(result.daily?.find((point) => point.date !== date)?.activeMembers, 0);
});

test('activity metrics combine message authors and join history in the same period', async () => {
  const db = {
    server: { findUnique: async () => ({ id: serverId, ownerId, suspendedAt: null }) },
    membership: { findUnique: async () => null },
    channel: { findMany: async () => channelIds.map((id) => ({ id })) },
    $queryRaw: async () => [{ count: 3n }],
  } as unknown as PrismaClient;
  const sent: unknown[] = [];
  const request = (async (_url: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)));
    return new Response(
      JSON.stringify({
        messagesSent: 8,
        messageIds: Array.from({ length: 8 }, (_, index) => String(index)),
        activeUserIds: [ownerId, '55555555-5555-4555-8555-555555555555'],
      }),
      { status: 200 },
    );
  }) as typeof fetch;
  const result = await new MetricsService(db, 'http://messaging:4030', 'secret', request).get(
    serverId,
    ownerId,
    '7d',
  );
  assert.equal(result.messagesSent, 8);
  assert.equal(result.activeMembers, 2);
  assert.equal(result.newMembers, 3);
  assert.equal(result.hasActivity, true);
  assert.equal(new Date(result.to).getTime() - new Date(result.from).getTime(), 7 * 86_400_000);
  assert.equal(sent.length, 1);
  assert.deepEqual((sent[0] as { channelIds: string[] }).channelIds, channelIds);
  assert.equal((sent[0] as { includeArchive: boolean }).includeArchive, true);
});

test('activity archive is queried even without current channels', async () => {
  const db = {
    server: { findUnique: async () => ({ id: serverId, ownerId, suspendedAt: null }) },
    membership: { findUnique: async () => null },
    channel: { findMany: async () => [] },
    $queryRaw: async () => [{ count: 0n }],
  } as unknown as PrismaClient;
  const sent: unknown[] = [];
  const request = (async (_url: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)));
    return new Response(
      JSON.stringify({ messagesSent: 2, messageIds: ['a', 'b'], activeUserIds: [ownerId] }),
    );
  }) as typeof fetch;
  const result = await new MetricsService(db, 'http://messaging:4030', 'secret', request).get(
    serverId,
    ownerId,
    '7d',
  );
  assert.equal(result.messagesSent, 2);
  assert.deepEqual(
    sent.map((item) => ({
      channelIds: (item as { channelIds: string[] }).channelIds,
      includeArchive: (item as { includeArchive: boolean }).includeArchive,
    })),
    [{ channelIds: [], includeArchive: true }],
  );
});

test('activity archive is counted once when channels require multiple batches', async () => {
  const channels = Array.from({ length: 201 }, (_, index) => ({ id: String(index) }));
  const db = {
    server: { findUnique: async () => ({ id: serverId, ownerId, suspendedAt: null }) },
    membership: { findUnique: async () => null },
    channel: { findMany: async () => channels },
    $queryRaw: async () => [{ count: 0n }],
  } as unknown as PrismaClient;
  const sent: { includeArchive: boolean; channelIds: string[] }[] = [];
  const request = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { includeArchive: boolean; channelIds: string[] };
    sent.push(body);
    return new Response(
      JSON.stringify({
        messagesSent: body.includeArchive ? 10 : 2,
        messageIds: body.includeArchive
          ? Array.from({ length: 10 }, (_, index) => String(index))
          : ['9', '10'],
        activeUserIds: [ownerId],
      }),
    );
  }) as typeof fetch;
  const result = await new MetricsService(db, 'http://messaging:4030', 'secret', request).get(
    serverId,
    ownerId,
    '7d',
  );
  assert.equal(result.messagesSent, 11);
  assert.deepEqual(
    sent.map(({ includeArchive, channelIds }) => [includeArchive, channelIds.length]),
    [
      [true, 200],
      [false, 1],
    ],
  );
});

test('activity metrics refuse a non-administrator before reading activity data', async () => {
  let queried = false;
  const db = {
    server: { findUnique: async () => ({ id: serverId, ownerId, suspendedAt: null }) },
    membership: { findUnique: async () => ({ roles: [] }) },
    channel: {
      findMany: async () => {
        queried = true;
        return [];
      },
    },
    $queryRaw: async () => {
      queried = true;
      return [];
    },
  } as unknown as PrismaClient;
  await assert.rejects(
    new MetricsService(db, 'http://messaging:4030', 'secret').get(serverId, channelIds[0]!, '7d'),
    ForbiddenError,
  );
  assert.equal(queried, false);
});

test('activity metrics deny non-members and members without ADMINISTRATOR', async (t) => {
  const actorId = '66666666-6666-4666-8666-666666666666';
  for (const roles of [null, [], [{ role: { permissions: ['MANAGE_ROLES'] } }]]) {
    await t.test(
      roles === null ? 'non-member' : roles.length === 0 ? 'member' : 'role manager',
      async () => {
        let activityReads = 0;
        const db = {
          server: { findUnique: async () => ({ id: serverId, ownerId, suspendedAt: null }) },
          membership: { findUnique: async () => (roles === null ? null : { roles }) },
          channel: {
            findMany: async () => {
              activityReads++;
              return [];
            },
          },
          $queryRaw: async () => {
            activityReads++;
            return [{ count: 0n }];
          },
        } as unknown as PrismaClient;
        let messagingCalls = 0;
        const request = (async () => {
          messagingCalls++;
          return new Response();
        }) as typeof fetch;
        await assert.rejects(
          new MetricsService(db, 'http://messaging:4030', 'secret', request).get(
            serverId,
            actorId,
            '7d',
          ),
          (error: unknown) => error instanceof ForbiddenError && error.status === 403,
        );
        assert.equal(activityReads, 0);
        assert.equal(messagingCalls, 0);
      },
    );
  }
});

test('activity metrics allow a member with ADMINISTRATOR', async () => {
  const actorId = '66666666-6666-4666-8666-666666666666';
  const db = {
    server: { findUnique: async () => ({ id: serverId, ownerId, suspendedAt: null }) },
    membership: {
      findUnique: async () => ({ roles: [{ role: { permissions: ['ADMINISTRATOR'] } }] }),
    },
    channel: { findMany: async () => [] },
    $queryRaw: async () => [{ count: 0n }],
  } as unknown as PrismaClient;
  const request = (async () =>
    new Response(
      JSON.stringify({
        messagesSent: 0,
        messageIds: [],
        activeUserIds: [],
      }),
    )) as typeof fetch;
  const result = await new MetricsService(db, 'http://messaging:4030', 'secret', request).get(
    serverId,
    actorId,
    '7d',
  );
  assert.equal(result.hasActivity, false);
});

test('activity metrics HTTP route rejects missing identity and non-admins', async (t) => {
  const actorId = '66666666-6666-4666-8666-666666666666';
  const db = {
    server: { findUnique: async () => ({ id: serverId, ownerId, suspendedAt: null }) },
    membership: { findUnique: async () => ({ roles: [] }) },
  } as unknown as PrismaClient;
  const app = createApp(db);
  app.listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise<void>((resolve) => app.close(() => resolve()));
  });
  await once(app, 'listening');
  const url = `http://127.0.0.1:${(app.address() as AddressInfo).port}/servers/${serverId}/activity-metrics?period=7d`;

  const anonymous = await fetch(url);
  assert.equal(anonymous.status, 401);
  const regularMember = await fetch(url, { headers: { 'x-user-id': actorId } });
  assert.equal(regularMember.status, 403);
  assert.equal(
    regularMember.headers.get('content-type')?.includes('application/problem+json'),
    true,
  );
});
