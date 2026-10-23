import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/infra/database/prisma.js';
import { ALL_PERMISSIONS } from '../../src/modules/roles/permissions.js';

test('visible channels and effective permissions against PostgreSQL', async (t) => {
  const serverId = randomUUID(),
    foreignId = randomUUID(),
    owner = randomUUID(),
    member = randomUUID(),
    admin = randomUUID();
  const banned = randomUUID(),
    low = randomUUID(),
    high = randomUUID(),
    adminRole = randomUUID();
  const app = createApp();
  t.after(async () => {
    try {
      if (app.listening)
        await new Promise<void>((resolve, reject) =>
          app.close((error) => (error ? reject(error) : resolve())),
        );
      await prisma.$transaction(async (tx) => {
        await tx.channel.deleteMany({ where: { serverId: { in: [serverId, foreignId] } } });
        await tx.server.deleteMany({ where: { id: { in: [serverId, foreignId] } } });
      });
    } finally {
      await prisma.$disconnect();
    }
  });
  await prisma.server.createMany({
    data: [
      {
        id: serverId,
        name: 'Visible channels fixture',
        ownerId: owner,
        defaultPermissions: ['VIEW_CHANNEL', 'SEND_MESSAGES'],
      },
      { id: foreignId, name: 'Foreign fixture', ownerId: randomUUID() },
    ],
  });
  await prisma.role.createMany({
    data: [
      { id: low, serverId, name: 'Lower', position: 0, permissions: [] },
      { id: high, serverId, name: 'Higher', position: 1, permissions: [] },
      { id: adminRole, serverId, name: 'Admin', position: 2, permissions: ['ADMINISTRATOR'] },
    ],
  });
  const membership = await prisma.membership.create({ data: { serverId, userId: member } });
  const administrator = await prisma.membership.create({ data: { serverId, userId: admin } });
  await prisma.membershipRole.createMany({
    data: [
      { membershipId: membership.id, roleId: low },
      { membershipId: membership.id, roleId: high },
      { membershipId: administrator.id, roleId: adminRole },
    ],
  });
  await prisma.serverBan.create({ data: { serverId, userId: banned, bannedBy: owner } });
  const channels = [];
  for (const [position, name] of [
    'public',
    'read-only',
    'private',
    'voice',
    'higher-deny',
  ].entries()) {
    channels.push(
      await prisma.channel.create({
        data: {
          serverId,
          name,
          position,
          type: name === 'voice' ? 'VOICE' : 'TEXT',
          topic: name === 'private' ? 'SECRET TOPIC' : null,
        },
      }),
    );
  }
  const foreign = await prisma.channel.create({
    data: { serverId: foreignId, name: 'FOREIGN SECRET', type: 'TEXT', position: 0 },
  });
  const override = (index: number, roleId: string, allow: string[], deny: string[]) => ({
    channelId: channels[index].id,
    channelType: channels[index].type,
    serverId,
    roleId,
    allow,
    deny,
  });
  await prisma.channelRolePermission.createMany({
    data: [
      override(1, low, [], ['SEND_MESSAGES']),
      override(2, low, [], ['VIEW_CHANNEL']),
      override(3, low, [], ['VIEW_CHANNEL']),
      override(3, high, ['VIEW_CHANNEL', 'CONNECT_VOICE'], []),
      override(4, low, ['SEND_MESSAGES'], []),
      override(4, high, [], ['SEND_MESSAGES']),
    ],
  });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const list = (actor: string, id = serverId) =>
    fetch(`${base}/servers/${id}/channels`, { headers: { 'x-user-id': actor } });

  await t.test(
    'member snapshot hides private data and matches every internal membership response',
    async () => {
      const response = await list(member);
      assert.equal(response.status, 200);
      const rows = await response.json();
      assert.deepEqual(
        rows.map((row: { name: string }) => row.name),
        ['public', 'read-only', 'voice', 'higher-deny'],
      );
      for (const secret of [
        channels[2].id,
        'SECRET TOPIC',
        foreign.id,
        'FOREIGN SECRET',
        'permissionsVersion',
      ]) {
        assert.ok(!JSON.stringify(rows).includes(secret));
      }
      for (const channel of channels) {
        const access = await (
          await fetch(`${base}/internal/channels/${channel.id}/membership?userId=${member}`)
        ).json();
        const listed = rows.find((row: { id: string }) => row.id === channel.id);
        assert.equal(Boolean(listed), access.allowed);
        if (listed) assert.deepEqual(listed.effectivePermissions, access.permissions);
      }
      assert.ok(rows[0].effectivePermissions.includes('SEND_MESSAGES'));
      assert.ok(!rows[1].effectivePermissions.includes('SEND_MESSAGES'));
      assert.ok(rows[2].effectivePermissions.includes('CONNECT_VOICE'));
      assert.ok(
        !rows[3].effectivePermissions.includes('SEND_MESSAGES'),
        'higher DENY beats lower ALLOW',
      );
    },
  );

  await t.test('owner without membership and assigned administrator see all channels', async () => {
    for (const actor of [owner, admin]) {
      const rows = await (await list(actor)).json();
      assert.equal(rows.length, channels.length);
      for (const row of rows) {
        assert.deepEqual(row.effectivePermissions, [...ALL_PERMISSIONS]);
        const access = await (
          await fetch(`${base}/internal/channels/${row.id}/membership?userId=${actor}`)
        ).json();
        assert.deepEqual(row.effectivePermissions, access.permissions);
      }
    }
  });

  await t.test(
    'outsiders, banned users and missing servers cannot obtain private navigation',
    async () => {
      assert.equal((await list(randomUUID())).status, 403);
      assert.equal((await list(banned)).status, 403);
      assert.equal((await list(member, foreignId)).status, 403);
      assert.equal((await list(member, randomUUID())).status, 404);
    },
  );

  await t.test(
    'subsequent reads reflect revoked roles and changed overrides without stale cache',
    async () => {
      await prisma.channelRolePermission.create({ data: override(0, high, [], ['VIEW_CHANNEL']) });
      const rows = await (await list(member)).json();
      assert.ok(!rows.some((row: { id: string }) => row.id === channels[0].id));
      await prisma.membershipRole.deleteMany({
        where: { membershipId: membership.id, roleId: high },
      });
      const after = await (await list(member)).json();
      assert.ok(after.some((row: { id: string }) => row.id === channels[0].id));
    },
  );
});
