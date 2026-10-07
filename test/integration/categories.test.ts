import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/infra/database/prisma.js';
import { assertProblemDetails } from '../helpers/problem-details.js';

test('categories and channel movement against PostgreSQL', async (t) => {
  const serverId = randomUUID();
  const otherServerId = randomUUID();
  const ownerId = randomUUID();
  const memberId = randomUUID();
  const outsiderId = randomUUID();
  const app = createApp();
  t.after(async () => {
    try {
      if (app.listening)
        await new Promise<void>((resolve, reject) =>
          app.close((error) => (error ? reject(error) : resolve())),
        );
      const where = { serverId: { in: [serverId, otherServerId] } };
      await prisma.$transaction(async (tx) => {
        await tx.channel.deleteMany({ where });
        await tx.category.deleteMany({ where });
        await tx.server.deleteMany({ where: { id: { in: [serverId, otherServerId] } } });
      });
    } finally {
      await prisma.$disconnect();
    }
  });
  await prisma.server.createMany({
    data: [
      { id: serverId, ownerId, name: 'Categories fixture' },
      { id: otherServerId, ownerId, name: 'Other fixture' },
    ],
  });
  await prisma.membership.create({ data: { serverId, userId: memberId } });
  const foreign = await prisma.category.create({
    data: { serverId: otherServerId, name: 'Foreign', position: 0 },
  });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const categories = `/servers/${serverId}/categories`;
  const channels = `/servers/${serverId}/channels`;
  const request = (method: string, path: string, body?: unknown, user: string | null = ownerId) =>
    fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', ...(user ? { 'x-user-id': user } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const createCategory = async (name: string) => {
    const response = await request('POST', categories, { name });
    assert.equal(response.status, 201);
    return response.json();
  };
  const createChannel = async (name: string, categoryId: string | null = null, type = 'TEXT') => {
    const response = await request('POST', channels, { name, type, categoryId });
    assert.equal(response.status, 201);
    return response.json();
  };
  const move = (id: string, categoryId: string | null, user = ownerId, extra = {}) =>
    request('PATCH', `${channels}/${id}`, { categoryId, ...extra }, user);
  const snapshot = () => prisma.channel.findMany({ where: { serverId }, orderBy: { id: 'asc' } });
  const group = (categoryId: string | null) =>
    prisma.channel.findMany({ where: { serverId, categoryId }, orderBy: { position: 'asc' } });

  await t.test(
    'empty categories are visible and creation is restricted and validated',
    async () => {
      assert.deepEqual(await (await request('GET', categories, undefined, memberId)).json(), []);
      for (const body of [
        null,
        [],
        {},
        { name: null },
        { name: '' },
        { name: '\t\u00a0' },
        { name: 1 },
        { name: 'x'.repeat(101) },
        { name: 'valid', position: 0 },
      ]) {
        await assertProblemDetails(await request('POST', categories, body), {
          status: 400,
          instance: categories,
        });
      }
      for (const method of ['GET', 'POST']) {
        await assertProblemDetails(
          await request(
            method,
            categories,
            method === 'POST' ? { name: 'valid' } : undefined,
            null,
          ),
          { status: 401 },
        );
        await assertProblemDetails(
          await request(
            method,
            categories,
            method === 'POST' ? { name: 'valid' } : undefined,
            outsiderId,
          ),
          { status: 403 },
        );
      }
      assert.equal((await request('POST', categories, { name: 'valid' }, memberId)).status, 403);
      assert.equal(await prisma.category.count({ where: { serverId } }), 0);
    },
  );
  const first = await createCategory(' Study ');
  const second = await createCategory('Games');
  await t.test('created categories are trimmed, ordered and available to members', async () => {
    assert.equal(first.name, 'Study');
    const response = await request('GET', categories, undefined, memberId);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(await response.json(), [first, second]);
    const duplicate = await request('POST', categories, { name: ' Study ' });
    assert.equal(duplicate.status, 409);
    const next = await createCategory('Other');
    assert.equal(next.position, 2);
  });
  const a = await createChannel('a');
  const b = await createChannel('b');
  const c = await createChannel('c', null, 'VOICE');
  const existing = await createChannel('existing', first.id);
  await t.test(
    'moves text and voice, closes source gaps and exposes grouping to members',
    async () => {
      const response = await move(b.id, first.id);
      assert.equal(response.status, 200);
      const moved = await response.json();
      assert.equal(moved.categoryId, first.id);
      assert.equal(moved.position, 1);
      assert.deepEqual(
        (await group(null)).map((row) => [row.id, row.position]),
        [
          [a.id, 0],
          [c.id, 1],
        ],
      );
      assert.equal((await move(c.id, second.id)).status, 200);
      const list = await request('GET', channels, undefined, memberId);
      assert.equal(list.status, 200);
      const rows = await list.json();
      assert.equal(rows[0].id, a.id);
      assert.equal(rows[0].categoryId, null);
      assert.equal(rows.find((row: { id: string }) => row.id === b.id).categoryId, first.id);
      assert.equal(rows.find((row: { id: string }) => row.id === c.id).categoryId, second.id);
      const before = await snapshot();
      assert.equal((await move(b.id, first.id)).status, 200);
      assert.deepEqual(await snapshot(), before);
    },
  );
  await t.test(
    'invalid destination, permissions and duplicate names roll back all changes',
    async () => {
      await createChannel('b', second.id);
      const before = await snapshot();
      for (const target of [foreign.id, randomUUID()]) {
        assert.equal(
          (await move(b.id, target, ownerId, { name: 'changed', topic: 'changed' })).status,
          400,
        );
      }
      assert.equal((await move(b.id, second.id, memberId)).status, 403);
      assert.equal((await move(b.id, second.id, outsiderId)).status, 403);
      assert.equal((await move(b.id, second.id)).status, 409);
      assert.equal((await move(existing.id, first.id, ownerId, { name: 'b' })).status, 409);
      assert.deepEqual(await snapshot(), before);
      const response = await move(b.id, second.id, ownerId, {
        name: 'renamed',
        topic: 'new topic',
      });
      assert.equal(response.status, 200);
      assert.equal((await response.json()).topic, 'new topic');
    },
  );
  await t.test('null unassigns channels without changing their identity or type', async () => {
    const conflicting = await createChannel('a', first.id);
    const before = await snapshot();
    assert.equal((await move(conflicting.id, null)).status, 409);
    assert.deepEqual(await snapshot(), before);
    assert.equal((await move(c.id, null)).status, 200);
    const rows = await group(null);
    assert.deepEqual(
      rows.map((row) => [row.id, row.position]),
      [
        [a.id, 0],
        [c.id, 1],
      ],
    );
    assert.equal(rows[1]?.type, 'VOICE');
    assert.equal((await group(second.id))[0]?.position, 0);
  });
  await t.test(
    'reorders existing channels and categories and persists member-visible positions',
    async () => {
      const category = await createCategory('Reordering');
      const items = await Promise.all(
        [0, 1, 2].map((index) => createChannel(`reorder-${index}`, category.id)),
      );
      const before = await group(category.id);
      const last = before[2]!;
      const edit = (body: unknown, user = ownerId) =>
        request('PATCH', `${channels}/${last.id}`, body, user);
      assert.equal((await edit({ position: 0 })).status, 200);
      assert.deepEqual(
        (await group(category.id)).map((row) => row.id),
        [last.id, before[0]!.id, before[1]!.id],
      );
      assert.equal((await edit({ position: 2 })).status, 200);
      assert.deepEqual(
        (await group(category.id)).map((row) => row.id),
        before.map((row) => row.id),
      );
      const current = await snapshot();
      assert.equal((await edit({ position: 0 }, memberId)).status, 403);
      assert.equal((await edit({ position: 3 })).status, 400);
      assert.deepEqual(await snapshot(), current);
      const categoryPath = `${categories}/${category.id}`;
      const originalPosition = category.position;
      assert.equal((await request('PATCH', categoryPath, { position: 0 })).status, 200);
      const list = await (await request('GET', categories, undefined, memberId)).json();
      assert.equal(list[0].id, category.id);
      assert.deepEqual(
        list.map((row: { position: number }) => row.position),
        list.map((_: unknown, index: number) => index),
      );
      assert.equal(
        (await request('PATCH', categoryPath, { position: originalPosition })).status,
        200,
      );
      assert.equal((await request('PATCH', categoryPath, { position: 0 }, memberId)).status, 403);
      assert.equal(
        (await request('PATCH', `${categories}/${foreign.id}`, { position: 0 })).status,
        404,
      );
      assert.deepEqual(await snapshot(), current);
      const responses = await Promise.all(
        items.map((item) => request('PATCH', `${channels}/${item.id}`, { position: 0 })),
      );
      assert.deepEqual(
        responses.map((response) => response.status),
        [200, 200, 200],
      );
      assert.deepEqual(
        (await group(category.id)).map((row) => row.position),
        [0, 1, 2],
      );
    },
  );
  await t.test(
    'concurrent category creation and channel moves preserve uniqueness and ordering',
    async () => {
      const responses = await Promise.all(
        [1, 2, 3].map(() => request('POST', categories, { name: 'Concurrent' })),
      );
      assert.deepEqual(responses.map((response) => response.status).sort(), [201, 409, 409]);
      const left = await createChannel('same', first.id);
      const right = await createChannel('same', second.id);
      const destination = await createCategory('Destination');
      const moves = await Promise.all([
        move(left.id, destination.id),
        move(right.id, destination.id),
      ]);
      assert.deepEqual(moves.map((response) => response.status).sort(), [200, 409]);
      for (const id of [null, first.id, second.id, destination.id]) {
        const rows = await group(id);
        assert.deepEqual(
          rows.map((row) => row.position),
          rows.map((_, index) => index),
        );
      }
    },
  );
});
