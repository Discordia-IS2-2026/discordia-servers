import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { PrismaClient } from '../src/generated/prisma/client.js';

process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';
process.env.RABBITMQ_URL ??= 'amqp://localhost';
const { createApp } = await import('../src/app.js');

test('reordering HTTP contract preserves groups and denies unauthorized writes', async (t) => {
  const serverId = randomUUID();
  const ownerId = randomUUID();
  const memberId = randomUUID();
  const foreignServerId = randomUUID();
  const categories = Array.from({ length: 3 }, (_, position) => ({
    id: randomUUID(),
    serverId,
    name: `category-${position}`,
    position,
    createdAt: new Date(),
  }));
  const foreign = { ...categories[0]!, id: randomUUID(), serverId: foreignServerId };
  categories.push(foreign);
  const channels = Array.from({ length: 4 }, (_, position) => ({
    id: randomUUID(),
    serverId,
    name: `channel-${position}`,
    position,
    categoryId: null as string | null,
    type: 'TEXT',
    topic: null,
    createdAt: new Date(),
  }));
  const target = {
    ...channels[0]!,
    id: randomUUID(),
    name: 'target',
    categoryId: categories[0]!.id,
  };
  channels.push(target);
  type Row = {
    id: string;
    serverId: string;
    position: number;
    categoryId?: string | null;
    name: string;
  };
  type Where = {
    id?: string;
    serverId?: string;
    categoryId?: string | null;
    position?: { gt?: number; gte?: number; lt?: number; lte?: number };
    name?: { equals: string };
  };
  const matches = (row: Row, where: Where) =>
    (where.id === undefined || row.id === where.id) &&
    (where.serverId === undefined || row.serverId === where.serverId) &&
    (!('categoryId' in where) || row.categoryId === where.categoryId) &&
    (where.name === undefined || row.name === where.name.equals) &&
    (where.position?.gt === undefined || row.position > where.position.gt) &&
    (where.position?.gte === undefined || row.position >= where.position.gte) &&
    (where.position?.lt === undefined || row.position < where.position.lt) &&
    (where.position?.lte === undefined || row.position <= where.position.lte);
  const model = <T extends Row>(rows: T[]) => ({
    findUnique: async ({ where }: { where: Where }) => {
      const row = rows.find((row) => matches(row, where));
      return row ? { ...row } : null;
    },
    findFirst: async ({ where }: { where: Where }) =>
      rows.find((row) => matches(row, where)) ?? null,
    findMany: async ({ where }: { where: Where }) =>
      rows.filter((row) => matches(row, where)).sort((a, b) => a.position - b.position),
    aggregate: async ({ where }: { where: Where }) => ({
      _max: {
        position: rows
          .filter((row) => matches(row, where))
          .reduce<number | null>((max, row) => Math.max(max ?? -1, row.position), null),
      },
    }),
    updateMany: async ({
      where,
      data,
    }: {
      where: Where;
      data: { position: { increment?: number; decrement?: number } };
    }) => {
      const matching = rows.filter((row) => matches(row, where));
      for (const row of matching)
        row.position += data.position.increment ?? -(data.position.decrement ?? 0);
      return { count: matching.length };
    },
    update: async ({ where, data }: { where: Where; data: Partial<T> }) => {
      const row = rows.find((row) => matches(row, where))!;
      Object.assign(row, data);
      return { ...row };
    },
  });
  const events: Array<{ type: string; payload: { serverId: string } }> = [];
  const tx = {
    memberTimeout: { findUnique: async () => null },
    outboxEvent: {
      createMany: async ({ data }: { data: typeof events }) => {
        events.push(...data);
      },
    },
    server: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        where.id === serverId
          ? { id: serverId, ownerId, defaultPermissions: ['VIEW_CHANNEL'] }
          : null,
    },
    membership: { findUnique: async () => ({ userId: memberId, serverId, roles: [] }) },
    channel: model(channels),
    category: model(categories),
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
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}/servers/${serverId}`;
  const request = (path: string, body: unknown, user: string | null = ownerId) =>
    fetch(base + path, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', ...(user ? { 'x-user-id': user } : {}) },
      body: JSON.stringify(body),
    });
  const order = () =>
    channels
      .filter((row) => row.categoryId === null)
      .sort((a, b) => a.position - b.position)
      .map((row) => row.name);
  await t.test('moves channels in both directions and persists the order for members', async () => {
    assert.equal((await request(`/channels/${channels[3]!.id}`, { position: 0 })).status, 200);
    assert.deepEqual(order(), ['channel-3', 'channel-0', 'channel-1', 'channel-2']);
    assert.equal((await request(`/channels/${channels[3]!.id}`, { position: 3 })).status, 200);
    assert.deepEqual(order(), ['channel-0', 'channel-1', 'channel-2', 'channel-3']);
    const response = await fetch(`${base}/channels`, { headers: { 'x-user-id': memberId } });
    assert.equal(response.status, 200);
    const rows = await response.json();
    assert.deepEqual(
      rows.filter((row: Row) => row.categoryId === null).map((row: Row) => row.position),
      [0, 1, 2, 3],
    );
    assert.equal(target.position, 0);
  });
  await t.test(
    'inserts across groups and retains append behavior when position is omitted',
    async () => {
      const channel = channels[1]!;
      assert.equal(
        (await request(`/channels/${channel.id}`, { categoryId: target.categoryId, position: 0 }))
          .status,
        200,
      );
      assert.equal(channel.position, 0);
      assert.equal(target.position, 1);
      assert.deepEqual(order(), ['channel-0', 'channel-2', 'channel-3']);
      assert.equal((await request(`/channels/${channel.id}`, { categoryId: null })).status, 200);
      assert.equal(channel.position, 3);
      assert.equal(target.position, 0);
    },
  );
  await t.test('reorders categories in both directions without moving their channels', async () => {
    const beforeEvents = events.length;
    const category = categories[2]!;
    assert.equal((await request(`/categories/${category.id}`, { position: 0 })).status, 200);
    assert.deepEqual(
      categories.slice(0, 3).map((row) => row.position),
      [1, 2, 0],
    );
    assert.equal((await request(`/categories/${category.id}`, { position: 2 })).status, 200);
    assert.deepEqual(
      categories.slice(0, 3).map((row) => row.position),
      [0, 1, 2],
    );
    assert.equal(target.categoryId, categories[0]!.id);
    assert.equal(foreign.position, 0);
    assert.equal(events.length, beforeEvents + 2);
    assert.ok(
      events.every(
        (event) => event.type === 'server.order.updated' && event.payload.serverId === serverId,
      ),
    );
    const response = await fetch(`${base}/categories`, { headers: { 'x-user-id': memberId } });
    assert.equal(response.status, 200);
    assert.deepEqual(
      (await response.json()).map((row: Row) => row.position),
      [0, 1, 2],
    );
  });
  await t.test(
    'rejects invalid positions, identity and foreign resources without changing order',
    async () => {
      const before = JSON.stringify({ channels, categories });
      const beforeEvents = events.length;
      for (const path of [`/channels/${channels[0]!.id}`, `/categories/${categories[0]!.id}`]) {
        for (const position of [-1, 1.5, '0', null, 2147483648, 99])
          assert.equal((await request(path, { position })).status, 400);
        assert.equal((await request(path, { position: 0 }, memberId)).status, 403);
        assert.equal((await request(path, { position: 0 }, randomUUID())).status, 403);
        assert.equal((await request(path, { position: 0 }, null)).status, 401);
        assert.equal((await request(path, { position: 0, extra: true })).status, 400);
        assert.equal((await request(path, { position: 0 })).status, 200);
      }
      assert.equal((await request(`/categories/${foreign.id}`, { position: 0 })).status, 404);
      assert.equal(
        (await request(`/channels/${channels[0]!.id}`, { categoryId: foreign.id, position: 0 }))
          .status,
        400,
      );
      assert.equal(
        (
          await request(`/channels/${channels[0]!.id}`, {
            categoryId: target.categoryId,
            position: 99,
          })
        ).status,
        400,
      );
      assert.equal(JSON.stringify({ channels, categories }), before);
      assert.equal(events.length, beforeEvents);
    },
  );
});
