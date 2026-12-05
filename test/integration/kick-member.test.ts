import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../../src/app.js';
import { createIsolatedPrisma } from '../helpers/isolated-schema.js';
import { MembershipsService } from '../../src/modules/memberships/memberships.service.js';
import { MembershipsRepository } from '../../src/modules/memberships/memberships.repository.js';
import { ChannelsService } from '../../src/modules/channels/channels.service.js';
import { ChannelsRepository } from '../../src/modules/channels/channels.repository.js';
import { OwnershipService } from '../../src/modules/ownership/ownership.service.js';
import { OwnershipRepository } from '../../src/modules/ownership/ownership.repository.js';
import { HttpError } from '../../src/http/errors.js';

test('Kick is atomic, serializable, repeat-safe and does not prevent invitation rejoin', async (t) => {
  const db = await createIsolatedPrisma(t);
  const service = new MembershipsService(new MembershipsRepository(db));
  const channels = new ChannelsService(new ChannelsRepository(db));
  const fixture = async () => {
    const owner = randomUUID();
    const admin = randomUUID();
    const user = randomUUID();
    const server = await db.server.create({ data: { name: 'Kick integration', ownerId: owner } });
    await db.membership.createMany({
      data: [owner, admin, user].map((userId) => ({ serverId: server.id, userId })),
    });
    const actor = await db.membership.findUniqueOrThrow({
      where: { serverId_userId: { serverId: server.id, userId: admin } },
    });
    const target = await db.membership.findUniqueOrThrow({
      where: { serverId_userId: { serverId: server.id, userId: user } },
    });
    const low = await db.role.create({
      data: { serverId: server.id, name: 'Member', position: 0, permissions: ['SEND_MESSAGES'] },
    });
    const high = await db.role.create({
      data: { serverId: server.id, name: 'Moderator', position: 1, permissions: ['ADMINISTRATOR'] },
    });
    await db.membershipRole.createMany({
      data: [
        { membershipId: actor.id, roleId: high.id },
        { membershipId: target.id, roleId: low.id },
      ],
    });
    const channel = await db.channel.create({
      data: { serverId: server.id, name: 'general', type: 'TEXT', position: 0 },
    });
    return { server, owner, admin, user, actor, target, low, high, channel };
  };
  const eventCount = (membershipId: string) =>
    db.outboxEvent.count({
      where: {
        type: 'membership.revoked',
        payload: { path: ['membershipId'], equals: membershipId },
      },
    });

  await t.test(
    'administrator removes access and assignments, cancels transfer, emits KICKED and can rejoin',
    async () => {
      const f = await fixture();
      const transfer = await db.ownershipTransfer.create({
        data: { serverId: f.server.id, fromOwnerId: f.owner, toUserId: f.user },
      });
      const app = createApp(db);
      await new Promise<void>((resolve) => app.listen(0, '127.0.0.1', resolve));
      const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
      const kick = () =>
        fetch(`${base}/servers/${f.server.id}/members/${f.target.id}`, {
          method: 'DELETE',
          headers: { 'x-user-id': f.admin },
        });
      try {
        assert.equal(
          (await channels.checkMembership({ channelId: f.channel.id, userId: f.user })).allowed,
          true,
        );
        const response = await kick();
        assert.equal(response.status, 204);
        assert.equal(await response.text(), '');
        assert.equal(await db.membershipRole.count({ where: { membershipId: f.target.id } }), 0);
        assert.equal(await db.serverBan.count({ where: { serverId: f.server.id } }), 0);
        assert.equal(
          (await channels.checkMembership({ channelId: f.channel.id, userId: f.user })).allowed,
          false,
        );
        assert.equal(
          (await db.ownershipTransfer.findUniqueOrThrow({ where: { id: transfer.id } })).status,
          'CANCELLED',
        );
        assert.equal(await eventCount(f.target.id), 1);
        const event = await db.outboxEvent.findFirstOrThrow({
          where: {
            type: 'membership.revoked',
            payload: { path: ['membershipId'], equals: f.target.id },
          },
        });
        assert.equal((event.payload as { reason: string }).reason, 'KICKED');

        const [cancelledEvent, ...extra] = await db.outboxEvent.findMany({
          where: {
            type: 'ownership.transfer.cancelled',
            payload: { path: ['transferId'], equals: transfer.id },
          },
        });
        assert.equal(extra.length, 0);
        assert.deepEqual(cancelledEvent?.payload, {
          transferId: transfer.id,
          serverId: f.server.id,
          fromOwnerId: f.owner,
          toUserId: f.user,
          requestedAt: transfer.createdAt.toISOString(),
          resolvedAt: cancelledEvent?.occurredAt.toISOString(),
          reason: 'RECIPIENT_KICKED',
        });
        assert.equal((await kick()).status, 404);
        const code = randomBytes(24).toString('base64url');
        await db.invitation.create({ data: { serverId: f.server.id, createdBy: f.owner, code } });
        const joined = await fetch(`${base}/invites/${code}/join`, {
          method: 'POST',
          headers: { 'x-user-id': f.user },
        });
        assert.equal(joined.status, 200);
        const rejoined = await db.membership.findUniqueOrThrow({
          where: { serverId_userId: { serverId: f.server.id, userId: f.user } },
        });
        assert.notEqual(rejoined.id, f.target.id);
        assert.equal((await kick()).status, 404); // Old request must not delete a new membership.
        assert.equal(await db.membership.count({ where: { id: rejoined.id } }), 1);
        assert.equal(
          (await channels.checkMembership({ channelId: f.channel.id, userId: f.user })).allowed,
          true,
        );
        assert.equal(await eventCount(f.target.id), 1);
      } finally {
        await new Promise<void>((resolve) => app.close(() => resolve()));
      }
    },
  );

  await t.test(
    'duplicate DELETEs and concurrent voluntary leave produce one removal event',
    async () => {
      for (const leave of [false, true]) {
        const f = await fixture();
        const results = await Promise.allSettled([
          service.kick(f.server.id, f.owner, f.target.id),
          leave
            ? service.leave(f.server.id, f.user)
            : service.kick(f.server.id, f.owner, f.target.id),
        ]);
        assert.ok(results.some((result) => result.status === 'fulfilled'));
        for (const result of results)
          if (result.status === 'rejected')
            assert.ok(result.reason instanceof HttpError && result.reason.status === 404);
        assert.equal(await db.membership.count({ where: { id: f.target.id } }), 0);
        assert.equal(await eventCount(f.target.id), 1);
      }
    },
  );

  await t.test('a concurrent ownership transfer never leaves the owner expelled', async () => {
    const f = await fixture();
    const transfer = await db.ownershipTransfer.create({
      data: { serverId: f.server.id, fromOwnerId: f.owner, toUserId: f.user },
    });
    const ownership = new OwnershipService(new OwnershipRepository(db));
    const results = await Promise.allSettled([
      service.kick(f.server.id, f.owner, f.target.id),
      ownership.accept(f.server.id, transfer.id, f.user),
    ]);
    assert.ok(results.some((result) => result.status === 'fulfilled'));
    const current = await db.server.findUniqueOrThrow({ where: { id: f.server.id } });
    assert.equal(
      await db.membership.count({ where: { serverId: f.server.id, userId: current.ownerId } }),
      1,
    );
    const removed = (await db.membership.count({ where: { id: f.target.id } })) === 0;
    assert.equal(await eventCount(f.target.id), removed ? 1 : 0);
    for (const result of results)
      if (result.status === 'rejected') assert.ok(result.reason instanceof HttpError);
  });

  await t.test(
    'revoking administrator authority concurrently has a valid serial outcome',
    async () => {
      const f = await fixture();
      const result = await Promise.allSettled([
        service.kick(f.server.id, f.admin, f.target.id),
        db.membershipRole.deleteMany({ where: { membershipId: f.actor.id } }),
      ]);
      const kicked = result[0]!;
      if (kicked.status === 'rejected')
        assert.ok(kicked.reason instanceof HttpError && kicked.reason.status === 403);
      const removed = (await db.membership.count({ where: { id: f.target.id } })) === 0;
      assert.equal(removed, kicked.status === 'fulfilled');
      assert.equal(await eventCount(f.target.id), removed ? 1 : 0);
      const next = await db.membership.create({
        data: { serverId: f.server.id, userId: randomUUID() },
      });
      await assert.rejects(
        service.kick(f.server.id, f.admin, next.id),
        (error: unknown) => error instanceof HttpError && error.status === 403,
      );
    },
  );

  await t.test('outbox failure rolls back membership, cascades and pending transfer', async () => {
    const f = await fixture();
    const transfer = await db.ownershipTransfer.create({
      data: { serverId: f.server.id, fromOwnerId: f.owner, toUserId: f.user },
    });
    await db.$executeRawUnsafe(
      `CREATE FUNCTION fail_kick_outbox() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.payload->>'reason' = 'KICKED' THEN RAISE EXCEPTION 'simulated outbox failure'; END IF; RETURN NEW; END $$`,
    );
    await db.$executeRawUnsafe(
      'CREATE TRIGGER fail_kick BEFORE INSERT ON "OutboxEvent" FOR EACH ROW EXECUTE FUNCTION fail_kick_outbox()',
    );
    try {
      await assert.rejects(service.kick(f.server.id, f.owner, f.target.id));
    } finally {
      await db.$executeRawUnsafe('DROP TRIGGER fail_kick ON "OutboxEvent"');
    }
    assert.equal(await db.membership.count({ where: { id: f.target.id } }), 1);
    assert.equal(await db.membershipRole.count({ where: { membershipId: f.target.id } }), 1);
    assert.equal(
      (await db.ownershipTransfer.findUniqueOrThrow({ where: { id: transfer.id } })).status,
      'PENDING',
    );
    assert.equal(await eventCount(f.target.id), 0);
  });
});
