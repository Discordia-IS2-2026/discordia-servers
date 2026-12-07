import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChannelsRepository } from '../../src/modules/channels/channels.repository.js';
import { ChannelsService } from '../../src/modules/channels/channels.service.js';
import type { MembershipsRepository } from '../../src/modules/memberships/memberships.repository.js';
import { MembershipsService } from '../../src/modules/memberships/memberships.service.js';
import {
  MEMBER_TIMEOUT_REVOKED_PERMISSIONS,
  activeTimeoutUntil,
  isMemberTimeoutDuration,
  withoutTimedOutPermissions,
} from '../../src/modules/timeouts/member-timeout.js';
import type { TimeoutsRepository } from '../../src/modules/timeouts/timeouts.repository.js';
import { MemberTimeoutsService } from '../../src/modules/timeouts/timeouts.service.js';

const SERVER = 'server';
const OWNER = 'owner';
const ADMIN = 'admin';
const MEMBER = 'member';
const MEMBERSHIP = 'membership-member';
const DEFAULTS = ['VIEW_CHANNEL', 'SEND_MESSAGES', 'CONNECT_VOICE', 'MENTION_ROLES'];

/** Reloj controlado: el vencimiento se simula moviendo `now`, sin esperas reales. */
const clock = (start: string) => {
  let now = new Date(start);
  return {
    now: () => new Date(now),
    advance: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
  };
};

const world = (time: ReturnType<typeof clock>) => {
  const timeouts = new Map<string, Date>();
  const memberRoles: Record<string, { id: string; position: number; permissions: string[] }[]> = {
    [ADMIN]: [{ id: 'admin-role', position: 1, permissions: ['ADMINISTRATOR'] }],
    [MEMBER]: [],
  };
  const channelsRepository = {
    transaction: async <T>(work: (tx: object) => Promise<T>) =>
      work({
        findChannel: async (id: string) => ({ id, serverId: SERVER, type: 'TEXT' }),
        findServer: async () => ({
          id: SERVER,
          ownerId: OWNER,
          defaultPermissions: DEFAULTS,
          suspendedAt: null,
          blockedWords: [],
        }),
        findMembershipWithRoles: async (_serverId: string, userId: string) =>
          memberRoles[userId] ? { roles: memberRoles[userId].map((role) => ({ role })) } : null,
        findChannelRolePermissions: async () => [],
        findServerChannelRolePermissions: async () => [],
        findMemberTimeout: async (_serverId: string, userId: string) => {
          const until = timeouts.get(userId);
          return until ? { until } : null;
        },
        list: async () => [
          {
            id: 'channel',
            serverId: SERVER,
            name: 'general',
            type: 'TEXT',
            topic: null,
            categoryId: null,
            position: 0,
            createdAt: new Date('2026-11-01T00:00:00.000Z'),
            permissionsVersion: 0,
          },
        ],
      }),
  } as unknown as ChannelsRepository;
  const timeoutsRepository = {
    transaction: async <T>(work: (tx: object, outbox: object) => Promise<T>) =>
      work(
        {
          findServer: async () => ({ id: SERVER, ownerId: OWNER, suspendedAt: null }),
          findMembershipById: async (_serverId: string, membershipId: string) =>
            membershipId === MEMBERSHIP ? { id: MEMBERSHIP, userId: MEMBER } : null,
          findMemberRoles: async (_serverId: string, userId: string) =>
            userId === OWNER ? [] : (memberRoles[userId] ?? null),
          findTimeout: async (_serverId: string, userId: string) => {
            const until = timeouts.get(userId);
            return until ? { until } : null;
          },
          upsertTimeout: async ({ userId, until }: { userId: string; until: Date }) => {
            timeouts.set(userId, until);
            return { until };
          },
          deleteTimeout: async (_serverId: string, userId: string) => ({
            count: timeouts.delete(userId) ? 1 : 0,
          }),
        },
        { append: async () => undefined, appendScheduled: async () => undefined },
      ),
  } as unknown as TimeoutsRepository;
  return {
    timeouts,
    channels: new ChannelsService(channelsRepository, time.now),
    moderation: new MemberTimeoutsService(timeoutsRepository, undefined, time.now),
  };
};

test('helpers: duration whitelist, active comparison and revoked permissions', () => {
  for (const value of [60, 300, 600, 3600, 86400, 604800])
    assert.ok(isMemberTimeoutDuration(value));
  for (const value of [0, 1, 59, 61, 120, 2419200, '60', null, undefined, 60.5])
    assert.equal(isMemberTimeoutDuration(value), false);

  const now = new Date('2026-11-14T12:00:00.000Z');
  assert.equal(activeTimeoutUntil(null, now), null);
  assert.equal(activeTimeoutUntil({ until: new Date(now.getTime() - 1) }, now), null);
  // Justo en until ya no está aislado: "aislado mientras now < until".
  assert.equal(activeTimeoutUntil({ until: now }, now), null);
  const future = new Date(now.getTime() + 1);
  assert.equal(activeTimeoutUntil({ until: future }, now), future);

  assert.deepEqual([...MEMBER_TIMEOUT_REVOKED_PERMISSIONS].sort(), [
    'MENTION_EVERYONE',
    'MENTION_ROLES',
    'PIN_MESSAGES',
    'SEND_MESSAGES',
  ]);
  assert.deepEqual(
    withoutTimedOutPermissions(
      ['CONNECT_VOICE', 'MENTION_EVERYONE', 'MENTION_ROLES', 'SEND_MESSAGES', 'VIEW_CHANNEL'],
      future,
    ),
    ['CONNECT_VOICE', 'VIEW_CHANNEL'],
  );
  assert.deepEqual(withoutTimedOutPermissions(['SEND_MESSAGES'], null), ['SEND_MESSAGES']);
});

