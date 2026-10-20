import assert from 'node:assert/strict';
import test from 'node:test';
import { BadRequestError } from '../../src/http/errors.js';
import { parseChannelRolePermissions } from '../../src/modules/channels/dtos/channel-role-permissions.dto.js';
import { effectiveChannelPermissions } from '../../src/modules/roles/effective-channel-permissions.js';
import { ALL_PERMISSIONS } from '../../src/modules/roles/permissions.js';

test('channel permissions use the highest explicit rule, independent of query order', () => {
  const basePermissions = ['VIEW_CHANNEL', 'SEND_MESSAGES'];
  const calculate = (
    overrides: { roleId: string; position: number; allow: string[]; deny: string[] }[],
  ) =>
    effectiveChannelPermissions({
      isOwner: false,
      basePermissions,
      channelRolePermissions: overrides,
    });
  assert.deepEqual(calculate([]), ['SEND_MESSAGES', 'VIEW_CHANNEL']);
  assert.deepEqual(calculate([{ roleId: 'a', position: 0, allow: [], deny: ['SEND_MESSAGES'] }]), [
    'VIEW_CHANNEL',
  ]);
  assert.deepEqual(calculate([{ roleId: 'a', position: 0, allow: ['CONNECT_VOICE'], deny: [] }]), [
    'CONNECT_VOICE',
    'SEND_MESSAGES',
    'VIEW_CHANNEL',
  ]);
  const overrides = [
    { roleId: 'a', position: 2, deny: ['SEND_MESSAGES'], allow: ['CONNECT_VOICE'] },
    { roleId: 'b', position: 1, deny: ['VIEW_CHANNEL'], allow: ['SEND_MESSAGES'] },
  ];
  const before = structuredClone(overrides);
  assert.deepEqual(calculate(overrides), ['CONNECT_VOICE']);
  assert.deepEqual(calculate([...overrides].reverse()), calculate(overrides));
  assert.deepEqual(overrides, before);
  assert.deepEqual(basePermissions, ['VIEW_CHANNEL', 'SEND_MESSAGES']);
  assert.deepEqual(
    calculate([
      { roleId: 'a', position: 2, allow: [], deny: ['SEND_MESSAGES'] },
      { roleId: 'b', position: 1, allow: [], deny: ['VIEW_CHANNEL', 'SEND_MESSAGES'] },
    ]),
    [],
  );
  assert.deepEqual(
    effectiveChannelPermissions({
      isOwner: false,
      basePermissions: [],
      channelRolePermissions: [],
    }),
    [],
  );
  assert.deepEqual(
    effectiveChannelPermissions({
      isOwner: false,
      basePermissions: [],
      channelRolePermissions: [{ roleId: 'a', position: 0, allow: ['VIEW_CHANNEL'], deny: [] }],
    }),
    ['VIEW_CHANNEL'],
  );
});

test('only owner or base ADMINISTRATOR bypass channel overrides', () => {
  const denyAll = [
    {
      roleId: 'a',
      position: 0,
      allow: [],
      deny: ['VIEW_CHANNEL', 'SEND_MESSAGES', 'MENTION_ROLES', 'MENTION_EVERYONE'],
    },
  ];
  for (const isOwner of [true, false]) {
    assert.deepEqual(
      effectiveChannelPermissions({
        isOwner,
        basePermissions: isOwner ? [] : ['ADMINISTRATOR'],
        channelRolePermissions: denyAll,
      }),
      ALL_PERMISSIONS,
    );
  }
});

test('channel permission parser validates catalog, normalizes duplicates and rejects overlap', () => {
  assert.deepEqual(
    parseChannelRolePermissions({
      allow: ['SEND_MESSAGES', 'VIEW_CHANNEL', 'SEND_MESSAGES'],
      deny: [],
    }),
    { allow: ['SEND_MESSAGES', 'VIEW_CHANNEL'], deny: [] },
  );
  assert.deepEqual(parseChannelRolePermissions({ allow: [], deny: [] }), { allow: [], deny: [] });
  for (const body of [
    null,
    [],
    {},
    { allow: [] },
    { allow: [], deny: null },
    { allow: 'VIEW_CHANNEL', deny: [] },
    { allow: ['UNKNOWN'], deny: [] },
    { allow: [], deny: [1] },
    { allow: [], deny: ['MANAGE_CHANNELS'] },
    { allow: ['VIEW_CHANNEL'], deny: ['VIEW_CHANNEL'] },
    { allow: [], deny: [], roleId: 'role' },
  ])
    assert.throws(() => parseChannelRolePermissions(body), BadRequestError);
});
