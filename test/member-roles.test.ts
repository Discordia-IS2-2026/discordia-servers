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

test('member roles HTTP contract uses authenticated identity, private reads and Problem Details', async (t) => {
  const serverId = randomUUID(),
    ownerId = randomUUID(),
    memberId = randomUUID(),
    membershipId = randomUUID();
  const role = {
    id: randomUUID(),
    serverId,
    name: 'Readers',
    position: 0,
    permissions: ['VIEW_CHANNEL'],
  };
  let exists = true,
    foreign = false,
    crash = false,
    transactions = 0;
  const tx = {
    server: {
      findUnique: async () => {
        if (crash) throw new Error('private database detail');
        return exists ? { ownerId, defaultPermissions: ['VIEW_CHANNEL'] } : null;
      },
    },
    membership: {
      findUnique: async ({
        where,
        include,
      }: {
        where: { id?: string; serverId_userId?: { serverId: string; userId: string } };
        include: {
          roles: { where: { role: { serverId: string } }; include: { role: { select: object } } };
        };
      }) => {
        assert.equal(include.roles.where.role.serverId, serverId);
        if (where.id) {
          assert.deepEqual(include.roles.include.role.select, { id: true, position: true });
          return where.id === membershipId
            ? {
                id: membershipId,
                serverId: foreign ? randomUUID() : serverId,
                userId: memberId,
                roles: [{ role }],
              }
            : null;
        }
        assert.equal(where.serverId_userId?.serverId, serverId);
        return where.serverId_userId?.userId === memberId ? { id: membershipId, roles: [] } : null;
      },
    },
    role: {
      findMany: async ({ where, orderBy }: { where: { serverId: string }; orderBy: unknown }) => {
        assert.equal(where.serverId, serverId);
        assert.deepEqual(orderBy, [{ position: 'desc' }, { id: 'asc' }]);
        return [role];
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
  const path = `/servers/${serverId}/members/${membershipId}/roles`;
  const request = (actor: string | null = ownerId, method = 'GET', target = path) =>
    fetch(base + target, { method, headers: actor ? { 'x-user-id': actor } : {} });
  const response = await request();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(await response.json(), {
    serverId,
    membershipId,
    roles: [
      {
        roleId: role.id,
        name: role.name,
        position: 0,
        assigned: true,
        canAssign: false,
        canRemove: true,
        assignUnavailableReason: 'ROLE_ALREADY_ASSIGNED',
        removeUnavailableReason: null,
      },
    ],
  });
  const member = await request(memberId);
  assert.equal(member.status, 200);
  assert.equal(
    (await member.json()).roles[0].removeUnavailableReason,
    'MISSING_MANAGE_ROLES_PERMISSION',
  );
  await assertProblemDetails(await request(randomUUID()), { status: 403, instance: path });
  const before = transactions;
  await assertProblemDetails(await request(null), { status: 401 });
  for (const invalid of [
    `/servers/bad/members/${membershipId}/roles`,
    `/servers/${serverId}/members/bad/roles`,
  ])
    await assertProblemDetails(await request(ownerId, 'GET', invalid), { status: 400 });
  const method = await request(ownerId, 'PUT');
  await assertProblemDetails(method, { status: 405 });
  assert.equal(method.headers.get('allow'), 'GET');
  assert.equal(transactions, before);
  await assertProblemDetails(
    await request(ownerId, 'GET', `/servers/${serverId}/members/${randomUUID()}/roles`),
    { status: 404 },
  );
  foreign = true;
  await assertProblemDetails(await request(), { status: 404 });
  foreign = false;
  exists = false;
  await assertProblemDetails(await request(), { status: 404 });
  exists = true;
  crash = true;
  const problem = await assertProblemDetails(await request(), { status: 500 });
  assert.ok(!JSON.stringify(problem).includes('private database detail'));
  crash = false;
  assert.equal((await request()).status, 200);
});
