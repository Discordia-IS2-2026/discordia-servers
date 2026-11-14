import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/infra/database/prisma.js';

test('server word filter against PostgreSQL', async (t) => {
  const serverId = randomUUID();
  const ownerId = randomUUID();
  const administratorId = randomUUID();
  const memberId = randomUUID();
  const outsiderId = randomUUID();
  const app = createApp();
  t.after(async () => {
    try {
      if (app.listening) {
        await new Promise<void>((resolve, reject) =>
          app.close((error) => (error ? reject(error) : resolve())),
        );
      }
      await prisma.channel.deleteMany({ where: { serverId } });
      await prisma.server.deleteMany({ where: { id: serverId } });
    } finally {
      await prisma.$disconnect();
    }
  });
  await prisma.server.create({ data: { id: serverId, name: 'Word filter fixture', ownerId } });
  await prisma.membership.createMany({
    data: [ownerId, administratorId, memberId].map((userId) => ({ serverId, userId })),
  });
  const administrator = await prisma.membership.findUniqueOrThrow({
    where: { serverId_userId: { serverId, userId: administratorId } },
  });
  const role = await prisma.role.create({
    data: { serverId, name: 'Admin', position: 0, permissions: ['ADMINISTRATOR'] },
  });
  await prisma.membershipRole.create({ data: { membershipId: administrator.id, roleId: role.id } });
  const channel = await prisma.channel.create({
    data: { serverId, name: 'general', type: 'TEXT', position: 0 },
  });

  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const put = (words: unknown, userId: string) =>
    fetch(`${base}/servers/${serverId}/word-filter`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'x-user-id': userId },
      body: JSON.stringify({ words }),
    });
  const membership = async (userId: string) =>
    (await (
      await fetch(`${base}/internal/channels/${channel.id}/membership?userId=${userId}`)
    ).json()) as { allowed: boolean; blockedWords: string[] };

  await t.test('a new server starts with no blocked words', async () => {
    const stored = await prisma.server.findUniqueOrThrow({ where: { id: serverId } });
    assert.deepEqual(stored.blockedWords, []);
    assert.deepEqual((await membership(memberId)).blockedWords, []);
  });

  await t.test('the saved list is what check-membership returns on the next send', async () => {
    const saved = await put(['Troll', 'camión', 'troll'], ownerId);
    assert.equal(saved.status, 200);
    assert.deepEqual(((await saved.json()) as { words: string[] }).words, ['troll', 'camión']);
    assert.deepEqual((await membership(memberId)).blockedWords, ['troll', 'camión']);

    const byAdmin = await put(['camión'], administratorId);
    assert.equal(byAdmin.status, 200);
    assert.deepEqual((await membership(memberId)).blockedWords, ['camión']);
    assert.deepEqual(await membership(outsiderId), {
      allowed: false,
      serverId,
      channelType: 'TEXT',
      permissions: [],
      blockedWords: [],
    });
  });

  await t.test('a plain member cannot change it', async () => {
    assert.equal((await put([], memberId)).status, 403);
    const stored = await prisma.server.findUniqueOrThrow({ where: { id: serverId } });
    assert.deepEqual(stored.blockedWords, ['camión']);
  });

  await t.test('the database rejects more than 100 words even through SQL', async () => {
    await assert.rejects(
      prisma.server.update({
        where: { id: serverId },
        data: { blockedWords: Array.from({ length: 101 }, (_, i) => `w${i}`) },
      }),
    );
  });
});
