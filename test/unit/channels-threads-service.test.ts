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
  resolved: false,
  resolvedAt: null,
  acceptedMessageId: null,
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
  resolved: false,
  resolvedAt: null,
  acceptedMessageId: null,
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
          listThreadRenames: async () => [],
          createThreadRename: async () => undefined,
          listThreadResolutionEvents: async () => [],
          createThreadResolutionEvents: async () => undefined,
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

test('createThread notifies the server clients so they show the new thread', async () => {
  const outbox = { events: [] as unknown[] };
  const repository = repositoryFor({}, outbox);

  await new ChannelsService(repository).createThread('server', 'parent', 'owner', {
    name: 'Plan de lanzamiento',
    sourceMessageId: null,
  });

  assert.equal(outbox.events.length, 1);
  assert.match(JSON.stringify(outbox.events[0]), /server\.order\.updated/);
});

test('renaming a thread records who changed the name and returns the history', async () => {
  const outbox = { events: [] as unknown[] };
  const renames: unknown[] = [];
  const renamedAt = new Date('2026-11-03T00:00:00.000Z');
  const repository = repositoryFor(
    {
      createThreadRename: async (input: unknown) => {
        renames.push(input);
      },
      updateThread: async (_threadId: string, input: { name?: string }) => ({
        ...thread,
        ...input,
        threadRenames: [
          {
            id: 'rename',
            threadId: 'thread',
            actorId: 'owner',
            name: 'Lanzamiento',
            createdAt: renamedAt,
          },
        ],
      }),
    },
    outbox,
  );

  const result = await new ChannelsService(repository).updateThread('server', 'thread', 'owner', {
    name: 'Lanzamiento',
  });

  assert.deepEqual(renames, [{ threadId: 'thread', actorId: 'owner', name: 'Lanzamiento' }]);
  assert.equal(result.name, 'Lanzamiento');
  assert.deepEqual(result.renames, [
    { id: 'rename', actorId: 'owner', name: 'Lanzamiento', createdAt: renamedAt.toISOString() },
  ]);
  assert.equal(outbox.events.length, 1);
});

test('keeping the same name does not record a rename', async () => {
  const renames: unknown[] = [];
  const repository = repositoryFor({
    createThreadRename: async (input: unknown) => {
      renames.push(input);
    },
  });

  await new ChannelsService(repository).updateThread('server', 'thread', 'owner', {
    name: thread.name,
  });

  assert.deepEqual(renames, []);
});

test('only the thread owner can rename a thread', async () => {
  const repository = repositoryFor({
    findMembershipWithRoles: async () => ({
      roles: [{ role: { id: 'role', permissions: ['VIEW_CHANNEL', 'SEND_MESSAGES'] } }],
    }),
  });

  await assert.rejects(
    new ChannelsService(repository).updateThread('server', 'thread', 'member', { name: 'Otro' }),
    { name: 'ForbiddenError' },
  );
});

test('neither the server owner nor an administrator can rename or archive a thread they did not start', async () => {
  const started = { ...thread, ownerId: 'creator' };
  let updated = false;
  const repository = repositoryFor({
    findChannel: async (id: string) => (id === 'parent' ? parent : started),
    findMembershipWithRoles: async () => ({
      roles: [{ role: { id: 'role', permissions: ['ADMINISTRATOR'] } }],
    }),
    updateThread: async () => {
      updated = true;
      return started;
    },
  });
  const service = new ChannelsService(repository);

  for (const actor of ['owner', 'admin'])
    for (const input of [{ name: 'Otro' }, { archived: true }])
      await assert.rejects(service.updateThread('server', 'thread', actor, input), {
        name: 'ForbiddenError',
      });
  assert.equal(updated, false);
});

test('the member who started a thread can rename and archive it', async () => {
  const started = { ...thread, ownerId: 'creator' };
  const repository = repositoryFor({
    findChannel: async (id: string) => (id === 'parent' ? parent : started),
    findMembershipWithRoles: async () => ({
      roles: [{ role: { id: 'role', permissions: ['VIEW_CHANNEL', 'SEND_MESSAGES'] } }],
    }),
    updateThread: async (_threadId: string, input: object) => ({ ...started, ...input }),
  });
  const service = new ChannelsService(repository);

  const renamed = await service.updateThread('server', 'thread', 'creator', { name: 'Nuevo' });
  const archived = await service.updateThread('server', 'thread', 'creator', { archived: true });

  assert.equal(renamed.name, 'Nuevo');
  assert.equal(archived.archived, true);
});

const ANSWER_ID = '11111111-1111-4111-8111-111111111111';

const recordingRepository = (current: object = thread) => {
  const updates: Record<string, unknown>[] = [];
  const events: Record<string, unknown>[] = [];
  const repository = repositoryFor({
    createThreadResolutionEvents: async (input: Record<string, unknown>[]) => {
      events.push(...input);
    },
    findChannel: async (id: string) => (id === 'parent' ? parent : current),
    updateThread: async (_threadId: string, input: Record<string, unknown>) => {
      updates.push(input);
      return { ...current, ...input };
    },
  });
  return { repository, updates, events };
};

