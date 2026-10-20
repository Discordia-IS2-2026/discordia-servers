import assert from 'node:assert/strict';
import test from 'node:test';
import { effectivePermissions } from '../../src/modules/roles/effective-permissions.js';
import { ALL_PERMISSIONS, VALID_PERMISSIONS } from '../../src/modules/roles/permissions.js';

test('owner and administrator receive the entire current catalog', () => {
  assert.deepEqual([...ALL_PERMISSIONS], [...VALID_PERMISSIONS].sort());
  const owner = effectivePermissions({ isOwner: true, roles: [] });
  assert.deepEqual(owner, ALL_PERMISSIONS);
  const roles = [{ permissions: ['SEND_MESSAGES'] }, { permissions: ['ADMINISTRATOR'] }];
  assert.deepEqual(effectivePermissions({ isOwner: false, roles }), ALL_PERMISSIONS);
  owner.pop();
  assert.deepEqual(effectivePermissions({ isOwner: true, roles: [] }), ALL_PERMISSIONS);
});

test('members receive only the union of their roles, including sets without VIEW_CHANNEL', () => {
  assert.deepEqual(effectivePermissions({ isOwner: false, roles: [] }), []);
  assert.deepEqual(effectivePermissions({ isOwner: false, roles: [{ permissions: [] }] }), []);
  assert.deepEqual(
    effectivePermissions({ isOwner: false, roles: [{ permissions: ['SEND_MESSAGES'] }] }),
    ['SEND_MESSAGES'],
  );
  const roles = [
    { permissions: ['VIEW_CHANNEL', 'SEND_MESSAGES'] },
    { permissions: ['SEND_MESSAGES', 'CONNECT_VOICE'] },
  ];
  const before = structuredClone(roles);
  assert.deepEqual(effectivePermissions({ isOwner: false, roles }), [
    'CONNECT_VOICE',
    'SEND_MESSAGES',
    'VIEW_CHANNEL',
  ]);
  assert.deepEqual(roles, before);
});
