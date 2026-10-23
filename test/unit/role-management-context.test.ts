import assert from 'node:assert/strict';
import test from 'node:test';
import { ForbiddenError, NotFoundError } from '../../src/http/errors.js';
import { ALL_PERMISSIONS } from '../../src/modules/roles/permissions.js';
import { RolesService } from '../../src/modules/roles/roles.service.js';
import type { RolesRepository } from '../../src/modules/roles/roles.repository.js';
import {
  canReorderRoles,
  canCreateRole,
  reorderableRolePositions,
  type RoleAuthority,
} from '../../src/modules/roles/role-hierarchy.js';

const fixture = (
  actor: 'owner' | 'admin' | 'manager' | 'member' | 'outsider',
  assignedOwner = false,
) => {
  const rows = [
    { id: 'upper', position: 4, permissions: [] },
    {
      id: 'manager',
      position: 3,
      permissions: [
        actor === 'admin' || assignedOwner ? 'ADMINISTRATOR' : 'MANAGE_ROLES',
        'SEND_MESSAGES',
      ],
    },
    { id: 'privileged', position: 2, permissions: ['CONNECT_VOICE'] },
    { id: 'ordinary', position: 1, permissions: ['VIEW_CHANNEL'] },
    { id: 'own-low', position: 0, permissions: ['MANAGE_ROLES'] },
  ].map((role) => ({
    ...role,
    serverId: 'server',
    name: role.id,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  }));
  let reads = 0;
  const assigned =
    actor === 'member'
      ? [rows[3]!]
      : actor === 'outsider' || (actor === 'owner' && !assignedOwner)
        ? []
        : [rows[1]!, rows[4]!];
  const membership =
    actor === 'outsider' || (actor === 'owner' && !assignedOwner)
      ? null
      : { id: 'member', roles: assigned.map((role) => ({ role })) };
  const tx = {
    findServer: async (): Promise<{ ownerId: string; defaultPermissions: string[] } | null> => {
      reads++;
      return {
        ownerId: 'owner',
        defaultPermissions: ['ADMINISTRATOR', 'MANAGE_ROLES', 'VIEW_CHANNEL', 'CREATE_INVITES'],
      };
    },
    findMemberRoles: async () => {
      reads++;
      return membership;
    },
    listRoles: async () => {
      reads++;
      return rows;
    },
    findRole: async (id: string) => rows.find((role) => role.id === id) ?? null,
  };
  const service = new RolesService({
    transaction: async <T>(work: (transaction: typeof tx) => Promise<T>) => work(tx),
  } as unknown as RolesRepository);
  return { service, rows, tx, reads: () => reads, actor };
};

