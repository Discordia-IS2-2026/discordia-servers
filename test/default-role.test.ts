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

test('PUT default-role HTTP contract, owner-only access and administrative read', async (t) => {
  const serverId = randomUUID(),
    ownerId = randomUUID(),
    roleId = randomUUID();
  const server = {
    id: serverId,
    ownerId,
    defaultRoleId: null as string | null,
    suspendedAt: null as Date | null,
    defaultPermissions: [],
  };
  let exists = true,
    roleServerId = serverId,
    writes = 0;
  const tx = {
    server: {
      findUnique: async () => (exists ? { ...server } : null),
      update: async ({ data }: { data: { defaultRoleId: string | null } }) => {
        writes++;
        Object.assign(server, data);
        return { ...server };
      },
    },
    role: {
      findUnique: async () => ({ id: roleId, serverId: roleServerId }),
      findMany: async () => [],
    },
    membership: { findUnique: async () => null },
  };
  const app = createApp({
    $transaction: async (work: (transaction: typeof tx) => unknown) => work(tx),
  } as unknown as PrismaClient).listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(
    () => new Promise<void>((resolve, reject) => app.close((e) => (e ? reject(e) : resolve()))),
  );
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const path = `/servers/${serverId}/default-role`;
  const request = (
    body: unknown = { roleId },
    actor: string | null = ownerId,
    method = 'PUT',
    target = path,
  ) =>
    fetch(base + target, {
      method,
      headers: { ...(actor ? { 'x-user-id': actor } : {}), 'content-type': 'application/json' },
      ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
    });
  for (const selected of [roleId, null]) {
    const response = await request({ roleId: selected });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { serverId, defaultRoleId: selected });
    const context = await request(
      undefined,
      ownerId,
      'GET',
      `/servers/${serverId}/roles/management-context`,
    );
    assert.equal(context.status, 200);
    assert.equal((await context.json()).defaultRoleId, selected);
  }
  const before = writes;
  for (const body of [{}, { roleId: 'invalid' }, { roleId, permissions: [] }, []])
    await assertProblemDetails(await request(body), { status: 400, instance: path });
  await assertProblemDetails(await request({ roleId }, null), { status: 401, instance: path });
  await assertProblemDetails(await request({ roleId }, randomUUID()), {
    status: 403,
    instance: path,
  });
  await assertProblemDetails(
    await request({ roleId }, ownerId, 'PUT', '/servers/invalid/default-role'),
    { status: 400 },
  );
  const wrongMethod = await request(undefined, ownerId, 'GET');
  assert.equal(wrongMethod.headers.get('allow'), 'PUT');
  await assertProblemDetails(wrongMethod, { status: 405 });
  roleServerId = randomUUID();
  await assertProblemDetails(await request(), { status: 404, detail: 'role not found' });
  exists = false;
  await assertProblemDetails(await request(), { status: 404, detail: 'server not found' });
  assert.equal(writes, before);
});
