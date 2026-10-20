import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/infra/database/prisma.js';
import { unionRolePermissions } from '../../src/modules/roles/role-permissions.js';
import { assertProblemDetails } from '../helpers/problem-details.js';

test('role permission updates against PostgreSQL', async (t) => {
  const serverId = randomUUID();
  const foreignServerId = randomUUID();
  const ownerId = randomUUID();
  const administratorId = randomUUID();
  const userA = randomUUID();
  const userB = randomUUID();
  const app = createApp();
  t.after(async () => {
    try {
      if (app.listening)
        await new Promise<void>((resolve, reject) =>
          app.close((error) => (error ? reject(error) : resolve())),
        );
      await prisma.server.deleteMany({ where: { id: { in: [serverId, foreignServerId] } } });
    } finally {
      await prisma.$disconnect();
    }
  });
  await prisma.server.createMany({
    data: [
      { id: serverId, name: 'Role permissions fixture', ownerId },
      { id: foreignServerId, name: 'Foreign permissions fixture', ownerId },
    ],
  });
  const owner = await prisma.membership.create({ data: { serverId, userId: ownerId } });
  const admin = await prisma.membership.create({ data: { serverId, userId: administratorId } });
  const memberA = await prisma.membership.create({ data: { serverId, userId: userA } });
  const memberB = await prisma.membership.create({ data: { serverId, userId: userB } });
  const target = await prisma.role.create({ data: { serverId, name: 'Shared', position: 0 } });
  const adminRole = await prisma.role.create({
    data: { serverId, name: 'Admin', position: 1, permissions: ['ADMINISTRATOR'] },
  });
  const sharedRole = await prisma.role.create({
    data: { serverId, name: 'Shared send', position: 2, permissions: ['SEND_MESSAGES'] },
  });
  const foreignRole = await prisma.role.create({
    data: { serverId: foreignServerId, name: 'Foreign', position: 0 },
  });
  await prisma.membershipRole.createMany({
    data: [
      { membershipId: admin.id, roleId: adminRole.id },
      { membershipId: memberA.id, roleId: target.id },
      { membershipId: memberB.id, roleId: target.id },
      { membershipId: memberA.id, roleId: sharedRole.id },
    ],
  });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const request = (
    permissions: string[],
    actor = ownerId,
    roleId = target.id,
    requestedServer = serverId,
  ) =>
    fetch(`${base}/servers/${requestedServer}/roles/${roleId}/permissions`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'x-user-id': actor },
      body: JSON.stringify({ permissions }),
    });
  const effectivePermissions = async (membershipId: string) => {
    const member = await prisma.membership.findUniqueOrThrow({
      where: { id: membershipId },
      include: { roles: { include: { role: true } } },
    });
    return unionRolePermissions(member.roles.map(({ role }) => role));
  };
  const assignments = () =>
    prisma.membershipRole.findMany({
      where: { membership: { serverId } },
      orderBy: [{ membershipId: 'asc' }, { roleId: 'asc' }],
    });
  const persisted = () => prisma.role.findUniqueOrThrow({ where: { id: target.id } });

  await t.test(
    'owner updates role and every member sees the new values without assignment writes',
    async () => {
      const beforeAssignments = await assignments();
      const response = await request(['VIEW_CHANNEL', 'SEND_MESSAGES', 'SEND_MESSAGES']);
      assert.equal(response.status, 200);
      const row = await persisted();
      assert.deepEqual(row.permissions, ['SEND_MESSAGES', 'VIEW_CHANNEL']);
      assert.deepEqual(await response.json(), {
        ...row,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      });
      assert.deepEqual(await effectivePermissions(memberA.id), ['SEND_MESSAGES', 'VIEW_CHANNEL']);
      assert.deepEqual(await effectivePermissions(memberB.id), ['SEND_MESSAGES', 'VIEW_CHANNEL']);
      assert.deepEqual(await assignments(), beforeAssignments);
    },
  );
  await t.test('administrator from another role can replace and clear permissions', async () => {
    assert.equal((await request(['CONNECT_VOICE'], administratorId)).status, 200);
    assert.deepEqual((await persisted()).permissions, ['CONNECT_VOICE']);
    assert.deepEqual(await effectivePermissions(memberA.id), ['CONNECT_VOICE', 'SEND_MESSAGES']);
    assert.deepEqual(await effectivePermissions(memberB.id), ['CONNECT_VOICE']);
    assert.equal((await request([], administratorId)).status, 200);
    assert.deepEqual(await effectivePermissions(memberA.id), ['SEND_MESSAGES']);
    assert.deepEqual(await effectivePermissions(memberB.id), []);
  });
  await t.test(
    'non-administrators and foreign or missing resources fail without changes',
    async () => {
      const before = await persisted();
      for (const actor of [userA, randomUUID()])
        await assertProblemDetails(await request(['ADMINISTRATOR'], actor), { status: 403 });
      await assertProblemDetails(await request([], ownerId, randomUUID()), {
        status: 404,
        detail: 'role not found',
      });
      await assertProblemDetails(await request([], ownerId, foreignRole.id), {
        status: 404,
        detail: 'role not found',
      });
      await assertProblemDetails(await request([], ownerId, target.id, randomUUID()), {
        status: 404,
        detail: 'server not found',
      });
      await assertProblemDetails(await request(['UNKNOWN']), { status: 400 });
      assert.deepEqual(await persisted(), before);
    },
  );
  await t.test(
    'own administrator removal is forbidden even for owner and an actor with another admin role',
    async () => {
      assert.equal((await request(['ADMINISTRATOR'])).status, 200);
      await prisma.membershipRole.createMany({
        data: [
          { membershipId: owner.id, roleId: target.id },
          { membershipId: admin.id, roleId: target.id },
        ],
      });
      const before = await persisted();
      for (const actor of [ownerId, administratorId])
        await assertProblemDetails(await request([], actor), {
          status: 403,
          detail: 'cannot remove ADMINISTRATOR from your own assigned role',
        });
      assert.deepEqual(await persisted(), before);
      assert.equal((await request(['ADMINISTRATOR', 'VIEW_CHANNEL'], administratorId)).status, 200);
      assert.deepEqual(await effectivePermissions(memberB.id), ['ADMINISTRATOR', 'VIEW_CHANNEL']);
    },
  );
  await t.test(
    'administrator permission gained through a role is usable immediately and revocation affects subsequent requests',
    async () => {
      // ADMINISTRATOR alone does not permit editing a superior role.
      await assertProblemDetails(
        await request(['ADMINISTRATOR', 'CONNECT_VOICE'], userB, adminRole.id),
        { status: 403 },
      );
      await prisma.membershipRole.create({
        data: { membershipId: memberB.id, roleId: sharedRole.id },
      });
      // Highest hierarchy counts every assigned role, not only administrator roles.
      assert.equal(
        (await request(['ADMINISTRATOR', 'CONNECT_VOICE'], userB, adminRole.id)).status,
        200,
      );
      await prisma.membershipRole.deleteMany({
        where: { roleId: target.id, membershipId: { in: [owner.id, admin.id] } },
      });
      assert.equal((await request([], ownerId)).status, 200);
      assert.deepEqual(await effectivePermissions(memberB.id), ['SEND_MESSAGES']);
      await assertProblemDetails(await request(['VIEW_CHANNEL'], userB, adminRole.id), {
        status: 403,
      });
      // No last-admin rule: the unassigned owner may revoke another role's ADMINISTRATOR.
      assert.equal((await request([], ownerId, adminRole.id)).status, 200);
      await assertProblemDetails(await request(['VIEW_CHANNEL'], administratorId), { status: 403 });
    },
  );
  await t.test(
    'catalog constraint rejects unknown permissions even in direct database writes',
    async () => {
      const before = await persisted();
      await assert.rejects(
        prisma.role.update({
          where: { id: target.id },
          data: { permissions: ['NOT_A_PERMISSION'] },
        }),
      );
      assert.deepEqual(await persisted(), before);
      assert.equal(
        await prisma.outboxEvent.count({
          where: { payload: { path: ['serverId'], equals: serverId } },
        }),
        0,
      );
    },
  );
});
