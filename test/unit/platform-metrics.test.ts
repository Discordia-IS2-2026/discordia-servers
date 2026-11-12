import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../../src/app.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { HttpError } from '../../src/http/errors.js';
import { PlatformMetricsService } from '../../src/modules/metrics/platform-metrics.service.js';
import { bearer, signAccessToken, TEST_JWT_SECRET } from '../helpers/tokens.js';

const serverA = '11111111-1111-4111-8111-111111111111';
const serverB = '22222222-2222-4222-8222-222222222222';
const author = '33333333-3333-4333-8333-333333333333';

test('global daily metrics count creations, empty days and distinct authors across servers', async () => {
  const createdAt = new Date(Date.now() - 86_400_000);
  const date = createdAt.toISOString().slice(0, 10);
  const db = {
    serverCreation: {
      count: async () => 2,
      findMany: async () => [
        { id: serverA, createdAt },
        { id: serverB, createdAt },
      ],
    },
    channel: { findMany: async () => [] },
  } as unknown as PrismaClient;
  const request = (async (_url: string, init: RequestInit) => {
    const { serverId } = JSON.parse(String(init.body));
    return new Response(
      JSON.stringify({
        messagesSent: 1,
        messageIds: [serverId],
        activeUserIds: [author],
        messageDates: { [serverId]: date },
        activeUserIdsByDate: { [date]: [author] },
      }),
    );
  }) as typeof fetch;
  const result = await new PlatformMetricsService(db, 'http://messaging', 'secret', request).get(
    '7d',
  );
  assert.deepEqual(
    result.daily?.find((point) => point.date === date),
    {
      date,
      activeUsers: 1,
      serversCreated: 2,
      messagesSent: 2,
    },
  );
  assert.equal(result.daily?.find((point) => point.date !== date)?.activeUsers, 0);
  assert.equal(
    result.daily?.reduce((sum, point) => sum + point.messagesSent, 0),
    result.messagesSent,
  );
});

test('global metrics aggregate server activity and deduplicate authors across servers', async () => {
  const calls: {
    serverId: string;
    includeArchive: boolean;
    channelIds: string[];
    from: string;
    to: string;
  }[] = [];
  const db = {
    serverCreation: {
      count: async () => 1,
      findMany: async () => [{ id: serverA }, { id: serverB }],
    },
    channel: { findMany: async () => [{ id: 'channel-a', serverId: serverA }] },
  } as unknown as PrismaClient;
  const request = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    calls.push(body);
    return new Response(
      JSON.stringify({
        messagesSent: 1,
        messageIds: [body.serverId],
        activeUserIds: [author],
      }),
    );
  }) as typeof fetch;

  const result = await new PlatformMetricsService(
    db,
    'http://messaging:4030',
    'secret',
    request,
  ).get('7d');
  assert.equal(result.activeUsers, 1);
  assert.equal(result.messagesSent, 2);
  assert.equal(result.serversCreated, 1);
  assert.equal(new Date(result.to).getTime() - new Date(result.from).getTime(), 7 * 86_400_000);
  assert.deepEqual(
    calls.map(({ serverId, includeArchive, channelIds }) => [serverId, includeArchive, channelIds]),
    [
      [serverA, true, ['channel-a']],
      [serverB, true, []],
    ],
  );
  assert.ok(calls.every(({ from, to }) => from === result.from && to === result.to));
});

test('global metrics return zeroes when no server exists', async () => {
  const db = {
    serverCreation: { count: async () => 0, findMany: async () => [] },
    channel: { findMany: async () => [] },
  } as unknown as PrismaClient;
  const request = (async () => {
    throw new Error('unexpected call');
  }) as typeof fetch;
  const result = await new PlatformMetricsService(
    db,
    'http://messaging:4030',
    'secret',
    request,
  ).get('30d');
  assert.equal(result.activeUsers, 0);
  assert.equal(result.messagesSent, 0);
  assert.equal(result.serversCreated, 0);
});

test('global metrics fail closed if message activity cannot be read', async () => {
  const db = {
    serverCreation: { count: async () => 0, findMany: async () => [{ id: serverA }] },
    channel: { findMany: async () => [] },
  } as unknown as PrismaClient;
  const request = (async () => new Response('unavailable', { status: 503 })) as typeof fetch;
  await assert.rejects(
    new PlatformMetricsService(db, 'http://messaging:4030', 'secret', request).get('90d'),
    (error: unknown) => error instanceof HttpError && error.status === 503,
  );
});

test('GET /staff/metrics requires staff, validates period, and never reads data for non-staff', async (t) => {
  let reads = 0;
  const db = {
    serverCreation: {
      count: async () => {
        reads++;
        return 0;
      },
      findMany: async () => [],
    },
    channel: { findMany: async () => [] },
  } as unknown as PrismaClient;
  const app = createApp(
    db,
    {},
    {},
    {},
    { secret: TEST_JWT_SECRET, isSessionRevoked: async () => false },
  );
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(() => new Promise<void>((resolve) => app.close(() => resolve())));
  const url = `http://127.0.0.1:${(app.address() as AddressInfo).port}/staff/metrics`;

  assert.equal((await fetch(`${url}?period=7d`)).status, 401);
  assert.equal(
    (await fetch(`${url}?period=7d`, { headers: bearer(signAccessToken(author, 'user')) })).status,
    403,
  );
  assert.equal(reads, 0);
  assert.equal((await fetch(url, { headers: bearer(signAccessToken(author)) })).status, 400);
  assert.equal(
    (await fetch(`${url}?period=other`, { headers: bearer(signAccessToken(author)) })).status,
    400,
  );
  assert.equal(reads, 0);
});

test('GET /staff/metrics returns the selected window to staff', async (t) => {
  const db = {
    serverCreation: { count: async () => 2, findMany: async () => [] },
    channel: { findMany: async () => [] },
  } as unknown as PrismaClient;
  const previousUrl = process.env.MESSAGING_SERVICE_URL;
  const previousToken = process.env.ACTIVITY_SERVICE_TOKEN;
  process.env.MESSAGING_SERVICE_URL = 'http://messaging:4030';
  process.env.ACTIVITY_SERVICE_TOKEN = 'secret';
  const app = createApp(
    db,
    {},
    {},
    {},
    { secret: TEST_JWT_SECRET, isSessionRevoked: async () => false },
  );
  if (previousUrl === undefined) delete process.env.MESSAGING_SERVICE_URL;
  else process.env.MESSAGING_SERVICE_URL = previousUrl;
  if (previousToken === undefined) delete process.env.ACTIVITY_SERVICE_TOKEN;
  else process.env.ACTIVITY_SERVICE_TOKEN = previousToken;
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(() => new Promise<void>((resolve) => app.close(() => resolve())));
  const url = `http://127.0.0.1:${(app.address() as AddressInfo).port}/staff/metrics?period=90d`;
  const response = await fetch(url, { headers: bearer(signAccessToken(author)) });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const body = (await response.json()) as {
    period: string;
    from: string;
    to: string;
    activeUsers: number;
    serversCreated: number;
    messagesSent: number;
  };
  assert.equal(body.period, '90d');
  assert.equal(new Date(body.to).getTime() - new Date(body.from).getTime(), 90 * 86_400_000);
  assert.equal(body.activeUsers, 0);
  assert.equal(body.serversCreated, 2);
  assert.equal(body.messagesSent, 0);
});
