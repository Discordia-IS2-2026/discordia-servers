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

test('server default permissions HTTP contract (CA2)', async (t) => {
  const serverId = randomUUID();
  const ownerId = randomUUID();
  const adminId = randomUUID();
  const memberId = randomUUID();
  const outsiderId = randomUUID();
  const members = new Set([ownerId, adminId, memberId]);
  const actorRoles: Record<string, { id: string; permissions: string[] }[]> = {
    [adminId]: [{ id: 'admin-role', permissions: ['ADMINISTRATOR'] }],
  };
  const ALL_PERMISSIONS = [
    'ADMINISTRATOR',
    'CONNECT_VOICE',
    'CREATE_INVITES',
    'MANAGE_EMOJIS',
    'MANAGE_MESSAGES',
    'MANAGE_ROLES',
    'MENTION_EVERYONE',
    'MENTION_ROLES',
    'PIN_MESSAGES',
    'SEND_MESSAGES',
    'VIEW_CHANNEL',
  ];

  let exists = true;
  let defaultPermissions = ['CONNECT_VOICE', 'MENTION_ROLES', 'SEND_MESSAGES', 'VIEW_CHANNEL'];
  let transactions = 0;

  const tx = {
    server: {
      findUnique: async () => (exists ? { id: serverId, ownerId, defaultPermissions } : null),
      update: async ({ data }: { data: { defaultPermissions: string[] } }) => {
        defaultPermissions = data.defaultPermissions;
        return { id: serverId, defaultPermissions };
      },
    },
    membership: {
      findUnique: async ({ where }: { where: { serverId_userId: { userId: string } } }) => {
        const userId = where.serverId_userId.userId;
        if (!members.has(userId)) return null;
        return {
          serverId,
          userId,
          roles: (actorRoles[userId] ?? []).map((role) => ({ role })),
        };
      },
    },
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
  const path = `/servers/${serverId}/permissions`;
  const request = (body: unknown, user: string | null = ownerId, method = 'PUT', target = path) =>
    fetch(base + target, {
      method,
      headers: { 'content-type': 'application/json', ...(user ? { 'x-user-id': user } : {}) },
      ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
    });

  await t.test(
    'owner, administrators and members read the defaults; outsiders do not',
    async () => {
      for (const [user, canManage] of [
        [ownerId, true],
        [adminId, true],
        [memberId, false],
      ] as const) {
        const response = await request(undefined, user, 'GET');
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), {
          serverId,
          permissions: ['CONNECT_VOICE', 'MENTION_ROLES', 'SEND_MESSAGES', 'VIEW_CHANNEL'],
          canManage,
          actorPermissions: canManage
            ? ALL_PERMISSIONS
            : ['CONNECT_VOICE', 'MENTION_ROLES', 'SEND_MESSAGES', 'VIEW_CHANNEL'],
        });
      }
      await assertProblemDetails(await request(undefined, outsiderId, 'GET'), {
        status: 403,
        detail: 'only server members can view the default permissions',
        instance: path,
      });
    },
  );

  await t.test('the owner can revoke MENTION_ROLES and grant it again', async () => {
    const revoked = await request({ permissions: [] });
    assert.equal(revoked.status, 200);
    assert.deepEqual(await revoked.json(), {
      serverId,
      permissions: [],
      canManage: true,
      actorPermissions: ALL_PERMISSIONS,
    });
    assert.deepEqual(
      await (await request(undefined, memberId, 'GET')).json(),
      { serverId, permissions: [], canManage: false, actorPermissions: [] },
      'the read reflects the new defaults',
    );

    const granted = await request({ permissions: ['MENTION_ROLES', 'VIEW_CHANNEL'] });
    assert.equal(granted.status, 200);
    assert.deepEqual(await granted.json(), {
      serverId,
      permissions: ['MENTION_ROLES', 'VIEW_CHANNEL'],
      canManage: true,
      actorPermissions: ALL_PERMISSIONS,
    });
  });

  await t.test('actorPermissions includes role-granted MENTION_EVERYONE (CA3)', async () => {
    actorRoles[memberId] = [{ id: 'mention-role', permissions: ['MENTION_EVERYONE'] }];
    const response = await request(undefined, memberId, 'GET');
    assert.equal(response.status, 200);
    const body = (await response.json()) as { actorPermissions: string[] };
    assert.ok(body.actorPermissions.includes('MENTION_EVERYONE'));
    assert.ok(!body.actorPermissions.includes('ADMINISTRATOR'));
    delete actorRoles[memberId];
  });

  await t.test('an administrator may edit the defaults, a plain member may not', async () => {
    const byAdmin = await request({ permissions: ['MENTION_ROLES'] }, adminId);
    assert.equal(byAdmin.status, 200);
    await assertProblemDetails(await request({ permissions: [] }, memberId), {
      status: 403,
      detail: 'only the server owner or an administrator can edit the default permissions',
      instance: path,
    });
    await assertProblemDetails(await request({ permissions: [] }, outsiderId), { status: 403 });
  });

  await t.test(
    'rejects role-only permissions without opening a transaction or changing defaults',
    async () => {
      const before = [...defaultPermissions];
      const count = transactions;
      for (const user of [ownerId, adminId])
        for (const permission of [
          'ADMINISTRATOR',
          'MANAGE_ROLES',
          'MANAGE_MESSAGES',
          'MANAGE_EMOJIS',
        ])
          await assertProblemDetails(
            await request({ permissions: ['VIEW_CHANNEL', permission] }, user),
            { status: 400 },
          );
      assert.deepEqual(defaultPermissions, before);
      assert.equal(transactions, count);
    },
  );

  await t.test('validates body, identity, server and methods', async () => {
    const before = transactions;
    for (const body of [
      null,
      [],
      {},
      { permissions: 'VIEW_CHANNEL' },
      { permissions: ['MENTION_USERS'] },
      { permissions: ['MENTION_ROLES'], name: 'x' },
    ]) {
      await assertProblemDetails(await request(body), { status: 400, instance: path });
    }
    await assertProblemDetails(await request({ permissions: [] }, null), { status: 401 });
    await assertProblemDetails(
      await request({ permissions: [] }, ownerId, 'PUT', '/servers/bad/permissions'),
      {
        status: 400,
        instance: '/servers/bad/permissions',
      },
    );
    for (const method of ['POST', 'PATCH', 'DELETE']) {
      const response = await request({ permissions: [] }, ownerId, method);
      await assertProblemDetails(response, { status: 405, instance: path });
      assert.equal(response.headers.get('allow'), 'GET, PUT');
    }
    assert.equal(transactions, before);

    exists = false;
    await assertProblemDetails(await request(undefined, ownerId, 'GET'), {
      status: 404,
      detail: 'server not found',
    });
    await assertProblemDetails(await request({ permissions: [] }), {
      status: 404,
      detail: 'server not found',
    });
    exists = true;
  });
});