test('accepting an answer resolves the thread and highlights the message', async () => {
  const { repository, updates } = recordingRepository();

  const result = await new ChannelsService(repository).updateThread('server', 'thread', 'owner', {
    acceptedMessageId: ANSWER_ID,
  });

  assert.equal(updates[0]?.resolved, true);
  assert.ok(updates[0]?.resolvedAt instanceof Date);
  assert.equal(result.resolved, true);
  assert.equal(result.acceptedMessageId, ANSWER_ID);
  assert.equal(typeof result.resolvedAt, 'string');
});

test('reopening a thread clears the accepted answer', async () => {
  const { repository, updates } = recordingRepository({
    ...thread,
    resolved: true,
    resolvedAt: new Date('2026-11-03T00:00:00.000Z'),
    acceptedMessageId: ANSWER_ID,
  });

  const result = await new ChannelsService(repository).updateThread('server', 'thread', 'owner', {
    resolved: false,
  });

  assert.deepEqual(updates[0], { resolved: false, resolvedAt: null, acceptedMessageId: null });
  assert.equal(result.resolved, false);
  assert.equal(result.acceptedMessageId, null);
  assert.equal(result.resolvedAt, null);
});

test('changing or removing the accepted answer keeps the thread resolved since the same date', async () => {
  const resolvedAt = new Date('2026-11-03T00:00:00.000Z');
  const { repository, updates } = recordingRepository({
    ...thread,
    resolved: true,
    resolvedAt,
    acceptedMessageId: ANSWER_ID,
  });
  const service = new ChannelsService(repository);

  await service.updateThread('server', 'thread', 'owner', {
    acceptedMessageId: '22222222-2222-4222-8222-222222222222',
  });
  await service.updateThread('server', 'thread', 'owner', { acceptedMessageId: null });

  assert.equal(updates[0]?.resolvedAt, resolvedAt);
  assert.deepEqual(updates[1], { acceptedMessageId: null });
});

test('only the thread owner can resolve it or accept an answer', async () => {
  const { repository, updates } = recordingRepository();
  const service = new ChannelsService(repository);

  await assert.rejects(
    service.updateThread('server', 'thread', 'member', { resolved: true }),
    /only the member who started the thread/,
  );
  await assert.rejects(
    service.updateThread('server', 'thread', 'member', { acceptedMessageId: ANSWER_ID }),
    /only the member who started the thread/,
  );
  assert.equal(updates.length, 0);
});

const resolvedThread = {
  ...thread,
  resolved: true,
  resolvedAt: new Date('2026-11-03T00:00:00.000Z'),
  acceptedMessageId: ANSWER_ID,
};

test('resolution changes are recorded as system notices inside the thread', async () => {
  const cases: [object, Parameters<ChannelsService['updateThread']>[3], unknown[]][] = [
    [thread, { resolved: true }, [{ kind: 'RESOLVED', messageId: null }]],
    [thread, { acceptedMessageId: ANSWER_ID }, [{ kind: 'ANSWER_ACCEPTED', messageId: ANSWER_ID }]],
    [
      resolvedThread,
      { acceptedMessageId: '22222222-2222-4222-8222-222222222222' },
      [{ kind: 'ANSWER_ACCEPTED', messageId: '22222222-2222-4222-8222-222222222222' }],
    ],
    [resolvedThread, { resolved: false }, [{ kind: 'REOPENED', messageId: null }]],
    [resolvedThread, { acceptedMessageId: null }, []],
    [resolvedThread, { acceptedMessageId: ANSWER_ID }, []],
    [resolvedThread, { resolved: true }, []],
    [thread, { resolved: false }, []],
    [thread, { name: 'Otro nombre' }, []],
  ];
  for (const [current, input, expected] of cases) {
    const { repository, events } = recordingRepository(current);
    await new ChannelsService(repository).updateThread('server', 'thread', 'owner', input);
    assert.deepEqual(
      events,
      (expected as object[]).map((event) => ({ ...event, threadId: 'thread', actorId: 'owner' })),
      JSON.stringify(input),
    );
  }
});

test('getThread returns the resolution history in order', async () => {
  const createdAt = new Date('2026-11-04T00:00:00.000Z');
  const repository = repositoryFor({
    listThreadResolutionEvents: async () => [
      {
        id: 'e1',
        threadId: 'thread',
        actorId: 'owner',
        kind: 'RESOLVED',
        messageId: null,
        createdAt,
      },
    ],
  });

  const result = await new ChannelsService(repository).getThread('server', 'thread', 'owner');

  assert.deepEqual(result.resolutionEvents, [
    {
      id: 'e1',
      actorId: 'owner',
      kind: 'RESOLVED',
      messageId: null,
      createdAt: createdAt.toISOString(),
    },
  ]);
});

test('check-membership of a thread reports its parent channel; a normal channel does not', async () => {
  const service = new ChannelsService(repositoryFor());
  const inThread = await service.checkMembership({ channelId: 'thread', userId: 'owner' });
  assert.equal(inThread.channelType, 'THREAD');
  assert.equal(inThread.parentChannelId, 'parent');

  const inParent = await service.checkMembership({ channelId: 'parent', userId: 'owner' });
  assert.equal(inParent.channelType, 'TEXT');
  assert.equal('parentChannelId' in inParent, false);

  // Sin acceso también lo trae: es una consulta interna y no revela el contenido.
  const outsider = await service.checkMembership({ channelId: 'thread', userId: 'outsider' });
  assert.equal(outsider.allowed, false);
});
