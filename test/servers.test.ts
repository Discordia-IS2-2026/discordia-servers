import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { SERVER_NAME_MAX_LENGTH } from '../src/modules/servers/servers.constants.js';
import { assertProblemDetails } from './helpers/problem-details.js';

process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';
process.env.RABBITMQ_URL ??= 'amqp://localhost';
const { createApp } = await import('../src/app.js');
const { mediaUrl } = await import('./helpers/media.js');

const userId = '22222222-2222-4222-8222-222222222222';
const createdAt = new Date('2026-09-15T12:00:00.000Z');
const outboxCreatedAt = new Date('2026-09-15T12:00:01.000Z');

interface OutboxEventRecord {
  id: string;
  type: string;
  payload: Record<string, unknown>;
  occurredAt: Date;
  createdAt: Date;
  publishedAt: null;
  attempts: number;
  nextRetryAt: null;
}

test('POST servers HTTP contract', async (t) => {
  let sequence = 0;
  let transactionCalls = 0;
  let failChannelCreation = false;
  let failOutboxCreation = false;
  const servers: Array<{ id: string; name: string; ownerId: string; iconUrl: string | null }> = [];
  const serverCreations: Array<{ id: string; createdAt: Date }> = [];
  const memberships: Array<{ serverId: string; userId: string }> = [];
  const channels: Array<{
    serverId: string;
    name: string;
    type: 'TEXT' | 'VOICE';
    position: number;
    categoryId: string | null;
  }> = [];
  const categories: Array<{ id: string; serverId: string; name: string; position: number }> = [];
  const outboxEvents: OutboxEventRecord[] = [];
  const tx = {
    server: {
      create: async ({
        data,
      }: {
        data: { name: string; ownerId: string; iconUrl: string | null };
      }) => {
        sequence++;
        const server = {
          id: `11111111-1111-4111-8111-${sequence.toString().padStart(12, '0')}`,
          ...data,
          createdAt,
          updatedAt: createdAt,
        };
        servers.push({
          id: server.id,
          name: server.name,
          ownerId: server.ownerId,
          iconUrl: server.iconUrl,
        });
        return server;
      },
    },
    serverCreation: {
      create: async ({ data }: { data: { id: string; createdAt: Date } }) => {
        serverCreations.push(data);
        return data;
      },
    },
    membership: {
      create: async ({ data }: { data: { serverId: string; userId: string } }) => {
        memberships.push(data);
        return { id: '33333333-3333-4333-8333-333333333333', ...data, joinedAt: createdAt };
      },
    },
    category: {
      create: async ({ data }: { data: { serverId: string; name: string; position: number } }) => {
        const category = { id: `category-${categories.length}`, ...data };
        categories.push(category);
        return { id: category.id };
      },
    },
    channel: {
      createMany: async ({ data }: { data: typeof channels }) => {
        if (failChannelCreation) throw new Error('private database details');
        channels.push(...data);
        return { count: data.length };
      },
    },
    outboxEvent: {
      createMany: async ({ data }: { data: Array<Omit<OutboxEventRecord, 'createdAt'>> }) => {
        if (failOutboxCreation) throw new Error('private outbox details');
        outboxEvents.push(...data.map((event) => ({ ...event, createdAt: outboxCreatedAt })));
        return { count: data.length };
      },
    },
  };
  const db = {
    $transaction: async (fn: (value: typeof tx) => unknown) => {
      transactionCalls++;
      const serverSnapshot = structuredClone(servers);
      const creationSnapshot = structuredClone(serverCreations);
      const membershipSnapshot = structuredClone(memberships);
      const channelSnapshot = structuredClone(channels);
      const outboxSnapshot = structuredClone(outboxEvents);
      try {
        return await fn(tx);
      } catch (error) {
        servers.splice(0, servers.length, ...serverSnapshot);
        serverCreations.splice(0, serverCreations.length, ...creationSnapshot);
        memberships.splice(0, memberships.length, ...membershipSnapshot);
        channels.splice(0, channels.length, ...channelSnapshot);
        outboxEvents.splice(0, outboxEvents.length, ...outboxSnapshot);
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

  await t.test('creates business data and outbox events atomically', async () => {
    const response = await request({ name: ' Engineering ' });
    assert.equal(response.status, 201);
    const body = await response.json();
    assert.deepEqual(body, {
      id: servers[0]?.id,
      name: 'Engineering',
      iconUrl: null,
      ownerId: userId,
      createdAt: createdAt.toISOString(),
      updatedAt: createdAt.toISOString(),
    });
    assert.deepEqual(memberships, [{ serverId: body.id, userId }]);
    assert.deepEqual(serverCreations, [{ id: body.id, createdAt }]);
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
    assert.equal(outboxEvents.length, 2);
    const serverCreated = outboxEvents.find((event) => event.type === 'server.created');
    const membershipAdded = outboxEvents.find((event) => event.type === 'membership.added');
    assert.ok(serverCreated);
    assert.ok(membershipAdded);
    assert.match(serverCreated.id, /^[0-9a-f-]{36}$/);
    assert.match(membershipAdded.id, /^[0-9a-f-]{36}$/);
    assert.notEqual(serverCreated.id, membershipAdded.id);
    assert.deepEqual(serverCreated.payload, {
      serverId: body.id,
      name: 'Engineering',
      iconUrl: null,
      ownerId: userId,
      createdAt: createdAt.toISOString(),
    });
    assert.deepEqual(membershipAdded.payload, {
      membershipId: '33333333-3333-4333-8333-333333333333',
      serverId: body.id,
      userId,
      joinedAt: createdAt.toISOString(),
    });
    for (const event of outboxEvents) {
      assert.deepEqual(event.occurredAt, createdAt);
      assert.deepEqual(event.createdAt, outboxCreatedAt);
      assert.equal(event.publishedAt, null);
      assert.equal(event.attempts, 0);
      assert.equal(event.nextRetryAt, null);
    }
    assert.equal(transactionCalls, 1);
  });

  await t.test('accepts the maximum name length and rejects one additional character', async () => {
    const maximumName = 's'.repeat(SERVER_NAME_MAX_LENGTH);
    const validResponse = await request({ name: maximumName });
    assert.equal(validResponse.status, 201);
    assert.equal((await validResponse.json()).name, maximumName);

    const before = transactionCalls;
    const invalidResponse = await request({ name: `${maximumName}x` });
    assert.equal(invalidResponse.status, 400);
    assert.equal(transactionCalls, before);
  });

  await t.test('persists, returns and emits an optional icon URL', async () => {
    const iconUrl = mediaUrl('server_icon/b8f6a7f5-0804-4826-a1f1-682133fc9526.png');
    const response = await request({ name: 'Icon server', iconUrl: ` ${iconUrl} ` });
    assert.equal(response.status, 201);
    assert.equal((await response.json()).iconUrl, iconUrl);
    assert.equal(servers.at(-1)?.iconUrl, iconUrl);
    const event = outboxEvents.findLast((entry) => entry.type === 'server.created');
    assert.ok(event);
    assert.equal(event.payload.iconUrl, iconUrl);
  });

  await t.test('creates the categories and channels of the chosen template', async () => {
    const response = await request({ name: 'Club', template: 'school' });
    assert.equal(response.status, 201);
    const { id } = await response.json();
    const created = categories.filter((category) => category.serverId === id);
    assert.deepEqual(
      created.map(({ name, position }) => ({ name, position })),
      [
        { name: 'Información', position: 0 },
        { name: 'Canales de texto', position: 1 },
        { name: 'Canales de voz', position: 2 },
      ],
    );
    const serverChannels = channels.filter((channel) => channel.serverId === id);
    assert.equal(serverChannels.length, 8);
    assert.ok(serverChannels.every((channel) => created.some((c) => c.id === channel.categoryId)));
    assert.deepEqual(
      serverChannels
        .filter((channel) => channel.type === 'VOICE')
        .map(({ name, position }) => ({ name, position })),
      [
        { name: 'Salón', position: 0 },
        { name: 'Sala de reuniones', position: 1 },
      ],
    );
  });

  await t.test(
    'rejects an icon outside the media storage with 400 and no server (D3)',
    async () => {
      const before = { transactions: transactionCalls, servers: servers.length };
      await assertProblemDetails(
        await request({ name: 'External icon', iconUrl: 'https://evil.example/icon.png' }),
        {
          status: 400,
          detail: `iconUrl must be a URL from the Discordia media service (${mediaUrl('...')})`,
        },
      );
      assert.deepEqual({ transactions: transactionCalls, servers: servers.length }, before);
    },
  );

  await t.test('rejects invalid bodies without opening a transaction', async () => {
    const before = transactionCalls;
    for (const body of [
      null,
      [],
      {},
      { name: '' },
      { name: '   ' },
      { name: 1 },
      { name: 'ok', iconUrl: '' },
      { name: 'ok', iconUrl: '   ' },
      { name: 'ok', iconUrl: 1 },
      { name: 'ok', iconUrl: 'https://evil.example/server_icon/x.png' },
      { name: 'ok', id: 'x' },
      { name: 'ok', template: 'unknown' },
      { name: 'ok', template: null },
    ]) {
      assert.equal((await request(body)).status, 400);
    }
    assert.equal(transactionCalls, before);
  });

  await t.test('requires the temporary user identity', async () => {
    const before = transactionCalls;
    await assertProblemDetails(await request({ name: 'No identity' }, {}), {
      status: 401,
      instance: '/servers',
    });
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
    await assertProblemDetails(response, {
      status: 405,
      detail: 'method not allowed',
      instance: '/servers',
    });
    assert.equal(response.headers.get('allow'), 'POST');
  });

  await t.test('rolls back every write when default channel creation fails', async () => {
    const before = {
      servers: structuredClone(servers),
      memberships: structuredClone(memberships),
      channels: structuredClone(channels),
      outboxEvents: structuredClone(outboxEvents),
    };
    failChannelCreation = true;
    const response = await request({ name: 'Must roll back' });
    failChannelCreation = false;
    await assertProblemDetails(response, {
      status: 500,
      detail: 'internal server error',
      instance: '/servers',
    });
    assert.deepEqual(servers, before.servers);
    assert.deepEqual(memberships, before.memberships);
    assert.deepEqual(channels, before.channels);
    assert.deepEqual(outboxEvents, before.outboxEvents);
  });

  await t.test('rolls back business data when persisting the outbox fails', async () => {
    const before = {
      servers: structuredClone(servers),
      memberships: structuredClone(memberships),
      channels: structuredClone(channels),
      outboxEvents: structuredClone(outboxEvents),
    };
    failOutboxCreation = true;
    const response = await request({ name: 'Outbox must be atomic' });
    failOutboxCreation = false;
    await assertProblemDetails(response, {
      status: 500,
      detail: 'internal server error',
      instance: '/servers',
    });
    assert.deepEqual(servers, before.servers);
    assert.deepEqual(memberships, before.memberships);
    assert.deepEqual(channels, before.channels);
    assert.deepEqual(outboxEvents, before.outboxEvents);
  });
});

test('GET /servers/templates returns the fixed catalog without touching the database', async (t) => {
  let databaseCalls = 0;
  const db = new Proxy(
    {},
    {
      get: () => {
        databaseCalls++;
        throw new Error('the template catalog must not read the database');
      },
    },
  ) as unknown as PrismaClient;
  const app = createApp(db);
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(
    () =>
      new Promise<void>((resolve, reject) =>
        app.close((error) => (error ? reject(error) : resolve())),
      ),
  );
  const url = `http://127.0.0.1:${(app.address() as AddressInfo).port}/servers/templates`;

  const response = await fetch(url, { headers: { 'x-user-id': userId } });
  assert.equal(response.status, 200);
  const body = (await response.json()) as {
    data: Array<{
      id: string;
      title: string;
      emoji: string;
      description: string;
      uncategorized: unknown[];
      categories: Array<{ name: string; channels: Array<{ name: string; type: string }> }>;
    }>;
  };
  assert.deepEqual(
    body.data.map((template) => template.id),
    ['custom', 'gaming', 'friends', 'study', 'school'],
  );
  assert.deepEqual(
    body.data.map((template) => template.title),
    ['Crear mi plantilla', 'Juegos', 'A mis amigos', 'Grupo de estudio', 'Club escolar'],
  );
  const study = body.data.find((template) => template.id === 'study');
  assert.deepEqual(study?.categories[0], {
    name: 'Información',
    channels: [
      { name: 'bienvenida-y-reglas', type: 'TEXT' },
      { name: 'notas-y-recursos', type: 'TEXT' },
    ],
  });
  assert.equal(databaseCalls, 0);

  // Con barra final también, y "templates" nunca se toma como serverId.
  assert.equal((await fetch(`${url}/`, { headers: { 'x-user-id': userId } })).status, 200);
  assert.equal((await fetch(url)).status, 401);
  const post = await fetch(url, { method: 'POST', headers: { 'x-user-id': userId } });
  assert.equal(post.status, 405);
  assert.equal(post.headers.get('allow'), 'GET');
});
