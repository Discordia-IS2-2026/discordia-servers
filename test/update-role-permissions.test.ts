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

test('PUT role permissions HTTP contract', async (t) => {
  const serverId = randomUUID();
  const roleId = randomUUID();
  const ownerId = randomUUID();
  const adminId = randomUUID();
  const memberId = randomUUID();
  let exists = true;
  let roleExists = true;
  let roleServerId = serverId;
  let selfAssigned = false;
  let transactions = 0;
  let writes = 0;
  const role = {
    id: roleId,
    serverId,
    name: 'Moderators',
    position: 0,
    permissions: ['VIEW_CHANNEL'],
    createdAt: new Date(0),
    updatedAt: new Date(0),
  };
  const tx = {
    server: { findUnique: async () => (exists ? { id: serverId, ownerId } : null) },
    membership: {
      findUnique: async ({
        where,
      }: {
        where: { serverId_userId: { serverId: string; userId: string } };
      }) => {
        assert.equal(where.serverId_userId.serverId, serverId);
        const user = where.serverId_userId.userId;
        const roles =
          user === adminId
            ? [{ role: { id: 'other-role', position: 2, permissions: ['ADMINISTRATOR'] } }]
            : [];
        if (selfAssigned)
          roles.push({ role: { id: roleId, position: 0, permissions: role.permissions } });
        return { id: `membership-${user}`, roles };
      },
    },
    role: {
      findUnique: async () => (roleExists ? { ...role, serverId: roleServerId } : null),
      update: async ({
        where,
        data,
      }: {
        where: { id: string };
        data: { permissions: string[] };
      }) => {
        writes++;
        assert.equal(where.id, roleId);
        role.permissions = data.permissions;
        role.updatedAt = new Date();
        return role;
      },
    },
    outboxEvent: { createMany: async () => assert.fail('no outbox for role permissions') },
  };
  const db = {
    $transaction: async (
      work: (transaction: typeof tx) => unknown,
      options: { isolationLevel: string },
    ) => {
      transactions++;
      assert.equal(options.isolationLevel, 'Serializable');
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
  const path = `/servers/${serverId}/roles/${roleId}/permissions`;
  const request = (
    body: unknown,
    actor: string | null = ownerId,
    target = path,
    method = 'PUT',
    contentType = 'application/json',
  ) =>
    fetch(base + target, {
      method,
      headers: { 'content-type': contentType, ...(actor ? { 'x-user-id': actor } : {}) },
      ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
    });

  await t.test('owner and administrator replace sets and receive a Role DTO', async () => {
    for (const [actor, permissions] of [
      [ownerId, ['SEND_MESSAGES', 'SEND_MESSAGES']],
      [adminId, []],
    ] as const) {
      const response = await request({ permissions }, actor);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-type'), 'application/json');
      assert.deepEqual(await response.json(), {
        ...role,
        createdAt: role.createdAt.toISOString(),
        updatedAt: role.updatedAt.toISOString(),
      });
      assert.deepEqual(role.permissions, [...new Set(permissions)]);
    }
  });
  await t.test('bad requests fail before opening transactions', async () => {
    const before = transactions;
    for (const body of [
      null,
      [],
      {},
      { permissions: null },
      { permissions: 'VIEW_CHANNEL' },
      { permissions: ['UNKNOWN'] },
      { permissions: [2] },
      { permissions: [], ownerId },
    ])
      await assertProblemDetails(await request(body), { status: 400 });
    for (const id of [serverId, roleId])
      await assertProblemDetails(
        await request({ permissions: [] }, ownerId, path.replace(id, 'bad')),
        { status: 400 },
      );
    await assertProblemDetails(await request({ permissions: [] }, null), { status: 401 });
    await assertProblemDetails(
      await request({ permissions: [] }, ownerId, path, 'PUT', 'text/plain'),
      { status: 415 },
    );
    const response = await request(undefined, ownerId, path, 'GET');
    await assertProblemDetails(response, { status: 405 });
    assert.equal(response.headers.get('allow'), 'PUT');
    assert.equal(transactions, before);
  });
  await t.test('unauthorized and missing or foreign resources do not write', async () => {
    const before = writes;
    await assertProblemDetails(await request({ permissions: [] }, memberId), { status: 403 });
    exists = false;
    await assertProblemDetails(await request({ permissions: [] }), {
      status: 404,
      detail: 'server not found',
    });
    exists = true;
    roleExists = false;
    await assertProblemDetails(await request({ permissions: [] }), {
      status: 404,
      detail: 'role not found',
    });
    roleExists = true;
    roleServerId = randomUUID();
    await assertProblemDetails(await request({ permissions: [] }), {
      status: 404,
      detail: 'role not found',
    });
    roleServerId = serverId;
    assert.equal(writes, before);
  });
  await t.test(
    'own ADMINISTRATOR removal is forbidden even for owner or another admin role',
    async () => {
      role.permissions = ['ADMINISTRATOR'];
      selfAssigned = true;
      const before = writes;
      for (const actor of [ownerId, adminId])
        await assertProblemDetails(await request({ permissions: [] }, actor), {
          status: 403,
          detail: 'cannot remove ADMINISTRATOR from your own assigned role',
          instance: path,
        });
      assert.equal(writes, before);
      assert.equal(
        (await request({ permissions: ['ADMINISTRATOR', 'CONNECT_VOICE'] }, adminId)).status,
        200,
      );
      selfAssigned = false;
      assert.equal((await request({ permissions: [] }, ownerId)).status, 200);
    },
  );
});
