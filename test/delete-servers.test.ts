import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { assertProblemDetails } from './helpers/problem-details.js';

process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';
process.env.RABBITMQ_URL ??= 'amqp://localhost';
const { createApp } = await import('../src/app.js');

test('server deletion requires owner and exact explicit confirmation', async (t) => {
  const serverId = randomUUID();
  const ownerId = randomUUID();
  const calls: string[] = [];
  const channelIds = [randomUUID(), randomUUID()];
  const channelCreatedAt = new Date('2026-09-20T10:00:00.000Z');
  const prunedOutbox: unknown[] = [];
  const events: Array<{ id: string; type: string; payload: Record<string, unknown> }> = [];
  let exists = true;
  const tx = {
    server: {
      findUnique: async () => (exists ? { id: serverId, ownerId, name: 'Study' } : null),
      delete: async () => {
        calls.push('server');
        exists = false;
      },
    },
    channel: {
      findMany: async () => channelIds.map((id) => ({ id, createdAt: channelCreatedAt })),
      deleteMany: async () => {
        calls.push('channels');
      },
    },
    category: {
      deleteMany: async () => {
        calls.push('categories');
      },
    },
    outboxEvent: {
      createMany: async ({ data }: { data: typeof events }) => {
        events.push(...data);
        calls.push('outbox');
      },
    },
  };
  const db = {
    $transaction: async (work: (transaction: typeof tx) => unknown) => work(tx),
    // La poda corre después del commit, con el cliente normal y no con el de la transacción.
    outboxEvent: {
      deleteMany: async ({ where }: { where: unknown }) => {
        prunedOutbox.push(where);
        calls.push('published-outbox');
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
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const request = (
    body?: unknown,
    user: string | null = ownerId,
    method = 'DELETE',
    id = serverId,
  ) =>
    fetch(`${base}/servers/${id}`, {
      method,
      headers: { 'content-type': 'application/json', ...(user ? { 'x-user-id': user } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  for (const body of [
    undefined,
    null,
    [],
    {},
    { confirm: true },
    { confirmationName: '' },
    { confirmationName: 1 },
    { confirmationName: 'x'.repeat(101) },
    { confirmationName: 'Study', extra: true },
    { confirmationName: 'study' },
    { confirmationName: ' Study ' },
  ]) {
    await assertProblemDetails(await request(body), { status: 400 });
  }
  await assertProblemDetails(await request({ confirmationName: 'Study' }, randomUUID()), {
    status: 403,
  });
  await assertProblemDetails(await request({ confirmationName: 'Study' }, null), { status: 401 });
  await assertProblemDetails(
    await request({ confirmationName: 'Study' }, ownerId, 'DELETE', 'bad'),
    { status: 400 },
  );
  const wrongMethod = await request(undefined, ownerId, 'GET');
  await assertProblemDetails(wrongMethod, { status: 405 });
  assert.equal(wrongMethod.headers.get('allow'), 'PATCH, DELETE');
  assert.deepEqual(calls, []);
  assert.equal(exists, true);
  const response = await request({ confirmationName: 'Study' });
  assert.equal(response.status, 204);
  assert.equal(await response.text(), '');
  assert.deepEqual(calls, ['channels', 'categories', 'server', 'outbox', 'published-outbox']);
  // Todo lo de este servidor salvo los eventos de borrado pendientes, que tienen que salir.
  assert.deepEqual(prunedOutbox, [
    {
      payload: { path: ['serverId'], equals: serverId },
      OR: [
        { publishedAt: { not: null } },
        { type: { notIn: ['server.deleted', 'channel.deleted'] } },
      ],
    },
  ]);
  assert.deepEqual(
    events.map(({ type }) => type),
    ['channel.deleted', 'channel.deleted', 'server.deleted'],
  );
  assert.equal(new Set(events.map(({ id }) => id)).size, 3);
  assert.deepEqual(
    events.slice(0, 2).map(({ payload }) => payload.channelId),
    channelIds,
  );
  assert.ok(events.every(({ payload }) => payload.serverId === serverId));
  assert.ok(events.every(({ payload }) => payload.deletedBy === ownerId));
  // messaging acota con esto los buckets que purga.
  assert.ok(
    events
      .slice(0, 2)
      .every(({ payload }) => payload.channelCreatedAt === channelCreatedAt.toISOString()),
  );
  await assertProblemDetails(await request({ confirmationName: 'Study' }), { status: 404 });
});
