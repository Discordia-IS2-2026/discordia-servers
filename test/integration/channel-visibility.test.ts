import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/infra/database/prisma.js';

test('channel visibility batch against PostgreSQL agrees with check-membership', async (t) => {
  const serverId = randomUUID(),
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
      await prisma.channel.deleteMany({ where: { serverId } });
      await prisma.server.deleteMany({ where: { id: serverId } });
    } finally {
      await prisma.$disconnect();
    }
  });
  // Sin defaults: solo los roles dan VIEW_CHANNEL.
  await prisma.server.create({
    data: { id: serverId, ownerId, name: 'Visibility', defaultPermissions: [] },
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
  const channel = await prisma.channel.create({
    data: { serverId, name: 'staff-only', type: 'TEXT', position: 0 },
  });
  await prisma.channelRolePermission.createMany({
    data: [
      {
        channelId: channel.id,
        serverId,
        channelType: 'TEXT',
        roleId: muted.id,
        deny: ['VIEW_CHANNEL'],
      },
      {
        channelId: channel.id,
        serverId,
        channelType: 'TEXT',
        roleId: staffRole.id,
        allow: ['VIEW_CHANNEL'],
      },
    ],
  });

  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const everyone = [ownerId, reader, denied, staff, admin, plain, outsider];

  const response = await fetch(`${base}/internal/channels/${channel.id}/visibility`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ userIds: everyone }),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    channelId: channel.id,
    serverId,
    visibleUserIds: [ownerId, reader, staff, admin],
  });

  // Misma respuesta que el endpoint de a uno, usuario por usuario.
  for (const userId of everyone) {
    const single = await fetch(
      `${base}/internal/channels/${channel.id}/membership?userId=${userId}`,
    );
    const { allowed } = (await single.json()) as { allowed: boolean };
    assert.equal(allowed, [ownerId, reader, staff, admin].includes(userId), userId);
  }

  await prisma.server.update({ where: { id: serverId }, data: { suspendedAt: new Date() } });
  const suspended = await fetch(`${base}/internal/channels/${channel.id}/visibility`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ userIds: everyone }),
  });
  assert.deepEqual(((await suspended.json()) as { visibleUserIds: string[] }).visibleUserIds, []);

  const missing = await fetch(`${base}/internal/channels/${randomUUID()}/visibility`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ userIds: [reader] }),
  });
  assert.equal(missing.status, 404);
});
