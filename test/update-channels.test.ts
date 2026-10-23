import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { assertProblemDetails } from './helpers/problem-details.js';

process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';
process.env.RABBITMQ_URL ??= 'amqp://localhost';
const { createApp } = await import('../src/app.js');

const serverId = '11111111-1111-4111-8111-111111111111';
const ownerId = '22222222-2222-4222-8222-222222222222';
const channelId = '33333333-3333-4333-8333-333333333333';
const otherId = '44444444-4444-4444-8444-444444444444';

test('PATCH channels HTTP contract', async (t) => {
  let serverExists = true;
  let failure = false;
  let writes = 0;
  const channel = {
    id: channelId,
    serverId,
    name: 'general',
    topic: null as string | null,
    type: 'TEXT',
    categoryId: null,
    position: 0,
    createdAt: new Date('2026-09-15T00:00:00Z'),
  };
  const tx = {
    server: { findUnique: async () => (serverExists ? { id: serverId, ownerId } : null) },
    membership: { findUnique: async () => null },
    channel: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        where.id === channelId ? { ...channel } : null,
      findFirst: async ({ where }: { where: { name: { equals: string } } }) =>
        where.name.equals === 'taken'
          ? { id: otherId }
          : where.name.equals === channel.name
            ? { id: channelId }
            : null,
      update: async ({ data }: { data: { name?: string; topic?: string | null } }) => {
        if (failure) throw new Error('private database details');
        writes++;
        Object.assign(channel, data);
        return { ...channel };
      },
    },
  };
  const db = {
    $transaction: async (work: (tx: unknown) => unknown) => work(tx),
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
  const path = `/servers/${serverId}/channels/${channelId}`;
  const request = (body: unknown, user: string | null = ownerId, target = path) =>
    fetch(base + target, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', ...(user ? { 'x-user-id': user } : {}) },
      body: JSON.stringify(body),
    });

  await t.test('owner edits both fields and persists them', async () => {
    const response = await request({ name: ' announcements ', topic: 'News for everyone' });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      ...channel,
      createdAt: channel.createdAt.toISOString(),
      name: 'announcements',
      topic: 'News for everyone',
    });
    assert.equal(channel.name, 'announcements');
    assert.equal(channel.topic, 'News for everyone');
    assert.equal(writes, 1);
  });
  await t.test('partial updates preserve omitted fields and support clearing topic', async () => {
    assert.equal((await request({ name: 'renamed' })).status, 200);
    assert.equal(channel.topic, 'News for everyone');
    for (const topic of ['New topic', '', null]) {
      assert.equal((await request({ topic })).status, 200);
      assert.equal(channel.topic, topic);
      assert.equal(channel.name, 'renamed');
    }
    assert.equal((await request({ name: 'renamed' })).status, 200);
  });
  await t.test('rejects other users and missing identity without writes', async () => {
    const before = { ...channel };
    const beforeWrites = writes;
    assert.equal((await request({ topic: 'forbidden' }, otherId)).status, 403);
    assert.equal((await request({ topic: 'forbidden' }, null)).status, 401);
    assert.deepEqual(channel, before);
    assert.equal(writes, beforeWrites);
  });
  await t.test('rejects invalid bodies and duplicate names atomically', async () => {
    const before = { ...channel };
    for (const body of [
      null,
      [],
      {},
      { name: '' },
      { name: ' ' },
      { name: null },
      { name: 'x'.repeat(101) },
      { topic: 3 },
      { topic: 'x'.repeat(1025) },
      { name: 'ok', type: 'VOICE' },
      { serverId: otherId },
    ]) {
      assert.equal((await request(body)).status, 400);
    }
    assert.equal((await request({ name: ' taken ', topic: 'must not persist' })).status, 409);
    assert.deepEqual(channel, before);
  });
  await t.test('validates resource IDs and server scoping', async () => {
    assert.equal(
      (await request({ name: 'ok' }, ownerId, `/servers/bad/channels/${channelId}`)).status,
      400,
    );
    assert.equal(
      (await request({ name: 'ok' }, ownerId, `/servers/${serverId}/channels/bad`)).status,
      400,
    );
    assert.equal(
      (await request({ name: 'ok' }, ownerId, `/servers/${serverId}/channels/${otherId}`)).status,
      404,
    );
    channel.serverId = otherId;
    assert.equal((await request({ name: 'ok' })).status, 404);
    channel.serverId = serverId;
    serverExists = false;
    assert.equal((await request({ name: 'ok' })).status, 404);
    serverExists = true;
  });
  await t.test('handles invalid HTTP requests and hides unexpected errors', async () => {
    const response = await fetch(base + path, { method: 'PUT' });
    await assertProblemDetails(response, {
      status: 405,
      detail: 'method not allowed',
      instance: path,
    });
    assert.equal(response.headers.get('allow'), 'PATCH, DELETE');
    await assertProblemDetails(
      await fetch(base + path, {
        method: 'PATCH',
        headers: { 'x-user-id': ownerId, 'content-type': 'application/json' },
        body: '{',
      }),
      { status: 400, instance: path },
    );
    const before = { ...channel };
    failure = true;
    const failed = await request({ topic: 'not saved' });
    await assertProblemDetails(failed, {
      status: 500,
      detail: 'internal server error',
      instance: path,
    });
    assert.deepEqual(channel, before);
  });
});
