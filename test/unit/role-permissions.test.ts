import assert from 'node:assert/strict';
import test from 'node:test';
import { unionRolePermissions } from '../../src/modules/roles/role-permissions.js';

test('role permissions are a deterministic union without duplicates', () => {
  const roles = [
    { permissions: ['VIEW_CHANNEL', 'SEND_MESSAGES', 'SEND_MESSAGES'] },
    { permissions: ['SEND_MESSAGES', 'CONNECT_VOICE'] },
  ];
  const before = structuredClone(roles);
  assert.deepEqual(unionRolePermissions(roles), ['CONNECT_VOICE', 'SEND_MESSAGES', 'VIEW_CHANNEL']);
  assert.deepEqual(roles, before);
  assert.deepEqual(unionRolePermissions([]), []);
  assert.deepEqual(unionRolePermissions([{ permissions: [] }]), []);
  assert.deepEqual(unionRolePermissions(roles.slice(1)), ['CONNECT_VOICE', 'SEND_MESSAGES']);
});
