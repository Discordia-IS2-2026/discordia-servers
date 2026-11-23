import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { assertProblemDetails } from './helpers/problem-details.js';
import { ALL_PERMISSIONS } from '../src/modules/roles/permissions.js';

process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';
process.env.RABBITMQ_URL ??= 'amqp://localhost';
const { createApp } = await import('../src/app.js');

const serverId = '11111111-1111-4111-8111-111111111111';
const ownerId = '22222222-2222-4222-8222-222222222222';
const channelId = '33333333-3333-4333-8333-333333333333';
const memberId = '44444444-4444-4444-8444-444444444444';
const outsiderId = '55555555-5555-4555-8555-555555555555';
const PERMS = ['VIEW_CHANNEL'];

test('internal check-membership HTTP contract', async (t) => {
  let member = true;
  let channelExists = true;
  let serverExists = true;
  let failure = false;
  let transactions = 0;
  let channelServerId = serverId;
  let type = 'TEXT';
  let rolePermissions: string[][] = [PERMS];
  let blockedWords: string[] = ['spoiler'];
  const tx = {
    memberTimeout: { findUnique: async () => null },
    channelRolePermission: { findMany: async () => [] },
    channel: {
      findUnique: async () =>
        channelExists ? { id: channelId, serverId: channelServerId, type, name: 'general' } : null,
    },
    server: {
      findUnique: async () =>
        serverExists ? { id: channelServerId, ownerId, blockedWords, name: 'Discordia' } : null,
    },
    membership: {
      findUnique: async ({
        where,
      }: {
        where: { serverId_userId: { serverId: string; userId: string } };
      }) =>
        member &&
        where.serverId_userId.serverId === serverId &&
        where.serverId_userId.userId === memberId
          ? {
              serverId,
              userId: memberId,
              roles: rolePermissions.map((permissions) => ({
                role: { id: 'assigned-role', permissions },
              })),
            }
          : null,
    },
  };
  const db = {
    $transaction: async (work: (repository: typeof tx) => unknown) => {
      transactions++;
      if (failure) throw new Error('private database details');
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
  const path = `/internal/channels/${channelId}/membership`;
  const request = (userId: string) => fetch(`${base}${path}?userId=${userId}`);
  const expectAllowed = async (
    userId: string,
    allowed: boolean,
    permissions: readonly string[] = userId === ownerId ? ALL_PERMISSIONS : allowed ? PERMS : [],
  ) => {
    const response = await request(userId);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/json');
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    // serverId es siempre el del canal, se permita o no el acceso.
    assert.deepEqual(await response.json(), {
      allowed,
      serverId: channelServerId,
      channelType: type,
      permissions,
      blockedWords: allowed ? blockedWords : [],
      // Los nombres solo van a quien ve el canal (los usa el reenvío de mensajes).
      ...(allowed ? { serverName: 'Discordia', channelName: 'general' } : {}),
    });
  };

  await t.test('allows owners and members for text and voice, denies outsiders', async () => {
    for (const channelType of ['TEXT', 'VOICE']) {
      type = channelType;
      await expectAllowed(ownerId, true);
      await expectAllowed(memberId, true);
      await expectAllowed(outsiderId, false);
    }
  });
  await t.test(
    'roles determine access without implicit membership or channel-type permissions',
    async () => {
      for (const channelType of ['TEXT', 'VOICE']) {
        type = channelType;
        for (const [roles, permissions, allowed] of [
          [[], [], false],
          [[['SEND_MESSAGES']], ['SEND_MESSAGES'], false],
          [[['VIEW_CHANNEL']], ['VIEW_CHANNEL'], true],
          [
            [
              ['VIEW_CHANNEL', 'SEND_MESSAGES'],
              ['SEND_MESSAGES', 'CONNECT_VOICE'],
            ],
            ['CONNECT_VOICE', 'SEND_MESSAGES', 'VIEW_CHANNEL'],
            true,
          ],
          [[['SEND_MESSAGES'], ['ADMINISTRATOR']], ALL_PERMISSIONS, true],
        ] as const) {
          rolePermissions = roles.map((permissions) => [...permissions]);
          await expectAllowed(memberId, allowed, permissions);
        }
      }
      rolePermissions = [PERMS];
    },
  );
  await t.test('uses channel server membership and reflects membership removal', async () => {
    channelServerId = outsiderId;
    await expectAllowed(memberId, false);
    channelServerId = serverId;
    member = false;
    await expectAllowed(memberId, false);
    await expectAllowed(ownerId, true);
    member = true;
  });
  await t.test(
    'query user is the subject even if a different identity header is supplied',
    async () => {
      const response = await fetch(`${base}${path}?userId=${outsiderId}`, {
        headers: { 'x-user-id': ownerId },
      });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), {
        allowed: false,
        serverId,
        channelType: type,
        permissions: [],
        blockedWords: [],
      });
    },
  );
  await t.test('returns the server blocked words only to who can view the channel', async () => {
    await expectAllowed(memberId, true);
    await expectAllowed(outsiderId, false);
    // Sin caché: la lista vigente sale en el siguiente check (CA2 del filtro).
    blockedWords = ['spoiler', 'troll'];
    await expectAllowed(memberId, true);
    blockedWords = [];
    await expectAllowed(memberId, true);
    blockedWords = ['spoiler'];
  });
  await t.test('returns the channel serverId with allowed true and allowed false', async () => {
    const allowedResponse = await request(memberId);
    assert.deepEqual(await allowedResponse.json(), {
      allowed: true,
      serverId,
      channelType: type,
      permissions: PERMS,
      blockedWords,
      serverName: 'Discordia',
      channelName: 'general',
    });

    const deniedResponse = await request(outsiderId);
    assert.equal(deniedResponse.status, 200);
    assert.deepEqual(await deniedResponse.json(), {
      allowed: false,
      serverId,
      channelType: type,
      permissions: [],
      blockedWords: [],
    });

    // Viene del canal consultado, no de la membresía del usuario.
    channelServerId = '66666666-6666-4666-8666-666666666666';
    const otherServer = await request(memberId);
    assert.deepEqual(await otherServer.json(), {
      allowed: false,
      serverId: '66666666-6666-4666-8666-666666666666',
      channelType: type,
      permissions: [],
      blockedWords: [],
    });
    channelServerId = serverId;
  });
  await t.test(
    'rejects missing, repeated, malformed and unknown parameters before database access',
    async () => {
      const before = transactions;
      for (const query of [
        '',
        '?userId=',
        '?userId=null',
        '?userId=%20',
        '?userId=bad',
        `?userId=${memberId}&userId=${ownerId}`,
        `?userId=${memberId}&serverId=${serverId}`,
      ]) {
        await assertProblemDetails(await fetch(base + path + query), {
          status: 400,
          instance: path,
        });
      }
      for (const id of ['null', 'bad', channelId.replace(/^3/, 'g')]) {
        const invalidPath = `/internal/channels/${id}/membership`;
        await assertProblemDetails(await fetch(`${base}${invalidPath}?userId=${memberId}`), {
          status: 400,
          detail: 'channelId must be a UUID',
          instance: invalidPath,
        });
      }
      assert.equal(transactions, before);
    },
  );
  await t.test('missing resources return shared Problem Details', async () => {
    channelExists = false;
    await assertProblemDetails(await request(memberId), {
      status: 404,
      detail: 'channel not found',
      instance: path,
    });
    channelExists = true;
    serverExists = false;
    await assertProblemDetails(await request(memberId), {
      status: 404,
      detail: 'server not found',
      instance: path,
    });
    serverExists = true;
  });
  await t.test('wrong methods return 405 and unexpected failures do not grant access', async () => {
    const before = transactions;
    for (const method of ['POST', 'PATCH', 'DELETE', 'PUT']) {
      const response = await fetch(`${base}${path}?userId=${memberId}`, { method });
      await assertProblemDetails(response, { status: 405, instance: path });
      assert.equal(response.headers.get('allow'), 'GET');
    }
    assert.equal(transactions, before);
    failure = true;
    const problem = await assertProblemDetails(await request(memberId), {
      status: 500,
      detail: 'internal server error',
      instance: path,
    });
    assert.equal(JSON.stringify(problem).includes('private'), false);
    failure = false;
  });
});

test('check-membership exige x-internal-token solo si INTERNAL_SERVICE_TOKEN está definido', async (t) => {
  const tx = {
    memberTimeout: { findUnique: async () => null },
    channel: { findUnique: async () => ({ id: channelId, serverId, type: 'VOICE' }) },
    server: { findUnique: async () => ({ id: serverId, ownerId }) },
    membership: { findUnique: async () => null },
  };
  const db = {
    $transaction: async (work: (repository: typeof tx) => unknown) => work(tx),
  } as unknown as PrismaClient;
  const app = createApp(db);
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  process.env.INTERNAL_SERVICE_TOKEN = 'secreto';
  t.after(
    () =>
      new Promise<void>((resolve, reject) => {
        delete process.env.INTERNAL_SERVICE_TOKEN;
        app.close((error) => (error ? reject(error) : resolve()));
      }),
  );
  const url = `http://127.0.0.1:${(app.address() as AddressInfo).port}/internal/channels/${channelId}/membership?userId=${ownerId}`;
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await fetch(url, { headers: { 'x-internal-token': 'mal' } })).status, 401);
  assert.equal((await fetch(url, { headers: { 'x-internal-token': 'secreto' } })).status, 200);
});
