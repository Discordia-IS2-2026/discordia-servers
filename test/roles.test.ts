import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { PrismaClient, Role } from '../src/generated/prisma/client.js';
import { assertProblemDetails } from './helpers/problem-details.js';

process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';
process.env.RABBITMQ_URL ??= 'amqp://localhost';
const { createApp } = await import('../src/app.js');

test('role creation HTTP contract', async (t) => {
  const serverId = randomUUID();
  const ownerId = randomUUID();
  const memberId = randomUUID();
  const outsiderId = randomUUID();
  const rows: Role[] = [];
  let exists = true;
  let transactions = 0;
  const tx = {
    server: { findUnique: async () => (exists ? { id: serverId, ownerId } : null) },
    membership: {
      findUnique: async ({ where }: { where: { serverId_userId: { userId: string } } }) =>
        where.serverId_userId.userId === memberId
          ? { id: memberId, serverId, userId: memberId, roles: [] }
          : null,
    },
    role: {
      aggregate: async () => ({ _max: { position: rows.at(-1)?.position ?? null } }),
      findMany: async () => [...rows].sort((a, b) => b.position - a.position),
      create: async ({
        data,
      }: {
        data: Pick<Role, 'serverId' | 'name' | 'position' | 'permissions'>;
      }) => {
        const row = { ...data, id: randomUUID(), createdAt: new Date(), updatedAt: new Date() };
        rows.push(row);
        return row;
      },
    },
    outboxEvent: { createMany: async () => assert.fail('role creation must not emit events') },
  };
  const db = {
    $transaction: async (
      work: (transaction: typeof tx) => unknown,
      options: { isolationLevel: string },
    ) => {
      assert.equal(options.isolationLevel, 'Serializable');
      transactions++;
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
  const path = `/servers/${serverId}/roles`;
  const request = (body: unknown, user: string | null = ownerId, target = path, method = 'POST') =>
    fetch(base + target, {
      method,
      headers: { 'content-type': 'application/json', ...(user ? { 'x-user-id': user } : {}) },
      ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
    });

  await t.test('owner creates trimmed roles at the end with empty permissions', async () => {
    for (const [position, name] of [' Moderadores ', 'x'.repeat(100)].entries()) {
      const response = await request({ name });
      assert.equal(response.status, 201);
      assert.equal(response.headers.get('content-type'), 'application/json');
      assert.deepEqual(await response.json(), {
        ...rows[position],
        createdAt: rows[position]!.createdAt.toISOString(),
        updatedAt: rows[position]!.updatedAt.toISOString(),
      });
      assert.equal(rows[position]!.position, position);
      assert.equal(rows[position]!.name, name.trim());
      assert.deepEqual(rows[position]!.permissions, []);
    }
  });
  await t.test('member cannot create roles and missing servers return 404', async () => {
    const before = rows.length;
    await assertProblemDetails(await request({ name: 'Denied' }, memberId), {
      status: 403,
      instance: path,
    });
    exists = false;
    await assertProblemDetails(await request({ name: 'Missing' }), {
      status: 404,
      detail: 'server not found',
      instance: path,
    });
    exists = true;
    assert.equal(rows.length, before);
  });
  await t.test('invalid body, UUID, identity and methods fail before persistence', async () => {
    const before = transactions;
    for (const body of [
      null,
      [],
      {},
      { name: '' },
      { name: ' \t' },
      { name: 1 },
      { name: false },
      { name: [] },
      { name: {} },
      { name: 'x'.repeat(101) },
      { name: 'valid', permissions: [] },
      { name: 'valid', position: 0 },
    ]) {
      await assertProblemDetails(await request(body), { status: 400, instance: path });
    }
    await assertProblemDetails(await request({ name: 'valid' }, ownerId, '/servers/bad/roles'), {
      status: 400,
    });
    await assertProblemDetails(await request({ name: 'valid' }, null), { status: 401 });
    for (const method of ['PATCH', 'DELETE', 'PUT']) {
      const response = await request({ name: 'valid' }, ownerId, path, method);
      await assertProblemDetails(response, { status: 405, instance: path });
      assert.equal(response.headers.get('allow'), 'GET, POST');
    }
    assert.equal(transactions, before);
  });

  await t.test('members can list the roles of their server', async () => {
    const response = await request(undefined, memberId, path, 'GET');
    assert.equal(response.status, 200);
    const body = (await response.json()) as { data: { name: string; position: number }[] };
    assert.deepEqual(
      body.data.map((role) => role.position),
      [1, 0],
    );
    assert.equal(body.data[0]!.name, 'x'.repeat(100));
  });

  await t.test('non-members and missing servers cannot list roles', async () => {
    await assertProblemDetails(await request(undefined, outsiderId, path, 'GET'), {
      status: 403,
      detail: 'only server members can view roles',
      instance: path,
    });
    exists = false;
    await assertProblemDetails(await request(undefined, ownerId, path, 'GET'), { status: 404 });
    exists = true;
  });
});
