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

test('membership role assignment HTTP contract', async (t) => {
  const serverId = randomUUID();
  const ownerId = randomUUID();
  const memberId = randomUUID();
  const membershipId = randomUUID();
  const roleId = randomUUID();
  let serverExists = true;
  let membershipServer: string | null = serverId;
  let roleServer: string | null = serverId;
  let transactions = 0;
  let failure = false;
  const assignments = new Set<string>();
  const tx = {
    server: { findUnique: async () => (serverExists ? { id: serverId, ownerId } : null) },
    membership: {
      findUnique: async () =>
        membershipServer
          ? { id: membershipId, serverId: membershipServer, userId: memberId, roles: [] }
          : null,
    },
    role: { findUnique: async () => (roleServer ? { id: roleId, serverId: roleServer } : null) },
    membershipRole: {
      createMany: async ({
        data,
        skipDuplicates,
      }: {
        data: { membershipId: string; roleId: string }[];
        skipDuplicates: boolean;
      }) => {
        assert.equal(skipDuplicates, true);
        assert.deepEqual(data, [{ membershipId, roleId }]);
        assignments.add(`${membershipId}:${roleId}`);
      },
      deleteMany: async ({ where }: { where: { membershipId: string; roleId: string } }) => {
        assert.deepEqual(where, { membershipId, roleId });
        assignments.delete(`${where.membershipId}:${where.roleId}`);
      },
    },
    outboxEvent: { createMany: async () => assert.fail('no events for role assignment') },
  };
  const db = {
    $transaction: async (
      work: (transaction: typeof tx) => unknown,
      options: { isolationLevel: string },
    ) => {
      transactions++;
      assert.equal(options.isolationLevel, 'Serializable');
      if (failure) throw new Error('private persistence details');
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
  const path = `/servers/${serverId}/members/${membershipId}/roles/${roleId}`;
  const request = (method: string, user: string | null = ownerId, target = path) =>
    fetch(base + target, { method, headers: user ? { 'x-user-id': user } : {} });

  await t.test('PUT and DELETE are idempotent and return empty 204 responses', async () => {
    for (const method of ['PUT', 'PUT', 'DELETE', 'DELETE']) {
      const response = await request(method);
      assert.equal(response.status, 204);
      assert.equal(await response.text(), '');
      assert.equal(assignments.size, method === 'PUT' ? 1 : 0);
    }
  });
  await t.test('non-owners, missing and cross-server resources use Problem Details', async () => {
    for (const method of ['PUT', 'DELETE']) {
      await assertProblemDetails(await request(method, memberId), { status: 403, instance: path });
      serverExists = false;
      await assertProblemDetails(await request(method), {
        status: 404,
        detail: 'server not found',
      });
      serverExists = true;
      for (const value of [null, randomUUID()]) {
        membershipServer = value;
        await assertProblemDetails(await request(method), {
          status: 404,
          detail: 'membership not found',
        });
        membershipServer = serverId;
        roleServer = value;
        await assertProblemDetails(await request(method), {
          status: 404,
          detail: 'role not found',
        });
        roleServer = serverId;
      }
    }
    assert.equal(assignments.size, 0);
  });
  await t.test('invalid IDs, identity and methods do not open transactions', async () => {
    const before = transactions;
    for (const method of ['PUT', 'DELETE']) {
      for (const id of [serverId, membershipId, roleId]) {
        await assertProblemDetails(await request(method, ownerId, path.replace(id, 'bad')), {
          status: 400,
        });
      }
      await assertProblemDetails(await request(method, null), { status: 401, instance: path });
    }
    for (const method of ['GET', 'POST', 'PATCH']) {
      const response = await request(method);
      await assertProblemDetails(response, { status: 405, instance: path });
      assert.equal(response.headers.get('allow'), 'PUT, DELETE');
    }
    assert.equal(transactions, before);
  });
  await t.test('unexpected errors stay generic and the next request works', async () => {
    failure = true;
    await assertProblemDetails(await request('PUT'), {
      status: 500,
      detail: 'internal server error',
    });
    failure = false;
    assert.equal((await request('PUT')).status, 204);
  });
});
