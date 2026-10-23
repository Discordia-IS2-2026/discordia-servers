import assert from 'node:assert/strict';
import test from 'node:test';
import { ForbiddenError } from '../../src/http/errors.js';
import { RolesService } from '../../src/modules/roles/roles.service.js';
import type { RolesRepository } from '../../src/modules/roles/roles.repository.js';
import {
  ALL_PERMISSIONS,
  VALID_PERMISSIONS,
  isDefaultPermission,
  permissionsForChannelType,
  type Permission,
} from '../../src/modules/roles/permissions.js';
import { effectivePermissions } from '../../src/modules/roles/effective-permissions.js';
import { canReorderRoles, type RoleAuthority } from '../../src/modules/roles/role-hierarchy.js';
import { PrismaInvitePermissionChecker } from '../../src/modules/invitations/prisma-invite-permission-checker.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';

test('server capabilities have distinct scopes and MANAGE_ROLES never grants an administrator bypass', () => {
  for (const permission of ['MANAGE_ROLES', 'CREATE_INVITES']) {
    assert.ok(VALID_PERMISSIONS.includes(permission as (typeof VALID_PERMISSIONS)[number]));
    for (const type of ['TEXT', 'VOICE'] as const)
      assert.ok(
        !permissionsForChannelType(type).includes(permission as (typeof VALID_PERMISSIONS)[number]),
      );
  }
  assert.equal(isDefaultPermission('MANAGE_ROLES'), false);
  assert.equal(isDefaultPermission('CREATE_INVITES'), true);
  assert.deepEqual(
    effectivePermissions({
      isOwner: false,
      roles: [{ permissions: ['MANAGE_ROLES'] }],
      serverDefaults: ['MANAGE_ROLES', 'ADMINISTRATOR', 'CREATE_INVITES'],
    }),
    ['CREATE_INVITES', 'MANAGE_ROLES'],
  );
});