test('check-membership drops SEND_MESSAGES while timed out and restores it at until (CA1, CA2)', async () => {
  const time = clock('2026-11-14T12:00:00.000Z');
  const { channels, moderation } = world(time);
  const check = () => channels.checkMembership({ channelId: 'channel', userId: MEMBER });

  assert.deepEqual(await check(), {
    allowed: true,
    serverId: SERVER,
    channelType: 'TEXT',
    blockedWords: [],
    permissions: [...DEFAULTS].sort(),
  });

  const { until } = await moderation.set(SERVER, OWNER, MEMBERSHIP, {
    durationSeconds: 60,
    reason: null,
  });
  assert.equal(until, '2026-11-14T12:01:00.000Z');
  assert.deepEqual(await check(), {
    allowed: true,
    serverId: SERVER,
    channelType: 'TEXT',
    blockedWords: [],
    permissions: ['CONNECT_VOICE', 'VIEW_CHANNEL'],
    timedOutUntil: until,
  });
  const [channel] = await channels.list(SERVER, MEMBER);
  assert.deepEqual(channel!.effectivePermissions, ['CONNECT_VOICE', 'VIEW_CHANNEL']);

  time.advance(59_999);
  assert.equal((await check()).permissions.includes('SEND_MESSAGES'), false);

  // CA2: cumplido el plazo vuelve todo, sin job ni intervención (la fila sigue ahí).
  time.advance(1);
  assert.deepEqual(await check(), {
    allowed: true,
    serverId: SERVER,
    channelType: 'TEXT',
    blockedWords: [],
    permissions: [...DEFAULTS].sort(),
  });
  const [restored] = await channels.list(SERVER, MEMBER);
  assert.ok(restored!.effectivePermissions.includes('SEND_MESSAGES'));
});

test('lifting restores permissions immediately and re-timing out replaces until (CA3)', async () => {
  const time = clock('2026-11-14T12:00:00.000Z');
  const { channels, moderation, timeouts } = world(time);
  const check = () => channels.checkMembership({ channelId: 'channel', userId: MEMBER });

  await moderation.set(SERVER, OWNER, MEMBERSHIP, { durationSeconds: 3600, reason: null });
  const { until } = await moderation.set(SERVER, OWNER, MEMBERSHIP, {
    durationSeconds: 300,
    reason: null,
  });
  assert.equal(until, '2026-11-14T12:05:00.000Z');
  assert.equal((await check()).timedOutUntil, until);

  time.advance(1000);
  await moderation.lift(SERVER, OWNER, MEMBERSHIP);
  assert.equal(timeouts.size, 0);
  const lifted = await check();
  assert.ok(lifted.permissions.includes('SEND_MESSAGES'));
  assert.equal('timedOutUntil' in lifted, false);
});

test('the owner is never timed out, even with a stale row; an ADMINISTRATOR row still applies', async () => {
  const time = clock('2026-11-14T12:00:00.000Z');
  const { channels, timeouts } = world(time);
  const later = new Date('2026-11-14T13:00:00.000Z');
  timeouts.set(OWNER, later);
  timeouts.set(ADMIN, later);

  const owner = await channels.checkMembership({ channelId: 'channel', userId: OWNER });
  assert.ok(owner.permissions.includes('SEND_MESSAGES'));
  assert.equal('timedOutUntil' in owner, false);

  // No se puede aislar a un ADMINISTRATOR, pero si recibió el rol después,
  // el aislamiento sigue aplicando hasta que venza o lo levanten.
  const admin = await channels.checkMembership({ channelId: 'channel', userId: ADMIN });
  assert.ok(admin.permissions.includes('ADMINISTRATOR'));
  assert.equal(admin.permissions.includes('SEND_MESSAGES'), false);
  assert.equal(admin.timedOutUntil, later.toISOString());
});

test('member list reports timedOutUntil only for active timeouts', async () => {
  const time = clock('2026-11-14T12:00:00.000Z');
  const rows = [
    { id: 'm-owner', userId: OWNER, joinedAt: new Date('2026-11-01T00:00:00.000Z') },
    { id: 'm-member', userId: MEMBER, joinedAt: new Date('2026-11-02T00:00:00.000Z') },
    { id: 'm-admin', userId: ADMIN, joinedAt: new Date('2026-11-03T00:00:00.000Z') },
  ];
  const until = new Date('2026-11-14T12:10:00.000Z');
  const queries: { userIds: string[]; now: Date }[] = [];
  const repository = {
    findServer: async () => ({ id: SERVER, ownerId: OWNER, suspendedAt: null }),
    findMembership: async () => ({ id: 'm-member', serverId: SERVER, userId: MEMBER }),
    listMemberships: async () => rows,
    listActiveTimeouts: async (_serverId: string, userIds: string[], now: Date) => {
      queries.push({ userIds, now });
      return [{ userId: MEMBER, until }];
    },
  } as unknown as MembershipsRepository;
  const service = new MembershipsService(repository, undefined, time.now);

  const page = await service.list(SERVER, MEMBER, { limit: 50, cursor: null });
  assert.deepEqual(
    page.data.map(({ userId, timedOutUntil }) => ({ userId, timedOutUntil })),
    [
      { userId: OWNER, timedOutUntil: null },
      { userId: MEMBER, timedOutUntil: until.toISOString() },
      { userId: ADMIN, timedOutUntil: null },
    ],
  );
  // El owner no se consulta y la comparación usa el reloj del servicio.
  assert.deepEqual(queries, [{ userIds: [MEMBER, ADMIN], now: time.now() }]);
});
