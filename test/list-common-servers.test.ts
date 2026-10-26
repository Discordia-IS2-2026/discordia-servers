import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { assertProblemDetails } from './helpers/problem-details.js';

process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';
process.env.RABBITMQ_URL ??= 'amqp://localhost';
const { createApp } = await import('../src/app.js');

const viewerId = '22222222-2222-4222-8222-222222222222';
const targetId = '33333333-3333-4333-8333-333333333333';

test('GET common servers HTTP contract', async (t) => {
  let rows = [
    {
      server: {
        id: '11111111-1111-4111-8111-111111111111',
        name: 'Compartido',
        iconUrl: null as string | null,
      },
    },
    {
      server: {
        id: '11111111-1111-4111-8111-222222222222',
        name: 'Otro compartido',
        iconUrl: 'https://media.discordia.test/icon.png',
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
  const url = `http://127.0.0.1:${(app.address() as AddressInfo).port}/servers/common/${targetId}`;

  const response = await fetch(url, { headers: { 'x-user-id': viewerId } });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { data: rows.map(({ server }) => server) });
  assert.deepEqual(receivedQuery, {
    where: {
      userId: viewerId,
      server: {
        suspendedAt: null,
        memberships: { some: { userId: targetId } },
      },
    },
    orderBy: [{ joinedAt: 'asc' }, { serverId: 'asc' }],
    select: {
      server: {
        select: { id: true, name: true, iconUrl: true },
      },
    },
  });

  rows = [];
  assert.deepEqual(await (await fetch(url, { headers: { 'x-user-id': viewerId } })).json(), {
    data: [],
  });

  await assertProblemDetails(await fetch(url), {
    status: 401,
    instance: `/servers/common/${targetId}`,
  });

  await assertProblemDetails(
    await fetch(
      `http://127.0.0.1:${(app.address() as AddressInfo).port}/servers/common/no-es-uuid`,
      { headers: { 'x-user-id': viewerId } },
    ),
    { status: 400, detail: 'userId must be a UUID' },
  );

  const wrongMethod = await fetch(url, {
    method: 'POST',
    headers: { 'x-user-id': viewerId },
  });
  await assertProblemDetails(wrongMethod, {
    status: 405,
    detail: 'method not allowed',
    instance: `/servers/common/${targetId}`,
  });
  assert.equal(wrongMethod.headers.get('allow'), 'GET');
});
