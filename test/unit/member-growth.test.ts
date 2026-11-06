import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { createApp } from '../../src/app.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { ForbiddenError } from '../../src/http/errors.js';
import {
  dailyMemberCounts,
  MemberGrowthService,
} from '../../src/modules/metrics/member-growth.service.js';

const serverId = '11111111-1111-4111-8111-111111111111';
const ownerId = '22222222-2222-4222-8222-222222222222';
const outsiderId = '33333333-3333-4333-8333-333333333333';
const at = (value: string) => new Date(value);

test('daily snapshots reflect joins, leaves, same-day rejoin and days without changes', () => {
  const from = at('2026-11-01T00:00:00.000Z');
  const to = at('2026-11-04T12:00:00.000Z');
  const points = dailyMemberCounts(
    [
      { userId: ownerId, joinedAt: at('2026-10-20T00:00:00Z'), leftAt: null },
      { userId: 'a', joinedAt: at('2026-11-01T10:00:00Z'), leftAt: at('2026-11-02T10:00:00Z') },
      { userId: 'a', joinedAt: at('2026-11-02T11:00:00Z'), leftAt: at('2026-11-04T09:00:00Z') },
      { userId: 'b', joinedAt: at('2026-11-03T10:00:00Z'), leftAt: null },
    ],
    from,
    to,
  );
  assert.deepEqual(points, [
    { date: '2026-11-01', members: 2 },
    { date: '2026-11-02', members: 2 },
    { date: '2026-11-03', members: 3 },
    { date: '2026-11-04', members: 2 },
  ]);
});

test('growth service returns the selected number of UTC days and authorizes before reading history', async () => {
  let reads = 0;
  const db = {
    server: { findUnique: async () => ({ id: serverId, ownerId, suspendedAt: null }) },
    membership: { findUnique: async () => null },
    membershipJoin: {
      findMany: async () => {
        reads++;
        return [{ userId: ownerId, joinedAt: at('2026-01-01T00:00:00Z'), leftAt: null }];
      },
    },
  } as unknown as PrismaClient;
  const service = new MemberGrowthService(db);
  await assert.rejects(service.get(serverId, outsiderId, '7d'), ForbiddenError);
  assert.equal(reads, 0);
  const result = await service.get(serverId, ownerId, '7d', at('2026-11-02T12:00:00Z'));
  assert.equal(result.points.length, 7);
  assert.deepEqual(result.points[0], { date: '2026-10-27', members: 1 });
  assert.deepEqual(result.points.at(-1), { date: '2026-11-02', members: 1 });
  assert.equal(reads, 1);
});

test('member growth HTTP route requires identity and administrator permission', async (t) => {
  let reads = 0;
  const db = {
    server: { findUnique: async () => ({ id: serverId, ownerId, suspendedAt: null }) },
    membership: { findUnique: async () => ({ roles: [] }) },
    membershipJoin: {
      findMany: async () => {
        reads++;
        return [];
      },
    },
  } as unknown as PrismaClient;
  const app = createApp(db);
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(() => new Promise<void>((resolve) => app.close(() => resolve())));
  const url = `http://127.0.0.1:${(app.address() as AddressInfo).port}/servers/${serverId}/member-growth?period=7d`;
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await fetch(url, { headers: { 'x-user-id': outsiderId } })).status, 403);
  assert.equal(reads, 0);
  const response = await fetch(url, { headers: { 'x-user-id': ownerId } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const result = (await response.json()) as { points: { members: number }[] };
  assert.equal(result.points.length, 7);
  assert.ok(result.points.every(({ members }) => members === 0));
});
