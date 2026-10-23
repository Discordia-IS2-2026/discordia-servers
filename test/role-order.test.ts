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

test('role order HTTP uses explicit DTOs, complete sets, and hierarchical authorization', async (t) => {
  const serverId = randomUUID(),
    ownerId = randomUUID(),
    adminId = randomUUID();
  const roles = [0, 1, 2, 3].map((position) => ({
    id: randomUUID(),
    serverId,
    name: `Role ${position}`,
    position,
    permissions: position === 2 ? ['ADMINISTRATOR'] : [],
    createdAt: new Date(0),
    updatedAt: new Date(0),
  }));
  let exists = true,
    writes = 0,
    transactions = 0;
  const tx = {
    server: { findUnique: async () => (exists ? { ownerId } : null) },
    membership: {
      findUnique: async ({ where }: { where: { serverId_userId: { userId: string } } }) =>
        where.serverId_userId.userId === adminId
          ? { id: 'admin-membership', roles: [{ role: roles[2] }] }
          : null,
    },
    role: {
      findMany: async ({ where, orderBy }: { where: { serverId: string }; orderBy: unknown }) => {
        assert.deepEqual(where, { serverId });
        assert.deepEqual(orderBy, [{ position: 'desc' }, { id: 'asc' }]);
        return [...roles].sort((a, b) => b.position - a.position);
      },
    },
    $executeRaw: async (
      _strings: TemplateStringsArray,
      count: number,
      ids: string[],
      requestedServer: string,
    ) => {
      assert.equal(requestedServer, serverId);
      assert.equal(count, roles.length);
      writes++;
      for (const role of roles) role.position = ids.length - 1 - ids.indexOf(role.id);
      return roles.length;
    },
  };
  const app = createApp({
    $transaction: async (
      work: (transaction: typeof tx) => unknown,
      options: { isolationLevel: string },
    ) => {
      assert.equal(options.isolationLevel, 'Serializable');
      transactions++;
      return work(tx);
    },
  } as unknown as PrismaClient);
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(
    () =>
      new Promise<void>((resolve, reject) =>
        app.close((error) => (error ? reject(error) : resolve())),
      ),
  );
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const path = `/servers/${serverId}/roles/order`;
  const request = (body: unknown, actor: string | null = ownerId, method = 'PUT', target = path) =>
    fetch(base + target, {
      method,
      headers: { 'content-type': 'application/json', ...(actor ? { 'x-user-id': actor } : {}) },
      ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
    });
  const original = [...roles].reverse().map((role) => role.id);
  await t.test(
    'owner reorders the full set and administrator can reorder only lower roles',
    async () => {
      for (const order of [[roles[3]!.id, roles[2]!.id, roles[0]!.id, roles[1]!.id], original]) {
        const response = await request({ roleIds: order }, adminId);
        assert.equal(response.status, 200);
        const body = await response.json();
        assert.deepEqual(
          body.data.map((role: { id: string }) => role.id),
          order,
        );
        assert.deepEqual(
          body.data.map((role: { position: number }) => role.position),
          [3, 2, 1, 0],
        );
      }
      const response = await request({ roleIds: [...original].reverse() });
      assert.equal(response.status, 200);
      assert.equal((await response.json()).data[0].createdAt, new Date(0).toISOString());
      await request({ roleIds: original });
    },
  );
  await t.test('forbidden reorder and invalid complete sets never write', async () => {
    const before = writes;
    for (const order of [
      [roles[2]!.id, roles[3]!.id, roles[1]!.id, roles[0]!.id],
      [roles[3]!.id, roles[1]!.id, roles[2]!.id, roles[0]!.id],
    ])
      await assertProblemDetails(await request({ roleIds: order }, adminId), { status: 403 });
    await assertProblemDetails(await request({ roleIds: original }, randomUUID()), { status: 403 });
    for (const ids of [[], original.slice(1), [...original.slice(1), randomUUID()]])
      await assertProblemDetails(await request({ roleIds: ids }), { status: 400 });
    assert.equal(writes, before);
  });
  await t.test(
    'UUID, JSON contract, identity, resources, and method use Problem Details',
    async () => {
      const before = transactions;
      for (const body of [
        null,
        [],
        {},
        { roleIds: ['bad'] },
        { roleIds: [original[0], original[0]] },
        { roleIds: original, position: 1 },
      ])
        await assertProblemDetails(await request(body), { status: 400 });
      await assertProblemDetails(await request({ roleIds: original }, null), { status: 401 });
      await assertProblemDetails(
        await request({ roleIds: original }, ownerId, 'PUT', path.replace(serverId, 'bad')),
        { status: 400 },
      );
      const response = await request(undefined, ownerId, 'GET');
      await assertProblemDetails(response, { status: 405 });
      assert.equal(response.headers.get('allow'), 'PUT');
      assert.equal(transactions, before);
      exists = false;
      await assertProblemDetails(await request({ roleIds: original }), { status: 404 });
    },
  );
});
