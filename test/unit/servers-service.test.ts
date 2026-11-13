import assert from 'node:assert/strict';
import test from 'node:test';
import type { DomainEvent } from '../../src/modules/outbox/domain-event.js';
import type { ServersRepository } from '../../src/modules/servers/servers.repository.js';
import { ServersService } from '../../src/modules/servers/servers.service.js';

const ownerId = '22222222-2222-4222-8222-222222222222';
const serverId = '11111111-1111-4111-8111-111111111111';
const membershipId = '33333333-3333-4333-8333-333333333333';
const createdAt = new Date('2026-09-17T12:00:00.000Z');
const joinedAt = new Date('2026-09-17T12:00:01.000Z');

const fixture = (failure?: 'server' | 'membership' | 'channels' | 'outbox') => {
  const calls: string[] = [];
  const events: DomainEvent[] = [];
  const transactionRepository = {
    createServer: async (name: string, receivedOwnerId: string, iconUrl: string | null) => {
      calls.push('server');
      if (failure === 'server') throw new Error('server failed');
      return {
        id: serverId,
        name,
        iconUrl,
        bannerUrl: null,
        ownerId: receivedOwnerId,
        createdAt,
        updatedAt: createdAt,
      };
    },
    createMembership: async (receivedServerId: string, userId: string) => {
      calls.push('membership');
      if (failure === 'membership') throw new Error('membership failed');
      return { id: membershipId, serverId: receivedServerId, userId, joinedAt };
    },
    createChannels: async () => {
      calls.push('channels');
      if (failure === 'channels') throw new Error('channels failed');
      return { count: 2 };
    },
  };
  const outbox = {
    append: async (receivedEvents: readonly DomainEvent[]) => {
      calls.push('outbox');
      if (failure === 'outbox') throw new Error('outbox failed');
      events.push(...receivedEvents);
    },
  };
  const repository = {
    listForUser: async () => [],
    transaction: async <T>(
      work: (
        repository: typeof transactionRepository,
        eventRepository: typeof outbox,
      ) => Promise<T>,
    ) => {
      calls.push('transaction');
      return work(transactionRepository, outbox);
    },
  } as unknown as ServersRepository;

  return { service: new ServersService(repository), calls, events, transactionRepository };
};

test('ServersService returns only the persisted server projection', async () => {
  const calls: string[] = [];
  const repository = {
    listForUser: async (userId: string) => {
      calls.push(userId);
      return [
        {
          server: {
            id: serverId,
            name: 'Engineering',
            iconUrl: null,
            ownerId,
            suspendedAt: null,
          },
        },
        {
          server: {
            id: '11111111-1111-4111-8111-222222222222',
            name: 'Community',
            iconUrl: 'https://media.discordia.test/community.png',
            ownerId: '22222222-2222-4222-8222-999999999999',
            suspendedAt: new Date('2026-10-16T12:00:00.000Z'),
          },
        },
      ];
    },
  } as unknown as ServersRepository;

  assert.deepEqual(await new ServersService(repository).listForUser(ownerId), {
    data: [
      { id: serverId, name: 'Engineering', iconUrl: null, ownerId, status: 'active' },
      {
        id: '11111111-1111-4111-8111-222222222222',
        name: 'Community',
        iconUrl: 'https://media.discordia.test/community.png',
        ownerId: '22222222-2222-4222-8222-999999999999',
        status: 'suspended',
      },
    ],
  });
  assert.deepEqual(calls, [ownerId]);
});

test('ServersService returns an empty data envelope for a user without memberships', async () => {
  const repository = { listForUser: async () => [] } as unknown as ServersRepository;
  assert.deepEqual(await new ServersService(repository).listForUser(ownerId), { data: [] });
});

test('ServersService creates the aggregate and exact initial events', async () => {
  const { service, calls, events, transactionRepository } = fixture();
  let channelArguments: unknown;
  transactionRepository.createChannels = async (...args: unknown[]) => {
    calls.push('channels');
    channelArguments = args;
    return { count: 2 };
  };

  const response = await service.create(ownerId, {
    name: 'Engineering',
    iconUrl: 'https://media.discordia.test/icon.png',
  });

  assert.deepEqual(calls, ['transaction', 'server', 'membership', 'channels', 'outbox']);
  assert.deepEqual(channelArguments, [
    serverId,
    [
      { name: 'general', type: 'TEXT', position: 0, categoryId: null },
      { name: 'general-voice', type: 'VOICE', position: 1, categoryId: null },
    ],
  ]);
  assert.deepEqual(response, {
    id: serverId,
    name: 'Engineering',
    iconUrl: 'https://media.discordia.test/icon.png',
    bannerUrl: null,
    ownerId,
    createdAt: createdAt.toISOString(),
    updatedAt: createdAt.toISOString(),
  });
  assert.equal(events.length, 2);
  assert.deepEqual(
    events.map(({ type, occurredAt, payload }) => ({ type, occurredAt, payload })),
    [
      {
        type: 'server.created',
        occurredAt: createdAt,
        payload: {
          serverId,
          name: 'Engineering',
          iconUrl: 'https://media.discordia.test/icon.png',
          ownerId,
          createdAt: createdAt.toISOString(),
        },
      },
      {
        type: 'membership.added',
        occurredAt: joinedAt,
        payload: {
          membershipId,
          serverId,
          userId: ownerId,
          joinedAt: joinedAt.toISOString(),
        },
      },
    ],
  );
  assert.equal(new Set(events.map((event) => event.eventId)).size, 2);
  for (const event of events) assert.match(event.eventId, /^[0-9a-f-]{36}$/);
});

test('ServersService stops at the failing write and never runs later effects', async (t) => {
  for (const [failure, expected] of [
    ['server', ['transaction', 'server']],
    ['membership', ['transaction', 'server', 'membership']],
    ['channels', ['transaction', 'server', 'membership', 'channels']],
    ['outbox', ['transaction', 'server', 'membership', 'channels', 'outbox']],
  ] as const) {
    await t.test(failure, async () => {
      const { service, calls, events } = fixture(failure);
      await assert.rejects(service.create(ownerId, { name: 'Failure case' }));
      assert.deepEqual(calls, expected);
      assert.deepEqual(events, []);
    });
  }
});
