import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { BadRequestError } from '../../src/http/errors.js';
import {
  parseBatchChannelPermissions,
  MAX_CHANNEL_PERMISSION_CHANGES,
} from '../../src/modules/channels/dtos/batch-channel-permissions.dto.js';
import { ChannelsService } from '../../src/modules/channels/channels.service.js';
import type { ChannelsRepository } from '../../src/modules/channels/channels.repository.js';

test('batch parser rejects ambiguous operations, malformed versions, duplicate roles and oversized batches', () => {
  const roleId = randomUUID();
  const change = { roleId, allow: [], deny: [] };
  for (const body of [
    null,
    [],
    {},
    ...[-1, 1.1, '0', null, 2147483648].map((expectedVersion) => ({
      expectedVersion,
      changes: [change],
    })),
    { expectedVersion: 0, changes: [] },
    { expectedVersion: 0, changes: 'bad' },
    { expectedVersion: 0, changes: [change, change] },
    { expectedVersion: 0, changes: [change, { ...change, roleId: roleId.toUpperCase() }] },
    { expectedVersion: 0, changes: [change], extra: true },
    ...[
      null,
      [],
      {},
      { ...change, roleId: 'bad' },
      { roleId, reset: false },
      { ...change, reset: true },
      { roleId, reset: true, extra: 1 },
      { roleId, allow: [] },
      { roleId, allow: 'VIEW_CHANNEL', deny: [] },
      { ...change, allow: ['unknown'] },
      { ...change, allow: ['VIEW_CHANNEL'], deny: ['VIEW_CHANNEL'] },
    ].map((value) => ({ expectedVersion: 0, changes: [value] })),
    {
      expectedVersion: 0,
      changes: Array.from({ length: MAX_CHANNEL_PERMISSION_CHANGES + 1 }, () => ({
        ...change,
        roleId: randomUUID(),
      })),
    },
  ])
    assert.throws(() => parseBatchChannelPermissions(body), BadRequestError);
  assert.deepEqual(
    parseBatchChannelPermissions({
      expectedVersion: 0,
      changes: [
        { roleId, allow: ['SEND_MESSAGES', 'VIEW_CHANNEL', 'SEND_MESSAGES'], deny: [] },
        { roleId: '00000000-0000-4000-8000-000000000000', reset: true },
      ],
    }).changes[0],
    { roleId, allow: ['SEND_MESSAGES', 'VIEW_CHANNEL'], deny: [] },
  );
  assert.equal(
    parseBatchChannelPermissions({
      expectedVersion: 2147483647,
      changes: Array.from({ length: MAX_CHANNEL_PERMISSION_CHANGES }, () => ({
        roleId: randomUUID(),
        reset: true,
      })),
    }).changes.length,
    MAX_CHANNEL_PERMISSION_CHANGES,
  );
});

test('batch validates authority, version, all roles and scopes before performing writes', async () => {
  for (const scenario of [
    'owner',
    'admin',
    'manage',
    'member',
    'outsider',
    'missing server',
    'foreign channel',
    'foreign role',
    'stale',
    'invalid scope',
    'cas conflict',
    'exhausted',
    'noop',
  ]) {
    const calls: string[] = [];
    const tx = {
      findServer: async () =>
        scenario === 'missing server'
          ? null
          : { ownerId: scenario === 'owner' ? 'actor' : 'owner' },
      findMembershipWithRoles: async () =>
        scenario === 'outsider'
          ? null
          : {
              roles: [
                {
                  role: {
                    permissions:
                      scenario === 'manage'
                        ? ['MANAGE_ROLES']
                        : scenario === 'member'
                          ? []
                          : ['ADMINISTRATOR'],
                  },
                },
              ],
            },
      findChannel: async () => ({
        serverId: scenario === 'foreign channel' ? 'other' : 'server',
        type: 'TEXT',
        permissionsVersion: scenario === 'exhausted' ? 2147483647 : 0,
      }),
      findRoles: async () => (scenario === 'foreign role' ? [] : [{ id: 'role' }]),
      findChannelRolePermissions: async () =>
        scenario === 'noop' ? [{ roleId: 'role', allow: [], deny: [] }] : [],
      advancePermissionsVersion: async () => {
        calls.push('version');
        return { count: scenario === 'cas conflict' ? 0 : 1 };
      },
      putRolePermissionOverride: async () => {
        calls.push('put');
      },
      deleteRolePermissionOverride: async () => {
        calls.push('delete');
      },
      listRolesWithChannelPermissions: async () => [],
    };
    const service = new ChannelsService({
      transaction: async (work: (tx: object) => unknown) => work(tx),
    } as unknown as ChannelsRepository);
    const operation = service.batchRolePermissions('server', 'channel', 'actor', {
      expectedVersion: scenario === 'stale' ? 1 : scenario === 'exhausted' ? 2147483647 : 0,
      changes: [
        { roleId: 'role', allow: scenario === 'invalid scope' ? ['CONNECT_VOICE'] : [], deny: [] },
      ],
    });
    if (['owner', 'admin', 'noop'].includes(scenario)) {
      assert.equal((await operation).version, scenario === 'noop' ? 0 : 1);
      assert.deepEqual(calls, scenario === 'noop' ? [] : ['version', 'put']);
    } else {
      const status = ['manage', 'member', 'outsider'].includes(scenario)
        ? 403
        : ['missing server', 'foreign channel', 'foreign role'].includes(scenario)
          ? 404
          : scenario === 'invalid scope'
            ? 400
            : 409;
      await assert.rejects(operation, (error: unknown) => {
        assert.equal((error as { status: number }).status, status);
        if (['stale', 'cas conflict'].includes(scenario))
          assert.equal((error as { code: string }).code, 'CHANNEL_PERMISSIONS_VERSION_CONFLICT');
        return true;
      });
      assert.deepEqual(calls, scenario === 'cas conflict' ? ['version'] : []);
    }
  }
});
