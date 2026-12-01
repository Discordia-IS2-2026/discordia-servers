import assert from 'node:assert/strict';
import test from 'node:test';
import type { Logger } from 'pino';
import { ForbiddenError, NotFoundError } from '../../src/http/errors.js';
import type { DomainEvent } from '../../src/modules/outbox/domain-event.js';
import { SERVER_SUSPENDED_DETAIL } from '../../src/modules/servers/server-suspension.js';
import type { ServersRepository } from '../../src/modules/servers/servers.repository.js';
import { ServersService } from '../../src/modules/servers/servers.service.js';

const serverId = '11111111-1111-4111-8111-111111111111';
const ownerId = '22222222-2222-4222-8222-222222222222';
const adminId = '33333333-3333-4333-8333-333333333333';
const memberId = '44444444-4444-4444-8444-444444444444';
const strangerId = '55555555-5555-4555-8555-555555555555';
const createdAt = new Date('2026-09-17T12:00:00.000Z');
const editedAt = new Date('2026-10-29T15:30:00.000Z');
const icon = 'https://media.discordia.test/server_icon/fc4e6614-e133-46bd-ac70-ca081edf43b1.png';
const banner =
  'https://media.discordia.test/server_banner/95c44705-2673-40fd-a49a-5bbc32d49850.png';

const fixture = (
  options: {
    exists?: boolean;
    suspended?: boolean;
    failOutbox?: boolean;
    activeBoosts?: number;
  } = {},
) => {
  const stored = {
    id: serverId,
    name: 'Study',
    iconUrl: icon as string | null,
    bannerUrl: banner as string | null,
    ownerId,
    createdAt,
    updatedAt: createdAt,
    suspendedAt: options.suspended ? createdAt : null,
  };
  const roles: Record<string, string[][]> = {
    [adminId]: [['ADMINISTRATOR']],
    [memberId]: [['VIEW_CHANNEL', 'MANAGE_ROLES', 'CREATE_INVITES']],
  };
  const updates: unknown[] = [];
  const events: DomainEvent[] = [];
  const logs: { fields: unknown; message: string }[] = [];
  const tx = {
    countActiveBoosts: async () => options.activeBoosts ?? 15,
    findServer: async () => (options.exists === false ? null : { ...stored }),
    findMembershipWithRoles: async (_serverId: string, userId: string) =>
      roles[userId]
        ? { roles: roles[userId]!.map((permissions) => ({ role: { permissions } })) }
        : null,
    updateServer: async (_serverId: string, data: Record<string, unknown>) => {
      updates.push(data);
      Object.assign(stored, data, { updatedAt: editedAt });
      return { ...stored };
    },
  };
  const outbox = {
    append: async (received: readonly DomainEvent[]) => {
      if (options.failOutbox) throw new Error('outbox failed');
      events.push(...received);
    },
  };
  const repository = {
    transaction: async <T>(work: (r: typeof tx, o: typeof outbox) => Promise<T>) =>
      work(tx, outbox),
  } as unknown as ServersRepository;
  const logger = {
    info: (fields: unknown, message: string) => void logs.push({ fields, message }),
  } as unknown as Pick<Logger, 'info'>;
  return { service: new ServersService(repository, logger), stored, updates, events, logs };
};

test('the owner edits name, icon and banner; the event carries the saved snapshot (CA1)', async () => {
  const { service, updates, events, logs } = fixture();
  const response = await service.update(serverId, ownerId, {
    name: 'Renamed',
    iconUrl: 'https://media.discordia.test/server_icon/dc4b5647-6ff3-46fd-a143-8913c4c8abb3.png',
    bannerUrl:
      'https://media.discordia.test/server_banner/d6714ade-61b0-4433-a056-4003cac85a7f.webp',
  });

  assert.deepEqual(response, {
    id: serverId,
    name: 'Renamed',
    iconUrl: 'https://media.discordia.test/server_icon/dc4b5647-6ff3-46fd-a143-8913c4c8abb3.png',
    bannerUrl:
      'https://media.discordia.test/server_banner/d6714ade-61b0-4433-a056-4003cac85a7f.webp',
    ownerId,
    createdAt: createdAt.toISOString(),
    updatedAt: editedAt.toISOString(),
  });
  assert.deepEqual(updates, [
    {
      name: 'Renamed',
      iconUrl: 'https://media.discordia.test/server_icon/dc4b5647-6ff3-46fd-a143-8913c4c8abb3.png',
      bannerUrl:
        'https://media.discordia.test/server_banner/d6714ade-61b0-4433-a056-4003cac85a7f.webp',
    },
  ]);
  assert.equal(events.length, 1);
  const [event] = events;
  assert.equal(event!.type, 'server.updated');
  assert.match(event!.eventId, /^[0-9a-f-]{36}$/);
  assert.deepEqual(event!.occurredAt, editedAt);
  assert.deepEqual(event!.payload, {
    serverId,
    name: 'Renamed',
    iconUrl: 'https://media.discordia.test/server_icon/dc4b5647-6ff3-46fd-a143-8913c4c8abb3.png',
    bannerUrl:
      'https://media.discordia.test/server_banner/d6714ade-61b0-4433-a056-4003cac85a7f.webp',
    changedFields: ['name', 'iconUrl', 'bannerUrl'],
    updatedBy: ownerId,
    updatedAt: editedAt.toISOString(),
  });
  assert.deepEqual(logs, [
    {
      fields: { serverId, userId: ownerId, changedFields: ['name', 'iconUrl', 'bannerUrl'] },
      message: 'server settings updated',
    },
  ]);
});

