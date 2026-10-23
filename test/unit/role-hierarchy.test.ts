import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { BadRequestError } from '../../src/http/errors.js';
import {
  canEditRole,
  canAssignRole,
  canManageMemberAssignments,
  canReorderRoles,
  highestRolePosition,
  type RoleAuthority,
} from '../../src/modules/roles/role-hierarchy.js';
import { parseReorderRoles } from '../../src/modules/roles/dtos/reorder-roles.dto.js';
import { effectiveChannelPermissions } from '../../src/modules/roles/effective-channel-permissions.js';
import { ALL_PERMISSIONS } from '../../src/modules/roles/permissions.js';

test('hierarchy authorization distinguishes strict-lower roles, equal-level recipients and self-management', () => {
  const admin: RoleAuthority = {
    isOwner: false,
    isAdministrator: true,
    canManageRoles: false,
    grantablePermissions: [],
    userId: 'actor',
    membershipId: 'membership',
    highestPosition: 2,
  };
  const owner = {
    ...admin,
    isOwner: true,
    isAdministrator: false,
    membershipId: null,
    highestPosition: null,
  };
  assert.equal(highestRolePosition([]), null);
  assert.equal(highestRolePosition([{ position: 0 }, { position: 5 }, { position: 1 }]), 5);
  for (const level of [0, 1, 2, 3]) {
    assert.equal(canEditRole(admin, { position: level }), level < 2);
    assert.equal(canAssignRole(admin, { position: level }), level < 2);
    assert.equal(canEditRole(owner, { position: level }), true);
    assert.equal(canAssignRole(owner, { position: level }), true);
    const target = { id: 'target', userId: 'target-user', roles: [{ role: { position: level } }] };
    assert.equal(canManageMemberAssignments(admin, target, 'owner'), level <= 2);
    assert.equal(canManageMemberAssignments(owner, target, 'owner'), true);
  }
  const target = { id: 'target', userId: 'target-user', roles: [] };
  assert.equal(canManageMemberAssignments(admin, target, 'owner'), true);
  assert.equal(canManageMemberAssignments(admin, { ...target, userId: 'actor' }, 'owner'), false);
  assert.equal(canManageMemberAssignments(admin, { ...target, id: 'membership' }, 'owner'), false);
  assert.equal(canManageMemberAssignments(admin, { ...target, userId: 'owner' }, 'owner'), false);
  for (const invalid of [
    { ...admin, membershipId: null },
    { ...admin, highestPosition: null },
    { ...admin, isAdministrator: false },
  ]) {
    assert.equal(canEditRole(invalid, { position: 0 }), false);
    assert.equal(canAssignRole(invalid, { position: 0 }), false);
    assert.equal(canManageMemberAssignments(invalid, target, 'owner'), false);
    assert.equal(canReorderRoles(invalid, [], []), false);
  }
  const roles = [0, 1, 2, 3].map((position) => ({
    id: String(position),
    position,
    permissions: [],
  }));
  assert.equal(canReorderRoles(admin, roles, ['3', '2', '0', '1']), true);
  for (const order of [
    ['3', '1', '2', '0'],
    ['2', '3', '1', '0'],
    ['1', '2', '3', '0'],
  ])
    assert.equal(canReorderRoles(admin, roles, order), false);
  assert.equal(canReorderRoles(admin, roles, ['3', '2', '1', '0']), true);
  assert.equal(canReorderRoles(owner, roles, ['0', '1', '2', '3']), true);
});

test('reorder parser validates complete body shape and UUID uniqueness', () => {
  const id = randomUUID();
  assert.deepEqual(parseReorderRoles({ roleIds: [id.toUpperCase()] }), { roleIds: [id] });
  assert.deepEqual(parseReorderRoles({ roleIds: [] }), { roleIds: [] });
  for (const input of [
    null,
    [],
    {},
    { roleIds: 'a' },
    { roleIds: [1] },
    { roleIds: ['not-uuid'] },
    { roleIds: [id, id] },
    { roleIds: [id, id.toUpperCase()] },
    { roleIds: [], position: 1 },
  ])
    assert.throws(() => parseReorderRoles(input), BadRequestError);
});

test('first explicit highest override wins, INHERIT falls through, defaults and mention permissions remain base', () => {
  const basePermissions = ['VIEW_CHANNEL', 'SEND_MESSAGES', 'MENTION_EVERYONE'];
  for (const permission of [
    'VIEW_CHANNEL',
    'SEND_MESSAGES',
    'CONNECT_VOICE',
    'MENTION_ROLES',
    'MENTION_EVERYONE',
  ]) {
    for (const highestAllows of [true, false]) {
      const overrides = [
        {
          roleId: 'low',
          position: 1,
          allow: highestAllows ? [] : [permission],
          deny: highestAllows ? [permission] : [],
        },
        {
          roleId: 'high',
          position: 5,
          allow: highestAllows ? [permission] : [],
          deny: highestAllows ? [] : [permission],
        },
      ];
      const before = structuredClone(overrides);
      const calculate = (rows = overrides) =>
        effectiveChannelPermissions({
          isOwner: false,
          basePermissions,
          channelRolePermissions: rows,
        });
      assert.equal(calculate().includes(permission), highestAllows);
      assert.deepEqual(calculate(), calculate([...overrides].reverse()));
      assert.deepEqual(overrides, before);
      assert.equal(
        calculate([{ ...overrides[1]!, allow: [], deny: [] }, overrides[0]!]).includes(permission),
        !highestAllows,
      );
      for (const isOwner of [true, false])
        assert.deepEqual(
          effectiveChannelPermissions({
            isOwner,
            basePermissions: isOwner ? basePermissions : ['ADMINISTRATOR'],
            channelRolePermissions: overrides,
          }),
          ALL_PERMISSIONS,
        );
    }
  }
  assert.deepEqual(
    effectiveChannelPermissions({ isOwner: false, basePermissions, channelRolePermissions: [] }),
    [...basePermissions].sort(),
  );
  // Defensive tie-break for malformed in-memory inputs; SQL prevents equal positions.
  const tied = [
    { roleId: 'a', position: 1, allow: [], deny: ['SEND_MESSAGES'] },
    { roleId: 'b', position: 1, allow: ['SEND_MESSAGES'], deny: [] },
  ];
  const compute = (rows: typeof tied) =>
    effectiveChannelPermissions({ isOwner: false, basePermissions, channelRolePermissions: rows });
  assert.deepEqual(compute(tied), compute([...tied].reverse()));
  assert.equal(compute(tied).includes('SEND_MESSAGES'), false);
});
