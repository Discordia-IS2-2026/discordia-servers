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
  await assert.rejects(service.list(server.id, userId, { limit: 2, cursor: null }), {
    status: 403,
  });
  await db.server.delete({ where: { id: server.id } });
  await assert.rejects(service.list(server.id, ownerId, { limit: 2, cursor: null }), {
    status: 404,
  });
});