test('an ADMINISTRATOR who is not the owner can edit too (CA1)', async () => {
  const { service, events } = fixture();
  const response = await service.update(serverId, adminId, { name: 'By admin' });
  assert.equal(response.name, 'By admin');
  assert.deepEqual(events[0]!.payload.changedFields, ['name']);
  assert.equal(events[0]!.payload.updatedBy, adminId);
  // Untouched fields keep their values in the snapshot.
  assert.equal(events[0]!.payload.iconUrl, icon);
  assert.equal(events[0]!.payload.bannerUrl, banner);
});

test('null removes the icon or the banner', async () => {
  const { service, updates, events } = fixture();
  const response = await service.update(serverId, ownerId, { iconUrl: null, bannerUrl: null });
  assert.equal(response.iconUrl, null);
  assert.equal(response.bannerUrl, null);
  assert.deepEqual(updates, [{ iconUrl: null, bannerUrl: null }]);
  assert.deepEqual(events[0]!.payload.changedFields, ['iconUrl', 'bannerUrl']);
});

test('only the fields that actually change are written and announced', async () => {
  const { service, updates, events } = fixture();
  await service.update(serverId, ownerId, { name: 'Study', iconUrl: null });
  assert.deepEqual(updates, [{ iconUrl: null }]);
  assert.deepEqual(events[0]!.payload.changedFields, ['iconUrl']);
});

test('a no-op edit writes nothing, publishes nothing and does not log', async () => {
  const { service, updates, events, logs } = fixture();
  const response = await service.update(serverId, ownerId, { name: 'Study', bannerUrl: banner });
  assert.equal(response.updatedAt, createdAt.toISOString());
  assert.deepEqual(updates, []);
  assert.deepEqual(events, []);
  assert.deepEqual(logs, []);
});

test('members without ADMINISTRATOR and non-members get 403 without changes (CA2)', async () => {
  for (const userId of [memberId, strangerId]) {
    const { service, updates, events, logs } = fixture();
    await assert.rejects(service.update(serverId, userId, { name: 'Hijacked' }), (error) => {
      assert.ok(error instanceof ForbiddenError);
      assert.equal(error.message, 'only the server owner or an administrator can edit the server');
      return true;
    });
    assert.deepEqual(updates, []);
    assert.deepEqual(events, []);
    assert.deepEqual(logs, []);
  }
});

test('missing servers are 404 and suspended servers are 403 for the owner too', async () => {
  await assert.rejects(
    fixture({ exists: false }).service.update(serverId, ownerId, { name: 'X' }),
    NotFoundError,
  );
  const suspended = fixture({ suspended: true });
  await assert.rejects(suspended.service.update(serverId, ownerId, { name: 'X' }), (error) => {
    assert.ok(error instanceof ForbiddenError);
    assert.equal(error.message, SERVER_SUSPENDED_DETAIL);
    return true;
  });
  assert.deepEqual(suspended.updates, []);
  // A stranger still gets the permission error, not the suspension detail.
  await assert.rejects(
    fixture({ suspended: true }).service.update(serverId, strangerId, { name: 'X' }),
    /only the server owner or an administrator/,
  );
});

test('a failing outbox append propagates so the transaction rolls back', async () => {
  const { service, logs } = fixture({ failOutbox: true });
  await assert.rejects(service.update(serverId, ownerId, { name: 'Renamed' }), /outbox failed/);
  assert.deepEqual(logs, []);
});
