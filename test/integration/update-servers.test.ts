import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/infra/database/prisma.js';
import { mediaUrl } from '../helpers/media.js';

test('server settings edit against PostgreSQL (SCRUM-53)', async (t) => {
  const serverId = randomUUID();
  const ownerId = randomUUID();
  const administratorId = randomUUID();
  const memberId = randomUUID();
  const icon = mediaUrl('server_icon/698f6903-3454-4180-ae86-c0f1da3bcb6d.png');
  const banner = mediaUrl('server_banner/1d0d9b56-8f46-4f8d-acb2-f466afc3d40a.webp');
  const app = createApp();
  t.after(async () => {
    try {
      if (app.listening) {
        await new Promise<void>((resolve, reject) =>
          app.close((error) => (error ? reject(error) : resolve())),
        );
      }
      await prisma.outboxEvent.deleteMany({
        where: { payload: { path: ['serverId'], equals: serverId } },
      });
      await prisma.server.deleteMany({ where: { id: serverId } });
    } finally {
      await prisma.$disconnect();
    }
  });
  await prisma.server.create({ data: { id: serverId, name: 'Settings fixture', ownerId } });
  // Nivel 2 de boost: habilita el banner personalizado.
  await prisma.serverBoost.createMany({
    data: Array.from({ length: 15 }, () => ({
      serverId,
      userId: randomUUID(),
      status: 'ACTIVE' as const,
      pricePoints: 100,
    })),
  });
  await prisma.membership.createMany({
    data: [ownerId, administratorId, memberId].map((userId) => ({ serverId, userId })),
  });
  const administrator = await prisma.membership.findUniqueOrThrow({
    where: { serverId_userId: { serverId, userId: administratorId } },
  });
  const role = await prisma.role.create({
    data: { serverId, name: 'Admin', position: 0, permissions: ['ADMINISTRATOR'] },
  });
  await prisma.membershipRole.create({
    data: { membershipId: administrator.id, roleId: role.id },
  });
  // MANAGE_ROLES and CREATE_INVITES are management permissions, but not this one.
  const manager = await prisma.membership.findUniqueOrThrow({
    where: { serverId_userId: { serverId, userId: memberId } },
  });
  const managerRole = await prisma.role.create({
    data: {
      serverId,
      name: 'Manager',
      position: 1,
      permissions: ['MANAGE_ROLES', 'CREATE_INVITES'],
    },
  });
  await prisma.membershipRole.create({
    data: { membershipId: manager.id, roleId: managerRole.id },
  });

  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const baseUrl = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const patch = (body: unknown, userId: string) =>
    fetch(`${baseUrl}/servers/${serverId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', 'x-user-id': userId },
      body: JSON.stringify(body),
    });
  const stored = () => prisma.server.findUniqueOrThrow({ where: { id: serverId } });
  const events = () =>
    prisma.outboxEvent.findMany({
      where: { type: 'server.updated', payload: { path: ['serverId'], equals: serverId } },
      orderBy: { occurredAt: 'asc' },
    });
  const listedFor = async (userId: string) => {
    const response = await fetch(`${baseUrl}/servers/me`, { headers: { 'x-user-id': userId } });
    assert.equal(response.status, 200);
    return ((await response.json()) as { data: { id: string }[] }).data.find(
      (server) => server.id === serverId,
    );
  };

  await t.test('owner edits name, icon and banner; every member sees it (CA1)', async () => {
    const response = await patch({ name: ' Renamed ', iconUrl: icon, bannerUrl: banner }, ownerId);
    const body = (await response.json()) as { updatedAt: string };
    assert.equal(response.status, 200, JSON.stringify(body));
    const row = await stored();
    assert.deepEqual(
      { name: row.name, iconUrl: row.iconUrl, bannerUrl: row.bannerUrl },
      { name: 'Renamed', iconUrl: icon, bannerUrl: banner },
    );
    assert.equal(body.updatedAt, row.updatedAt.toISOString());
    for (const userId of [ownerId, administratorId, memberId]) {
      assert.deepEqual(await listedFor(userId), {
        id: serverId,
        name: 'Renamed',
        iconUrl: icon,
        bannerUrl: banner,
        ownerId,
        status: 'active',
      });
    }
    const [event] = await events();
    assert.ok(event);
    assert.equal(event.publishedAt, null);
    assert.deepEqual(event.occurredAt, row.updatedAt);
    assert.deepEqual(event.payload, {
      serverId,
      name: 'Renamed',
      iconUrl: icon,
      bannerUrl: banner,
      changedFields: ['name', 'iconUrl', 'bannerUrl'],
      updatedBy: ownerId,
      updatedAt: row.updatedAt.toISOString(),
    });
  });

  await t.test('an ADMINISTRATOR removes the images with null (CA1)', async () => {
    const response = await patch({ iconUrl: null, bannerUrl: null }, administratorId);
    assert.equal(response.status, 200);
    const row = await stored();
    assert.equal(row.iconUrl, null);
    assert.equal(row.bannerUrl, null);
    assert.equal(row.name, 'Renamed');
    const all = await events();
    assert.equal(all.length, 2);
    assert.deepEqual((all[1]!.payload as { changedFields: string[] }).changedFields, [
      'iconUrl',
      'bannerUrl',
    ]);
    assert.ok(all[1]!.occurredAt > all[0]!.occurredAt, 'updatedAt orders the events');
  });

  await t.test('a member without ADMINISTRATOR gets 403 and nothing changes (CA2)', async () => {
    const before = await stored();
    const response = await patch({ name: 'Hijacked', iconUrl: icon }, memberId);
    assert.equal(response.status, 403);
    assert.deepEqual(await stored(), before);
    assert.equal((await events()).length, 2);
  });

  await t.test('invalid data gets 400 and nothing changes (CA3)', async () => {
    const before = await stored();
    for (const body of [
      {},
      { name: '' },
      { name: 'x'.repeat(101) },
      { iconUrl: '' },
      { name: 'Valid', bannerUrl: '  ' },
      { iconUrl: 'https://evil.example/icon.png' },
      { name: 'Valid', bannerUrl: 'https://evil.example/banner.png' },
    ]) {
      assert.equal((await patch(body, ownerId)).status, 400, JSON.stringify(body));
    }
    assert.deepEqual(await stored(), before);
    assert.equal((await events()).length, 2);
  });

  await t.test(
    'icon and banner must have their own media purpose; null still removes them (CA3)',
    async () => {
      const before = await stored();
      const otherId = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
      for (const body of [
        // Un PDF o un MP4 subido como adjunto (hasta 10 o 50 MB) no puede ser el ícono.
        { iconUrl: mediaUrl(`attachment/${otherId}.pdf`) },
        { bannerUrl: mediaUrl(`attachment/${otherId}.mp4`) },
        // El banner como ícono, y al revés.
        { iconUrl: banner },
        { bannerUrl: icon },
        // Un avatar tampoco.
        { iconUrl: mediaUrl(`avatar/${otherId}.png`) },
      ]) {
        const response = await patch(body, ownerId);
        assert.equal(response.status, 400, JSON.stringify(body));
        const problem = (await response.json()) as { detail?: string };
        assert.match(
          problem.detail ?? '',
          /tiene que ser una imagen subida a media con el propósito/,
        );
      }
      assert.deepEqual(await stored(), before);
      assert.equal((await events()).length, 2);

      const valid = await patch({ iconUrl: icon, bannerUrl: banner }, ownerId);
      assert.equal(valid.status, 200);
      const removed = await patch({ iconUrl: null, bannerUrl: null }, ownerId);
      assert.equal(removed.status, 200);
      assert.deepEqual(
        { iconUrl: (await stored()).iconUrl, bannerUrl: (await stored()).bannerUrl },
        { iconUrl: null, bannerUrl: null },
      );
    },
  );
});
