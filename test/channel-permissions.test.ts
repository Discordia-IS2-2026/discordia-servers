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

test('channel permissions HTTP contract', async (t) => {
  const serverId = randomUUID(),
    channelId = randomUUID(),
    roleId = randomUUID(),
    ownerId = randomUUID(),
    adminId = randomUUID();
  let row: { allow: string[]; deny: string[] } | null = null;
  let transactions = 0;
  let channelServerId = serverId;
  let roleServerId = serverId;
  let channelType = 'TEXT';
  let permissionsVersion = 0;
  const tx = {
    server: { findUnique: async () => ({ ownerId }) },
    channel: {
      findUnique: async () => ({
        serverId: channelServerId,
        type: channelType,
        permissionsVersion,
      }),
      updateMany: async () => {
        permissionsVersion++;
        return { count: 1 };
      },
    },
    role: {
      findUnique: async () => ({ serverId: roleServerId }),
      findMany: async ({ where, orderBy }: { where: { serverId: string }; orderBy: unknown }) => {
        if (!orderBy) return [{ id: roleId }];
        assert.deepEqual(where, { serverId });
        assert.deepEqual(orderBy, [{ position: 'desc' }, { id: 'asc' }]);
        return [{ id: roleId, name: 'Member', position: 0, channelPermissions: row ? [row] : [] }];
      },
    },
    membership: {
      findUnique: async ({ where }: { where: { serverId_userId: { userId: string } } }) => ({
        roles: [
          {
            role: {
              permissions: where.serverId_userId.userId === adminId ? ['ADMINISTRATOR'] : [],
            },
          },
        ],
      }),
    },
    channelRolePermission: {
      findMany: async () => (row ? [{ roleId, ...row, role: { position: 0 } }] : []),
      findUnique: async () => row,
      upsert: async ({
        create,
        update,
      }: {
        create: { serverId: string; channelId: string; roleId: string };
        update: { allow: string[]; deny: string[] };
      }) => {
        assert.deepEqual(create, { serverId, channelId, roleId, channelType, ...update });
        row = update;
        return row;
      },
      deleteMany: async ({ where }: { where: { channelId: string; roleId: string } }) => {
        assert.deepEqual(where, { channelId, roleId });
        row = null;
      },
    },
    outboxEvent: {
      createMany: async () => assert.fail('channel permissions must not emit events'),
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
  const path = `/servers/${serverId}/channels/${channelId}/permissions/roles/${roleId}`;
  const request = (method: string, body?: unknown, actor: string | null = ownerId, target = path) =>
    fetch(base + target, {
      method,
      headers: { 'content-type': 'application/json', ...(actor ? { 'x-user-id': actor } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  await t.test(
    'typed PUT permits TEXT mentions and rejects incompatible permissions without writes',
    async () => {
      for (const type of ['TEXT', 'VOICE']) {
        channelType = type;
        const valid =
          type === 'TEXT'
            ? ['VIEW_CHANNEL', 'SEND_MESSAGES', 'MENTION_ROLES', 'MENTION_EVERYONE']
            : [
                'VIEW_CHANNEL',
                'CONNECT_VOICE',
                'SEND_MESSAGES',
                'MENTION_ROLES',
                'MENTION_EVERYONE',
              ];
        assert.equal((await request('PUT', { allow: valid, deny: [] })).status, 200);
        const before = structuredClone(row);
        const invalid =
          type === 'TEXT' ? ['ADMINISTRATOR', 'CONNECT_VOICE'] : ['ADMINISTRATOR', 'PIN_MESSAGES'];
        for (const permission of invalid) {
          for (const field of ['allow', 'deny']) {
            await assertProblemDetails(
              await request('PUT', { allow: [], deny: [], [field]: [permission] }),
              { status: 400 },
            );
            assert.deepEqual(row, before);
          }
        }
      }
      channelType = 'TEXT';
      row = null;
    },
  );
  await t.test(
    'aggregate GET distinguishes absent and explicit empty overrides and enforces isolation',
    async () => {
      const target = `/servers/${serverId}/channels/${channelId}/permissions`;
      for (const configured of [false, true]) {
        row = configured ? { allow: [], deny: [] } : null;
        const response = await request('GET', undefined, adminId, target);
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), {
          channelId,
          channelType: 'TEXT',
          version: permissionsVersion,
          availablePermissions: [
            'VIEW_CHANNEL',
            'SEND_MESSAGES',
            'MENTION_ROLES',
            'MENTION_EVERYONE',
            'PIN_MESSAGES',
            'MANAGE_MESSAGES',
          ],
          data: [
            { channelId, roleId, name: 'Member', position: 0, configured, allow: [], deny: [] },
          ],
        });
      }
      await assertProblemDetails(await request('GET', undefined, null, target), { status: 401 });
      await assertProblemDetails(await request('GET', undefined, randomUUID(), target), {
        status: 403,
      });
      for (const id of [serverId, channelId])
        await assertProblemDetails(
          await request('GET', undefined, ownerId, target.replace(id, 'bad')),
          { status: 400 },
        );
      channelServerId = randomUUID();
      await assertProblemDetails(await request('GET', undefined, ownerId, target), { status: 404 });
      channelServerId = serverId;
      const method = await request('PUT', {}, ownerId, target);
      await assertProblemDetails(method, { status: 405 });
      assert.equal(method.headers.get('allow'), 'GET');
      row = null;
    },
  );
  await t.test(
    'GET inherits without persistence, PUT replaces and DELETE is idempotent',
    async () => {
      assert.deepEqual(await (await request('GET')).json(), {
        channelId,
        roleId,
        allow: [],
        deny: [],
      });
      assert.equal(row, null);
      for (const [actor, input] of [
        [ownerId, { allow: ['VIEW_CHANNEL', 'VIEW_CHANNEL'], deny: ['SEND_MESSAGES'] }],
        [adminId, { allow: [], deny: [] }],
      ] as const) {
        const response = await request('PUT', input, actor);
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), {
          channelId,
          roleId,
          allow: [...new Set(input.allow)],
          deny: [...input.deny],
        });
      }
      for (let i = 0; i < 2; i++) {
        const response = await request('DELETE', undefined, adminId);
        assert.equal(response.status, 204);
        assert.equal(await response.text(), '');
      }
    },
  );
  await t.test('invalid input, UUIDs, identity and method fail before DB access', async () => {
    const before = transactions;
    for (const body of [
      { allow: ['INVALID'], deny: [] },
      { allow: ['SEND_MESSAGES'], deny: ['SEND_MESSAGES'] },
      { allow: [], deny: [], extra: 1 },
      { allow: [], deny: [], channelType: 'TEXT' },
      { allow: [] },
    ])
      await assertProblemDetails(await request('PUT', body), { status: 400 });
    for (const id of [serverId, channelId, roleId])
      await assertProblemDetails(
        await request('GET', undefined, ownerId, path.replace(id, 'bad')),
        { status: 400 },
      );
    await assertProblemDetails(await request('GET', undefined, null), { status: 401 });
    const method = await request('POST');
    await assertProblemDetails(method, { status: 405 });
    assert.equal(method.headers.get('allow'), 'GET, PUT, DELETE');
    assert.equal(transactions, before);
  });
  await t.test(
    'ordinary members and cross-server resources are rejected without writes',
    async () => {
      for (const method of ['GET', 'PUT', 'DELETE']) {
        const input = method === 'PUT' ? { allow: [], deny: [] } : undefined;
        await assertProblemDetails(await request(method, input, randomUUID()), { status: 403 });
        channelServerId = randomUUID();
        await assertProblemDetails(await request(method, input), {
          status: 404,
          detail: 'channel not found',
        });
        channelServerId = serverId;
        roleServerId = randomUUID();
        await assertProblemDetails(await request(method, input), {
          status: 404,
          detail: 'role not found',
        });
        roleServerId = serverId;
      }
      assert.equal(row, null);
    },
  );
  await t.test('batch HTTP validation, snapshot and stable conflict code', async () => {
    const target = `/servers/${serverId}/channels/${channelId}/permissions/batch`;
    const change = { roleId, allow: ['VIEW_CHANNEL'], deny: [] };
    for (const body of [
      { expectedVersion: permissionsVersion, changes: [] },
      { expectedVersion: -1, changes: [change] },
      { expectedVersion: permissionsVersion, changes: [change, change] },
      { expectedVersion: permissionsVersion, changes: [{ ...change, reset: true }] },
    ])
      await assertProblemDetails(await request('PUT', body, ownerId, target), { status: 400 });
    const before = permissionsVersion;
    const response = await request(
      'PUT',
      { expectedVersion: before, changes: [change] },
      adminId,
      target,
    );
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.version, before + 1);
    assert.equal(result.data[0].configured, true);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    await assertProblemDetails(
      await request('PUT', { expectedVersion: before, changes: [change] }, ownerId, target),
      { status: 409, code: 'CHANNEL_PERMISSIONS_VERSION_CONFLICT' },
    );
    for (const actor of [null, randomUUID()])
      await assertProblemDetails(
        await request(
          'PUT',
          { expectedVersion: permissionsVersion, changes: [change] },
          actor,
          target,
        ),
        { status: actor ? 403 : 401 },
      );
    const method = await request('POST', {}, ownerId, target);
    await assertProblemDetails(method, { status: 405 });
    assert.equal(method.headers.get('allow'), 'PUT');
  });
});
