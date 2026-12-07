import assert from 'node:assert/strict';
import test from 'node:test';
import { BadRequestError, ForbiddenError } from '../../src/http/errors.js';
import type { ChannelsRepository } from '../../src/modules/channels/channels.repository.js';
import { ChannelsService } from '../../src/modules/channels/channels.service.js';
import { parseDefaultPermissions } from '../../src/modules/roles/dtos/default-permissions.dto.js';
import {
  ALL_PERMISSIONS,
  DEFAULT_MEMBER_PERMISSIONS,
  areChannelPermissionsCompatible,
  isDefaultPermission,
  type Permission,
} from '../../src/modules/roles/permissions.js';
import type { RolesRepository } from '../../src/modules/roles/roles.repository.js';
import { RolesService } from '../../src/modules/roles/roles.service.js';

const DEFAULTS = ['VIEW_CHANNEL', 'SEND_MESSAGES'];
const UNTIL = new Date('2026-11-14T13:00:00.000Z');

interface Scenario {
  userId?: string;
  roles?: { id: string; position: number; permissions: string[] }[];
  overrides?: { roleId: string; position: number; allow: string[]; deny: string[] }[];
  timedOut?: boolean;
  defaults?: string[];
  type?: 'TEXT' | 'VOICE';
}

/** check-membership (lo que consulta messaging) de un miembro, o del owner. */
const check = ({
  userId = 'member',
  roles = [],
  overrides = [],
  timedOut = false,
  defaults = DEFAULTS,
  type = 'TEXT',
}: Scenario) => {
  const repository = {
    transaction: async <T>(work: (tx: object) => Promise<T>) =>
      work({
        findChannel: async (id: string) => ({ id, serverId: 'server', type }),
        findServer: async () => ({
          id: 'server',
          ownerId: 'owner',
          defaultPermissions: defaults,
          suspendedAt: null,
          blockedWords: [],
        }),
        findMembershipWithRoles: async () => ({ roles: roles.map((role) => ({ role })) }),
        findChannelRolePermissions: async () => overrides,
        findMemberTimeout: async () => (timedOut ? { until: UNTIL } : null),
      }),
  } as unknown as ChannelsRepository;
  return new ChannelsService(
    repository,
    () => new Date('2026-11-14T12:00:00.000Z'),
  ).checkMembership({ channelId: 'channel', userId });
};
const canManage = async (scenario: Scenario) =>
  (await check(scenario)).permissions.includes('MANAGE_MESSAGES');

const moderator = { id: 'mod', position: 1, permissions: ['MANAGE_MESSAGES'] };

test('MANAGE_MESSAGES has the channel scopes of PIN_MESSAGES but, like MANAGE_EMOJIS, is never a default', () => {
  assert.ok(ALL_PERMISSIONS.includes('MANAGE_MESSAGES'));
  assert.equal(DEFAULT_MEMBER_PERMISSIONS.includes('MANAGE_MESSAGES'), false);
  for (const permission of ['PIN_MESSAGES', 'MANAGE_MESSAGES']) {
    assert.equal(areChannelPermissionsCompatible('TEXT', [permission]), true);
    assert.equal(areChannelPermissionsCompatible('THREAD', [permission]), true);
    assert.equal(areChannelPermissionsCompatible('VOICE', [permission]), false);
  }
  for (const permission of ['MANAGE_MESSAGES', 'MANAGE_EMOJIS']) {
    assert.equal(isDefaultPermission(permission), false);
    assert.throws(
      () => parseDefaultPermissions({ permissions: ['VIEW_CHANNEL', permission] }),
      BadRequestError,
    );
  }
});

test('a stored default never grants MANAGE_MESSAGES to members without a role', async () => {
  assert.equal(await canManage({ defaults: [...DEFAULTS, 'MANAGE_MESSAGES'] }), false);
});

test('a role with MANAGE_MESSAGES gets it in the channel permissions messaging receives', async () => {
  assert.equal(await canManage({}), false);
  assert.equal(await canManage({ roles: [moderator] }), true);
  // Un canal de voz no tiene override propio: vale el permiso del rol en su chat.
  assert.equal(await canManage({ roles: [moderator], type: 'VOICE' }), true);
});

test('a channel override denies or allows MANAGE_MESSAGES', async () => {
  const override = (allow: string[], deny: string[]) => [
    { roleId: 'mod', position: 1, allow, deny },
  ];
  assert.equal(
    await canManage({ roles: [moderator], overrides: override([], ['MANAGE_MESSAGES']) }),
    false,
  );
  assert.equal(
    await canManage({
      roles: [{ ...moderator, permissions: [] }],
      overrides: override(['MANAGE_MESSAGES'], []),
    }),
    true,
  );
});

test('the owner and ADMINISTRATOR have it implicitly, even over a denying override', async () => {
  const admin = { id: 'admin', position: 2, permissions: ['ADMINISTRATOR'] };
  const overrides = [{ roleId: 'admin', position: 2, allow: [], deny: ['MANAGE_MESSAGES'] }];
  assert.equal(await canManage({ roles: [admin], overrides }), true);
  assert.equal(await canManage({ userId: 'owner', overrides }), true);
});

test('a timed out member keeps MANAGE_MESSAGES: the timeout only limits writing and speaking', async () => {
  const result = await check({
    roles: [{ ...moderator, permissions: ['MANAGE_MESSAGES', 'PIN_MESSAGES'] }],
    timedOut: true,
  });
  assert.deepEqual(result.permissions, ['MANAGE_MESSAGES', 'VIEW_CHANNEL']);
  assert.equal(result.timedOutUntil, UNTIL.toISOString());
});

test('nobody can grant MANAGE_MESSAGES through a role without having it', async () => {
  const update = async (
    actorPermissions: string[],
    current: Permission[],
    next: Permission[],
    owner = false,
  ) => {
    const written: string[][] = [];
    const repository = {
      transaction: async <T>(work: (tx: object) => Promise<T>) =>
        work({
          findServer: async () => ({
            ownerId: owner ? 'actor' : 'owner',
            defaultPermissions: DEFAULTS,
          }),
          findMemberRoles: async () => ({
            id: 'membership',
            roles: [{ role: { id: 'own', position: 2, permissions: actorPermissions } }],
          }),
          findRole: async () => ({
            id: 'role',
            serverId: 'server',
            name: 'Role',
            position: 1,
            permissions: current,
            createdAt: new Date(0),
            updatedAt: new Date(0),
          }),
          updatePermissions: async (id: string, permissions: string[]) => {
            written.push(permissions);
            return {
              id,
              serverId: 'server',
              name: 'Role',
              position: 1,
              permissions,
              createdAt: new Date(0),
              updatedAt: new Date(0),
            };
          },
        }),
    } as unknown as RolesRepository;
    await new RolesService(repository).updatePermissions('server', 'role', 'actor', {
      permissions: next,
    });
    return written;
  };

  const grant: Permission[] = ['MANAGE_MESSAGES'];
  await assert.rejects(update(['MANAGE_ROLES'], [], grant), ForbiddenError);
  // Tampoco quitarlo de un rol que ya lo tiene: está fuera de su alcance.
  await assert.rejects(update(['MANAGE_ROLES'], grant, []), ForbiddenError);
  assert.deepEqual(await update(['MANAGE_ROLES', 'MANAGE_MESSAGES'], [], grant), [grant]);
  assert.deepEqual(await update(['ADMINISTRATOR'], [], grant), [grant]);
  assert.deepEqual(await update([], [], grant, true), [grant]);
});
