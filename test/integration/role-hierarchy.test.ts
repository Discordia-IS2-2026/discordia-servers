import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/infra/database/prisma.js';
import { ALL_PERMISSIONS } from '../../src/modules/roles/permissions.js';
import { assertProblemDetails } from '../helpers/problem-details.js';

test('real PostgreSQL hierarchy protects administration and resolves current channel permissions', async (t) => {
  const ownerId = randomUUID(),
    adminId = randomUUID(),
    memberId = randomUUID(),
    peerId = randomUUID(),
    superiorId = randomUUID();
  const server = await prisma.server.create({ data: { ownerId, name: 'Hierarchy' } });
  const other = await prisma.server.create({ data: { ownerId, name: 'Other hierarchy' } });
  const app = createApp();
  t.after(async () => {
    if (app.listening)
      await new Promise<void>((resolve, reject) =>
        app.close((error) => (error ? reject(error) : resolve())),
      );
    await prisma.channel.deleteMany({ where: { serverId: { in: [server.id, other.id] } } });
    await prisma.server.deleteMany({ where: { id: { in: [server.id, other.id] } } });
    await prisma.$disconnect();
  });
  const roles = [];
  for (const position of [0, 1, 2, 3])
    roles.push(
      await prisma.role.create({
        data: {
          serverId: server.id,
          name: `Role ${position}`,
          position,
          permissions: position === 2 ? ['ADMINISTRATOR'] : [],
        },
      }),
    );
  const low = roles[0]!,
    middle = roles[1]!,
    adminRole = roles[2]!,
    superior = roles[3]!;
  const foreignRole = await prisma.role.create({
    data: { serverId: other.id, name: 'Foreign', position: 0 },
  });
  const admin = await prisma.membership.create({ data: { serverId: server.id, userId: adminId } });
  const member = await prisma.membership.create({
    data: { serverId: server.id, userId: memberId },
  });
  const peer = await prisma.membership.create({ data: { serverId: server.id, userId: peerId } });
  const higher = await prisma.membership.create({
    data: { serverId: server.id, userId: superiorId },
  });
  await prisma.membershipRole.createMany({
    data: [
      { membershipId: admin.id, roleId: adminRole.id },
      { membershipId: member.id, roleId: low.id },
      { membershipId: member.id, roleId: middle.id },
      { membershipId: peer.id, roleId: adminRole.id },
      { membershipId: higher.id, roleId: superior.id },
    ],
  });
  const text = await prisma.channel.create({
    data: { serverId: server.id, name: 'text', type: 'TEXT', position: 0 },
  });
  const voice = await prisma.channel.create({
    data: { serverId: server.id, name: 'voice', type: 'VOICE', position: 1 },
  });
  await prisma.channelRolePermission.createMany({
    data: [
      {
        serverId: server.id,
        channelId: text.id,
        channelType: 'TEXT',
        roleId: low.id,
        allow: ['SEND_MESSAGES'],
        deny: [],
      },
      {
        serverId: server.id,
        channelId: text.id,
        channelType: 'TEXT',
        roleId: middle.id,
        allow: [],
        deny: ['SEND_MESSAGES', 'MENTION_ROLES'],
      },
      {
        serverId: server.id,
        channelId: voice.id,
        channelType: 'VOICE',
        roleId: low.id,
        allow: ['CONNECT_VOICE'],
        deny: [],
      },
      {
        serverId: server.id,
        channelId: voice.id,
        channelType: 'VOICE',
        roleId: middle.id,
        allow: [],
        deny: ['CONNECT_VOICE'],
      },
    ],
  });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const request = (path: string, method = 'GET', body?: unknown, actor: string | null = ownerId) =>
    fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', ...(actor ? { 'x-user-id': actor } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const orderPath = `/servers/${server.id}/roles/order`;
  const initial = [superior.id, adminRole.id, middle.id, low.id];
  const reorder = (roleIds: string[], actor = ownerId) =>
    request(orderPath, 'PUT', { roleIds }, actor);
  const check = async (actor = memberId, channel = text) => {
    const response = await request(`/internal/channels/${channel.id}/membership?userId=${actor}`);
    assert.equal(response.status, 200);
    return response.json();
  };
  const edit = (roleId: string, permissions: string[], actor = adminId) =>
    request(`/servers/${server.id}/roles/${roleId}/permissions`, 'PUT', { permissions }, actor);
  const assignment = (membershipId: string, roleId: string, method = 'PUT', actor = adminId) =>
    request(
      `/servers/${server.id}/members/${membershipId}/roles/${roleId}`,
      method,
      undefined,
      actor,
    );
  const assertPositions = async () => {
    const stored = await prisma.role.findMany({
      where: { serverId: server.id },
      orderBy: { position: 'asc' },
    });
    assert.deepEqual(
      stored.map((role) => role.position),
      stored.map((_, index) => index),
    );
    return stored;
  };
  await t.test(
    'owner without Membership and administrator reorder atomically and checks use hierarchy immediately',
    async () => {
      assert.equal((await check()).permissions.includes('SEND_MESSAGES'), false);
      assert.equal((await check(memberId, voice)).permissions.includes('CONNECT_VOICE'), false);
      const overrides = await prisma.channelRolePermission.findMany({
        where: { serverId: server.id },
      });
      const beforeAssignments = await prisma.membershipRole.findMany({
        where: { membership: { serverId: server.id } },
        orderBy: [{ membershipId: 'asc' }, { roleId: 'asc' }],
      });
      assert.equal((await reorder(initial)).status, 200);
      const next = [superior.id, adminRole.id, low.id, middle.id];
      const response = await reorder(next, adminId);
      assert.equal(response.status, 200);
      assert.deepEqual(
        (await response.json()).data.map((role: { id: string }) => role.id),
        next,
      );
      const changed = await check();
      assert.equal(changed.permissions.includes('SEND_MESSAGES'), true);
      assert.equal(
        changed.permissions.includes('MENTION_ROLES'),
        false,
        'higher INHERIT must fall through to the lower deny',
      );
      assert.equal(changed.allowed, true);
      assert.equal((await check(memberId, voice)).permissions.includes('CONNECT_VOICE'), true);
      for (const actor of [ownerId, adminId])
        assert.deepEqual((await check(actor)).permissions, ALL_PERMISSIONS);
      assert.deepEqual(
        await prisma.channelRolePermission.findMany({ where: { serverId: server.id } }),
        overrides,
      );
      assert.deepEqual(
        await prisma.membershipRole.findMany({
          where: { membership: { serverId: server.id } },
          orderBy: [{ membershipId: 'asc' }, { roleId: 'asc' }],
        }),
        beforeAssignments,
      );
      const listed = await (await request(`/servers/${server.id}/roles`)).json();
      const aggregate = await (
        await request(`/servers/${server.id}/channels/${text.id}/permissions`)
      ).json();
      assert.deepEqual(
        listed.data.map((role: { id: string }) => role.id),
        next,
      );
      assert.deepEqual(
        aggregate.data.map((role: { roleId: string }) => role.roleId),
        next,
      );
      assert.equal((await reorder(initial)).status, 200);
      await assertPositions();
    },
  );
  await t.test(
    'protected positions, incomplete sets, duplicates and foreign roles fail without changes',
    async () => {
      const before = await assertPositions();
      for (const ids of [
        [adminRole.id, superior.id, middle.id, low.id],
        [superior.id, middle.id, adminRole.id, low.id],
        [low.id, adminRole.id, middle.id, superior.id],
      ])
        await assertProblemDetails(await reorder(ids, adminId), { status: 403 });
      for (const ids of [
        initial.slice(1),
        [superior.id, adminRole.id, middle.id, middle.id],
        [superior.id, adminRole.id, middle.id, foreignRole.id],
      ])
        await assertProblemDetails(await reorder(ids), { status: 400 });
      await assertProblemDetails(await reorder(initial, memberId), { status: 403 });
      await assertProblemDetails(await request(orderPath, 'PUT', { roleIds: initial }, null), {
        status: 401,
      });
      await assertProblemDetails(
        await request(`/servers/${randomUUID()}/roles/order`, 'PUT', { roleIds: initial }),
        { status: 404 },
      );
      assert.deepEqual(await assertPositions(), before);
      const method = await request(orderPath);
      await assertProblemDetails(method, { status: 405 });
      assert.equal(method.headers.get('allow'), 'PUT');
    },
  );
  await t.test(
    'administrators edit strictly lower roles and preserve own administrator protection',
    async () => {
      assert.equal((await edit(low.id, ['MENTION_EVERYONE'])).status, 200);
      for (const role of [adminRole, superior])
        await assertProblemDetails(await edit(role.id, ['VIEW_CHANNEL']), { status: 403 });
      await assertProblemDetails(await edit(adminRole.id, ['ADMINISTRATOR', 'VIEW_CHANNEL']), {
        status: 403,
      });
      await assertProblemDetails(await edit(foreignRole.id, []), { status: 404 });
      // A lower administrator role assigned to the actor cannot lose ADMINISTRATOR either.
      await prisma.role.update({ where: { id: low.id }, data: { permissions: ['ADMINISTRATOR'] } });
      await prisma.membershipRole.create({ data: { membershipId: admin.id, roleId: low.id } });
      await assertProblemDetails(await edit(low.id, []), {
        status: 403,
        detail: 'cannot remove ADMINISTRATOR from your own assigned role',
      });
      await prisma.membershipRole.delete({
        where: { membershipId_roleId: { membershipId: admin.id, roleId: low.id } },
      });
      assert.equal((await edit(low.id, [])).status, 200);
    },
  );
  await t.test(
    'equal-level role assignments are forbidden; lower roles remain idempotent and protected targets are rejected',
    async () => {
      for (const method of ['PUT', 'DELETE'])
        await assertProblemDetails(await assignment(peer.id, adminRole.id, method), {
          status: 403,
        });
      for (const method of ['PUT', 'PUT', 'DELETE', 'DELETE'])
        assert.equal((await assignment(peer.id, low.id, method)).status, 204);
      assert.equal(
        await prisma.membershipRole.count({
          where: { membershipId: peer.id, roleId: adminRole.id },
        }),
        1,
      );
      const ownerMembership = await prisma.membership.create({
        data: { serverId: server.id, userId: ownerId },
      });
      for (const method of ['PUT', 'DELETE']) {
        for (const [membershipId, roleId] of [
          [admin.id, low.id],
          [peer.id, superior.id],
          [higher.id, low.id],
          [ownerMembership.id, low.id],
        ])
          await assertProblemDetails(await assignment(membershipId!, roleId!, method), {
            status: 403,
          });
      }
      assert.equal((await assignment(peer.id, middle.id)).status, 204);
      assert.equal((await assignment(peer.id, middle.id, 'DELETE')).status, 204);
      assert.equal(
        (await request(`/servers/${server.id}/roles`, 'POST', { name: 'Admin creation' }, adminId))
          .status,
        201,
      );
      await assertPositions();
    },
  );
  await t.test(
    'concurrent reorders and creations preserve a consecutive unique order',
    async () => {
      const currentOrder = (
        await prisma.role.findMany({
          where: { serverId: server.id },
          orderBy: { position: 'desc' },
        })
      ).map((role) => role.id);
      const responses = await Promise.all([
        reorder([...currentOrder].reverse()),
        reorder(currentOrder),
      ]);
      for (const response of responses) assert.equal(response.status, 200, await response.text());
      await assertPositions();
      const [creation, reordering] = await Promise.all([
        request(`/servers/${server.id}/roles`, 'POST', { name: 'Concurrent create' }),
        reorder(currentOrder),
      ]);
      assert.equal(creation.status, 201, await creation.text());
      assert.ok([200, 400].includes(reordering.status), await reordering.text());
      const created = await Promise.all(
        [0, 1, 2, 3].map((n) =>
          request(`/servers/${server.id}/roles`, 'POST', { name: `Parallel ${n}` }),
        ),
      );
      for (const response of created) assert.equal(response.status, 201, await response.text());
      await assertPositions();
    },
  );
  await t.test(
    'concurrent assignment and protected hierarchy change serialize without stale authority',
    async () => {
      const current = await prisma.role.findMany({
        where: { serverId: server.id },
        orderBy: { position: 'desc' },
      });
      const actorRole = current.find((role) => role.id === adminRole.id)!;
      const targetRole =
        current.find((role) => role.position < actorRole.position && role.id !== low.id) ??
        current.find((role) => role.position < actorRole.position)!;
      const order = current.map((role) => role.id);
      const actorIndex = order.indexOf(adminRole.id),
        targetIndex = order.indexOf(targetRole.id);
      [order[actorIndex], order[targetIndex]] = [order[targetIndex]!, order[actorIndex]!];
      const responses = await Promise.all([assignment(peer.id, targetRole.id), reorder(order)]);
      assert.ok([204, 403].includes(responses[0]!.status), await responses[0]!.text());
      assert.equal(responses[1]!.status, 200, await responses[1]!.text());
      await assertPositions();
      assert.equal(
        await prisma.outboxEvent.count({
          where: { payload: { path: ['serverId'], equals: server.id } },
        }),
        0,
      );
    },
  );
});
