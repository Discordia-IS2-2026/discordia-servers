import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/infra/database/prisma.js';
import { ALL_PERMISSIONS } from '../../src/modules/roles/permissions.js';
import { RolesRepository } from '../../src/modules/roles/roles.repository.js';
import { assertProblemDetails } from '../helpers/problem-details.js';

test('server capabilities preserve hierarchy, prevent privilege escalation, and authorize invitation creation', async (t) => {
  const owner = randomUUID(),
    manager = randomUUID(),
    admin = randomUUID(),
    peer = randomUUID(),
    outsider = randomUUID();
  const server = await prisma.server.create({
    data: {
      name: 'Capabilities',
      ownerId: owner,
      defaultPermissions: ['VIEW_CHANNEL', 'CREATE_INVITES'],
    },
  });
  const app = createApp();
  t.after(async () => {
    await new Promise<void>((resolve, reject) =>
      app.close((error) => (error ? reject(error) : resolve())),
    );
    await prisma.outboxEvent.deleteMany({
      where: { payload: { path: ['serverId'], equals: server.id } },
    });
    await prisma.channel.deleteMany({ where: { serverId: server.id } });
    await prisma.server.delete({ where: { id: server.id } });
    await prisma.$disconnect();
  });
  const roles = [];
  for (const [name, permissions] of [
    ['Low', ['VIEW_CHANNEL', 'SEND_MESSAGES']],
    ['Privileged', ['CONNECT_VOICE']],
    ['Manager', ['MANAGE_ROLES', 'SEND_MESSAGES']],
    ['Admin', ['ADMINISTRATOR']],
    ['High', []],
  ] as [string, string[]][])
    roles.push(
      await prisma.role.create({
        data: { serverId: server.id, name, permissions, position: roles.length },
      }),
    );
  const [low, privileged, managerRole, adminRole, high] = roles;
  const members = [];
  for (const userId of [manager, admin, peer, owner])
    members.push(await prisma.membership.create({ data: { serverId: server.id, userId } }));
  const [managerMember, adminMember, peerMember, ownerMember] = members;
  await prisma.membershipRole.createMany({
    data: [
      { membershipId: managerMember!.id, roleId: managerRole!.id },
      { membershipId: adminMember!.id, roleId: adminRole!.id },
      { membershipId: peerMember!.id, roleId: managerRole!.id },
    ],
  });
  const channel = await prisma.channel.create({
    data: { serverId: server.id, name: 'general', type: 'TEXT', position: 0 },
  });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const path = `/servers/${server.id}`;
  const request = (suffix: string, method: string, actor = manager, body?: unknown) =>
    fetch(base + path + suffix, {
      method,
      headers: {
        'x-user-id': actor,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const edit = (roleId: string, permissions: string[], actor = manager) =>
    request(`/roles/${roleId}/permissions`, 'PUT', actor, { permissions });
  const assign = (memberId: string, roleId: string, method = 'PUT', actor = manager) =>
    request(`/members/${memberId}/roles/${roleId}`, method, actor);
  const ordered = () =>
    prisma.role.findMany({ where: { serverId: server.id }, orderBy: { position: 'desc' } });
  const assertOrder = async () => {
    const rows = await ordered();
    assert.deepEqual(
      rows.map((role) => role.position),
      rows.map((_, index) => rows.length - 1 - index),
    );
  };

  await t.test(
    'manager edits only grantable lower roles; administrator can grant every permission',
    async () => {
      assert.equal((await edit(low!.id, ['VIEW_CHANNEL', 'CREATE_INVITES'])).status, 200); // Defaults count for ordinary grants.
      for (const permissions of [['ADMINISTRATOR'], ['CONNECT_VOICE'], ['MENTION_EVERYONE']])
        await assertProblemDetails(await edit(low!.id, permissions), { status: 403 });
      await assertProblemDetails(await edit(privileged!.id, []), { status: 403 }); // Cannot even strip existing unavailable privileges.
      for (const role of [managerRole!, adminRole!, high!])
        await assertProblemDetails(await edit(role.id, []), { status: 403 });
      assert.equal((await edit(low!.id, [...ALL_PERMISSIONS], admin)).status, 200);
      await assertProblemDetails(await edit(low!.id, []), { status: 403 });
      assert.equal((await edit(low!.id, ['VIEW_CHANNEL', 'SEND_MESSAGES'], owner)).status, 200);
    },
  );
  await t.test(
    'assignments are strict-lower, idempotent and protect self, owner, superiors and privileged roles',
    async () => {
      for (const method of ['PUT', 'PUT', 'DELETE', 'DELETE'])
        assert.equal((await assign(peerMember!.id, low!.id, method)).status, 204);
      for (const method of ['PUT', 'DELETE']) {
        for (const role of [managerRole!, adminRole!, high!, privileged!])
          await assertProblemDetails(await assign(peerMember!.id, role.id, method), {
            status: 403,
          });
        for (const member of [managerMember!, ownerMember!, adminMember!])
          await assertProblemDetails(await assign(member.id, low!.id, method), { status: 403 });
        await assertProblemDetails(await assign(peerMember!.id, adminRole!.id, method, admin), {
          status: 403,
        });
      }
      assert.equal(
        await prisma.membershipRole.count({
          where: { membershipId: peerMember!.id, roleId: low!.id },
        }),
        0,
      );
    },
  );
  await t.test(
    'reordering cannot manipulate an ungrantable role or protected positions',
    async () => {
      const before = await ordered();
      const order = before.map((role) => role.id);
      [order[3], order[4]] = [order[4]!, order[3]!];
      await assertProblemDetails(
        await request('/roles/order', 'PUT', manager, { roleIds: order }),
        { status: 403 },
      );
      assert.equal((await request('/roles/order', 'PUT', admin, { roleIds: order })).status, 200);
      assert.equal(
        (await request('/roles/order', 'PUT', owner, { roleIds: before.map((role) => role.id) }))
          .status,
        200,
      );
      assert.deepEqual(
        (await ordered()).map((role) => role.id),
        before.map((role) => role.id),
      );
      assert.equal((await edit(privileged!.id, [], owner)).status, 200);
      assert.equal((await request('/roles/order', 'PUT', manager, { roleIds: order })).status, 200);
      assert.equal(
        (await request('/roles/order', 'PUT', owner, { roleIds: before.map((role) => role.id) }))
          .status,
        200,
      );
      assert.equal((await edit(privileged!.id, ['CONNECT_VOICE'], owner)).status, 200);
    },
  );
  await t.test(
    'non-owner creation inserts below highest assigned role and preserves existing relative order',
    async () => {
      for (const actor of [manager, admin, owner]) {
        const before = await ordered();
        const response = await request('/roles', 'POST', actor, { name: 'Inserted' });
        assert.equal(response.status, 201);
        const created = await response.json();
        assert.deepEqual(created.permissions, []);
        const after = await ordered();
        assert.deepEqual(
          after.filter((role) => role.id !== created.id).map((role) => role.id),
          before.map((role) => role.id),
        );
        if (actor === owner) assert.equal(after[0]!.id, created.id);
        else {
          const actorRole = actor === manager ? managerRole! : adminRole!;
          const highest = after.find((role) => role.id === actorRole.id)!;
          assert.equal(created.position, highest.position - 1);
        }
        await assertOrder();
      }
    },
  );
  await t.test(
    'MANAGE_ROLES does not manage defaults/channels or bypass VIEW_CHANNEL',
    async () => {
      await assertProblemDetails(
        await request('/permissions', 'PUT', manager, { permissions: [] }),
        { status: 403 },
      );
      await assertProblemDetails(
        await request(`/channels/${channel.id}/permissions/roles/${low!.id}`, 'PUT', manager, {
          allow: [],
          deny: [],
        }),
        { status: 403 },
      );
      assert.equal((await request('/permissions', 'PUT', owner, { permissions: [] })).status, 200);
      const check = await fetch(
        `${base}/internal/channels/${channel.id}/membership?userId=${manager}`,
      );
      const result = await check.json();
      assert.equal(result.allowed, false);
      assert.deepEqual(result.permissions, ['MANAGE_ROLES', 'SEND_MESSAGES']);
    },
  );
  await t.test(
    'invitation creation allows owner/admin/assigned capability/defaults, but never outsiders',
    async () => {
      const invite = (actor: string) => request('/invites', 'POST', actor, {});
      assert.equal((await invite(owner)).status, 201);
      assert.equal((await invite(admin)).status, 201);
      await assertProblemDetails(await invite(manager), { status: 403 });
      await assertProblemDetails(await invite(peer), { status: 403 });
      const count = await prisma.invitation.count({ where: { serverId: server.id } });
      assert.equal(
        (await request('/permissions', 'PUT', owner, { permissions: ['CREATE_INVITES'] })).status,
        200,
      );
      assert.equal((await invite(manager)).status, 201);
      await assertProblemDetails(await invite(outsider), { status: 403 });
      assert.equal(await prisma.invitation.count({ where: { serverId: server.id } }), count + 1);
      assert.equal((await request('/permissions', 'PUT', owner, { permissions: [] })).status, 200);
      assert.equal((await edit(low!.id, ['CREATE_INVITES'], owner)).status, 200);
      assert.equal((await assign(peerMember!.id, low!.id, 'PUT', owner)).status, 204);
      const created = await invite(peer);
      assert.equal(created.status, 201);
      const invitation = await created.json();
      // Revocation deliberately retains its old policy; this task does not grant it via CREATE_INVITES.
      assert.equal((await request(`/invites/${invitation.id}`, 'DELETE', outsider)).status, 200);
    },
  );
  await t.test(
    'SQL scopes reject administrative defaults and all new channel overrides',
    async () => {
      for (const permission of ['MANAGE_ROLES', 'ADMINISTRATOR', 'UNKNOWN'])
        await assert.rejects(
          prisma.server.update({
            where: { id: server.id },
            data: { defaultPermissions: [permission] },
          }),
        );
      for (const type of ['TEXT', 'VOICE'] as const) {
        const c =
          type === 'TEXT'
            ? channel
            : await prisma.channel.create({
                data: { serverId: server.id, name: 'voice', type, position: 1 },
              });
        for (const permission of ['MANAGE_ROLES', 'CREATE_INVITES', 'ADMINISTRATOR'])
          for (const field of ['allow', 'deny']) {
            await assert.rejects(
              prisma.channelRolePermission.create({
                data: {
                  channelId: c.id,
                  channelType: type,
                  serverId: server.id,
                  roleId: low!.id,
                  allow: [],
                  deny: [],
                  [field]: [permission],
                },
              }),
            );
            await assertProblemDetails(
              await request(`/channels/${c.id}/permissions/roles/${low!.id}`, 'PUT', owner, {
                allow: [],
                deny: [],
                [field]: [permission],
              }),
              { status: 400 },
            );
          }
      }
      for (const permission of ['MANAGE_ROLES', 'ADMINISTRATOR'])
        await assertProblemDetails(
          await request('/permissions', 'PUT', owner, { permissions: [permission] }),
          { status: 400 },
        );
    },
  );
  await t.test('failed insertion rolls back renumbering and timestamps', async () => {
    const before = await ordered();
    await assert.rejects(
      new RolesRepository(prisma).transaction(async (repository) => {
        await repository.shiftForInsertion(server.id, 0);
        await repository.create(server.id, 'Invalid insertion', 0, ['UNKNOWN']);
      }),
    );
    assert.deepEqual(await ordered(), before);
  });
  await t.test(
    'concurrent owner/manager creation and reorder keep unique consecutive positions',
    async () => {
      const order = (await ordered()).map((role) => role.id);
      const responses = await Promise.all([
        ...[owner, manager, admin, manager].map((actor) =>
          request('/roles', 'POST', actor, { name: 'Concurrent' }),
        ),
        request('/roles/order', 'PUT', owner, { roleIds: order }),
      ]);
      for (const response of responses.slice(0, 4))
        assert.equal(response.status, 201, await response.text());
      assert.ok([200, 400].includes(responses[4]!.status));
      await assertOrder();
      const createdEvents = await prisma.outboxEvent.findMany({
        where: { payload: { path: ['serverId'], equals: server.id } },
      });
      assert.ok(
        createdEvents.every((event) =>
          ['invitation.created', 'invitation.revoked'].includes(event.type),
        ),
      );
    },
  );
});
