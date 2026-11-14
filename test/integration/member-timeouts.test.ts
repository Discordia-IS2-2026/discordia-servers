import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../../src/app.js';
import { ChannelsRepository } from '../../src/modules/channels/channels.repository.js';
import { ChannelsService } from '../../src/modules/channels/channels.service.js';
import { MembershipsRepository } from '../../src/modules/memberships/memberships.repository.js';
import { MembershipsService } from '../../src/modules/memberships/memberships.service.js';
import type { DomainEvent } from '../../src/modules/outbox/domain-event.js';
import { OutboxRelay } from '../../src/modules/outbox/outbox-relay.js';
import { TimeoutsRepository } from '../../src/modules/timeouts/timeouts.repository.js';
import { MemberTimeoutsService } from '../../src/modules/timeouts/timeouts.service.js';
import { createIsolatedPrisma } from '../helpers/isolated-schema.js';

test('Member timeouts against PostgreSQL', async (t) => {
  const db = await createIsolatedPrisma(t);
  const channels = new ChannelsService(new ChannelsRepository(db));
  const memberships = new MembershipsService(new MembershipsRepository(db));
  const timeouts = new MemberTimeoutsService(new TimeoutsRepository(db));
  const app = createApp(db);
  await new Promise<void>((resolve) => app.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => app.close(() => resolve())));
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;

  const fixture = async () => {
    const owner = randomUUID();
    const admin = randomUUID();
    const user = randomUUID();
    const server = await db.server.create({
      data: { name: 'Timeout integration', ownerId: owner },
    });
    await db.membership.createMany({
      data: [owner, admin, user].map((userId) => ({ serverId: server.id, userId })),
    });
    const membership = (userId: string) =>
      db.membership.findUniqueOrThrow({
        where: { serverId_userId: { serverId: server.id, userId } },
      });
    const moderator = await db.role.create({
      data: { serverId: server.id, name: 'Moderator', position: 0, permissions: ['ADMINISTRATOR'] },
    });
    await db.membershipRole.create({
      data: { membershipId: (await membership(admin)).id, roleId: moderator.id },
    });
    const text = await db.channel.create({
      data: { serverId: server.id, name: 'general', type: 'TEXT', position: 0 },
    });
    const voice = await db.channel.create({
      data: { serverId: server.id, name: 'voz', type: 'VOICE', position: 1 },
    });
    return { server, owner, admin, user, membership, text, voice };
  };
  type Fixture = Awaited<ReturnType<typeof fixture>>;
  const put = async (f: Fixture, durationSeconds: number, actor = f.admin) =>
    fetch(`${base}/servers/${f.server.id}/members/${(await f.membership(f.user)).id}/timeout`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'x-user-id': actor },
      body: JSON.stringify({ durationSeconds, reason: 'flood' }),
    });
  const del = async (f: Fixture) =>
    fetch(`${base}/servers/${f.server.id}/members/${(await f.membership(f.user)).id}/timeout`, {
      method: 'DELETE',
      headers: { 'x-user-id': f.admin },
    });
  const check = (f: Fixture, channelId = f.text.id) =>
    channels.checkMembership({ channelId, userId: f.user });
  const memberRow = async (f: Fixture) => {
    const response = await fetch(`${base}/servers/${f.server.id}/members`, {
      headers: { 'x-user-id': f.owner },
    });
    assert.equal(response.status, 200);
    const body = (await response.json()) as {
      data: { userId: string; timedOutUntil: string | null }[];
    };
    return body.data.find((row) => row.userId === f.user)!;
  };

  await t.test(
    'timing out removes sending/mentions (text and voice) until it is lifted',
    async () => {
      const f = await fixture();
      assert.ok((await check(f)).permissions.includes('SEND_MESSAGES'));
      assert.equal((await memberRow(f)).timedOutUntil, null);

      const response = await put(f, 600);
      assert.equal(response.status, 200);
      const { userId, until } = (await response.json()) as { userId: string; until: string };
      assert.equal(userId, f.user);

      const text = await check(f);
      assert.equal(text.allowed, true);
      assert.deepEqual(text.permissions, ['CONNECT_VOICE', 'VIEW_CHANNEL']);
      assert.equal(text.timedOutUntil, until);
      const voice = await check(f, f.voice.id);
      assert.equal(voice.channelType, 'VOICE');
      assert.ok(voice.permissions.includes('CONNECT_VOICE'));
      assert.equal(voice.timedOutUntil, until);
      assert.equal((await memberRow(f)).timedOutUntil, until);
      const mine = async () =>
        (await (
          await fetch(`${base}/servers/${f.server.id}/members/me/timeout`, {
            headers: { 'x-user-id': f.user },
          })
        ).json()) as { timedOutUntil: string | null };
      assert.deepEqual(await mine(), { timedOutUntil: until });
      const listed = await channels.list(f.server.id, f.user);
      assert.ok(listed.every((channel) => !channel.effectivePermissions.includes('SEND_MESSAGES')));

      const stored = await db.memberTimeout.findUniqueOrThrow({
        where: { serverId_userId: { serverId: f.server.id, userId: f.user } },
      });
      assert.equal(stored.moderatorId, f.admin);
      assert.equal(stored.reason, 'flood');
      assert.equal(stored.until.toISOString(), until);

      // CA3: levantar devuelve los permisos en el acto.
      const lifted = await del(f);
      assert.equal(lifted.status, 204);
      assert.ok((await check(f)).permissions.includes('SEND_MESSAGES'));
      assert.equal('timedOutUntil' in (await check(f)), false);
      assert.equal((await memberRow(f)).timedOutUntil, null);
      assert.deepEqual(await mine(), { timedOutUntil: null });
      assert.equal(await db.memberTimeout.count({ where: { serverId: f.server.id } }), 0);
      assert.equal((await del(f)).status, 204);
    },
  );

  await t.test('an expired row equals "not timed out" without any cleanup (CA2)', async () => {
    const f = await fixture();
    assert.equal((await put(f, 60)).status, 200);
    // Simula que pasó el tiempo: mismo efecto que esperar, sin sleeps.
    await db.memberTimeout.updateMany({
      where: { serverId: f.server.id, userId: f.user },
      data: { until: new Date(Date.now() - 1000) },
    });
    const restored = await check(f);
    assert.ok(restored.permissions.includes('SEND_MESSAGES'));
    assert.equal('timedOutUntil' in restored, false);
    assert.equal((await memberRow(f)).timedOutUntil, null);
    assert.equal(await db.memberTimeout.count({ where: { serverId: f.server.id } }), 1);
  });

  await t.test('leaving and rejoining the server keeps the timeout', async () => {
    const f = await fixture();
    const response = await put(f, 3600);
    const { until } = (await response.json()) as { until: string };
    await memberships.leave(f.server.id, f.user);
    assert.equal((await check(f)).allowed, false);

    const code = randomBytes(24).toString('base64url');
    await db.invitation.create({ data: { serverId: f.server.id, createdBy: f.owner, code } });
    const joined = await fetch(`${base}/invites/${code}/join`, {
      method: 'POST',
      headers: { 'x-user-id': f.user },
    });
    assert.equal(joined.status, 200);

    const rejoined = await check(f);
    assert.equal(rejoined.allowed, true);
    assert.equal(rejoined.permissions.includes('SEND_MESSAGES'), false);
    assert.equal(rejoined.timedOutUntil, until);
    assert.equal((await memberRow(f)).timedOutUntil, until);
  });

  await t.test(
    'outbox: updated is immediate, expired waits until `until` and is not a retry',
    async () => {
      const f = await fixture();
      await db.outboxEvent.deleteMany({});
      const response = await put(f, 300);
      const { until } = (await response.json()) as { until: string };
      const rows = await db.outboxEvent.findMany({ orderBy: { createdAt: 'asc' } });
      const updated = rows.find((row) => row.type === 'member.timeout.updated')!;
      const expired = rows.find((row) => row.type === 'member.timeout.expired')!;
      assert.equal(rows.length, 2);
      assert.deepEqual(updated.payload, { serverId: f.server.id, userId: f.user, until });
      assert.equal(updated.nextRetryAt, null);
      assert.deepEqual(expired.payload, { serverId: f.server.id, userId: f.user });
      assert.equal(expired.nextRetryAt?.toISOString(), until);
      assert.equal(expired.attempts, 0);
      assert.equal(expired.publishedAt, null);

      const published: DomainEvent[] = [];
      const relay = new OutboxRelay(db, { publish: async (event) => void published.push(event) });
      while (await relay.publishNext());
      // El diferido no sale antes de tiempo ni bloquea al inmediato.
      assert.deepEqual(
        published.map((event) => event.type),
        ['member.timeout.updated'],
      );
      const pending = await db.outboxEvent.findUniqueOrThrow({ where: { id: expired.id } });
      assert.equal(pending.attempts, 0);
      assert.equal(pending.publishedAt, null);

      // Al vencer, el relay lo publica como cualquier otro evento.
      await db.outboxEvent.update({
        where: { id: expired.id },
        data: { nextRetryAt: new Date(Date.now() - 1000) },
      });
      while (await relay.publishNext());
      assert.deepEqual(
        published.map((event) => event.type),
        ['member.timeout.updated', 'member.timeout.expired'],
      );
      assert.equal(published[1]!.eventId, expired.id);
      assert.equal(published[1]!.occurredAt.toISOString(), until);
      const done = await db.outboxEvent.findUniqueOrThrow({ where: { id: expired.id } });
      assert.ok(done.publishedAt);

      // Levantar avisa con until null; repetir no vuelve a avisar.
      await del(f);
      await del(f);
      const lifts = await db.outboxEvent.findMany({
        where: { type: 'member.timeout.updated', publishedAt: null },
      });
      assert.equal(lifts.length, 1);
      assert.deepEqual(lifts[0]!.payload, { serverId: f.server.id, userId: f.user, until: null });
    },
  );

  await t.test('concurrent timeouts keep a single row per member', async () => {
    const f = await fixture();
    const target = await f.membership(f.user);
    const results = await Promise.all([
      timeouts.set(f.server.id, f.owner, target.id, { durationSeconds: 60, reason: null }),
      timeouts.set(f.server.id, f.admin, target.id, { durationSeconds: 3600, reason: null }),
    ]);
    const row = await db.memberTimeout.findUniqueOrThrow({
      where: { serverId_userId: { serverId: f.server.id, userId: f.user } },
    });
    assert.equal(await db.memberTimeout.count({ where: { serverId: f.server.id } }), 1);
    assert.ok(results.some((result) => result.until === row.until.toISOString()));
  });

  await t.test('deleting the server removes its timeouts', async () => {
    const f = await fixture();
    assert.equal((await put(f, 60)).status, 200);
    await db.channel.deleteMany({ where: { serverId: f.server.id } });
    await db.server.delete({ where: { id: f.server.id } });
    assert.equal(await db.memberTimeout.count({ where: { serverId: f.server.id } }), 0);
  });
});
