import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { AuditLogRepository } from '../../src/modules/audit-log/audit-log.repository.js';
import { AuditLogService } from '../../src/modules/audit-log/audit-log.service.js';
import { auditLogCursor } from '../../src/modules/audit-log/dtos/list-audit-log.dto.js';
import { createIsolatedPrisma } from '../helpers/isolated-schema.js';

test('audit log PostgreSQL: stable pages, isolation and history of former members', async (t) => {
  const db = await createIsolatedPrisma(t);
  const ownerId = randomUUID();
  const userId = randomUUID();
  const server = await db.server.create({ data: { name: 'Auditoría', ownerId } });
  const other = await db.server.create({ data: { name: 'Otro servidor', ownerId } });
  const occurredAt = new Date('2026-11-27T12:00:00.000Z');
  const actions = [
    'SERVER_BANNED',
    'SERVER_UNBANNED',
    'SERVER_KICKED',
    'TIMEOUT_APPLIED',
    'TIMEOUT_REMOVED',
  ];
  // Target intentionally has no membership: audit must outlive expulsions and bans.
  await db.userModerationAction.createMany({
    data: [server, other].flatMap(({ id }) =>
      actions.map((action) => ({
        serverId: id,
        userId,
        action,
        actorId: ownerId,
        occurredAt,
        reason: 'Convivencia',
      })),
    ),
  });
  const service = new AuditLogService(new AuditLogRepository(db));
  const ids = new Set<string>();
  let cursor: ReturnType<typeof auditLogCursor.decode> | null = null;
  do {
    const page = await service.list(server.id, ownerId, { limit: 2, cursor });
    assert.ok(page.data.length <= 2);
    for (const entry of page.data) {
      assert.equal(entry.actorId, ownerId);
      assert.equal(entry.userId, userId);
      assert.equal(ids.has(entry.id), false);
      ids.add(entry.id);
    }
    cursor = page.nextCursor ? auditLogCursor.decode(page.nextCursor) : null;
  } while (cursor);
  assert.equal(ids.size, 5);
  const expected = await db.userModerationAction.findMany({
    where: { serverId: server.id },
    orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
  });
  assert.deepEqual(
    [...ids],
    expected.map((row) => row.id),
  );
  const ascending: string[] = [];
  do {
    const page = await service.list(server.id, ownerId, { limit: 2, cursor, order: 'asc' });
    ascending.push(...page.data.map((entry) => entry.id));
    cursor = page.nextCursor ? auditLogCursor.decode(page.nextCursor) : null;
  } while (cursor);
  assert.deepEqual(ascending, [...ids].reverse());
  const otherActor = randomUUID();
  const otherUser = randomUUID();
  await db.userModerationAction.createMany({
    data: [
      {
        serverId: server.id,
        actorId: otherActor,
        userId: otherUser,
        action: 'SERVER_BANNED',
        occurredAt: new Date('2026-11-27T13:00:00.000Z'),
      },
      {
        serverId: server.id,
        actorId: null,
        userId: otherUser,
        action: 'SERVER_BANNED',
        occurredAt,
      },
      {
        serverId: other.id,
        actorId: randomUUID(),
        userId: randomUUID(),
        action: 'SERVER_BANNED',
        occurredAt,
      },
    ],
  });
  const filtered = await service.list(server.id, ownerId, {
    limit: 1,
    cursor: null,
    action: 'SERVER_BANNED',
    actorId: otherActor,
    userId: otherUser,
    order: 'asc',
  });
  assert.equal(filtered.data.length, 1);
  assert.equal(filtered.nextCursor, null);
  assert.equal(filtered.data[0].actorId, otherActor);
  assert.equal(filtered.data[0].userId, otherUser);
  assert.equal(filtered.data[0].action, 'SERVER_BANNED');
  const empty = await service.list(server.id, ownerId, {
    limit: 50,
    cursor: null,
    action: 'TIMEOUT_APPLIED',
    actorId: otherActor,
  });
  assert.deepEqual(empty, { data: [], nextCursor: null });
  const unknownActor = await service.list(server.id, ownerId, {
    limit: 50,
    cursor: null,
    actorId: null,
  });
  assert.equal(unknownActor.data.length, 1);
  assert.equal(unknownActor.data[0].actorId, null);
  const participants = await service.participants(server.id, ownerId);
  assert.deepEqual(new Set(participants.actorIds), new Set([ownerId, otherActor, null]));
  assert.deepEqual(new Set(participants.userIds), new Set([userId, otherUser]));
  await assert.rejects(service.participants(server.id, userId), { status: 403 });
  await assert.rejects(service.list(server.id, userId, { limit: 2, cursor: null }), {
    status: 403,
  });
  const moderator = randomUUID();
  const membership = await db.membership.create({
    data: { serverId: server.id, userId: moderator },
  });
  const foreignRole = await db.role.create({
    data: {
      serverId: other.id,
      name: 'Admin externo',
      position: 0,
      permissions: ['ADMINISTRATOR'],
    },
  });
  await db.membershipRole.create({ data: { membershipId: membership.id, roleId: foreignRole.id } });
  await assert.rejects(service.list(server.id, moderator, { limit: 2, cursor: null }), {
    status: 403,
  });
  await assert.rejects(service.participants(server.id, moderator), { status: 403 });
  const role = await db.role.create({
    data: { serverId: server.id, name: 'Moderación', position: 0, permissions: ['ADMINISTRATOR'] },
  });
  await db.membershipRole.create({ data: { membershipId: membership.id, roleId: role.id } });
  assert.ok((await service.list(server.id, moderator, { limit: 2, cursor: null })).data.length > 0);
  await service.participants(server.id, moderator);
  await db.role.update({
    where: { id: role.id },
    data: { permissions: ['MANAGE_ROLES', 'MANAGE_MESSAGES'] },
  });
  await assert.rejects(service.list(server.id, moderator, { limit: 2, cursor: null }), {
    status: 403,
  });
  await assert.rejects(service.participants(server.id, moderator), { status: 403 });
  await db.role.update({ where: { id: role.id }, data: { permissions: ['ADMINISTRATOR'] } });
  await db.membership.delete({ where: { id: membership.id } });
  await assert.rejects(service.list(server.id, moderator, { limit: 2, cursor: null }), {
    status: 403,
  });
  await db.server.delete({ where: { id: server.id } });
  await assert.rejects(service.list(server.id, ownerId, { limit: 2, cursor: null }), {
    status: 404,
  });
});
