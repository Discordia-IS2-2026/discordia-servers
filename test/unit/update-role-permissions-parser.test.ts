import assert from 'node:assert/strict';
import test from 'node:test';
import { BadRequestError } from '../../src/http/errors.js';
import { parseUpdateRolePermissions } from '../../src/modules/roles/dtos/update-role-permissions.dto.js';
import { VALID_PERMISSIONS } from '../../src/modules/roles/permissions.js';

test('permissions parser accepts the catalog and empty sets and normalizes duplicates', () => {
  assert.deepEqual(parseUpdateRolePermissions({ permissions: [] }), { permissions: [] });
  assert.deepEqual(
    parseUpdateRolePermissions({ permissions: [...VALID_PERMISSIONS] }).permissions,
    [...VALID_PERMISSIONS].sort(),
  );
  const input = { permissions: ['SEND_MESSAGES', 'VIEW_CHANNEL', 'SEND_MESSAGES'] };
  assert.deepEqual(parseUpdateRolePermissions(input), {
    permissions: ['SEND_MESSAGES', 'VIEW_CHANNEL'],
  });
  assert.equal(input.permissions.length, 3);
});

test('permissions parser rejects malformed bodies and unknown or non-string permissions', () => {
  for (const body of [
    undefined,
    null,
    [],
    'permissions',
    {},
    { permissions: null },
    { permissions: {} },
    { permissions: 'ADMINISTRATOR' },
    { permissions: ['MANAGE_ROLES'] },
    { permissions: ['BAN_MEMBERS'] },
    { permissions: ['view_channel'] },
    { permissions: [' ADMINISTRATOR'] },
    { permissions: [1] },
    { permissions: [null] },
    { permissions: [false] },
    { permissions: [{}] },
    { permissions: ['VIEW_CHANNEL', 'UNKNOWN'] },
    { permissions: [], name: 'role' },
  ]) {
    assert.throws(() => parseUpdateRolePermissions(body), BadRequestError);
  }
});
