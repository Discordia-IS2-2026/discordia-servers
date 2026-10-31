import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { ForbiddenError } from '../../src/http/errors.js';
import { MetricsService } from '../../src/modules/metrics/metrics.service.js';

const serverId = '11111111-1111-4111-8111-111111111111';
const ownerId = '22222222-2222-4222-8222-222222222222';
const channelIds = [
  '33333333-3333-4333-8333-333333333333',
  '44444444-4444-4444-8444-444444444444',
];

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
    return new Response(JSON.stringify({
      messagesSent: 8,
      messageIds: Array.from({ length: 8 }, (_, index) => String(index)),
      activeUserIds: [ownerId, '55555555-5555-4555-8555-555555555555'],
    }), { status: 200 });
  }) as typeof fetch;
  const result = await new MetricsService(db, 'http://messaging:4030', 'secret', request)
    .get(serverId, ownerId, '7d');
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
    return new Response(JSON.stringify({ messagesSent: 2, messageIds: ['a', 'b'], activeUserIds: [ownerId] }));
  }) as typeof fetch;
  const result = await new MetricsService(db, 'http://messaging:4030', 'secret', request)
    .get(serverId, ownerId, '7d');
  assert.equal(result.messagesSent, 2);
  assert.deepEqual(sent.map((item) => ({
    channelIds: (item as { channelIds: string[] }).channelIds,
    includeArchive: (item as { includeArchive: boolean }).includeArchive,
  })), [{ channelIds: [], includeArchive: true }]);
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
    return new Response(JSON.stringify({
      messagesSent: body.includeArchive ? 10 : 2,
      messageIds: body.includeArchive
        ? Array.from({ length: 10 }, (_, index) => String(index))
        : ['9', '10'],
      activeUserIds: [ownerId],
    }));
  }) as typeof fetch;
  const result = await new MetricsService(db, 'http://messaging:4030', 'secret', request)
    .get(serverId, ownerId, '7d');
  assert.equal(result.messagesSent, 11);
  assert.deepEqual(sent.map(({ includeArchive, channelIds }) => [includeArchive, channelIds.length]),
    [[true, 200], [false, 1]]);
});

test('activity metrics refuse a non-administrator before reading activity data', async () => {
  let queried = false;
  const db = {
    server: { findUnique: async () => ({ id: serverId, ownerId, suspendedAt: null }) },
    membership: { findUnique: async () => ({ roles: [] }) },
    channel: { findMany: async () => { queried = true; return []; } },
    $queryRaw: async () => { queried = true; return []; },
  } as unknown as PrismaClient;
  await assert.rejects(
    new MetricsService(db, 'http://messaging:4030', 'secret').get(serverId, channelIds[0]!, '7d'),
    ForbiddenError,
  );
  assert.equal(queried, false);
});
