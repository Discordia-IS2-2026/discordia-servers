import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/infra/database/prisma.js';
import { ALL_PERMISSIONS } from '../../src/modules/roles/permissions.js';
import { assertProblemDetails } from '../helpers/problem-details.js';

test('channel role permissions against PostgreSQL', async (t) => {
  const serverId = randomUUID(),
    foreignServerId = randomUUID(),
    ownerId = randomUUID(),
    userId = randomUUID(),
    adminId = randomUUID(),
    noRolesId = randomUUID();
  const app = createApp();
  t.after(async () => {
    try {
      if (app.listening)
        await new Promise<void>((resolve, reject) =>
          app.close((error) => (error ? reject(error) : resolve())),
        );
      await prisma.channel.deleteMany({ where: { serverId: { in: [serverId, foreignServerId] } } });
      await prisma.server.deleteMany({ where: { id: { in: [serverId, foreignServerId] } } });
    } finally {
      await prisma.$disconnect();
    }
  });
  await prisma.server.createMany({
    data: [
      { id: serverId, ownerId, name: 'Channel overrides', defaultPermissions: [] },
      { id: foreignServerId, ownerId, name: 'Foreign overrides', defaultPermissions: [] },
    ],
  });
  const member = await prisma.membership.create({ data: { serverId, userId } });
  const admin = await prisma.membership.create({ data: { serverId, userId: adminId } });
  const owner = await prisma.membership.create({ data: { serverId, userId: ownerId } });
  await prisma.membership.create({ data: { serverId, userId: noRolesId } });
  const roleA = await prisma.role.create({
    data: { serverId, name: 'A', position: 0, permissions: ['VIEW_CHANNEL', 'SEND_MESSAGES'] },
  });
  const roleB = await prisma.role.create({ data: { serverId, name: 'B', position: 1 } });
  const adminRole = await prisma.role.create({
    data: { serverId, name: 'Admin', position: 2, permissions: ['ADMINISTRATOR'] },
  });
  const foreignRole = await prisma.role.create({
    data: { serverId: foreignServerId, name: 'Foreign', position: 0 },
  });
  await prisma.membershipRole.createMany({
    data: [
      { membershipId: member.id, roleId: roleA.id },
      { membershipId: member.id, roleId: roleB.id },
      { membershipId: admin.id, roleId: adminRole.id },
      { membershipId: owner.id, roleId: roleA.id },
    ],
  });
  const text = await prisma.channel.create({
    data: { serverId, name: 'text', type: 'TEXT', position: 0 },
  });
  const voice = await prisma.channel.create({
    data: { serverId, name: 'voice', type: 'VOICE', position: 1 },
  });
  const foreignChannel = await prisma.channel.create({
    data: { serverId: foreignServerId, name: 'foreign', type: 'TEXT', position: 0 },
  });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const request = (
    method: string,
    roleId = roleA.id,
    body?: unknown,
    actor = ownerId,
    channelId = text.id,
    requestedServerId = serverId,
  ) =>
    fetch(
      `${base}/servers/${requestedServerId}/channels/${channelId}/permissions/roles/${roleId}`,
      {
        method,
        headers: { 'x-user-id': actor, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
    );
  const put = async (
    roleId: string,
    allow: readonly string[],
    deny: readonly string[],
    actor = ownerId,
  ) => {
    const response = await request('PUT', roleId, { allow, deny }, actor);
    assert.equal(response.status, 200);
    return response.json();
  };
  const expect = async (permissions: readonly string[], actor = userId, channel = text) => {
    const response = await fetch(
      `${base}/internal/channels/${channel.id}/membership?userId=${actor}`,
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      serverId,
      channelType: channel.type,
      permissions,
      allowed: permissions.includes('VIEW_CHANNEL'),
    });
  };
  const reset = async () => {
    await prisma.channelRolePermission.deleteMany({ where: { serverId } });
    await prisma.role.update({
      where: { id: roleA.id },
      data: { permissions: ['VIEW_CHANNEL', 'SEND_MESSAGES'] },
    });
  };

  await t.test('absent overrides inherit and GET never creates a row', async () => {
    assert.equal(await prisma.channelRolePermission.count({ where: { serverId } }), 0);
    assert.deepEqual(await (await request('GET')).json(), {
      channelId: text.id,
      roleId: roleA.id,
      allow: [],
      deny: [],
    });
    assert.equal(await prisma.channelRolePermission.count({ where: { serverId } }), 0);
    await expect(['SEND_MESSAGES', 'VIEW_CHANNEL']);
    await expect([], noRolesId);
    await expect([], randomUUID());
  });
  await t.test(
    'DENY removes base permissions, ALLOW adds them and other channels stay unchanged',
    async () => {
      await put(roleA.id, ['CONNECT_VOICE'], ['SEND_MESSAGES']);
      await expect(['CONNECT_VOICE', 'VIEW_CHANNEL']);
      await expect(['SEND_MESSAGES', 'VIEW_CHANNEL'], userId, voice);
      await put(roleA.id, [], ['VIEW_CHANNEL']);
      await expect(['SEND_MESSAGES']);
      await put(roleA.id, ['VIEW_CHANNEL'], []);
      await prisma.role.update({ where: { id: roleA.id }, data: { permissions: [] } });
      await expect(['VIEW_CHANNEL']);
      await reset();
    },
  );
  await t.test('all DENY apply before all ALLOW across assigned roles', async () => {
    await put(roleA.id, ['CONNECT_VOICE'], ['SEND_MESSAGES']);
    await put(roleB.id, ['SEND_MESSAGES'], []);
    await expect(['CONNECT_VOICE', 'SEND_MESSAGES', 'VIEW_CHANNEL']);
    await put(roleA.id, [], ['SEND_MESSAGES']);
    await put(roleB.id, [], ['SEND_MESSAGES', 'VIEW_CHANNEL']);
    await expect([]);
    await reset();
  });
  await t.test(
    'owner and base ADMINISTRATOR bypass every deny and may configure overrides',
    async () => {
      await put(roleA.id, [], ALL_PERMISSIONS, adminId);
      await put(adminRole.id, [], ALL_PERMISSIONS);
      await expect(ALL_PERMISSIONS, ownerId);
      await expect(ALL_PERMISSIONS, adminId);
      await expect([], userId);
      await reset();
    },
  );
  await t.test(
    'channel ALLOW ADMINISTRATOR never creates a base administrator or bypass',
    async () => {
      await put(roleA.id, ['ADMINISTRATOR'], ['VIEW_CHANNEL']);
      await expect(['ADMINISTRATOR', 'SEND_MESSAGES']);
      await assertProblemDetails(await request('PUT', roleB.id, { allow: [], deny: [] }, userId), {
        status: 403,
      });
      await reset();
    },
  );
  await t.test(
    'PUT replaces one configuration and idempotent DELETE restores inheritance',
    async () => {
      await put(roleA.id, ['CONNECT_VOICE'], ['SEND_MESSAGES']);
      await put(roleA.id, [], ['VIEW_CHANNEL']);
      assert.equal(
        await prisma.channelRolePermission.count({
          where: { channelId: text.id, roleId: roleA.id },
        }),
        1,
      );
      const response = await request('GET', roleA.id, undefined, adminId);
      assert.deepEqual(await response.json(), {
        channelId: text.id,
        roleId: roleA.id,
        allow: [],
        deny: ['VIEW_CHANNEL'],
      });
      for (let i = 0; i < 2; i++) assert.equal((await request('DELETE')).status, 204);
      await expect(['SEND_MESSAGES', 'VIEW_CHANNEL']);
    },
  );
  await t.test(
    'missing, foreign and unauthorized resources and invalid input do not persist',
    async () => {
      for (const method of ['GET', 'PUT', 'DELETE']) {
        const body = method === 'PUT' ? { allow: [], deny: [] } : undefined;
        await assertProblemDetails(await request(method, roleA.id, body, userId), { status: 403 });
        await assertProblemDetails(await request(method, foreignRole.id, body), {
          status: 404,
          detail: 'role not found',
        });
        await assertProblemDetails(await request(method, randomUUID(), body), { status: 404 });
        await assertProblemDetails(
          await request(method, roleA.id, body, ownerId, foreignChannel.id),
          { status: 404, detail: 'channel not found' },
        );
        await assertProblemDetails(await request(method, roleA.id, body, ownerId, randomUUID()), {
          status: 404,
        });
        await assertProblemDetails(
          await request(method, roleA.id, body, ownerId, text.id, randomUUID()),
          { status: 404, detail: 'server not found' },
        );
      }
      await assertProblemDetails(await request('PUT', roleA.id, { allow: ['UNKNOWN'], deny: [] }), {
        status: 400,
      });
      await assertProblemDetails(
        await request('PUT', roleA.id, { allow: ['VIEW_CHANNEL'], deny: ['VIEW_CHANNEL'] }),
        { status: 400 },
      );
      assert.equal(await prisma.channelRolePermission.count({ where: { serverId } }), 0);
    },
  );
  await t.test(
    'base edits and assignment changes affect the next check without rewriting overrides',
    async () => {
      await put(roleA.id, ['CONNECT_VOICE'], []);
      const before = await prisma.channelRolePermission.findMany({ where: { serverId } });
      const edit = await fetch(`${base}/servers/${serverId}/roles/${roleA.id}/permissions`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'x-user-id': ownerId },
        body: JSON.stringify({ permissions: ['VIEW_CHANNEL'] }),
      });
      assert.equal(edit.status, 200);
      await expect(['CONNECT_VOICE', 'VIEW_CHANNEL']);
      const assignmentUrl = `${base}/servers/${serverId}/members/${member.id}/roles/${roleA.id}`;
      assert.equal(
        (await fetch(assignmentUrl, { method: 'DELETE', headers: { 'x-user-id': ownerId } }))
          .status,
        204,
      );
      await expect([]);
      assert.equal(
        (await fetch(assignmentUrl, { method: 'PUT', headers: { 'x-user-id': ownerId } })).status,
        204,
      );
      await expect(['CONNECT_VOICE', 'VIEW_CHANNEL']);
      assert.deepEqual(
        await prisma.channelRolePermission.findMany({ where: { serverId } }),
        before,
      );
      await reset();
    },
  );
  await t.test(
    'PostgreSQL protects catalog, disjoint sets, same-server integrity and uniqueness',
    async () => {
      const data = {
        serverId,
        channelId: text.id,
        roleId: roleA.id,
        allow: [] as string[],
        deny: [] as string[],
      };
      for (const override of [
        { ...data, allow: ['UNKNOWN'] },
        { ...data, deny: ['UNKNOWN'] },
        { ...data, allow: ['VIEW_CHANNEL'], deny: ['VIEW_CHANNEL'] },
        { ...data, roleId: foreignRole.id },
        { ...data, channelId: foreignChannel.id },
      ])
        await assert.rejects(prisma.channelRolePermission.create({ data: override }));
      await prisma.channelRolePermission.create({ data });
      await assert.rejects(prisma.channelRolePermission.create({ data }), { code: 'P2002' });
      await reset();
    },
  );
  await t.test('deleting channel or role cascades only its channel permissions', async () => {
    await put(roleA.id, [], ['SEND_MESSAGES']);
    await put(roleB.id, [], ['VIEW_CHANNEL']);
    await prisma.role.delete({ where: { id: roleB.id } });
    assert.equal(await prisma.channelRolePermission.count({ where: { roleId: roleB.id } }), 0);
    assert.equal(await prisma.channelRolePermission.count({ where: { roleId: roleA.id } }), 1);
    await prisma.channel.delete({ where: { id: text.id } });
    assert.equal(await prisma.channelRolePermission.count({ where: { channelId: text.id } }), 0);
    assert.ok(await prisma.role.findUnique({ where: { id: roleA.id } }));
    assert.equal(
      await prisma.outboxEvent.count({
        where: { payload: { path: ['serverId'], equals: serverId } },
      }),
      0,
    );
  });
});
