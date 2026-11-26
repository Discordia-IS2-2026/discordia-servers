import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import {
  BansRepository,
  BansTransactionRepository,
} from '../../src/modules/bans/bans.repository.js';
import { BansService } from '../../src/modules/bans/bans.service.js';
import { OwnerOnlyBanPermissionChecker } from '../../src/modules/bans/owner-only-ban-permission-checker.js';
import { MembershipsRepository } from '../../src/modules/memberships/memberships.repository.js';
import { MembershipsService } from '../../src/modules/memberships/memberships.service.js';
import { StaffRepository } from '../../src/modules/staff/staff.repository.js';
import { TimeoutsRepository } from '../../src/modules/timeouts/timeouts.repository.js';
import { MemberTimeoutsService } from '../../src/modules/timeouts/timeouts.service.js';
import { createIsolatedPrisma } from '../helpers/isolated-schema.js';

test('user dossier preserves moderation history and isolates users against PostgreSQL', async (t) => {
  const db = await createIsolatedPrisma(t);
  const owner = randomUUID();
  const userId = randomUUID();
  const otherUserId = randomUUID();
  const server = await db.server.create({ data: { name: 'Dossier integration', ownerId: owner } });
  await db.membership.createMany({
    data: [owner, userId, otherUserId].map((id) => ({ serverId: server.id, userId: id })),
  });
  await db.serverReport.createMany({
    data: [userId, otherUserId].map((targetUserId) => ({
      serverId: server.id,
      reporterId: owner,
      targetUserId,
      targetType: 'USER',
      reason: 'Investigation',
    })),
  });
  const staff = new StaffRepository(db);
  let dossier = await staff.userDossier(userId);
  assert.equal(dossier.memberships.length, 1);
  assert.equal(dossier.reports.length, 1);
  assert.equal(dossier.recentJoins.length, 1);

  const bans = new BansService(new BansRepository(db), new OwnerOnlyBanPermissionChecker());
  await bans.create(server.id, owner, { userId, reason: 'Spam' });
  await bans.create(server.id, owner, { userId, reason: 'Duplicate' });
  await bans.revoke(server.id, owner, userId);
  const membership = await db.membership.create({ data: { serverId: server.id, userId } });
  const timeouts = new MemberTimeoutsService(new TimeoutsRepository(db));
  await timeouts.set(server.id, owner, membership.id, { durationSeconds: 300, reason: 'Flood' });
  await timeouts.lift(server.id, owner, membership.id);
  await timeouts.lift(server.id, owner, membership.id);
  await new MembershipsService(new MembershipsRepository(db)).kick(server.id, owner, membership.id);

  dossier = await staff.userDossier(userId);
  assert.equal(dossier.memberships.length, 0);
  assert.equal(dossier.reports.length, 1);
  assert.equal(dossier.moderationActions.length, 5);
  assert.deepEqual(
    new Set(dossier.moderationActions.map((action) => action.action)),
    new Set([
      'SERVER_BANNED',
      'SERVER_UNBANNED',
      'TIMEOUT_APPLIED',
      'TIMEOUT_REMOVED',
      'SERVER_KICKED',
    ]),
  );
  assert.ok(
    dossier.moderationActions.every(
      (action) => action.actorId === owner && action.serverName === server.name,
    ),
  );
  assert.equal(
    dossier.moderationActions.find((action) => action.action === 'SERVER_BANNED')?.reason,
    'Spam',
  );
  assert.equal((await staff.userDossier(otherUserId)).moderationActions.length, 0);

  await assert.rejects(
    db.$transaction(async (tx) => {
      await new BansTransactionRepository(tx).createBanIfAbsent(server.id, owner, {
        userId,
        reason: 'Rollback',
      });
      throw new Error('rollback test');
    }),
    /rollback test/,
  );
  assert.equal(await db.serverBan.count({ where: { userId } }), 0);
  assert.equal(await db.userModerationAction.count({ where: { userId } }), 5);

  await db.server.delete({ where: { id: server.id } });
  dossier = await staff.userDossier(userId);
  assert.equal(dossier.moderationActions.length, 5);
  assert.ok(
    dossier.moderationActions.every(
      (action) => action.serverName === null && action.serverId === server.id,
    ),
  );
});
