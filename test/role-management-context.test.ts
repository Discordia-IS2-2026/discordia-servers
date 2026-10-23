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

test('role management context HTTP is private, server-scoped and does not change the mention list', async (t) => {
  const serverId = randomUUID(),
    ownerId = randomUUID(),
    memberId = randomUUID();
  let transactions = 0,
    exists = true;
  const roles = [
    {
      id: randomUUID(),
      serverId,
      name: 'Member',
      position: 0,
      permissions: ['VIEW_CHANNEL'],
      createdAt: new Date(0),
      updatedAt: new Date(0),
    },
  ];
  const tx = {
    server: {
      findUnique: async () => (exists ? { ownerId, defaultPermissions: ['VIEW_CHANNEL'] } : null),
    },
    membership: {
      findUnique: async ({
        where,
        include,
      }: {
        where: { serverId_userId: { serverId: string; userId: string } };
        include: { roles: { where: { role: { serverId: string } } } };
      }) => {
        assert.equal(where.serverId_userId.serverId, serverId);
        assert.equal(include.roles.where.role.serverId, serverId);
        return where.serverId_userId.userId === memberId ? { id: randomUUID(), roles: [] } : null;
      },
    },
    role: {
      findMany: async ({ where, orderBy }: { where: { serverId: string }; orderBy: unknown }) => {
        assert.equal(where.serverId, serverId);
        assert.deepEqual(orderBy, [{ position: 'desc' }, { id: 'asc' }]);
        return roles;
      },
    },
  };
  const app = createApp({
    $transaction: async (
      work: (transaction: typeof tx) => unknown,
      options: { isolationLevel: string },
    ) => {
      transactions++;
      assert.equal(options.isolationLevel, 'Serializable');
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
  const path = `/servers/${serverId}/roles/management-context`;
  const request = (actor: string | null = ownerId, method = 'GET', target = path) =>
    fetch(base + target, { method, headers: actor ? { 'x-user-id': actor } : {} });
  const response = await request();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const context = await response.json();
  assert.equal(context.actor.isOwner, true);
  assert.equal(context.actor.canCreateRoles, true);
  assert.equal(context.roles[0].capabilities.canEditPermissions, true);
  assert.equal(context.roles[0].capabilities.canReorder, false); // Only one role.
  const member = await request(memberId);
  assert.equal(member.status, 200);
  assert.equal((await member.json()).actor.canCreateRoles, false);
  await assertProblemDetails(await request(randomUUID()), { status: 403, instance: path });
  const before = transactions;
  await assertProblemDetails(await request(null), { status: 401 });
  await assertProblemDetails(
    await request(ownerId, 'GET', '/servers/bad/roles/management-context'),
    { status: 400 },
  );
  const method = await request(ownerId, 'PUT');
  assert.equal(method.headers.get('allow'), 'GET');
  await assertProblemDetails(method, { status: 405 });
  assert.equal(transactions, before);
  const mentionList = await request(memberId, 'GET', `/servers/${serverId}/roles`);
  assert.equal(mentionList.status, 200);
  assert.deepEqual(await mentionList.json(), {
    data: roles.map((role) => ({
      ...role,
      createdAt: role.createdAt.toISOString(),
      updatedAt: role.updatedAt.toISOString(),
    })),
  });
  exists = false;
  await assertProblemDetails(await request(), { status: 404 });
});
