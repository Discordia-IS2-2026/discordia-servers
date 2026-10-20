import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { assertProblemDetails } from './helpers/problem-details.js';

process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';
process.env.RABBITMQ_URL ??= 'amqp://localhost';
const { createApp } = await import('../src/app.js');

const serverId = '11111111-1111-4111-8111-111111111111';
const ownerId = '22222222-2222-4222-8222-222222222222';
const memberId = '44444444-4444-4444-8444-444444444444';
const otherMemberId = '66666666-6666-4666-8666-666666666666';
const outsiderId = '55555555-5555-4555-8555-555555555555';
const roleId = '77777777-7777-4777-8777-777777777777';
const otherRoleId = '88888888-8888-4888-8888-888888888888';
const foreignRoleId = '99999999-9999-4999-8999-999999999999';

test('internal resolve-mentions HTTP contract', async (t) => {
  // El owner califica porque tiene su propia Membership; el outsider no.
  const members = new Set<string>([ownerId, memberId, otherMemberId]);
  // Roles del servidor y sus miembros. `foreignRoleId` pertenece a otro servidor.
  const serverRoles = new Set<string>([roleId, otherRoleId]);
  const roleMembers: Record<string, string[]> = {
    [roleId]: [memberId, otherMemberId],
    [otherRoleId]: [ownerId],
  };
  // Roles del actor (permisos base). Por defecto MENTION_ROLES ya viene del
  // servidor (`defaultPermissions`), así que un miembro sin roles también puede.
  const actorRoles: Record<string, { id: string; permissions: string[] }[]> = {
    [memberId]: [{ id: roleId, permissions: ['MENTION_ROLES'] }],
    [otherMemberId]: [],
    [ownerId]: [],
  };

  let serverExists = true;
  let defaultPermissions: string[] = ['MENTION_ROLES'];
  let failure = false;
  let serverLookups = 0;
  let membershipQueries = 0;
  let roleQueries = 0;

  const db = {
    server: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        serverLookups++;
        return serverExists && where.id === serverId
          ? { id: serverId, ownerId, defaultPermissions }
          : null;
      },
    },
    membership: {
      findMany: async ({
        where,
      }: {
        where: { userId?: { in: string[] }; roles?: { some: { roleId: { in: string[] } } } };
      }) => {
        if (failure) throw new Error('private database details');
        if (where.roles) {
          roleQueries++;
          const ids = where.roles.some.roleId.in;
          return [...new Set(ids.flatMap((id) => roleMembers[id] ?? []))].map((userId) => ({
            userId,
          }));
        }
        membershipQueries++;
        const ids = where.userId?.in;
        if (!ids) {
          // listAllMemberIds (expansión de @everyone).
          return [...members].sort().map((userId) => ({ userId }));
        }
        return ids.filter((userId) => members.has(userId)).map((userId) => ({ userId }));
      },
      findUnique: async ({ where }: { where: { serverId_userId: { userId: string } } }) => {
        membershipQueries++;
        if (failure) throw new Error('private database details');
        const userId = where.serverId_userId.userId;
        if (!members.has(userId)) return null;
        return { roles: (actorRoles[userId] ?? []).map((role) => ({ role })) };
      },
    },
    role: {
      findMany: async ({ where }: { where: { id: { in: string[] } } }) => {
        roleQueries++;
        return where.id.in.filter((id) => serverRoles.has(id)).map((id) => ({ id }));
      },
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
  const path = `/internal/servers/${serverId}/mentions`;
  const request = (query: string, actor?: string) =>
    fetch(`${base}${path}${query}`, {
      ...(actor ? { headers: { 'x-user-id': actor } } : {}),
    });
  const resolve = async (
    query: string,
    actor?: string,
  ): Promise<{ userIds: string[]; roleIds: string[] }> => {
    const response = await request(query, actor);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/json');
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    const body = (await response.json()) as {
      userIds: string[];
      roleIds: string[];
      everyone: boolean;
    };
    assert.deepEqual(Object.keys(body), ['userIds', 'roleIds', 'everyone']);
    return { userIds: body.userIds, roleIds: body.roleIds };
  };

  await t.test('keeps only real members and preserves the requested order', async () => {
    assert.deepEqual((await resolve(`?userIds=${memberId},${outsiderId}`)).userIds, [memberId]);
    assert.deepEqual((await resolve(`?userIds=${memberId},${ownerId},${otherMemberId}`)).userIds, [
      memberId,
      ownerId,
      otherMemberId,
    ]);
    assert.deepEqual((await resolve(`?userIds=${otherMemberId},${memberId}`)).userIds, [
      otherMemberId,
      memberId,
    ]);
    assert.deepEqual((await resolve(`?userIds=${outsiderId}`)).userIds, []);
  });

  await t.test('counts the owner as a member and deduplicates repeated ids', async () => {
    assert.deepEqual((await resolve(`?userIds=${ownerId}`)).userIds, [ownerId]);
    assert.deepEqual((await resolve(`?userIds=${memberId},${memberId}`)).userIds, [memberId]);
  });

  await t.test('does not require an identity header for user mentions', async () => {
    const response = await request(`?userIds=${memberId}`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { userIds: [memberId], roleIds: [], everyone: false });
  });

  await t.test(
    'expands a mentioned role to its members when the actor may mention roles',
    async () => {
      // MENTION_ROLES viene del default del servidor: un miembro sin roles también puede.
      assert.deepEqual(await resolve(`?roleIds=${roleId}`, otherMemberId), {
        userIds: [memberId, otherMemberId],
        roleIds: [roleId],
      });
      assert.deepEqual(await resolve(`?roleIds=${roleId}`, memberId), {
        userIds: [memberId, otherMemberId],
        roleIds: [roleId],
      });
      // El owner siempre puede (todos los permisos).
      assert.deepEqual(await resolve(`?roleIds=${otherRoleId}`, ownerId), {
        userIds: [ownerId],
        roleIds: [otherRoleId],
      });
    },
  );

  await t.test('resolves users and roles together, users first and roles sorted', async () => {
    assert.deepEqual(await resolve(`?userIds=${outsiderId}&roleIds=${roleId}`, memberId), {
      userIds: [memberId, otherMemberId],
      roleIds: [roleId],
    });
    assert.deepEqual(await resolve(`?userIds=${ownerId},${memberId}&roleIds=${roleId}`, memberId), {
      userIds: [ownerId, memberId, otherMemberId],
      roleIds: [roleId],
    });
  });

  await t.test('filters roles that belong to another server', async () => {
    assert.deepEqual(await resolve(`?roleIds=${foreignRoleId}`, memberId), {
      userIds: [],
      roleIds: [],
    });
    assert.deepEqual(await resolve(`?roleIds=${roleId},${foreignRoleId}`, memberId), {
      userIds: [memberId, otherMemberId],
      roleIds: [roleId],
    });
  });

  await t.test('without identity or permission roles are not expanded (never 403)', async () => {
    assert.deepEqual(await resolve(`?roleIds=${roleId}`), { userIds: [], roleIds: [] });
    assert.deepEqual(await resolve(`?roleIds=${roleId}`, outsiderId), {
      userIds: [],
      roleIds: [],
    });
    // El moderador quitó MENTION_ROLES del default: un miembro sin roles ya no puede…
    defaultPermissions = [];
    assert.deepEqual(await resolve(`?roleIds=${roleId}`, otherMemberId), {
      userIds: [],
      roleIds: [],
    });
    // …pero quien lo tiene por un rol, sí.
    assert.deepEqual(await resolve(`?roleIds=${roleId}`, memberId), {
      userIds: [memberId, otherMemberId],
      roleIds: [roleId],
    });
    defaultPermissions = ['MENTION_ROLES'];
  });

  await t.test('expands @everyone only when the actor has MENTION_EVERYONE', async () => {
    // Por defecto el permiso es opt-in: ni el default ni los roles lo conceden.
    let response = await request(`?everyone=true`, otherMemberId);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { userIds: [], roleIds: [], everyone: false });

    // El owner siempre puede (todos los permisos): expande a todos los miembros.
    response = await request(`?everyone=true`, ownerId);
    assert.deepEqual(await response.json(), {
      userIds: [ownerId, memberId, otherMemberId].sort(),
      roleIds: [],
      everyone: true,
    });

    // Un miembro puede tenerlo por rol o por los defaults del servidor.
    actorRoles[memberId] = [{ id: roleId, permissions: ['MENTION_EVERYONE'] }];
    response = await request(`?everyone=true&userIds=${outsiderId}`, memberId);
    assert.deepEqual(await response.json(), {
      userIds: [ownerId, memberId, otherMemberId].sort(),
      roleIds: [],
      everyone: true,
    });
    actorRoles[memberId] = [{ id: roleId, permissions: ['MENTION_ROLES'] }];

    defaultPermissions = ['MENTION_EVERYONE'];
    response = await request(`?everyone=true`, otherMemberId);
    assert.deepEqual(await response.json(), {
      userIds: [ownerId, memberId, otherMemberId].sort(),
      roleIds: [],
      everyone: true,
    });
    defaultPermissions = ['MENTION_ROLES'];
  });

  await t.test('combines users, roles and @everyone without duplicates', async () => {
    const response = await request(`?userIds=${memberId}&roleIds=${roleId}&everyone=true`, ownerId);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      userIds: [memberId, otherMemberId, ownerId],
      roleIds: [roleId],
      everyone: true,
    });
  });

  await t.test('without identity @everyone is not expanded (never 403)', async () => {
    const response = await request(`?everyone=true`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { userIds: [], roleIds: [], everyone: false });
    const outsider = await request(`?everyone=true`, outsiderId);
    assert.equal(outsider.status, 200);
    assert.deepEqual(await outsider.json(), { userIds: [], roleIds: [], everyone: false });
  });

  await t.test(
    'rejects missing, malformed, repeated and unknown parameters before database access',
    async () => {
      const before = { serverLookups, membershipQueries, roleQueries };
      const tooMany = Array.from({ length: 101 }, (_unused, index) =>
        index.toString(16).padStart(8, '0').replace(/$/, '-0000-4000-8000-000000000000'),
      );
      for (const query of [
        '',
        '?userIds=',
        '?userIds=%20',
        '?userIds=bad',
        '?userIds=null',
        `?userIds=${memberId},`,
        `?userIds=,${memberId}`,
        `?userIds=${memberId}&userIds=${ownerId}`,
        `?userIds=${memberId}&serverId=${serverId}`,
        '?roleIds=',
        `?roleIds=${roleId},`,
        '?roleIds=bad',
        `?roleIds=${roleId}&roleIds=${otherRoleId}`,
        '?everyone=',
        '?everyone=false',
        '?everyone=1',
        '?everyone=true&everyone=true',
      ]) {
        await assertProblemDetails(await request(query), { status: 400, instance: path });
      }
      await assertProblemDetails(await request(`?userIds=${tooMany.join(',')}`), {
        status: 400,
        instance: path,
      });
      await assertProblemDetails(await request(`?roleIds=${tooMany.join(',')}`), {
        status: 400,
        instance: path,
      });
      for (const id of ['null', 'bad', serverId.replace(/^1/, 'g')]) {
        const invalidPath = `/internal/servers/${id}/mentions`;
        await assertProblemDetails(await fetch(`${base}${invalidPath}?userIds=${memberId}`), {
          status: 400,
          detail: 'serverId must be a UUID',
          instance: invalidPath,
        });
      }
      assert.deepEqual({ serverLookups, membershipQueries, roleQueries }, before);
    },
  );

  await t.test('missing server returns shared Problem Details', async () => {
    serverExists = false;
    await assertProblemDetails(await request(`?userIds=${memberId}`), {
      status: 404,
      detail: 'server not found',
      instance: path,
    });
    serverExists = true;
  });

  await t.test('wrong methods return 405 and unexpected failures do not leak', async () => {
    for (const method of ['POST', 'PATCH', 'DELETE', 'PUT']) {
      const response = await fetch(`${base}${path}?userIds=${memberId}`, { method });
      await assertProblemDetails(response, { status: 405, instance: path });
      assert.equal(response.headers.get('allow'), 'GET');
    }
    failure = true;
    const problem = await assertProblemDetails(await request(`?userIds=${memberId}`), {
      status: 500,
      detail: 'internal server error',
      instance: path,
    });
    assert.equal(JSON.stringify(problem).includes('private'), false);
    failure = false;
  });
});
