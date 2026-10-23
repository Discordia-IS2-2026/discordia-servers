import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/infra/database/prisma.js';
import { ALL_PERMISSIONS } from '../../src/modules/roles/permissions.js';
import { toRoleResponse } from '../../src/modules/roles/dtos/role-response.dto.js';
import type { RoleManagementContextResponseDto } from '../../src/modules/roles/dtos/role-management-context-response.dto.js';
import { assertProblemDetails } from '../helpers/problem-details.js';

test('role management context uses current PostgreSQL roles without changing mention contracts or persisting effects', async (t) => {
  const owner = randomUUID(),
    manager = randomUUID(),
    admin = randomUUID(),
    member = randomUUID(),
    outsider = randomUUID();
  const server = await prisma.server.create({
    data: {
      name: 'Management context',
      ownerId: owner,
      defaultPermissions: ['VIEW_CHANNEL', 'CREATE_INVITES'],
    },
  });
  const foreign = await prisma.server.create({
    data: { name: 'Foreign context', ownerId: outsider },
  });
  const app = createApp();
  t.after(async () => {
    if (app.listening)
      await new Promise<void>((resolve, reject) =>
        app.close((error) => (error ? reject(error) : resolve())),
      );
    await prisma.server.deleteMany({ where: { id: { in: [server.id, foreign.id] } } });
    await prisma.$disconnect();
  });
  const roles = [];
  for (const [name, permissions] of [
    ['Ordinary', ['VIEW_CHANNEL']],
    ['Own manager', ['MANAGE_ROLES']],
    ['Privileged lower', ['CONNECT_VOICE']],
    ['Highest assigned', ['SEND_MESSAGES']],
    ['Administrator', ['ADMINISTRATOR']],
    ['Superior', []],
  ] as [string, string[]][])
    roles.push(
      await prisma.role.create({
        data: { serverId: server.id, name, permissions, position: roles.length },
      }),
    );
  const [ordinary, ownManager, privileged, highest, adminRole, superior] = roles;
  const managerMembership = await prisma.membership.create({
    data: { serverId: server.id, userId: manager },
  });
  const adminMembership = await prisma.membership.create({
    data: { serverId: server.id, userId: admin },
  });
  const memberMembership = await prisma.membership.create({
    data: { serverId: server.id, userId: member },
  });
  const foreignRole = await prisma.role.create({
    data: {
      serverId: foreign.id,
      name: 'Foreign admin',
      position: 0,
      permissions: ['ADMINISTRATOR'],
    },
  });
  await prisma.membershipRole.createMany({
    data: [
      { membershipId: managerMembership.id, roleId: ownManager!.id },
      { membershipId: managerMembership.id, roleId: highest!.id },
      { membershipId: adminMembership.id, roleId: adminRole!.id },
      { membershipId: memberMembership.id, roleId: ordinary!.id },
      // A malformed direct cross-server assignment must not contaminate context.
      { membershipId: memberMembership.id, roleId: foreignRole.id },
    ],
  });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const request = (
    suffix: string,
    actor = manager,
    method = 'GET',
    body?: unknown,
    serverId = server.id,
  ) =>
    fetch(`${base}/servers/${serverId}${suffix}`, {
      method,
      headers: {
        'x-user-id': actor,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const context = async (actor = manager): Promise<RoleManagementContextResponseDto> => {
    const response = await request('/roles/management-context', actor);
    assert.equal(response.status, 200, response.status === 200 ? undefined : await response.text());
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    return response.json();
  };
  const sortedRoles = () =>
    prisma.role.findMany({
      where: { serverId: server.id },
      orderBy: [{ position: 'desc' }, { id: 'asc' }],
    });

  await t.test(
    'owner, administrator and manager receive distinct, role-scoped capabilities',
    async () => {
      const before = await sortedRoles();
      const serverBefore = await prisma.server.findUniqueOrThrow({ where: { id: server.id } });
      const membershipBefore = await prisma.membership.findMany({
        where: { serverId: server.id },
        orderBy: { id: 'asc' },
      });
      const assignmentsBefore = await prisma.membershipRole.findMany({
        where: { membership: { serverId: server.id } },
        orderBy: [{ membershipId: 'asc' }, { roleId: 'asc' }],
      });
      for (const actor of [owner, admin, manager]) {
        const result = await context(actor);
        assert.equal(result.serverId, server.id);
        assert.equal(result.actor.isOwner, actor === owner);
        assert.equal(result.actor.canCreateRoles, true);
        assert.equal(result.actor.hasAdministratorRole, actor === admin);
        assert.equal(result.actor.hasManageRolesPermission, actor === manager);
        assert.equal(
          result.actor.highestRolePosition,
          actor === owner ? null : actor === admin ? 4 : 3,
        );
        assert.deepEqual(
          result.roles.map((role) => role.id),
          before.map((role) => role.id),
        );
        const rich = result.roles.find((role) => role.id === privileged!.id)!;
        assert.equal(rich.capabilities.canEditPermissions, actor !== manager);
        assert.equal(rich.capabilities.canAssignToEligibleMembers, actor !== manager);
        const top = result.roles.find((role) => role.id === superior!.id)!;
        assert.equal(top.capabilities.canEditPermissions, actor === owner);
        const low = result.roles.find((role) => role.id === ordinary!.id)!;
        assert.equal(low.capabilities.canEditPermissions, true);
        assert.deepEqual(
          low.capabilities.selectablePermissions,
          actor === manager
            ? ['CREATE_INVITES', 'MANAGE_ROLES', 'SEND_MESSAGES', 'VIEW_CHANNEL']
            : ALL_PERMISSIONS,
        );
      }
      assert.deepEqual(await sortedRoles(), before);
      assert.deepEqual(
        await prisma.server.findUniqueOrThrow({ where: { id: server.id } }),
        serverBefore,
      );
      assert.deepEqual(
        await prisma.membership.findMany({
          where: { serverId: server.id },
          orderBy: { id: 'asc' },
        }),
        membershipBefore,
      );
      assert.deepEqual(
        await prisma.membershipRole.findMany({
          where: { membership: { serverId: server.id } },
          orderBy: [{ membershipId: 'asc' }, { roleId: 'asc' }],
        }),
        assignmentsBefore,
      );
      assert.equal(
        await prisma.outboxEvent.count({
          where: { payload: { path: ['serverId'], equals: server.id } },
        }),
        0,
      );
    },
  );
  await t.test(
    'ordinary members can read false capabilities; outsiders and other servers are isolated',
    async () => {
      const result = await context(member);
      assert.equal(result.actor.canCreateRoles, false);
      assert.equal(result.actor.hasAdministratorRole, false);
      assert.equal(result.actor.highestRolePosition, 0);
      assert.deepEqual(result.actor.grantablePermissions, []);
      for (const role of result.roles) {
        assert.equal(role.capabilities.canEditPermissions, false);
        assert.equal(role.capabilities.canAssignToEligibleMembers, false);
        assert.equal(role.capabilities.canRemoveFromEligibleMembers, false);
        assert.equal(role.capabilities.canReorder, false);
        assert.notEqual(role.id, foreignRole.id);
      }
      await assertProblemDetails(await request('/roles/management-context', outsider), {
        status: 403,
      });
      await assertProblemDetails(
        await request('/roles/management-context', manager, 'GET', undefined, foreign.id),
        { status: 403 },
      );
      await assertProblemDetails(
        await request('/roles/management-context', owner, 'GET', undefined, randomUUID()),
        { status: 404 },
      );
      const list = await request('/roles', member);
      assert.equal(list.status, 200);
      assert.deepEqual(await list.json(), { data: (await sortedRoles()).map(toRoleResponse) });
    },
  );
  await t.test(
    'role assignment capability is not recipient authorization and own permission safeguards remain active',
    async () => {
      const result = await context();
      const own = result.roles.find((role) => role.id === ownManager!.id)!;
      assert.equal(own.assignedToActor, true);
      assert.equal(own.capabilities.canEditPermissions, true);
      assert.deepEqual(own.capabilities.requiredPermissions, ['MANAGE_ROLES']);
      await assertProblemDetails(
        await request(`/roles/${own.id}/permissions`, manager, 'PUT', { permissions: [] }),
        { status: 403 },
      );
      const low = result.roles.find((role) => role.id === ordinary!.id)!;
      assert.equal(low.capabilities.canAssignToEligibleMembers, true);
      for (const target of [managerMembership.id, adminMembership.id])
        await assertProblemDetails(
          await request(`/members/${target}/roles/${low.id}`, manager, 'PUT'),
          { status: 403 },
        );
      assert.equal(
        (await request(`/members/${memberMembership.id}/roles/${low.id}`, manager, 'PUT')).status,
        204,
      );
      const ownerMembership = await prisma.membership.create({
        data: { serverId: server.id, userId: owner },
      });
      await prisma.membershipRole.create({
        data: { membershipId: ownerMembership.id, roleId: adminRole!.id },
      });
      const ownerContext = await context(owner);
      const ownAdmin = ownerContext.roles.find((role) => role.id === adminRole!.id)!;
      assert.equal(ownAdmin.capabilities.canEditPermissions, true);
      assert.deepEqual(ownAdmin.capabilities.requiredPermissions, ['ADMINISTRATOR']);
      await assertProblemDetails(
        await request(`/roles/${adminRole!.id}/permissions`, owner, 'PUT', { permissions: [] }),
        { status: 403 },
      );
      await assertProblemDetails(
        await request(`/members/${ownerMembership.id}/roles/${low.id}`, manager, 'PUT'),
        { status: 403 },
      );
    },
  );
  await t.test(
    'reordering describes actual eligible slots and never authorizes a full arbitrary drag',
    async () => {
      const result = await context();
      assert.deepEqual(result.actor.reorderablePositions, [1, 0]);
      assert.equal(
        result.roles.find((role) => role.id === privileged!.id)!.capabilities.canReorder,
        false,
      );
      const original = result.roles.map((role) => role.id);
      const swapped = [...original];
      [swapped[4], swapped[5]] = [swapped[5]!, swapped[4]!];
      assert.equal(
        (await request('/roles/order', manager, 'PUT', { roleIds: swapped })).status,
        200,
      );
      assert.equal(
        (await request('/roles/order', owner, 'PUT', { roleIds: original })).status,
        200,
      );
    },
  );
  await t.test(
    'later reads observe permission, hierarchy, assignment and membership changes',
    async () => {
      assert.equal(
        (
          await request(`/roles/${privileged!.id}/permissions`, owner, 'PUT', {
            permissions: ['VIEW_CHANNEL'],
          })
        ).status,
        200,
      );
      assert.equal(
        (await context()).roles.find((role) => role.id === privileged!.id)!.capabilities
          .canEditPermissions,
        true,
      );
      const order = (await sortedRoles()).map((role) => role.id);
      [order[0], order[2]] = [order[2]!, order[0]!]; // Move actor's highest ordinary role from 3 to 5.
      assert.equal((await request('/roles/order', owner, 'PUT', { roleIds: order })).status, 200);
      const reordered = await context();
      assert.equal(reordered.actor.highestRolePosition, 5);
      assert.equal(
        reordered.roles.find((role) => role.id === superior!.id)!.capabilities.canEditPermissions,
        true,
      );
      // ADMINISTRATOR is still outside the manager's grantable permissions, despite now being lower.
      assert.equal(
        reordered.roles.find((role) => role.id === adminRole!.id)!.capabilities.canEditPermissions,
        false,
      );
      assert.equal(
        (await request(`/roles/${ownManager!.id}/permissions`, owner, 'PUT', { permissions: [] }))
          .status,
        200,
      );
      assert.equal((await context()).actor.canCreateRoles, false);
      assert.equal(
        (await request(`/members/${managerMembership.id}/roles/${adminRole!.id}`, owner, 'PUT'))
          .status,
        204,
      );
      assert.equal((await context()).actor.hasAdministratorRole, true);
      assert.deepEqual((await context()).actor.grantablePermissions, ALL_PERMISSIONS);
      assert.equal(
        (await request(`/members/${managerMembership.id}/roles/${adminRole!.id}`, owner, 'DELETE'))
          .status,
        204,
      );
      assert.equal((await context()).actor.canCreateRoles, false);
      await prisma.membership.delete({ where: { id: managerMembership.id } });
      await assertProblemDetails(await request('/roles/management-context'), { status: 403 });
    },
  );
});
