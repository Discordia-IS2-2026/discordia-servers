import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { assertProblemDetails } from './helpers/problem-details.js';

process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';
process.env.RABBITMQ_URL ??= 'amqp://localhost';
const { createApp } = await import('../src/app.js');

const userId = '22222222-2222-4222-8222-222222222222';

test('GET current user servers HTTP contract', async (t) => {
  let rows = [
    {
      server: {
        id: '11111111-1111-4111-8111-111111111111',
        name: 'First',
        iconUrl: null,
        bannerUrl: null as string | null,
        ownerId: userId,
        suspendedAt: null as Date | null,
      },
    },
    {
      server: {
        id: '11111111-1111-4111-8111-222222222222',
        name: 'Second',
        iconUrl: 'https://media.discordia.test/second.png',
        bannerUrl:
          'https://media.discordia.test/server_banner/66c25175-e967-43c6-a452-88364d95dd33.png' as
            string | null,
        ownerId: '33333333-3333-4333-8333-333333333333',
        suspendedAt: new Date('2026-10-16T12:00:00.000Z') as Date | null,
      },
    },
  ];
  let receivedQuery: unknown;
  const db = {
    membership: {
      findMany: async (query: unknown) => {
        receivedQuery = query;
        return rows;
      },
    },
  } as unknown as PrismaClient;
  const app = createApp(db);
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(
    () =>
      new Promise<void>((resolve, reject) =>
        app.close((error) => (error ? reject(error) : resolve())),
      ),
  );
  const url = `http://127.0.0.1:${(app.address() as AddressInfo).port}/servers/me`;

  const response = await fetch(url, { headers: { 'x-user-id': userId } });
  assert.equal(response.status, 200);
  // Un servidor suspendido se sigue listando, con su estado, sin exponer la fecha.
  assert.deepEqual(await response.json(), {
    data: rows.map(({ server: { suspendedAt, ...server } }) => ({
      ...server,
      status: suspendedAt ? 'suspended' : 'active',
    })),
  });
  assert.deepEqual(
    (await (await fetch(url, { headers: { 'x-user-id': userId } })).json()).data.map(
      (server: { status: string }) => server.status,
    ),
    ['active', 'suspended'],
  );
  assert.deepEqual(receivedQuery, {
    where: { userId },
    orderBy: [{ joinedAt: 'asc' }, { serverId: 'asc' }],
    select: {
      server: {
        select: {
          id: true,
          name: true,
          iconUrl: true,
          bannerUrl: true,
          ownerId: true,
          suspendedAt: true,
        },
      },
    },
  });

  rows = [];
  assert.deepEqual(await (await fetch(url, { headers: { 'x-user-id': userId } })).json(), {
    data: [],
  });

  await assertProblemDetails(await fetch(url), { status: 401, instance: '/servers/me' });

  const wrongMethod = await fetch(url, {
    method: 'POST',
    headers: { 'x-user-id': userId },
  });
  await assertProblemDetails(wrongMethod, {
    status: 405,
    detail: 'method not allowed',
    instance: '/servers/me',
  });
  assert.equal(wrongMethod.headers.get('allow'), 'GET');
});
