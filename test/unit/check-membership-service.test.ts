import assert from 'node:assert/strict';
import test from 'node:test';
import { NotFoundError } from '../../src/http/errors.js';
import { ChannelsService } from '../../src/modules/channels/channels.service.js';
import type { ChannelsRepository } from '../../src/modules/channels/channels.repository.js';
import { ALL_PERMISSIONS } from '../../src/modules/roles/permissions.js';

test('check-membership never grants server defaults to a non-member', async () => {
  const repository = {
    transaction: async <T>(work: (tx: object) => Promise<T>) =>
      work({
        findChannel: async () => ({ serverId: 'server', type: 'TEXT' }),
        findServer: async () => ({
          ownerId: 'owner',
          defaultPermissions: ['VIEW_CHANNEL', 'SEND_MESSAGES'],
          blockedWords: ['spoiler'],
        }),
        findMembershipWithRoles: async () => null,
        findMemberTimeout: async () => null,
        findChannelRolePermissions: async () => {
          throw new Error('channel overrides must not be read without membership');
        },
      }),
  } as unknown as ChannelsRepository;

  assert.deepEqual(
    await new ChannelsService(repository).checkMembership({
      channelId: 'channel',
      userId: 'outsider',
    }),
    {
      allowed: false,
      serverId: 'server',
      channelType: 'TEXT',
      permissions: [],
      blockedWords: [],
    },
  );
});

test('check-membership loads the channel server and scoped member roles in one transaction', async () => {
  for (const scenario of [
    'owner',
    'member',
    'no membership',
    'missing channel',
    'missing server',
  ]) {
    const calls: string[] = [];
    const repository = {
      transaction: async <T>(work: (tx: object) => Promise<T>) => {
        calls.push('transaction');
        return work({
          findChannel: async (id: string) => {
            calls.push('channel');
            assert.equal(id, 'channel');
            return scenario === 'missing channel' ? null : { serverId: 'server', type: 'VOICE' };
          },
          findServer: async (id: string) => {
            calls.push('server');
            assert.equal(id, 'server');
            return scenario === 'missing server'
              ? null
              : { ownerId: 'owner', blockedWords: ['spoiler'] };
          },
          findMembershipWithRoles: async (serverId: string, userId: string) => {
            calls.push('member roles');
            assert.deepEqual([serverId, userId], ['server', 'member']);
            return scenario === 'no membership'
              ? null
              : { roles: [{ role: { id: 'role', permissions: ['SEND_MESSAGES'] } }] };
          },
          findMemberTimeout: async () => null,
          findChannelRolePermissions: async (
            channelId: string,
            serverId: string,
            roleIds: string[],
          ) => {
            assert.deepEqual([channelId, serverId, roleIds], ['channel', 'server', ['role']]);
            return [];
          },
        });
      },
    } as unknown as ChannelsRepository;
    const promise = new ChannelsService(repository).checkMembership({
      channelId: 'channel',
      userId: scenario === 'owner' ? 'owner' : 'member',
    });
    if (scenario.startsWith('missing')) {
      await assert.rejects(promise, NotFoundError);
      assert.deepEqual(
        calls,
        scenario === 'missing channel'
          ? ['transaction', 'channel']
          : ['transaction', 'channel', 'server'],
      );
    } else {
      assert.deepEqual(await promise, {
        serverId: 'server',
        channelType: 'VOICE',
        allowed: scenario === 'owner',
        permissions:
          scenario === 'owner'
            ? [...ALL_PERMISSIONS]
            : scenario === 'member'
              ? ['SEND_MESSAGES']
              : [],
        // Solo quien ve el canal (VIEW_CHANNEL) recibe la lista de palabras prohibidas.
        blockedWords: scenario === 'owner' ? ['spoiler'] : [],
      });
      assert.deepEqual(
        calls,
        scenario === 'owner'
          ? ['transaction', 'channel', 'server']
          : ['transaction', 'channel', 'server', 'member roles'],
      );
    }
  }
});