test('role managers are limited by existing and requested permissions; admins keep full grants', async () => {
  const requestedCases: Permission[][] = [
    [],
    ['VIEW_CHANNEL'],
    ['CREATE_INVITES'],
    ['ADMINISTRATOR'],
  ];
  for (const actorPermission of ['MANAGE_ROLES', 'ADMINISTRATOR']) {
    for (const current of [[], ['CONNECT_VOICE']]) {
      for (const requested of requestedCases) {
        let writes = 0;
        const role = {
          id: 'low',
          serverId: 'server',
          position: 0,
          permissions: current,
          name: 'Low',
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        const repository = {
          transaction: async <T>(work: (tx: object) => Promise<T>) =>
            work({
              findServer: async () => ({
                ownerId: 'owner',
                defaultPermissions: ['VIEW_CHANNEL', 'CREATE_INVITES'],
              }),
              findMemberRoles: async () => ({
                id: 'actor-member',
                roles: [{ role: { id: 'high', position: 2, permissions: [actorPermission] } }],
              }),
              findRole: async () => role,
              updatePermissions: async (_id: string, permissions: string[]) => {
                writes++;
                return { ...role, permissions };
              },
            }),
        } as unknown as RolesRepository;
        const operation = new RolesService(repository).updatePermissions('server', 'low', 'actor', {
          permissions: requested,
        });
        const allowed =
          actorPermission === 'ADMINISTRATOR' ||
          (current.length === 0 && !requested.includes('ADMINISTRATOR'));
        if (allowed) {
          assert.deepEqual((await operation).permissions, requested);
          assert.equal(writes, 1);
        } else {
          await assert.rejects(operation, ForbiddenError);
          assert.equal(writes, 0);
        }
      }
    }
  }
});

test('role managers cannot strip their own assigned management authority', async () => {
  let writes = 0;
  const role = {
    id: 'own-low',
    serverId: 'server',
    position: 0,
    permissions: ['MANAGE_ROLES'],
    name: 'Own',
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const repository = {
    transaction: async <T>(work: (tx: object) => Promise<T>) =>
      work({
        findServer: async () => ({ ownerId: 'owner', defaultPermissions: [] }),
        findMemberRoles: async () => ({
          id: 'actor-member',
          roles: [{ role }, { role: { id: 'own-high', position: 2, permissions: [] } }],
        }),
        findRole: async () => role,
        updatePermissions: async () => {
          writes++;
          return role;
        },
      }),
  } as unknown as RolesRepository;
  const service = new RolesService(repository);
  await assert.rejects(
    service.updatePermissions('server', role.id, 'actor', { permissions: [] }),
    ForbiddenError,
  );
  assert.equal(writes, 0);
  assert.equal(
    (await service.updatePermissions('server', role.id, 'actor', { permissions: ['MANAGE_ROLES'] }))
      .id,
    role.id,
  );
});

test('manager cannot move an ungrantable role, even indirectly, while admin can', () => {
  const actor: RoleAuthority = {
    isOwner: false,
    isAdministrator: false,
    canManageRoles: true,
    grantablePermissions: ['MANAGE_ROLES'],
    userId: 'u',
    membershipId: 'm',
    highestPosition: 2,
  };
  const roles = [
    { id: 'actor', position: 2, permissions: ['MANAGE_ROLES'] },
    { id: 'privileged', position: 1, permissions: ['CREATE_INVITES'] },
    { id: 'empty', position: 0, permissions: [] },
  ];
  assert.equal(canReorderRoles(actor, roles, ['actor', 'empty', 'privileged']), false);
  assert.equal(
    canReorderRoles({ ...actor, isAdministrator: true }, roles, ['actor', 'empty', 'privileged']),
    true,
  );
  assert.equal(canReorderRoles(actor, roles, ['actor', 'privileged', 'empty']), true);
  assert.equal(
    canReorderRoles(
      actor,
      roles.map((role) => ({ ...role, permissions: [] })),
      ['actor', 'empty', 'privileged'],
    ),
    true,
  );
});

test('creation inserts immediately below the actor, keeps empty permissions, and stays in one transaction', async () => {
  for (const permission of ['ADMINISTRATOR', 'MANAGE_ROLES']) {
    const calls: string[] = [];
    const repository = {
      transaction: async <T>(work: (tx: object) => Promise<T>) =>
        work({
          findServer: async () => ({ ownerId: 'owner', defaultPermissions: [] }),
          findMemberRoles: async () => ({
            id: 'member',
            roles: [{ role: { id: 'actor-role', position: 2, permissions: [permission] } }],
          }),
          maxPosition: async () => 4,
          shiftForInsertion: async (_serverId: string, position: number) => {
            assert.equal(position, 2);
            calls.push('shift');
          },
          create: async (
            _serverId: string,
            name: string,
            position: number,
            permissions: string[],
          ) => {
            assert.equal(position, 2);
            assert.deepEqual(permissions, []);
            calls.push('create');
            return {
              id: 'new',
              serverId: 'server',
              name,
              position,
              permissions,
              createdAt: new Date(),
              updatedAt: new Date(),
            };
          },
        }),
    } as unknown as RolesRepository;
    await new RolesService(repository).create('server', 'actor', { name: 'New' });
    assert.deepEqual(calls, ['shift', 'create']);
  }
});

test('CREATE_INVITES uses actual membership and server base permissions, never MANAGE_ROLES alone', async () => {
  const checker = new PrismaInvitePermissionChecker({} as PrismaClient);
  for (const scenario of [
    'owner',
    'administrator',
    'role',
    'defaults',
    'manager',
    'member',
    'outsider',
    'missing',
  ]) {
    const rolePermissions =
      scenario === 'administrator'
        ? ['ADMINISTRATOR']
        : scenario === 'role'
          ? ['CREATE_INVITES']
          : scenario === 'manager'
            ? ['MANAGE_ROLES']
            : [];
    const reader = {
      findInviteAuthority: async () =>
        scenario === 'missing'
          ? null
          : {
              ownerId: 'owner',
              defaultPermissions: ['defaults', 'outsider'].includes(scenario)
                ? ['CREATE_INVITES']
                : [],
              memberships: ['owner', 'outsider'].includes(scenario)
                ? []
                : [{ roles: [{ role: { permissions: rolePermissions } }] }],
            },
    };
    assert.equal(
      await checker.canGenerateInvite(scenario === 'owner' ? 'owner' : 'actor', 'server', reader),
      ['owner', 'administrator', 'role', 'defaults'].includes(scenario),
    );
  }
  assert.equal(await checker.canRevokeInvite(), true); // Legacy policy unchanged, not granted by CREATE_INVITES.
  assert.ok(ALL_PERMISSIONS.includes('CREATE_INVITES'));
});
