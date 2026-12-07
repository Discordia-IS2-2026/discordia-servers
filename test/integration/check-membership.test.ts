import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/infra/database/prisma.js';
import { ALL_PERMISSIONS } from '../../src/modules/roles/permissions.js';
import { assertProblemDetails } from '../helpers/problem-details.js';

test('check-membership reads current role permissions from PostgreSQL', async (t) => {
  const serverId = randomUUID();
  const foreignServerId = randomUUID();
  const ownerId = randomUUID();
  const userId = randomUUID();
  const adminId = randomUUID();
  const noRolesId = randomUUID();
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
      { id: serverId, ownerId, name: 'Permission check fixture', defaultPermissions: [] },
      {
        id: foreignServerId,
        ownerId,
        name: 'Other permission check fixture',
        defaultPermissions: [],
      },
    ],
  });
  const membership = await prisma.membership.create({ data: { serverId, userId } });
  const admin = await prisma.membership.create({ data: { serverId, userId: adminId } });
  const noRoles = await prisma.membership.create({ data: { serverId, userId: noRolesId } });
  const foreignMembership = await prisma.membership.create({
    data: { serverId: foreignServerId, userId: noRolesId },
  });
  const roleA = await prisma.role.create({
    data: {
      serverId,
      name: 'View/send',
      position: 0,
      permissions: ['VIEW_CHANNEL', 'SEND_MESSAGES'],
    },
  });
  const roleB = await prisma.role.create({
    data: {
      serverId,
      name: 'Connect/send',
      position: 1,
      permissions: ['SEND_MESSAGES', 'CONNECT_VOICE'],
    },
  });
  const adminRole = await prisma.role.create({
    data: { serverId, name: 'Admin', position: 2, permissions: ['ADMINISTRATOR'] },
  });
  const foreignRole = await prisma.role.create({
    data: {
      serverId: foreignServerId,
      name: 'Foreign admin',
      position: 0,
      permissions: ['ADMINISTRATOR'],
    },
  });
  await prisma.membershipRole.createMany({
    data: [
      { membershipId: membership.id, roleId: roleA.id },
      { membershipId: membership.id, roleId: roleB.id },
      { membershipId: admin.id, roleId: roleA.id },
      { membershipId: admin.id, roleId: adminRole.id },
      { membershipId: foreignMembership.id, roleId: foreignRole.id },
    ],
  });
  const text = await prisma.channel.create({
    data: { serverId, name: 'text', type: 'TEXT', position: 0 },
  });
  const voice = await prisma.channel.create({
    data: { serverId, name: 'voice', type: 'VOICE', position: 1 },
  });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const check = (user: string, channelId = text.id) =>
    fetch(`${base}/internal/channels/${channelId}/membership?userId=${user}`);
  const expect = async (user: string, permissions: readonly string[], channel = text) => {
    const response = await check(user, channel.id);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(await response.json(), {
      serverId,
      channelType: channel.type,
      permissions,
      allowed: permissions.includes('VIEW_CHANNEL'),
      // El fixture no carga palabras prohibidas (ver word-filter.test.ts).
      blockedWords: [],
      ...(permissions.includes('VIEW_CHANNEL')
        ? { serverName: 'Permission check fixture', channelName: channel.name }
        : {}),
    });
  };
  const assignments = () =>
    prisma.membershipRole.findMany({
      where: { membership: { serverId } },
      orderBy: [{ membershipId: 'asc' }, { roleId: 'asc' }],
    });
  const putPermissions = (roleId: string, permissions: string[]) =>
    fetch(`${base}/servers/${serverId}/roles/${roleId}/permissions`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'x-user-id': ownerId },
      body: JSON.stringify({ permissions }),
    });

  await t.test(
    'owner, admin, member and users without roles or membership follow the new contract',
    async () => {
      const before = await assignments();
      for (const channel of [text, voice]) {
        await expect(ownerId, ALL_PERMISSIONS, channel); // Owner has no Membership.
        await expect(adminId, ALL_PERMISSIONS, channel);
        await expect(userId, ['CONNECT_VOICE', 'SEND_MESSAGES', 'VIEW_CHANNEL'], channel);
        await expect(noRolesId, [], channel);
        await expect(randomUUID(), [], channel);
      }
      assert.deepEqual(await assignments(), before);
      await assertProblemDetails(await check(userId, randomUUID()), {
        status: 404,
        detail: 'channel not found',
      });
    },
  );
  await t.test(
    'roles from another server cannot grant permissions even through an invalid direct DB assignment',
    async () => {
      // The normal assignment API rejects this; defend read-side scoping as well.
      await prisma.membershipRole.create({
        data: { membershipId: noRoles.id, roleId: foreignRole.id },
      });
      await expect(noRolesId, []);
      await prisma.membershipRole.delete({
        where: { membershipId_roleId: { membershipId: noRoles.id, roleId: foreignRole.id } },
      });
    },
  );
  await t.test(
    'editing permissions is visible immediately without touching assignments',
    async () => {
      const before = await assignments();
      assert.equal((await putPermissions(roleA.id, ['SEND_MESSAGES'])).status, 200);
      await expect(userId, ['CONNECT_VOICE', 'SEND_MESSAGES']); // No VIEW_CHANNEL => denied.
      assert.equal((await putPermissions(roleA.id, ['VIEW_CHANNEL'])).status, 200);
      await expect(userId, ['CONNECT_VOICE', 'SEND_MESSAGES', 'VIEW_CHANNEL']);
      assert.deepEqual(await assignments(), before);
    },
  );
  await t.test(
    'MANAGE_MESSAGES: granted by role, denied by a TEXT override and not overridable in VOICE',
    async () => {
      assert.equal(
        (await putPermissions(roleA.id, ['VIEW_CHANNEL', 'MANAGE_MESSAGES'])).status,
        200,
      );
      const granted = ['CONNECT_VOICE', 'MANAGE_MESSAGES', 'SEND_MESSAGES', 'VIEW_CHANNEL'];
      await expect(userId, granted);
      const override = (channelId: string, deny: string[]) =>
        fetch(`${base}/servers/${serverId}/channels/${channelId}/permissions/roles/${roleA.id}`, {
          method: 'PUT',
          headers: { 'content-type': 'application/json', 'x-user-id': ownerId },
          body: JSON.stringify({ allow: [], deny }),
        });
      assert.equal((await override(text.id, ['MANAGE_MESSAGES'])).status, 200);
      await expect(userId, ['CONNECT_VOICE', 'SEND_MESSAGES', 'VIEW_CHANNEL']);
      await expect(adminId, ALL_PERMISSIONS);
      await expect(userId, granted, voice);
      await assertProblemDetails(await override(voice.id, ['MANAGE_MESSAGES']), { status: 400 });
      // Los CHECK de PostgreSQL dicen lo mismo, por si alguien escribe por fuera de la API.
      await assert.rejects(
        prisma.channelRolePermission.create({
          data: {
            channelId: voice.id,
            roleId: roleA.id,
            serverId,
            channelType: 'VOICE',
            allow: ['MANAGE_MESSAGES'],
            deny: [],
          },
        }),
      );
      assert.equal((await override(text.id, [])).status, 200);
      assert.equal((await putPermissions(roleA.id, ['VIEW_CHANNEL'])).status, 200);
      await expect(userId, ['CONNECT_VOICE', 'SEND_MESSAGES', 'VIEW_CHANNEL']);
    },
  );
  await t.test(
    'removing roles updates access and preserves shared permissions from remaining roles',
    async () => {
      assert.equal((await putPermissions(roleA.id, ['VIEW_CHANNEL', 'SEND_MESSAGES'])).status, 200);
      const remove = (roleId: string) =>
        fetch(`${base}/servers/${serverId}/members/${membership.id}/roles/${roleId}`, {
          method: 'DELETE',
          headers: { 'x-user-id': ownerId },
        });
      assert.equal((await remove(roleB.id)).status, 204);
      await expect(userId, ['SEND_MESSAGES', 'VIEW_CHANNEL']);
      assert.equal((await remove(roleA.id)).status, 204);
      await expect(userId, []);
    },
  );
  await t.test(
    'ADMINISTRATOR gained or removed by editing any assigned role takes effect immediately',
    async () => {
      await prisma.membershipRole.createMany({
        data: [
          { membershipId: membership.id, roleId: roleA.id },
          { membershipId: membership.id, roleId: roleB.id },
        ],
      });
      assert.equal((await putPermissions(roleB.id, ['ADMINISTRATOR'])).status, 200);
      await expect(userId, ALL_PERMISSIONS);
      assert.equal((await putPermissions(roleB.id, [])).status, 200);
      await expect(userId, ['SEND_MESSAGES', 'VIEW_CHANNEL']);
      assert.equal(
        await prisma.outboxEvent.count({
          where: { payload: { path: ['serverId'], equals: serverId } },
        }),
        0,
      );
    },
  );
  await t.test('a thread reports its parent channel; other channels do not', async () => {
    const thread = await prisma.channel.create({
      data: {
        serverId,
        name: 'hilo',
        type: 'THREAD',
        position: 0,
        parentChannelId: text.id,
        ownerId,
      },
    });
    const body = async (channelId: string) =>
      (await (await check(ownerId, channelId)).json()) as {
        channelType: string;
        parentChannelId?: string;
      };
    assert.deepEqual(
      [(await body(thread.id)).channelType, (await body(thread.id)).parentChannelId],
      ['THREAD', text.id],
    );
    for (const channel of [text, voice])
      assert.equal('parentChannelId' in (await body(channel.id)), false);
  });
});
