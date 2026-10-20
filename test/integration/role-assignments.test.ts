import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/infra/database/prisma.js';
import { unionRolePermissions } from '../../src/modules/roles/role-permissions.js';
import { assertProblemDetails } from '../helpers/problem-details.js';

test('membership role assignments against PostgreSQL', async (t) => {
  const serverId = randomUUID();
  const otherServerId = randomUUID();
  const ownerId = randomUUID();
  const memberId = randomUUID();
  const app = createApp();
  t.after(async () => {
    try {
      if (app.listening)
        await new Promise<void>((resolve, reject) =>
          app.close((error) => (error ? reject(error) : resolve())),
        );
      await prisma.server.deleteMany({ where: { id: { in: [serverId, otherServerId] } } });
    } finally {
      await prisma.$disconnect();
    }
  });
  await prisma.server.createMany({
    data: [
      { id: serverId, name: 'Assignments fixture', ownerId },
      { id: otherServerId, name: 'Foreign fixture', ownerId },
    ],
  });
  const member = await prisma.membership.create({ data: { serverId, userId: memberId } });
  const otherMember = await prisma.membership.create({ data: { serverId, userId: randomUUID() } });
  const foreignMember = await prisma.membership.create({
    data: { serverId: otherServerId, userId: randomUUID() },
  });
  // Nonempty permissions are fixtures for the union rule, not an API for editing roles.
  const roleA = await prisma.role.create({
    data: { serverId, name: 'A', position: 0, permissions: ['VIEW_CHANNEL', 'SEND_MESSAGES'] },
  });
  const roleB = await prisma.role.create({
    data: { serverId, name: 'B', position: 1, permissions: ['SEND_MESSAGES', 'CONNECT_VOICE'] },
  });
  const foreignRole = await prisma.role.create({
    data: { serverId: otherServerId, name: 'Foreign', position: 0 },
  });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const request = (
    method: string,
    membershipId = member.id,
    roleId = roleA.id,
    actorId = ownerId,
    targetServerId = serverId,
  ) =>
    fetch(`${base}/servers/${targetServerId}/members/${membershipId}/roles/${roleId}`, {
      method,
      headers: { 'x-user-id': actorId },
    });
  const permissions = async () => {
    const membership = await prisma.membership.findUniqueOrThrow({
      where: { id: member.id },
      include: { roles: { include: { role: true } } },
    });
    return unionRolePermissions(membership.roles.map(({ role }) => role));
  };
  const snapshot = () =>
    prisma.membershipRole.findMany({
      where: { membership: { serverId } },
      orderBy: [{ membershipId: 'asc' }, { roleId: 'asc' }],
    });

  await t.test(
    'owner persists assignments, PUT is idempotent and the PK rejects duplicates',
    async () => {
      assert.equal((await request('PUT')).status, 204);
      assert.equal((await request('PUT')).status, 204);
      assert.equal(
        await prisma.membershipRole.count({ where: { membershipId: member.id, roleId: roleA.id } }),
        1,
      );
      await assert.rejects(
        prisma.membershipRole.create({ data: { membershipId: member.id, roleId: roleA.id } }),
        { code: 'P2002' },
      );
      assert.deepEqual(await permissions(), ['SEND_MESSAGES', 'VIEW_CHANNEL']);
    },
  );
  await t.test(
    'removing a role preserves shared permissions, the role and other assignments',
    async () => {
      assert.equal((await request('PUT', member.id, roleB.id)).status, 204);
      assert.equal((await request('PUT', otherMember.id)).status, 204);
      assert.deepEqual(await permissions(), ['CONNECT_VOICE', 'SEND_MESSAGES', 'VIEW_CHANNEL']);
      for (let repeat = 0; repeat < 2; repeat++)
        assert.equal((await request('DELETE')).status, 204);
      assert.deepEqual(await permissions(), ['CONNECT_VOICE', 'SEND_MESSAGES']);
      assert.equal(await prisma.role.count({ where: { id: roleA.id } }), 1);
      assert.equal(
        await prisma.membershipRole.count({
          where: { membershipId: otherMember.id, roleId: roleA.id },
        }),
        1,
      );
    },
  );
  await t.test(
    'cross-server, missing and unauthorized targets never change assignments',
    async () => {
      const before = await snapshot();
      for (const method of ['PUT', 'DELETE']) {
        await assertProblemDetails(await request(method, member.id, roleA.id, memberId), {
          status: 403,
        });
        await assertProblemDetails(
          await request(method, member.id, roleA.id, ownerId, randomUUID()),
          { status: 404, detail: 'server not found' },
        );
        for (const id of [randomUUID(), foreignMember.id]) {
          await assertProblemDetails(await request(method, id), {
            status: 404,
            detail: 'membership not found',
          });
        }
        for (const id of [randomUUID(), foreignRole.id]) {
          await assertProblemDetails(await request(method, member.id, id), {
            status: 404,
            detail: 'role not found',
          });
        }
      }
      assert.deepEqual(await snapshot(), before);
    },
  );
  await t.test('concurrent PUTs persist only one relation', async () => {
    const responses = await Promise.all([request('PUT'), request('PUT')]);
    assert.deepEqual(
      responses.map((response) => response.status),
      [204, 204],
    );
    assert.equal(
      await prisma.membershipRole.count({ where: { membershipId: member.id, roleId: roleA.id } }),
      1,
    );
  });
  await t.test('deleting Membership cascades only its assignments', async () => {
    await prisma.membership.delete({ where: { id: member.id } });
    assert.equal(await prisma.membershipRole.count({ where: { membershipId: member.id } }), 0);
    assert.equal(
      await prisma.membershipRole.count({
        where: { membershipId: otherMember.id, roleId: roleA.id },
      }),
      1,
    );
    assert.equal(await prisma.role.count({ where: { id: { in: [roleA.id, roleB.id] } } }), 2);
  });
  await t.test(
    'deleting Role cascades assignments but retains memberships and other roles',
    async () => {
      await prisma.membershipRole.create({
        data: { membershipId: otherMember.id, roleId: roleB.id },
      });
      await prisma.role.delete({ where: { id: roleA.id } });
      assert.equal(await prisma.membershipRole.count({ where: { roleId: roleA.id } }), 0);
      assert.equal(await prisma.membership.count({ where: { id: otherMember.id } }), 1);
      assert.equal(
        await prisma.membershipRole.count({
          where: { membershipId: otherMember.id, roleId: roleB.id },
        }),
        1,
      );
      assert.equal(
        await prisma.outboxEvent.count({
          where: { payload: { path: ['serverId'], equals: serverId } },
        }),
        0,
      );
    },
  );
});
