import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { assertProblemDetails } from './helpers/problem-details.js';

process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';
process.env.RABBITMQ_URL ??= 'amqp://unused';
const { createApp } = await import('../src/app.js');

test('GET role members HTTP contract and database pagination', async (t) => {
  const serverId = randomUUID(),
    roleId = randomUUID(),
    ownerId = randomUUID(),
    outsider = randomUUID();
  const membership = {
    id: randomUUID(),
    userId: randomUUID(),
    joinedAt: new Date('2026-01-01T00:00:00.000Z'),
  };
  let transactions = 0;
  let available = true;
  const tx = {
    server: { findUnique: async () => ({ id: serverId, ownerId, defaultPermissions: [] }) },
    role: { findUnique: async () => (available ? { id: roleId, serverId } : null) },
    membership: {
      findUnique: async () => null,
      findMany: async (query: Record<string, unknown>) => {
        assert.equal(query.take, 2);
        assert.deepEqual(query.where, {
          serverId,
          roles: { some: { roleId, role: { serverId } } },
        });
        assert.deepEqual(query.orderBy, [{ joinedAt: 'asc' }, { id: 'asc' }]);
        assert.deepEqual(query.select, { id: true, userId: true, joinedAt: true });
        return [membership];
      },
      count: async ({ where }: { where: unknown }) => {
        assert.deepEqual(where, { serverId, roles: { some: { roleId, role: { serverId } } } });
        return 1;
      },
    },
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
  const app = createApp(db).listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(
    () =>
      new Promise<void>((resolve, reject) =>
        app.close((error) => (error ? reject(error) : resolve())),
      ),
  );
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const path = `/servers/${serverId}/roles/${roleId}/members`;
  const request = (target = path + '?limit=1', actor: string | null = ownerId, method = 'GET') =>
    fetch(base + target, { method, headers: actor ? { 'x-user-id': actor } : {} });
  const response = await request();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(await response.json(), {
    data: [
      {
        membershipId: membership.id,
        userId: membership.userId,
        joinedAt: membership.joinedAt.toISOString(),
      },
    ],
    nextCursor: null,
    total: 1,
  });
  const before = transactions;
  for (const query of ['limit=0', 'limit=101', 'limit=2&limit=3', 'cursor=bad', 'offset=1'])
    await assertProblemDetails(await request(path + '?' + query), { status: 400, instance: path });
  await assertProblemDetails(await request(`/servers/bad/roles/${roleId}/members`), {
    status: 400,
  });
  await assertProblemDetails(await request(`/servers/${serverId}/roles/bad/members`), {
    status: 400,
  });
  await assertProblemDetails(await request(path, null), { status: 401, instance: path });
  const wrongMethod = await request(path, ownerId, 'POST');
  assert.equal(wrongMethod.headers.get('allow'), 'GET');
  await assertProblemDetails(wrongMethod, { status: 405, instance: path });
  assert.equal(transactions, before);
  await assertProblemDetails(await request(path, outsider), { status: 403, instance: path });
  available = false;
  await assertProblemDetails(await request(path), {
    status: 404,
    detail: 'role not found',
    instance: path,
  });
});
