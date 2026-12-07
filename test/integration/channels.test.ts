import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/infra/database/prisma.js';
import { assertProblemDetails } from '../helpers/problem-details.js';
import { ALL_PERMISSIONS } from '../../src/modules/roles/permissions.js';

// Explicitly run against DATABASE_URL; fixtures are isolated by random UUIDs.
test('channel creation against PostgreSQL', async (t) => {
  const serverId = randomUUID();
  const otherServerId = randomUUID();
  const ownerId = randomUUID();
  const categoryId = randomUUID();
  const otherCategoryId = randomUUID();
  const concurrentCategoryId = randomUUID();
  const app = createApp();
  t.after(async () => {
    try {
      if (app.listening) {
        await new Promise<void>((resolve, reject) =>
          app.close((error) => (error ? reject(error) : resolve())),
        );
      }
      await prisma.$transaction(async (tx) => {
        const where = { serverId: { in: [serverId, otherServerId] } };
        await tx.channel.deleteMany({ where });
        await tx.category.deleteMany({ where });
        await tx.server.deleteMany({ where: { id: { in: [serverId, otherServerId] } } });
      });
      assert.equal(
        await prisma.server.count({ where: { id: { in: [serverId, otherServerId] } } }),
        0,
      );
    } finally {
      await prisma.$disconnect();
    }
  });
  await prisma.server.createMany({
    data: [
      { id: serverId, name: 'API integration fixture', ownerId, defaultPermissions: [] },
      {
        id: otherServerId,
        name: 'API integration fixture other',
        ownerId,
        defaultPermissions: [],
      },
    ],
  });
  await prisma.category.createMany({
    data: [
      { id: categoryId, serverId, name: 'Mixed channels', position: 0 },
      { id: concurrentCategoryId, serverId, name: 'Concurrent channels', position: 1 },
      { id: otherCategoryId, serverId: otherServerId, name: 'Other server', position: 0 },
    ],
  });
  await prisma.channel.create({
    data: { serverId: otherServerId, name: 'untouched', type: 'TEXT', position: 0 },
  });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const baseUrl = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const request = (body: unknown, user: string | null = ownerId, targetServer = serverId) =>
    fetch(`${baseUrl}/servers/${targetServer}/channels`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(user ? { 'x-user-id': user } : {}) },
      body: JSON.stringify(body),
    });
  const create = async (body: unknown) => {
    const response = await request(body);
    const result = await response.json();
    assert.equal(response.status, 201, JSON.stringify(result));
    return result;
  };
  const group = (category: string | null) =>
    prisma.channel.findMany({
      where: { serverId, categoryId: category },
      orderBy: { position: 'asc' },
    });

  await t.test('health endpoint sees the real database', async () => {
    const response = await fetch(`${baseUrl}/readyz`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: 'ready' });
  });
  await t.test('persists TEXT and VOICE in the same category', async () => {
    const text = await create({ name: ' announcements ', type: 'TEXT', categoryId });
    const voice = await create({ name: 'Meetings', type: 'VOICE', categoryId });
    assert.equal(text.position, 0);
    assert.equal(text.name, 'announcements');
    assert.equal(voice.position, 1);
    const rows = await group(categoryId);
    assert.deepEqual(
      rows.map((row) => row.type),
      ['TEXT', 'VOICE'],
    );
    assert.deepEqual(
      rows.map((row) => row.id),
      [text.id, voice.id],
    );
  });
  await t.test(
    'members can list persisted channels and check access but cannot create them',
    async () => {
      const memberId = randomUUID();
      await prisma.membership.create({ data: { serverId, userId: memberId } });

      const headers = { 'x-user-id': memberId };
      const url = `${baseUrl}/servers/${serverId}/channels`;
      const response = await fetch(url, { headers });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), [], 'membership alone does not grant VIEW_CHANNEL');
      const ownerResponse = await fetch(url, { headers: { 'x-user-id': ownerId } });
      const rows = await ownerResponse.json();
      const checkMembership = async (
        id: string,
        user: string,
        allowed: boolean,
        channelServerId = serverId,
      ) => {
        const result = await fetch(`${baseUrl}/internal/channels/${id}/membership?userId=${user}`);
        assert.equal(result.status, 200);
        const channel = await prisma.channel.findUniqueOrThrow({ where: { id } });
        assert.deepEqual(await result.json(), {
          allowed,
          serverId: channelServerId,
          channelType: channel.type,
          permissions: user === ownerId ? [...ALL_PERMISSIONS] : [],
          blockedWords: [],
          ...(allowed ? { serverName: 'API integration fixture', channelName: channel.name } : {}),
        });
      };
      assert.deepEqual(
        rows.map((row: { type: string }) => row.type),
        ['TEXT', 'VOICE'],
      );
      for (const row of rows) {
        await checkMembership(row.id, memberId, false);
        await checkMembership(row.id, ownerId, true);
        await checkMembership(row.id, randomUUID(), false);
      }
      assert.equal((await request({ name: 'forbidden', type: 'TEXT' }, memberId)).status, 403);
      const other = await prisma.channel.findFirstOrThrow({ where: { serverId: otherServerId } });
      await checkMembership(other.id, memberId, false, otherServerId);
      await prisma.membership.delete({
        where: { serverId_userId: { serverId, userId: memberId } },
      });
      assert.equal((await fetch(url, { headers })).status, 403);
      await checkMembership(rows[0].id, memberId, false);
      const missing = await fetch(
        `${baseUrl}/internal/channels/${randomUUID()}/membership?userId=${ownerId}`,
      );
      assert.equal(missing.status, 404);
    },
  );
  await t.test('appends and inserts without category without moving other groups', async () => {
    await create({ name: 'first', type: 'TEXT' });
    await create({ name: 'last', type: 'VOICE' });
    await create({ name: 'middle', type: 'TEXT', position: 1 });
    assert.deepEqual(
      (await group(null)).map((row) => [row.name, row.position]),
      [
        ['first', 0],
        ['middle', 1],
        ['last', 2],
      ],
    );
    assert.deepEqual(
      (await group(categoryId)).map((row) => row.position),
      [0, 1],
    );
    assert.equal(
      (await prisma.channel.findFirstOrThrow({ where: { serverId: otherServerId } })).position,
      0,
    );
  });
  await t.test('inserts at the beginning inside a category', async () => {
    await create({ name: 'welcome', type: 'TEXT', categoryId, position: 0 });
    assert.deepEqual(
      (await group(categoryId)).map((row) => [row.name, row.position]),
      [
        ['welcome', 0],
        ['announcements', 1],
        ['Meetings', 2],
      ],
    );
  });
  await t.test(
    'simultaneous appends and insertions keep distinct consecutive positions',
    async () => {
      await Promise.all(
        Array.from({ length: 6 }, (_, i) =>
          create({ name: `concurrent-${i}`, type: 'TEXT', categoryId: concurrentCategoryId }),
        ),
      );
      assert.deepEqual(
        (await group(concurrentCategoryId)).map((row) => row.position),
        [0, 1, 2, 3, 4, 5],
      );
      await Promise.all(
        Array.from({ length: 3 }, (_, i) =>
          create({
            name: `insert-${i}`,
            type: 'VOICE',
            categoryId: concurrentCategoryId,
            position: 0,
          }),
        ),
      );
      const rows = await group(concurrentCategoryId);
      assert.deepEqual(
        rows.map((row) => row.position),
        [0, 1, 2, 3, 4, 5, 6, 7, 8],
      );
      assert.ok(rows.slice(0, 3).every((row) => row.name.startsWith('insert-')));
    },
  );
  await t.test('duplicates return 409 without shifting existing channels', async () => {
    const before = await prisma.channel.findMany({ where: { serverId }, orderBy: { id: 'asc' } });
    for (const body of [
      { name: 'first', type: 'TEXT' },
      { name: ' first ', type: 'VOICE', categoryId: null, position: 0 },
      { name: ' announcements ', type: 'VOICE', categoryId, position: 0 },
    ]) {
      const response = await request(body);
      await assertProblemDetails(response, {
        status: 409,
        detail: 'a channel with this name already exists in this category',
        instance: `/servers/${serverId}/channels`,
      });
    }
    assert.deepEqual(
      await prisma.channel.findMany({ where: { serverId }, orderBy: { id: 'asc' } }),
      before,
    );
  });
  await t.test('same name is allowed in another category or server', async () => {
    assert.equal((await create({ name: 'first', type: 'TEXT', categoryId })).name, 'first');
    assert.equal(
      (await create({ name: 'first', type: 'TEXT', categoryId: concurrentCategoryId })).name,
      'first',
    );
    assert.equal(
      (await request({ name: 'first', type: 'VOICE' }, ownerId, otherServerId)).status,
      201,
    );
  });
  await t.test('simultaneous duplicates create exactly one channel in each group', async () => {
    for (const category of [null, categoryId]) {
      const before = await group(category);
      const responses = await Promise.all(
        ['duplicate-race', 'duplicate-race', ' duplicate-race '].map((name) =>
          request({ name, type: 'TEXT', categoryId: category, position: 0 }),
        ),
      );
      assert.deepEqual(responses.map((response) => response.status).sort(), [201, 409, 409]);
      const after = await group(category);
      assert.equal(after.length, before.length + 1);
      assert.equal(after.filter((row) => row.name === 'duplicate-race').length, 1);
      for (const row of before)
        assert.equal(after.find((current) => current.id === row.id)?.position, row.position + 1);
    }
  });
  await t.test('case variants can be created simultaneously in the same group', async () => {
    for (const category of [null, categoryId]) {
      const names = ['CaseVariant', 'casevariant', 'CASEVARIANT'];
      const responses = await Promise.all(
        names.map((name) => request({ name, type: 'TEXT', categoryId: category })),
      );
      assert.deepEqual(
        responses.map((response) => response.status),
        [201, 201, 201],
      );
      const rows = await group(category);
      for (const name of names) assert.equal(rows.filter((row) => row.name === name).length, 1);
    }
  });
  await t.test('invalid requests do not change persisted channels', async () => {
    const before = await prisma.channel.findMany({ where: { serverId }, orderBy: { id: 'asc' } });
    const valid = { name: 'invalid request fixture', type: 'TEXT' };
    for (const body of [
      { ...valid, name: '' },
      { ...valid, type: 'VIDEO' },
      { ...valid, position: -1 },
      { ...valid, position: 100 },
      { ...valid, categoryId: otherCategoryId },
      { ...valid, categoryId: randomUUID() },
    ]) {
      assert.equal((await request(body)).status, 400);
    }
    assert.equal((await request(valid, null)).status, 401);
    assert.equal((await request(valid, randomUUID())).status, 403);
    assert.equal((await request(valid, ownerId, randomUUID())).status, 404);
    assert.deepEqual(
      await prisma.channel.findMany({ where: { serverId }, orderBy: { id: 'asc' } }),
      before,
    );
  });
  await t.test(
    'edits persist for all members and unauthorized edits leave data unchanged',
    async () => {
      const channel = await create({ name: 'editable', type: 'TEXT' });
      const edit = (body: unknown, user = ownerId, id = channel.id) =>
        fetch(`${baseUrl}/servers/${serverId}/channels/${id}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json', 'x-user-id': user },
          body: JSON.stringify(body),
        });
      const updated = await edit({ name: ' edited ', topic: 'Shared topic' });
      assert.equal(updated.status, 200);
      assert.equal((await updated.json()).topic, 'Shared topic');
      const stored = await prisma.channel.findUniqueOrThrow({ where: { id: channel.id } });
      assert.equal(stored.name, 'edited');
      assert.equal(stored.topic, 'Shared topic');
      const memberId = randomUUID();
      await prisma.membership.create({ data: { serverId, userId: memberId } });
      await prisma.server.update({
        where: { id: serverId },
        data: { defaultPermissions: ['VIEW_CHANNEL'] },
      });
      const assertListedTopic = async (expected: string | null) => {
        for (const user of [ownerId, memberId]) {
          const response = await fetch(`${baseUrl}/servers/${serverId}/channels`, {
            headers: { 'x-user-id': user },
          });
          assert.equal(response.status, 200);
          const channels = await response.json();
          const listed = channels.find((row: { id: string }) => row.id === channel.id);
          assert.ok(listed, 'edited channel must appear in the list');
          assert.ok(Object.hasOwn(listed, 'topic'), 'topic must be present even when null');
          assert.equal(listed.topic, expected);
        }
      };
      await assertListedTopic('Shared topic');
      assert.equal((await edit({ topic: 'forbidden' }, memberId)).status, 403);
      assert.equal((await edit({ name: 'first', topic: 'rollback' })).status, 409);
      assert.deepEqual(
        await prisma.channel.findUniqueOrThrow({ where: { id: channel.id } }),
        stored,
      );
      assert.equal((await edit({ topic: null })).status, 200);
      const cleared = await prisma.channel.findUniqueOrThrow({ where: { id: channel.id } });
      assert.equal(cleared.topic, null);
      assert.equal(cleared.name, 'edited');
      await assertListedTopic(null);
      assert.equal((await edit({ topic: '' })).status, 200);
      await assertListedTopic('');

      const second = await create({ name: 'editable-second', type: 'TEXT' });
      const responses = await Promise.all(
        [channel.id, second.id].map((id) => edit({ name: 'edit-race' }, ownerId, id)),
      );
      assert.deepEqual(responses.map((response) => response.status).sort(), [200, 409]);
      assert.equal(
        await prisma.channel.count({ where: { serverId, categoryId: null, name: 'edit-race' } }),
        1,
      );
    },
  );
  await t.test('an assigned ADMINISTRATOR can edit and reorder channels', async () => {
    const administratorId = randomUUID();
    const membership = await prisma.membership.create({
      data: { serverId, userId: administratorId },
    });
    const role = await prisma.role.create({
      data: {
        serverId,
        name: 'Channel administrator',
        position: 0,
        permissions: ['ADMINISTRATOR'],
      },
    });
    await prisma.membershipRole.create({ data: { membershipId: membership.id, roleId: role.id } });
    const first = await create({ name: 'admin-reorder-first', type: 'TEXT' });
    const second = await create({ name: 'admin-reorder-second', type: 'TEXT' });

    const response = await fetch(`${baseUrl}/servers/${serverId}/channels/${second.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', 'x-user-id': administratorId },
      body: JSON.stringify({
        name: 'admin-edited',
        topic: 'Managed by an administrator',
        position: first.position,
      }),
    });

    assert.equal(response.status, 200);
    assert.deepEqual(
      (await group(null))
        .filter((channel) => channel.id === first.id || channel.id === second.id)
        .map((channel) => [channel.id, channel.position]),
      [
        [second.id, first.position],
        [first.id, first.position + 1],
      ],
    );
    assert.equal(
      (await prisma.channel.findUniqueOrThrow({ where: { id: second.id } })).topic,
      'Managed by an administrator',
    );
  });
});
