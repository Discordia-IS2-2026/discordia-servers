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

test('DELETE role HTTP contract uses 204, stable conflicts and existing Problem Details', async (t) => {
  const serverId = randomUUID(),
    ownerId = randomUUID(),
    roleId = randomUUID();
  let roleExists = true,
    defaultRoleId: string | null = roleId,
    writes = 0;
  const tx = {
    server: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        where.id === serverId ? { ownerId, defaultRoleId } : null,
    },
    membership: { findUnique: async () => null },
    role: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        roleExists && where.id === roleId
          ? { id: roleId, serverId, position: 0, permissions: [] }
          : null,
      deleteMany: async () => {
        roleExists = false;
        writes++;
        return { count: 1 };
      },
      updateMany: async () => ({ count: 0 }),
    },
    channel: { findMany: async () => [] },
  };
  const app = createApp({
    $transaction: async (
      work: (transaction: typeof tx) => unknown,
      options: { isolationLevel: string },
    ) => {
      assert.equal(options.isolationLevel, 'Serializable');
      return work(tx);
    },
  } as unknown as PrismaClient).listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(
    () =>
      new Promise<void>((resolve, reject) =>
        app.close((error) => (error ? reject(error) : resolve())),
      ),
  );
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const path = `/servers/${serverId}/roles/${roleId}`;
  const request = (actor: string | null = ownerId, target = path, method = 'DELETE') =>
    fetch(base + target, { method, headers: actor ? { 'x-user-id': actor } : {} });
  const protectedRole = await request();
  const problem = await assertProblemDetails(protectedRole, {
    status: 409,
    instance: path,
    code: 'DEFAULT_ROLE_CANNOT_BE_DELETED',
  });
  assert.equal(problem.code, 'DEFAULT_ROLE_CANNOT_BE_DELETED');
  assert.equal(writes, 0);
  await assertProblemDetails(await request(null), { status: 401 });
  await assertProblemDetails(await request(randomUUID()), { status: 403 });
  await assertProblemDetails(await request(ownerId, path.replace(serverId, 'bad')), {
    status: 400,
  });
  await assertProblemDetails(await request(ownerId, path.replace(roleId, 'bad')), { status: 400 });
  await assertProblemDetails(await request(ownerId, path.replace(serverId, randomUUID())), {
    status: 404,
  });
  await assertProblemDetails(await request(ownerId, path.replace(roleId, randomUUID())), {
    status: 404,
  });
  const wrongMethod = await request(ownerId, path, 'GET');
  assert.equal(wrongMethod.headers.get('allow'), 'DELETE');
  await assertProblemDetails(wrongMethod, { status: 405 });
  defaultRoleId = null;
  const deleted = await request();
  assert.equal(deleted.status, 204);
  assert.equal(await deleted.text(), '');
  await assertProblemDetails(await request(), { status: 404 });
  assert.equal(writes, 1);
});
