import assert from 'node:assert/strict';
import test from 'node:test';
import { BadRequestError, ForbiddenError } from '../../src/http/errors.js';
import {
  ALL_PERMISSIONS,
  VALID_DEFAULT_PERMISSIONS,
  areChannelPermissionsCompatible,
  permissionsForChannelType,
} from '../../src/modules/roles/permissions.js';
import { parseDefaultPermissions } from '../../src/modules/roles/dtos/default-permissions.dto.js';
import { effectivePermissions } from '../../src/modules/roles/effective-permissions.js';
import { RolesService } from '../../src/modules/roles/roles.service.js';
import type { RolesRepository } from '../../src/modules/roles/roles.repository.js';
import { ChannelsService } from '../../src/modules/channels/channels.service.js';
import type { ChannelsRepository } from '../../src/modules/channels/channels.repository.js';

test('permission scopes preserve mentions globally and limit channel overrides', () => {
  assert.ok(ALL_PERMISSIONS.includes('ADMINISTRATOR'));
  assert.deepEqual(
    parseDefaultPermissions({ permissions: [...VALID_DEFAULT_PERMISSIONS, 'MENTION_ROLES'] }),
    { permissions: [...VALID_DEFAULT_PERMISSIONS].sort() },
  );
  assert.deepEqual(parseDefaultPermissions({ permissions: [] }), { permissions: [] });
  assert.throws(() => parseDefaultPermissions({ permissions: ['ADMINISTRATOR'] }), BadRequestError);
  for (const type of ['TEXT', 'VOICE'] as const) {
    const expected =
      type === 'TEXT'
        ? [
            'VIEW_CHANNEL',
            'SEND_MESSAGES',
            'MENTION_ROLES',
            'MENTION_EVERYONE',
            'PIN_MESSAGES',
            'MANAGE_MESSAGES',
          ]
        : ['VIEW_CHANNEL', 'CONNECT_VOICE', 'SEND_MESSAGES', 'MENTION_ROLES', 'MENTION_EVERYONE'];
    assert.deepEqual(permissionsForChannelType(type), expected);
    assert.equal(areChannelPermissionsCompatible(type, expected), true);
    assert.equal(areChannelPermissionsCompatible(type, []), true);
    for (const permission of ALL_PERMISSIONS)
      assert.equal(
        areChannelPermissionsCompatible(type, [permission]),
        expected.includes(permission),
      );
    assert.equal(areChannelPermissionsCompatible(type, ['UNKNOWN']), false);
  }
});

test('defaults never grant ADMINISTRATOR, but ordinary defaults and role permissions are preserved', () => {
  const serverDefaults = ['ADMINISTRATOR', 'VIEW_CHANNEL', 'MENTION_ROLES'];
  const roles = [{ permissions: ['MENTION_EVERYONE', 'VIEW_CHANNEL'] }];
  const before = structuredClone({ serverDefaults, roles });
  assert.deepEqual(effectivePermissions({ isOwner: false, roles, serverDefaults }), [
    'MENTION_EVERYONE',
    'MENTION_ROLES',
    'VIEW_CHANNEL',
  ]);
  assert.deepEqual(effectivePermissions({ isOwner: false, roles: [], serverDefaults }), [
    'MENTION_ROLES',
    'VIEW_CHANNEL',
  ]);
  assert.deepEqual(
    effectivePermissions({ isOwner: true, roles: [], serverDefaults }),
    ALL_PERMISSIONS,
  );
  assert.deepEqual(
    effectivePermissions({
      isOwner: false,
      roles: [{ permissions: ['ADMINISTRATOR'] }],
      serverDefaults,
    }),
    ALL_PERMISSIONS,
  );
  assert.deepEqual({ serverDefaults, roles }, before);
});

test('Roles and Channels administration require a real membership and an assigned administrator role, never defaults', async () => {
  for (const scenario of ['owner', 'administrator', 'member', 'outsider']) {
    let writes = 0;
    let override: { allow: string[]; deny: string[] } | null = null;
    const role = {
      id: 'role',
      serverId: 'server',
      name: 'Role',
      position: 0,
      permissions: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const membership =
      scenario === 'outsider'
        ? null
        : {
            id: 'actor-membership',
            roles: [
              {
                role: {
                  id: 'admin',
                  position: 2,
                  permissions: scenario === 'administrator' ? ['ADMINISTRATOR'] : ['VIEW_CHANNEL'],
                },
              },
            ],
          };
    const tx = {
      findServer: async () => ({
        ownerId: 'owner',
        defaultPermissions: ['ADMINISTRATOR', 'VIEW_CHANNEL', 'MENTION_ROLES'],
      }),
      findMemberRoles: async () => membership,
      findMembershipWithRoles: async () => membership,
      findChannel: async () => ({ serverId: 'server', type: 'TEXT', permissionsVersion: 0 }),
      findRole: async () => role,
      findRolePermissionOverride: async () => override,
      advancePermissionsVersion: async () => ({ count: 1 }),
      listRolesWithChannelPermissions: async () => [],
      updatePermissions: async () => {
        writes++;
        return role;
      },
      updateDefaultPermissions: async () => {
        writes++;
        return { defaultPermissions: [] };
      },
      putRolePermissionOverride: async () => {
        writes++;
        override = { allow: [], deny: [] };
        return override;
      },
      deleteRolePermissionOverride: async () => {
        writes++;
        override = null;
      },
    };
    const repository = {
      transaction: async (work: (transaction: typeof tx) => unknown) => work(tx),
    };
    const channels = new ChannelsService(repository as unknown as ChannelsRepository);
    const roles = new RolesService(repository as unknown as RolesRepository);
    const actions = [
      () => roles.updatePermissions('server', 'role', scenario, { permissions: [] }),
      () => roles.updateDefaultPermissions('server', scenario, { permissions: [] }),
      () => channels.getRolePermissions('server', 'channel', 'role', scenario),
      () =>
        channels.putRolePermissions('server', 'channel', 'role', scenario, { allow: [], deny: [] }),
      () => channels.deleteRolePermissions('server', 'channel', 'role', scenario),
      () => channels.listRolePermissions('server', 'channel', scenario),
    ];
    for (const action of actions) {
      if (scenario === 'member' || scenario === 'outsider')
        await assert.rejects(action(), ForbiddenError);
      else await action();
    }
    assert.equal(writes, scenario === 'member' || scenario === 'outsider' ? 0 : 4);
  }
});

test('typed service validation rejects incompatible permissions before persistence', async () => {
  for (const type of ['TEXT', 'VOICE'] as const) {
    let writes = 0;
    const service = new ChannelsService({
      transaction: async (work: (tx: object) => unknown) =>
        work({
          findServer: async () => ({ ownerId: 'owner' }),
          findChannel: async () => ({ serverId: 'server', type }),
          findRole: async () => ({ serverId: 'server' }),
          putRolePermissionOverride: async () => {
            writes++;
          },
        }),
    } as unknown as ChannelsRepository);
    for (const permission of ALL_PERMISSIONS.filter(
      (permission) => !permissionsForChannelType(type).includes(permission),
    )) {
      for (const field of ['allow', 'deny'])
        await assert.rejects(
          service.putRolePermissions('server', 'channel', 'role', 'owner', {
            allow: field === 'allow' ? [permission] : [],
            deny: field === 'deny' ? [permission] : [],
          }),
          BadRequestError,
        );
    }
    assert.equal(writes, 0);
  }
});
