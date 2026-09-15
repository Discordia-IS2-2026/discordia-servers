import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { PrismaClient } from '../src/generated/prisma/client.js';

process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';
process.env.RABBITMQ_URL ??= 'amqp://localhost';
const { createApp } = await import('../src/app.js');

const userId = '22222222-2222-4222-8222-222222222222';
const createdAt = new Date('2026-09-15T12:00:00.000Z');

test('POST servers HTTP contract', async (t) => {
  let sequence = 0;
  let transactionCalls = 0;
  let failChannelCreation = false;
  const servers: Array<{ id: string; name: string; ownerId: string }> = [];
  const memberships: Array<{ serverId: string; userId: string }> = [];
  const channels: Array<{
    serverId: string;
    name: string;
    type: 'TEXT' | 'VOICE';
    position: number;
    categoryId: null;
  }> = [];
  const tx = {
    server: {
      create: async ({ data }: { data: { name: string; ownerId: string } }) => {
        sequence++;
        const server = {
          id: `11111111-1111-4111-8111-${sequence.toString().padStart(12, '0')}`,
          ...data,
          createdAt,
          updatedAt: createdAt,
        };
        servers.push({ id: server.id, name: server.name, ownerId: server.ownerId });
        return server;
      },
    },
    membership: {
      create: async ({ data }: { data: { serverId: string; userId: string } }) => {
        memberships.push(data);
        return { id: '33333333-3333-4333-8333-333333333333', ...data, joinedAt: createdAt };
      },
    },
    channel: {
      createMany: async ({ data }: { data: typeof channels }) => {
        if (failChannelCreation) throw new Error('private database details');
        channels.push(...data);
        return { count: data.length };
      },
    },
  };
  const db = {
    $transaction: async (fn: (value: typeof tx) => unknown) => {
      transactionCalls++;
      const serverSnapshot = structuredClone(servers);
      const membershipSnapshot = structuredClone(memberships);
      const channelSnapshot = structuredClone(channels);
      try {
        return await fn(tx);
      } catch (error) {
        servers.splice(0, servers.length, ...serverSnapshot);
        memberships.splice(0, memberships.length, ...membershipSnapshot);
        channels.splice(0, channels.length, ...channelSnapshot);
        throw error;
      }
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
  const url = `http://127.0.0.1:${(app.address() as AddressInfo).port}/servers`;
  const request = (
    body: unknown,
    headers: Record<string, string> = { 'x-user-id': userId },
    method = 'POST',
  ) =>
    fetch(url, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });

  await t.test('creates the server, owner membership and default channels atomically', async () => {
    const response = await request({ name: ' Engineering ' });
    assert.equal(response.status, 201);
    const body = await response.json();
    assert.deepEqual(body, {
      id: servers[0]?.id,
      name: 'Engineering',
      ownerId: userId,
      createdAt: createdAt.toISOString(),
      updatedAt: createdAt.toISOString(),
    });
    assert.deepEqual(memberships, [{ serverId: body.id, userId }]);
    assert.deepEqual(channels, [
      {
        serverId: body.id,
        name: 'general',
        type: 'TEXT',
        position: 0,
        categoryId: null,
      },
      {
        serverId: body.id,
        name: 'general-voice',
        type: 'VOICE',
        position: 1,
        categoryId: null,
      },
    ]);
    assert.equal(transactionCalls, 1);
  });

  await t.test('does not impose an undocumented name length limit', async () => {
    const name = 's'.repeat(256);
    const response = await request({ name });
    assert.equal(response.status, 201);
    assert.equal((await response.json()).name, name);
  });

  await t.test('rejects invalid bodies without opening a transaction', async () => {
    const before = transactionCalls;
    for (const body of [
      null,
      [],
      {},
      { name: '' },
      { name: '   ' },
      { name: 1 },
      { name: 'ok', id: 'x' },
    ]) {
      assert.equal((await request(body)).status, 400);
    }
    assert.equal(transactionCalls, before);
  });

  await t.test('requires the temporary user identity', async () => {
    const before = transactionCalls;
    assert.equal((await request({ name: 'No identity' }, {})).status, 401);
    assert.equal(transactionCalls, before);
  });

  await t.test('handles malformed JSON, content type, large bodies and methods', async () => {
    assert.equal(
      (
        await fetch(url, {
          method: 'POST',
          headers: { 'x-user-id': userId, 'content-type': 'application/json' },
          body: '{',
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await request(
          { name: 'Wrong content type' },
          { 'x-user-id': userId, 'content-type': 'text/plain' },
        )
      ).status,
      415,
    );
    assert.equal((await request({ name: 'x'.repeat(17_000) })).status, 413);
    const response = await fetch(url);
    assert.equal(response.status, 405);
    assert.equal(response.headers.get('allow'), 'POST');
  });

  await t.test('rolls back every write when default channel creation fails', async () => {
    const before = {
      servers: structuredClone(servers),
      memberships: structuredClone(memberships),
      channels: structuredClone(channels),
    };
    failChannelCreation = true;
    const response = await request({ name: 'Must roll back' });
    failChannelCreation = false;
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { error: 'internal server error' });
    assert.deepEqual(servers, before.servers);
    assert.deepEqual(memberships, before.memberships);
    assert.deepEqual(channels, before.channels);
  });
});
