import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/infra/database/prisma.js';

// H-06: notifications no cuenta como sin leer lo que el usuario no puede ver.
test('user visible channels against PostgreSQL agrees with the channel visibility batch', async (t) => {
  const serverId = randomUUID(),
    otherServerId = randomUUID(),
    ownerId = randomUUID(),
    reader = randomUUID(),
    denied = randomUUID(),
    staff = randomUUID(),
    admin = randomUUID(),
    plain = randomUUID(),
    outsider = randomUUID();
  const app = createApp();
  t.after(async () => {
    try {
      if (app.listening)
        await new Promise<void>((resolve, reject) =>
          app.close((error) => (error ? reject(error) : resolve())),
        );
      await prisma.channel.deleteMany({
        where: { serverId: { in: [serverId, otherServerId] }, parentChannelId: { not: null } },
      });
      await prisma.channel.deleteMany({ where: { serverId: { in: [serverId, otherServerId] } } });
      await prisma.server.deleteMany({ where: { id: { in: [serverId, otherServerId] } } });
    } finally {
      await prisma.$disconnect();
    }
  });

  // Sin defaults: solo los roles dan VIEW_CHANNEL.
  await prisma.server.create({
    data: { id: serverId, ownerId, name: 'Visible channels', defaultPermissions: [] },
  });
  await prisma.server.create({
    data: { id: otherServerId, ownerId, name: 'Otro', defaultPermissions: ['VIEW_CHANNEL'] },
  });
  const [readerM, deniedM, staffM, adminM] = await Promise.all(
    [reader, denied, staff, admin].map((userId) =>
      prisma.membership.create({ data: { serverId, userId } }),
    ),
  );
  await prisma.membership.create({ data: { serverId, userId: plain } });
  const viewer = await prisma.role.create({
    data: { serverId, name: 'Viewer', position: 0, permissions: ['VIEW_CHANNEL'] },
  });
  const muted = await prisma.role.create({ data: { serverId, name: 'Muted', position: 1 } });
  const staffRole = await prisma.role.create({ data: { serverId, name: 'Staff', position: 2 } });
  const adminRole = await prisma.role.create({
    data: { serverId, name: 'Admin', position: 3, permissions: ['ADMINISTRATOR'] },
  });
  await prisma.membershipRole.createMany({
    data: [
      { membershipId: readerM!.id, roleId: viewer.id },
      { membershipId: deniedM!.id, roleId: viewer.id },
      { membershipId: deniedM!.id, roleId: muted.id },
      { membershipId: staffM!.id, roleId: muted.id },
      { membershipId: staffM!.id, roleId: staffRole.id },
      { membershipId: adminM!.id, roleId: muted.id },
      { membershipId: adminM!.id, roleId: adminRole.id },
    ],
  });
  const general = await prisma.channel.create({
    data: { serverId, name: 'general', type: 'TEXT', position: 0 },
  });
  const staffOnly = await prisma.channel.create({
    data: { serverId, name: 'staff-only', type: 'TEXT', position: 1 },
  });
  await prisma.channelRolePermission.createMany({
    data: [
      {
        channelId: staffOnly.id,
        serverId,
        channelType: 'TEXT',
        roleId: muted.id,
        deny: ['VIEW_CHANNEL'],
      },
      {
        channelId: staffOnly.id,
        serverId,
        channelType: 'TEXT',
        roleId: staffRole.id,
        allow: ['VIEW_CHANNEL'],
      },
    ],
  });
  // Un hilo del canal privado: hereda sus overrides.
  const thread = await prisma.channel.create({
    data: {
      serverId,
      name: 'hilo privado',
      type: 'THREAD',
      position: 0,
      parentChannelId: staffOnly.id,
      ownerId,
    },
  });
  // Otro servidor, del que solo el owner es parte.
  const elsewhere = await prisma.channel.create({
    data: { serverId: otherServerId, name: 'afuera', type: 'TEXT', position: 0 },
  });

  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const missing = randomUUID();
  const requested = [general.id, staffOnly.id, thread.id, elsewhere.id, missing];
  const visibleFor = async (userId: string, channelIds: string[] = requested) => {
    const response = await fetch(`${base}/internal/users/${userId}/visible-channels`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ channelIds }),
    });
    assert.equal(response.status, 200);
    const body = (await response.json()) as { userId: string; visibleChannelIds: string[] };
    assert.equal(body.userId, userId);
    return body.visibleChannelIds;
  };

  await t.test(
    'each user sees only what VIEW_CHANNEL allows; a thread follows its parent',
    async () => {
      assert.deepEqual(await visibleFor(ownerId), [
        general.id,
        staffOnly.id,
        thread.id,
        elsewhere.id,
      ]);
      assert.deepEqual(await visibleFor(reader), [general.id, staffOnly.id, thread.id]);
      // Viewer + Muted (deny en el canal privado): ni el canal ni su hilo.
      assert.deepEqual(await visibleFor(denied), [general.id]);
      // Muted + Staff (allow en el canal privado).
      assert.deepEqual(await visibleFor(staff), [staffOnly.id, thread.id]);
      assert.deepEqual(await visibleFor(admin), [general.id, staffOnly.id, thread.id]);
      // Miembro sin roles y sin defaults: nada. Quien no es miembro: nada.
      assert.deepEqual(await visibleFor(plain), []);
      assert.deepEqual(await visibleFor(outsider), []);
    },
  );

  await t.test('agrees with /internal/channels/{id}/visibility, channel by channel', async () => {
    const users = [ownerId, reader, denied, staff, admin, plain, outsider];
    for (const channelId of [general.id, staffOnly.id, thread.id]) {
      const response = await fetch(`${base}/internal/channels/${channelId}/visibility`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ userIds: users }),
      });
      const { visibleUserIds } = (await response.json()) as { visibleUserIds: string[] };
      for (const userId of users) {
        assert.equal(
          (await visibleFor(userId, [channelId])).includes(channelId),
          visibleUserIds.includes(userId),
          `${userId} en ${channelId}`,
        );
      }
    }
  });

  await t.test('order, duplicates and case: as requested, deduplicated, lowercase', async () => {
    assert.deepEqual(await visibleFor(reader, [thread.id.toUpperCase(), general.id, thread.id]), [
      thread.id,
      general.id,
    ]);
    assert.deepEqual(await visibleFor(reader, []), []);
  });

  await t.test('a suspended server shows nothing', async () => {
    await prisma.server.update({ where: { id: serverId }, data: { suspendedAt: new Date() } });
    assert.deepEqual(await visibleFor(reader), []);
    assert.deepEqual(await visibleFor(ownerId), [elsewhere.id]);
    await prisma.server.update({ where: { id: serverId }, data: { suspendedAt: null } });
  });

  await t.test('invalid requests', async () => {
    const post = (path: string, body: unknown) =>
      fetch(`${base}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    assert.equal(
      (await post('/internal/users/nope/visible-channels', { channelIds: [] })).status,
      400,
    );
    assert.equal(
      (await post(`/internal/users/${reader}/visible-channels`, { channelIds: ['x'] })).status,
      400,
    );
    assert.equal(
      (await post(`/internal/users/${reader}/visible-channels`, { channelIds: [], extra: 1 }))
        .status,
      400,
    );
    const tooMany = Array.from({ length: 401 }, () => randomUUID());
    assert.equal(
      (await post(`/internal/users/${reader}/visible-channels`, { channelIds: tooMany })).status,
      400,
    );
    const get = await fetch(`${base}/internal/users/${reader}/visible-channels`);
    assert.equal(get.status, 405);
    assert.equal(get.headers.get('allow'), 'POST');
  });
});
