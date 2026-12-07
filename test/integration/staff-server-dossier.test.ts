import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { StaffRepository } from '../../src/modules/staff/staff.repository.js';
import { StaffService } from '../../src/modules/staff/staff.service.js';
import { createIsolatedPrisma } from '../helpers/isolated-schema.js';

test('server dossier reads real PostgreSQL counts and isolates reports, sanctions and member measures', async (t) => {
  const db = await createIsolatedPrisma(t);
  const ownerId = randomUUID();
  const userId = randomUUID();
  const staffId = randomUUID();
  const old = new Date('2026-01-02T12:00:00Z');
  const later = new Date('2026-02-02T12:00:00Z');
  const server = await db.server.create({
    data: { name: 'Dossier CA2', ownerId, suspendedAt: later },
  });
  const other = await db.server.create({ data: { name: 'Other server', ownerId } });
  await db.membership.createMany({
    data: [
      { serverId: server.id, userId: ownerId },
      { serverId: server.id, userId },
      { serverId: other.id, userId: ownerId },
    ],
  });
  await db.serverReport.createMany({
    data: [
      {
        serverId: server.id,
        targetType: 'USER',
        targetUserId: userId,
        reporterId: ownerId,
        reason: 'Pending',
        createdAt: old,
      },
      {
        serverId: server.id,
        targetType: 'MESSAGE',
        targetUserId: userId,
        reporterId: ownerId,
        reason: 'Resolved',
        status: 'RESOLVED',
        resolvedBy: staffId,
        resolvedAt: later,
        createdAt: later,
        messageContent: 'Evidence',
        messageId: randomUUID(),
        channelId: randomUUID(),
      },
      {
        serverId: other.id,
        targetType: 'USER',
        targetUserId: userId,
        reporterId: ownerId,
        reason: 'Other report',
      },
    ],
  });
  await db.serverSuspension.createMany({
    data: [
      {
        serverId: server.id,
        suspendedBy: staffId,
        reason: 'Previous sanction',
        suspendedAt: old,
        reactivatedBy: staffId,
        reactivatedAt: later,
      },
      { serverId: server.id, suspendedBy: staffId, reason: 'Current sanction', suspendedAt: later },
      { serverId: other.id, suspendedBy: staffId, reason: 'Other sanction' },
    ],
  });
  await db.userModerationAction.createMany({
    data: [
      {
        serverId: server.id,
        userId,
        action: 'SERVER_BANNED',
        actorId: ownerId,
        reason: 'Spam',
        occurredAt: old,
      },
      {
        serverId: server.id,
        userId,
        action: 'SERVER_UNBANNED',
        actorId: ownerId,
        occurredAt: later,
      },
      { serverId: other.id, userId, action: 'TIMEOUT_APPLIED', actorId: ownerId },
    ],
  });
  const service = new StaffService(new StaffRepository(db));
  const dossier = await service.serverDossier(server.id);
  assert.equal(dossier.server.createdAt, server.createdAt.toISOString());
  assert.equal(dossier.server.memberCount, 2);
  assert.equal(dossier.server.status, 'suspended');
  assert.equal(dossier.server.suspension?.reason, 'Current sanction');
  assert.deepEqual(
    dossier.reports.map((report) => report.reason),
    ['Resolved', 'Pending'],
  );
  assert.equal(dossier.reports[0]?.messageContent, 'Evidence');
  assert.deepEqual(
    dossier.suspensions.map((item) => item.reason),
    ['Current sanction', 'Previous sanction'],
  );
  assert.deepEqual(
    dossier.moderationActions.map((item) => item.action),
    ['SERVER_UNBANNED', 'SERVER_BANNED'],
  );
  assert.equal((await service.serverDossier(other.id)).server.memberCount, 1);
  await assert.rejects(service.serverDossier(randomUUID()), /server not found/);
});
