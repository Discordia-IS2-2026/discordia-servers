import assert from 'node:assert/strict';
import test from 'node:test';
import { ForbiddenError, NotFoundError } from '../../src/http/errors.js';
import { ChannelsService } from '../../src/modules/channels/channels.service.js';
import type { ChannelsRepository } from '../../src/modules/channels/channels.repository.js';

test('channel permission administration uses base ADMINISTRATOR and validates before any mutation', async () => {
  for (const action of [
    'getRolePermissions',
    'putRolePermissions',
    'deleteRolePermissions',
  ] as const) {
    for (const scenario of [
      'owner',
      'admin',
      'member',
      'no membership',
      'missing server',
      'missing channel',
      'foreign channel',
      'missing role',
      'foreign role',
    ]) {
      const calls: string[] = [];
      const repository = {
        transaction: async <T>(work: (tx: object) => Promise<T>) =>
          work({
            findServer: async () =>
              scenario === 'missing server'
                ? null
                : { ownerId: scenario === 'owner' ? 'actor' : 'owner' },
            findMembershipWithRoles: async (serverId: string, userId: string) => {
              assert.deepEqual([serverId, userId], ['server', 'actor']);
              return scenario === 'no membership'
                ? null
                : {
                    roles: [
                      {
                        role: {
                          permissions: scenario === 'member' ? ['VIEW_CHANNEL'] : ['ADMINISTRATOR'],
                        },
                      },
                    ],
                  };
            },
            findChannel: async () => {
              calls.push('channel');
              return scenario === 'missing channel'
                ? null
                : {
                    serverId: scenario === 'foreign channel' ? 'other' : 'server',
                    type: 'TEXT',
                    permissionsVersion: 0,
                  };
            },
            advancePermissionsVersion: async () => ({ count: 1 }),
            findRole: async () => {
              calls.push('role');
              return scenario === 'missing role'
                ? null
                : { serverId: scenario === 'foreign role' ? 'other' : 'server' };
            },
            findRolePermissionOverride: async () => {
              calls.push('read');
              return null;
            },
            putRolePermissionOverride: async (
              channelId: string,
              roleId: string,
              serverId: string,
              input: object,
            ) => {
              calls.push('write');
              assert.deepEqual([channelId, roleId, serverId], ['channel', 'role', 'server']);
              return input;
            },
            deleteRolePermissionOverride: async () => {
              calls.push('write');
            },
          }),
      } as unknown as ChannelsRepository;
      const service = new ChannelsService(repository);
      const promise =
        action === 'putRolePermissions'
          ? service[action]('server', 'channel', 'role', 'actor', { allow: [], deny: [] })
          : service[action]('server', 'channel', 'role', 'actor');
      if (!['owner', 'admin'].includes(scenario)) {
        await assert.rejects(
          promise,
          ['member', 'no membership'].includes(scenario) ? ForbiddenError : NotFoundError,
        );
        assert.equal(calls.includes('write'), false);
        assert.equal(calls.includes('read'), false);
        if (['member', 'no membership', 'missing server'].includes(scenario))
          assert.deepEqual(calls, []);
      } else {
        const result = await promise;
        assert.deepEqual(
          result,
          action === 'deleteRolePermissions'
            ? undefined
            : { channelId: 'channel', roleId: 'role', allow: [], deny: [] },
        );
      }
    }
  }
});
