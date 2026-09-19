import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { Category, PrismaClient } from '../src/generated/prisma/client.js';
import { assertProblemDetails } from './helpers/problem-details.js';

process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';
process.env.RABBITMQ_URL ??= 'amqp://localhost';
const { createApp } = await import('../src/app.js');

test('categories HTTP contract', async (t) => {
  const serverId = randomUUID();
  const ownerId = randomUUID();
  const memberId = randomUUID();
  const rows: Category[] = [];
  let exists = true;
  let fail = false;
  let transactions = 0;
  let exhausted = false;
  const tx = {
    $queryRaw: async () => [],
    server: { findUnique: async () => (exists ? { id: serverId, ownerId } : null) },
    membership: {
      findUnique: async ({ where }: { where: { serverId_userId: { userId: string } } }) =>
        where.serverId_userId.userId === memberId ? { serverId, userId: memberId } : null,
    },
    category: {
      findFirst: async ({ where }: { where: { name: string } }) =>
        rows.find((row) => row.name === where.name) ?? null,
      aggregate: async () => ({
        _max: { position: exhausted ? 2147483647 : (rows.at(-1)?.position ?? null) },
      }),
      create: async ({ data }: { data: { serverId: string; name: string; position: number } }) => {
        const row = { ...data, id: randomUUID(), createdAt: new Date() };
        rows.push(row);
        return row;
      },
      findMany: async () => rows,
    },
  };
  const db = {
    $transaction: async (work: (repository: typeof tx) => unknown) => {
      transactions++;
      if (fail) throw new Error('private database details');
      return work(tx);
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
  const path = `/servers/${serverId}/categories`;
  const request = (method: string, body?: unknown, user: string | null = ownerId, target = path) =>
    fetch(base + target, {
      method,
      headers: { 'content-type': 'application/json', ...(user ? { 'x-user-id': user } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  await t.test('creates and lists explicit category DTOs for owners and members', async () => {
    assert.deepEqual(await (await request('GET')).json(), []);
    const created = await request('POST', { name: ' Study ' });
    assert.equal(created.status, 201);
    const category = await created.json();
    assert.deepEqual(category, { ...rows[0], createdAt: rows[0]!.createdAt.toISOString() });
    assert.equal(category.name, 'Study');
    assert.equal(category.position, 0);
    for (const user of [ownerId, memberId]) {
      const list = await request('GET', undefined, user);
      assert.equal(list.status, 200);
      assert.deepEqual(await list.json(), [category]);
    }
  });
  await t.test('invalid names, bodies and identifiers fail before persistence', async () => {
    const before = transactions;
    for (const body of [
      null,
      [],
      {},
      { name: null },
      { name: '' },
      { name: '\u00a0\t' },
      { name: 1 },
      { name: false },
      { name: [] },
      { name: {} },
      { name: 'x'.repeat(101) },
      { name: 'valid', ownerId },
    ]) {
      await assertProblemDetails(await request('POST', body), { status: 400, instance: path });
    }
    for (const method of ['GET', 'POST']) {
      await assertProblemDetails(
        await request(
          method,
          method === 'POST' ? { name: 'valid' } : undefined,
          ownerId,
          '/servers/bad/categories',
        ),
        { status: 400 },
      );
      await assertProblemDetails(
        await request(method, method === 'POST' ? { name: 'valid' } : undefined, null),
        { status: 401 },
      );
    }
    assert.equal(transactions, before);
  });
  await t.test(
    'denies outsiders and member writes, rejects missing servers and duplicates',
    async () => {
      const outsider = randomUUID();
      for (const user of [memberId, outsider]) {
        await assertProblemDetails(await request('POST', { name: 'valid' }, user), { status: 403 });
      }
      await assertProblemDetails(await request('GET', undefined, outsider), { status: 403 });
      await assertProblemDetails(await request('POST', { name: ' Study ' }), { status: 409 });
      exists = false;
      for (const method of ['GET', 'POST']) {
        await assertProblemDetails(
          await request(method, method === 'POST' ? { name: 'valid' } : undefined),
          { status: 404 },
        );
      }
      exists = true;
      exhausted = true;
      await assertProblemDetails(await request('POST', { name: 'valid' }), { status: 409 });
      exhausted = false;
      assert.equal(rows.length, 1);
    },
  );
  await t.test('method and unexpected errors use shared abstractions', async () => {
    for (const method of ['PUT', 'DELETE', 'PATCH']) {
      const response = await request(method);
      await assertProblemDetails(response, { status: 405, instance: path });
      assert.equal(response.headers.get('allow'), 'GET, POST');
    }
    fail = true;
    for (const method of ['GET', 'POST']) {
      await assertProblemDetails(
        await request(method, method === 'POST' ? { name: 'valid' } : undefined),
        { status: 500, detail: 'internal server error', instance: path },
      );
    }
    fail = false;
  });
});
