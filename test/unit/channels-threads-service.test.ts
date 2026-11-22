import assert from 'node:assert/strict';
import test from 'node:test';

import { ChannelsService } from '../../src/modules/channels/channels.service.js';
import type { ChannelsRepository } from '../../src/modules/channels/channels.repository.js';
import { ALL_PERMISSIONS } from '../../src/modules/roles/permissions.js';

const parent = {
  id: 'parent',
  serverId: 'server',
  name: 'general',
  type: 'TEXT' as const,
  topic: null,
  categoryId: null,
  position: 0,
  createdAt: new Date('2026-11-01T00:00:00.000Z'),
  parentChannelId: null,
  ownerId: null,
  archived: false,
  archivedAt: null,
  sourceMessageId: null,
};

const thread = {
  id: 'thread',
  serverId: 'server',
  name: 'Plan de lanzamiento',
  type: 'THREAD' as const,
  topic: null,
  categoryId: null,
  position: 0,
  createdAt: new Date('2026-11-02T00:00:00.000Z'),
  parentChannelId: 'parent',
  ownerId: 'owner',
  archived: false,
  archivedAt: null,
  sourceMessageId: 'message',
};

const repositoryFor = (
  overrides: Record<string, unknown> = {},
  outbox: { events: unknown[] } = { events: [] },
) =>
  ({
    transaction: async <T>(work: (tx: object, outbox: object) => Promise<T>) =>
      work(
        {
          findServer: async () => ({
            ownerId: 'owner',
            defaultPermissions: ['VIEW_CHANNEL', 'SEND_MESSAGES'],
            blockedWords: [],
            suspendedAt: null,
          }),
          findChannel: async (id: string) => (id === 'parent' ? parent : thread),
          findMembershipWithRoles: async () => null,
          findMemberTimeout: async () => null,
          findChannelRolePermissions: async () => [],
          listThreads: async () => [thread],
          createThread: async () => thread,
          updateThread: async () => thread,
          delete: async () => undefined,
          ...overrides,
        },
        {
          append: async (events: unknown[]) => {
            outbox.events.push(...events);
          },
        },
      ),
  }) as unknown as ChannelsRepository;

test('createThread stores the creator as owner and inherits the parent permissions', async () => {
  let created: unknown;
  const repository = repositoryFor({
    createThread: async (
      _serverId: string,
      input: {
        name: string;
        parentChannelId: string;
        ownerId: string;
        sourceMessageId: string | null;
      },
    ) => {
      created = input;
      return thread;
    },
  });

  const result = await new ChannelsService(repository).createThread('server', 'parent', 'owner', {
    name: 'Plan de lanzamiento',
    sourceMessageId: 'message',
  });

  assert.deepEqual(created, {
    name: 'Plan de lanzamiento',
    parentChannelId: 'parent',
    ownerId: 'owner',
    sourceMessageId: 'message',
  });
  assert.equal(result.type, 'THREAD');
  assert.equal(result.parentChannelId, 'parent');
  assert.equal(result.ownerId, 'owner');
  assert.deepEqual(result.effectivePermissions, [...ALL_PERMISSIONS]);
});

test('listThreads forwards includeArchived and maps every thread', async () => {
  let received: unknown;
  const repository = repositoryFor({
    listThreads: async (serverId: string, parentChannelId: string, includeArchived: boolean) => {
      received = { serverId, parentChannelId, includeArchived };
      return [thread, { ...thread, id: 'archived', archived: true }];
    },
  });

  const result = await new ChannelsService(repository).listThreads(
    'server',
    'parent',
    'owner',
    true,
  );

  assert.deepEqual(received, {
    serverId: 'server',
    parentChannelId: 'parent',
    includeArchived: true,
  });
  assert.deepEqual(
    result.map((item) => [item.id, item.archived]),
    [
      ['thread', false],
      ['archived', true],
    ],
  );
});

test('archived threads omit SEND_MESSAGES for members without administration', async () => {
  const repository = repositoryFor({
    findChannel: async () => ({ ...thread, archived: true, archivedAt: new Date() }),
    findMembershipWithRoles: async () => ({
      roles: [{ role: { id: 'role', permissions: ['VIEW_CHANNEL', 'SEND_MESSAGES'] } }],
    }),
  });

  const result = await new ChannelsService(repository).getThread('server', 'thread', 'member');

  assert.ok(result.effectivePermissions.includes('VIEW_CHANNEL'));
  assert.equal(result.effectivePermissions.includes('SEND_MESSAGES'), false);
  assert.equal(result.archived, true);
});

test('the thread owner keeps SEND_MESSAGES in an archived thread', async () => {
  const repository = repositoryFor({
    findChannel: async () => ({ ...thread, archived: true, archivedAt: new Date() }),
  });

  const result = await new ChannelsService(repository).getThread('server', 'thread', 'owner');

  assert.ok(result.effectivePermissions.includes('SEND_MESSAGES'));
});

test('updateThread archives with a timestamp and unarchives clearing it', async () => {
  const updates: unknown[] = [];
  const repository = repositoryFor({
    updateThread: async (_threadId: string, input: unknown) => {
      updates.push(input);
      return { ...thread, ...(input as object) };
    },
  });

  const service = new ChannelsService(repository);
  const archived = await service.updateThread('server', 'thread', 'owner', { archived: true });
  const unarchived = await service.updateThread('server', 'thread', 'owner', { archived: false });

  assert.equal(updates.length, 2);
  assert.equal(archived.archived, true);
  assert.equal(archived.archivedAt !== null, true);
  assert.deepEqual(updates[1], { archived: false, archivedAt: null });
  assert.equal(unarchived.archivedAt, null);
});

test('deleteThread removes the thread and publishes channel.deleted', async () => {
  const outbox = { events: [] as unknown[] };
  let deleted: string | undefined;
  const repository = repositoryFor(
    {
      delete: async (threadId: string) => {
        deleted = threadId;
      },
    },
    outbox,
  );

  await new ChannelsService(repository).deleteThread('server', 'thread', 'owner');

  assert.equal(deleted, 'thread');
  assert.equal(outbox.events.length, 1);
  assert.match(JSON.stringify(outbox.events[0]), /channel\.deleted/);
});