test('role management context derives owner/admin/manager/member capabilities from existing authorization', async () => {
  for (const actor of ['owner', 'admin', 'manager', 'member'] as const) {
    const f = fixture(actor);
    const result = await f.service.managementContext('server', actor);
    assert.equal(f.reads(), 3); // Fixed reads, independent of role count. No writes.
    assert.equal(result.actor.isOwner, actor === 'owner');
    assert.equal(result.actor.hasAdministratorRole, actor === 'admin');
    assert.equal(result.actor.canCreateRoles, actor !== 'member');
    assert.equal(
      result.actor.highestRolePosition,
      actor === 'owner' ? null : actor === 'member' ? 1 : 3,
    );
    assert.deepEqual(
      result.roles.map((role) => role.position),
      [4, 3, 2, 1, 0],
    );
    const privileged = result.roles.find((role) => role.id === 'privileged')!;
    assert.equal(
      privileged.capabilities.canEditPermissions,
      actor === 'owner' || actor === 'admin',
    );
    assert.equal(
      privileged.capabilities.canAssignToEligibleMembers,
      actor === 'owner' || actor === 'admin',
    );
    assert.deepEqual(
      result.roles.find((role) => role.id === 'manager')!.capabilities.canEditPermissions,
      actor === 'owner',
    );
    const low = result.roles.find((role) => role.id === 'ordinary')!;
    assert.equal(low.capabilities.canEditPermissions, actor !== 'member');
    assert.equal(low.createdAt, new Date(0).toISOString());
    if (actor === 'owner' || actor === 'admin')
      assert.deepEqual(low.capabilities.selectablePermissions, ALL_PERMISSIONS);
    if (actor === 'manager') {
      assert.deepEqual(result.actor.grantablePermissions, [
        'CREATE_INVITES',
        'MANAGE_ROLES',
        'SEND_MESSAGES',
        'VIEW_CHANNEL',
      ]);
      assert.deepEqual(result.actor.reorderablePositions, [1, 0]);
      assert.deepEqual(privileged.capabilities.selectablePermissions, []);
      assert.deepEqual(
        result.roles.find((role) => role.id === 'own-low')!.capabilities.requiredPermissions,
        ['MANAGE_ROLES'],
      );
    }
    if (actor === 'member') {
      assert.deepEqual(result.actor.grantablePermissions, []);
      assert.deepEqual(result.actor.reorderablePositions, []);
      for (const role of result.roles)
        assert.deepEqual(role.capabilities, {
          canEditPermissions: false,
          selectablePermissions: [],
          requiredPermissions: [],
          canAssignToEligibleMembers: false,
          canRemoveFromEligibleMembers: false,
          canReorder: false,
        });
    }
  }
});

test('own role safeguards are selectable-but-required, including ADMINISTRATOR for the owner', async () => {
  const f = fixture('owner', true);
  const result = await f.service.managementContext('server', 'owner');
  const own = result.roles.find((role) => role.id === 'manager')!;
  assert.equal(own.assignedToActor, true);
  assert.equal(own.capabilities.canEditPermissions, true);
  assert.deepEqual(own.capabilities.requiredPermissions, ['ADMINISTRATOR']);
  assert.deepEqual(
    result.roles.find((role) => role.id === 'own-low')!.capabilities.requiredPermissions,
    [],
  );
  await assert.rejects(
    f.service.updatePermissions('server', own.id, 'owner', { permissions: [] }),
    ForbiddenError,
  );
});

test('outsiders and missing servers are rejected before listing roles', async () => {
  const f = fixture('outsider');
  await assert.rejects(f.service.managementContext('server', 'outsider'), ForbiddenError);
  assert.equal(f.reads(), 2);
  f.tx.findServer = async () => null;
  await assert.rejects(f.service.managementContext('missing', 'outsider'), NotFoundError);
});

test('creation capacity reflects position exhaustion and reordering exposes eligible slots, not a continuous range', async () => {
  const authority: RoleAuthority = {
    isOwner: false,
    isAdministrator: false,
    canManageRoles: true,
    grantablePermissions: ['MANAGE_ROLES'],
    highestPosition: 3,
    userId: 'manager',
    membershipId: 'member',
  };
  assert.equal(canCreateRole(authority, 2147483647), false);
  assert.equal(canCreateRole(authority, 3), true);
  const roles = [
    { id: 'own', position: 3, permissions: ['MANAGE_ROLES'] },
    { id: 'empty-high', position: 2, permissions: [] },
    { id: 'protected', position: 1, permissions: ['CONNECT_VOICE'] },
    { id: 'empty-low', position: 0, permissions: [] },
  ];
  assert.deepEqual(reorderableRolePositions(authority, roles), [2, 0]);
  assert.deepEqual(reorderableRolePositions(authority, roles.slice(0, 3)), []);
  assert.deepEqual(reorderableRolePositions(authority, []), []);
  assert.equal(
    canReorderRoles(authority, roles, ['own', 'empty-low', 'protected', 'empty-high']),
    true,
  );
  assert.equal(
    canReorderRoles(authority, roles, ['own', 'protected', 'empty-low', 'empty-high']),
    false,
  );
});
