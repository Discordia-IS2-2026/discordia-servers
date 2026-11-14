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
const userId = '22222222-2222-4222-8222-222222222222';
const categoryId = '33333333-3333-4333-8333-333333333333';
const memberId = '55555555-5555-4555-8555-555555555555';

test('POST channels HTTP contract', async (t) => {
  let ownerId = userId;
  let exists = true;
  let categoryServerId = serverId;
  let writes = 0;
  let failure: 'none' | 'unexpected' | 'foreign-key' = 'none';
  let readFailure = false;
  const channels: Array<{
    name: string;
    serverId: string;
    categoryId: string | null;
    position: number;
  }> = [];
  const tx = {
    memberTimeout: { findUnique: async () => null },
    server: {
      findUnique: async () =>
        exists ? { id: serverId, ownerId, defaultPermissions: ['VIEW_CHANNEL'] } : null,
    },
    membership: {
      findUnique: async ({
        where,
      }: {
        where: { serverId_userId: { serverId: string; userId: string } };
      }) =>
        where.serverId_userId.serverId === serverId && where.serverId_userId.userId === memberId
          ? { serverId, userId: memberId, roles: [] }
          : null,
    },
    category: { findUnique: async () => ({ id: categoryId, serverId: categoryServerId }) },
    channel: {
      findMany: async ({ where }: { where: { serverId: string } }) => {
        if (readFailure) throw new Error('private database details');
        return channels
          .filter((channel) => channel.serverId === where.serverId)
          .map((channel) => ({
            ...channel,
            id: '44444444-4444-4444-8444-444444444444',
            topic: null,
            createdAt: new Date('2026-09-15T00:00:00Z'),
            internalField: 'must not be exposed',
          }));
      },
      findFirst: async ({
        where,
      }: {
        where: { serverId: string; categoryId: string | null; name: { equals: string } };
      }) =>
        channels.find(
          (channel) =>
            channel.serverId === where.serverId &&
            channel.categoryId === where.categoryId &&
            channel.name === where.name.equals,
        ) ?? null,
      aggregate: async ({ where }: { where: { serverId: string; categoryId: string | null } }) => {
        const positions = channels
          .filter(
            (channel) =>
              channel.serverId === where.serverId && channel.categoryId === where.categoryId,
          )
          .map((channel) => channel.position);
        return { _max: { position: positions.length ? Math.max(...positions) : null } };
      },
      updateMany: async ({
        where,
      }: {
        where: { serverId: string; categoryId: string | null; position: { gte: number } };
      }) => {
        for (const channel of channels) {
          if (
            channel.serverId === where.serverId &&
            channel.categoryId === where.categoryId &&
            channel.position >= where.position.gte
          )
            channel.position++;
        }
      },
      create: async ({
        data,
      }: {
        data: { name: string; serverId: string; categoryId: string | null; position: number };
      }) => {
        if (failure === 'unexpected') throw new Error('private database details');
        if (failure === 'foreign-key') throw { code: 'P2003' };
        writes++;
        channels.push({ ...data });
        return {
          id: '44444444-4444-4444-8444-444444444444',
          ...data,
          topic: null,
          createdAt: new Date('2026-09-15T00:00:00Z'),
        };
      },
    },
  };
  const db = {
    $transaction: async (fn: (value: typeof tx) => unknown) => {
      const snapshot = channels.map((channel) => ({ ...channel }));
      try {
        return await fn(tx);
      } catch (error) {
        channels.splice(0, channels.length, ...snapshot);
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
  const url = `http://127.0.0.1:${(app.address() as AddressInfo).port}/servers/${serverId}/channels`;
  const valid = { name: ' General ', type: 'TEXT', position: 0 };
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

  await t.test('creates a channel without category', async () => {
    const response = await request(valid);
    assert.equal(response.status, 201);
    const channel = await response.json();
    assert.equal(channel.name, 'General');
    assert.equal(channel.serverId, serverId);
    assert.equal(channel.categoryId, null);
    assert.equal(writes, 1);
  });
  await t.test('creates a voice channel in a category', async () => {
    const response = await request({ ...valid, type: 'VOICE', categoryId });
    assert.equal(response.status, 201);
    assert.equal((await response.json()).categoryId, categoryId);
  });
  await t.test('owner and members can list created text and voice channels', async () => {
    for (const user of [userId, memberId]) {
      const response = await fetch(url, { headers: { 'x-user-id': user } });
      assert.equal(response.status, 200);
      const rows = await response.json();
      assert.deepEqual(
        rows.map((row: { type: string }) => row.type),
        ['TEXT', 'VOICE'],
      );
      assert.ok(rows.every((row: { serverId: string }) => row.serverId === serverId));
      for (const row of rows) {
        assert.deepEqual(Object.keys(row).sort(), [
          'categoryId',
          'createdAt',
          'effectivePermissions',
          'id',
          'name',
          'position',
          'serverId',
          'topic',
          'type',
        ]);
        assert.equal(row.createdAt, '2026-09-15T00:00:00.000Z');
        assert.equal(row.topic, null);
      }
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
    }
    assert.equal(
      (await request({ name: 'member-create', type: 'TEXT' }, { 'x-user-id': memberId })).status,
      403,
    );
  });
  await t.test('read access validates identity, membership and resource boundaries', async () => {
    const get = (suffix: string, user?: string) =>
      fetch(url + suffix, { headers: user ? { 'x-user-id': user } : {} });
    for (const suffix of ['', '/']) {
      const instance = `/servers/${serverId}/channels${suffix}`;
      await assertProblemDetails(await get(suffix), {
        status: 401,
        detail: 'a valid x-user-id is required',
        instance,
      });
      await assertProblemDetails(await get(suffix, categoryId), {
        status: 403,
        detail: 'only server members can view channels',
        instance,
      });
    }
    await assertProblemDetails(
      await fetch(url.replace(serverId, 'invalid'), { headers: { 'x-user-id': memberId } }),
      {
        status: 400,
        detail: 'serverId must be a UUID',
        instance: '/servers/invalid/channels',
      },
    );
    exists = false;
    await assertProblemDetails(await get('', memberId), {
      status: 404,
      detail: 'server not found',
      instance: `/servers/${serverId}/channels`,
    });
    exists = true;
  });
  await t.test(
    'read failures use shared Problem Details without leaking internal data or query strings',
    async () => {
      readFailure = true;
      try {
        for (const suffix of ['', '/']) {
          const response = await fetch(`${url}${suffix}?token=private`, {
            headers: { 'x-user-id': memberId },
          });
          const problem = await assertProblemDetails(response, {
            status: 500,
            detail: 'internal server error',
            instance: `/servers/${serverId}/channels${suffix}`,
          });
          assert.equal(JSON.stringify(problem).includes('private'), false);
        }
      } finally {
        readFailure = false;
      }
    },
  );
  await t.test(
    'individual channel GET is unavailable and advertises only PATCH and DELETE',
    async () => {
      for (const suffix of [`/${categoryId}`, `/${categoryId}/`]) {
        const response = await fetch(url + suffix, { headers: { 'x-user-id': memberId } });
        await assertProblemDetails(response, {
          status: 405,
          detail: 'method not allowed',
          instance: `/servers/${serverId}/channels${suffix}`,
        });
        assert.equal(response.headers.get('allow'), 'PATCH, DELETE');
      }
    },
  );
  await t.test('appends when position is omitted', async () => {
    const response = await request({ name: 'second', type: 'TEXT' });
    assert.equal(response.status, 201);
    assert.equal((await response.json()).position, 1);
  });
  await t.test('inserts and shifts only channels in the same group', async () => {
    channels.push({ name: 'other', serverId: userId, categoryId: null, position: 0 });
    const response = await request({ ...valid, name: 'middle', position: 1 });
    assert.equal(response.status, 201);
    assert.equal((await response.json()).position, 1);
    assert.deepEqual(
      channels
        .filter((channel) => channel.serverId === serverId && channel.categoryId === null)
        .map((channel) => channel.position),
      [0, 2, 1],
    );
    assert.equal(channels.find((channel) => channel.categoryId === categoryId)?.position, 0);
    assert.equal(channels.find((channel) => channel.serverId === userId)?.position, 0);
  });
  await t.test('inserts at the beginning of a category and appends to it', async () => {
    assert.equal((await request({ ...valid, name: 'category-first', categoryId })).status, 201);
    assert.deepEqual(
      channels
        .filter((channel) => channel.categoryId === categoryId)
        .map((channel) => channel.position),
      [1, 0],
    );
    const response = await request({ name: 'last', type: 'VOICE', categoryId });
    assert.equal(response.status, 201);
    assert.equal((await response.json()).position, 2);
  });
  await t.test('rejects positions beyond the end without moving channels', async () => {
    const before = structuredClone(channels);
    assert.equal((await request({ ...valid, name: 'out-of-range', position: 100 })).status, 400);
    assert.deepEqual(channels, before);
  });
  await t.test('rejects invalid inputs without writing', async () => {
    const before = writes;
    for (const body of [
      null,
      [],
      { ...valid, name: ' ' },
      { ...valid, type: 'VIDEO' },
      { ...valid, position: null },
      { ...valid, position: -1 },
      { ...valid, position: 0.5 },
      { ...valid, position: 2147483648 },
      { ...valid, categoryId: 'bad' },
      { ...valid, serverId },
    ]) {
      assert.equal((await request(body)).status, 400);
    }
    assert.equal(writes, before);
  });
  await t.test('requires identity and server ownership', async () => {
    await assertProblemDetails(await request(valid, {}), {
      status: 401,
      instance: `/servers/${serverId}/channels`,
    });
    ownerId = categoryId;
    await assertProblemDetails(await request(valid), {
      status: 403,
      instance: `/servers/${serverId}/channels`,
    });
    ownerId = userId;
  });
  await t.test(
    'rejects exact duplicate names regardless of surrounding whitespace or channel type',
    async () => {
      const before = structuredClone(channels);
      for (const category of [null, categoryId]) {
        for (const name of ['General', ' General ']) {
          const response = await request({
            name,
            type: 'VOICE',
            categoryId: category,
            position: 0,
          });
          await assertProblemDetails(response, {
            status: 409,
            detail: 'a channel with this name already exists in this category',
            instance: `/servers/${serverId}/channels`,
          });
        }
      }
      assert.deepEqual(channels, before);
    },
  );
  await t.test('allows names that differ only in case', async () => {
    for (const category of [null, categoryId]) {
      for (const name of ['general', 'GENERAL']) {
        const response = await request({ name, type: 'TEXT', categoryId: category });
        assert.equal(response.status, 201);
        assert.equal((await response.json()).name, name);
      }
    }
  });
  await t.test('rejects missing server and category from another server', async () => {
    exists = false;
    await assertProblemDetails(await request(valid), {
      status: 404,
      instance: `/servers/${serverId}/channels`,
    });
    exists = true;
    categoryServerId = userId;
    assert.equal((await request({ ...valid, categoryId })).status, 400);
    categoryServerId = serverId;
  });
  await t.test('handles malformed JSON, content type, large bodies and methods', async () => {
    await assertProblemDetails(
      await fetch(url, {
        method: 'POST',
        headers: { 'x-user-id': userId, 'content-type': 'application/json' },
        body: '{',
      }),
      { status: 400, detail: 'invalid JSON body', instance: `/servers/${serverId}/channels` },
    );
    await assertProblemDetails(
      await request(valid, { 'x-user-id': userId, 'content-type': 'text/plain' }),
      {
        status: 415,
        detail: 'content-type must be application/json',
        instance: `/servers/${serverId}/channels`,
      },
    );
    await assertProblemDetails(await request({ ...valid, name: 'x'.repeat(17000) }), {
      status: 413,
      detail: 'request body is too large',
      instance: `/servers/${serverId}/channels`,
    });
    const response = await fetch(url, { method: 'PUT' });
    await assertProblemDetails(response, {
      status: 405,
      detail: 'method not allowed',
      instance: `/servers/${serverId}/channels`,
    });
    assert.equal(response.headers.get('allow'), 'GET, POST');
  });
  await t.test('translates a Prisma foreign-key race to conflict', async () => {
    failure = 'foreign-key';
    const response = await request({ ...valid, name: 'foreign-key-race' });
    failure = 'none';
    await assertProblemDetails(response, {
      status: 409,
      detail: 'a referenced resource changed; retry the request',
      instance: `/servers/${serverId}/channels`,
    });
  });
  await t.test('does not expose unexpected database errors', async () => {
    const before = structuredClone(channels);
    failure = 'unexpected';
    const response = await request({ ...valid, name: 'database-failure' });
    failure = 'none';
    const problem = await assertProblemDetails(response, {
      status: 500,
      detail: 'internal server error',
      instance: `/servers/${serverId}/channels`,
    });
    assert.equal(JSON.stringify(problem).includes('private database details'), false);
    assert.deepEqual(channels, before);
  });
});
