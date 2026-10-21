import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../../src/app.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { prisma } from '../../src/infra/database/prisma.js';
import { StaffRepository } from '../../src/modules/staff/staff.repository.js';
import { StaffService } from '../../src/modules/staff/staff.service.js';
import { bearer, signAccessToken, TEST_JWT_SECRET } from '../helpers/tokens.js';

const reason = 'Incumple los términos';

test('staff server deletion against PostgreSQL', async (t) => {
  const ownerId = randomUUID();
  const memberId = randomUUID();
  const bannedId = randomUUID();
  const staffId = randomUUID();
  const targetId = randomUUID();
  const otherId = randomUUID();
  const ids = [targetId, otherId];
  const extraIds: string[] = [];

  t.after(async () => {
    try {
      const all = [...ids, ...extraIds];
      await prisma.channel.deleteMany({ where: { serverId: { in: all } } });
      await prisma.category.deleteMany({ where: { serverId: { in: all } } });
      await prisma.server.deleteMany({ where: { id: { in: all } } });
      await prisma.staffServerDeletion.deleteMany({ where: { serverId: { in: all } } });
      for (const id of all)
        await prisma.outboxEvent.deleteMany({
          where: { payload: { path: ['serverId'], equals: id } },
        });
    } finally {
      await prisma.$disconnect();
    }
  });

  const seed = async (id: string, name: string) => {
    await prisma.server.create({ data: { id, ownerId, name } });
    await prisma.membership.createMany({
      data: [
        { serverId: id, userId: ownerId },
        { serverId: id, userId: memberId },
      ],
    });
    const category = await prisma.category.create({
      data: { serverId: id, name: 'Topic', position: 0 },
    });
    await prisma.channel.createMany({
      data: [
        { serverId: id, name: 'text', type: 'TEXT', position: 0, categoryId: category.id },
        { serverId: id, name: 'voice', type: 'VOICE', position: 0, categoryId: null },
      ],
    });
    await prisma.invitation.create({
      data: { serverId: id, createdBy: ownerId, code: randomUUID() },
    });
    await prisma.serverBan.create({ data: { serverId: id, userId: bannedId, bannedBy: ownerId } });
    await prisma.ownershipTransfer.create({
      data: { serverId: id, fromOwnerId: ownerId, toUserId: memberId },
    });
    // Un evento ya publicado (guarda el nombre) y uno pendiente de salir.
    await prisma.outboxEvent.createMany({
      data: [
        {
          type: 'server.created',
          payload: { serverId: id, name, ownerId },
          occurredAt: new Date(),
          publishedAt: new Date(),
        },
        {
          type: 'membership.added',
          payload: { serverId: id, userId: memberId },
          occurredAt: new Date(),
        },
      ],
    });
  };
  await seed(targetId, 'Investigado');
  await seed(otherId, 'Investigado');

  // El servidor a borrar está suspendido, con su historial.
  const suspendedAt = new Date();
  await prisma.server.update({ where: { id: targetId }, data: { suspendedAt } });
  await prisma.serverSuspension.create({
    data: { serverId: targetId, reason: 'Denuncia', suspendedBy: staffId, suspendedAt },
  });

  const counts = async (id: string) => ({
    servers: await prisma.server.count({ where: { id } }),
    channels: await prisma.channel.count({ where: { serverId: id } }),
    categories: await prisma.category.count({ where: { serverId: id } }),
    memberships: await prisma.membership.count({ where: { serverId: id } }),
    invitations: await prisma.invitation.count({ where: { serverId: id } }),
    bans: await prisma.serverBan.count({ where: { serverId: id } }),
    transfers: await prisma.ownershipTransfer.count({ where: { serverId: id } }),
    suspensions: await prisma.serverSuspension.count({ where: { serverId: id } }),
  });
  const seeded = {
    servers: 1,
    channels: 2,
    categories: 1,
    memberships: 2,
    invitations: 1,
    bans: 1,
    transfers: 1,
  };
  const outboxOf = (id: string) =>
    prisma.outboxEvent.findMany({
      where: { payload: { path: ['serverId'], equals: id } },
      orderBy: { createdAt: 'asc' },
    });

  const app = createApp(prisma, {}, {}, {}, { secret: TEST_JWT_SECRET });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(
    () =>
      new Promise<void>((resolve, reject) =>
        app.close((error) => (error ? reject(error) : resolve())),
      ),
  );
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const remove = (id: string, headers: Record<string, string>, confirmationName = 'Investigado') =>
    fetch(`${base}/staff/servers/${id}`, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ reason, confirmationName }),
    });

  await t.test('a non staff user cannot delete, even forging X-User-Role', async () => {
    const forged = { 'x-user-id': memberId, 'x-user-role': 'staff' };
    assert.equal((await remove(targetId, forged)).status, 401);
    assert.equal((await remove(targetId, bearer(signAccessToken(ownerId, 'user')))).status, 403);
    // Ni el owner por la ruta de staff: la decisión es de la plataforma.
    assert.deepEqual(await counts(targetId), { ...seeded, suspensions: 1 });
  });

  await t.test('a failure in any step rolls back everything, audit included', async () => {
    const failingDb = prisma.$extends({
      query: {
        outboxEvent: {
          async createMany() {
            throw new Error('outbox unavailable');
          },
        },
      },
    });
    const service = new StaffService(new StaffRepository(failingDb as unknown as PrismaClient));
    await assert.rejects(
      service.deleteServer(targetId, staffId, { reason, confirmationName: 'Investigado' }),
      /outbox unavailable/,
    );
    assert.deepEqual(await counts(targetId), { ...seeded, suspensions: 1 });
    assert.equal(await prisma.staffServerDeletion.count({ where: { serverId: targetId } }), 0);
    assert.equal((await outboxOf(targetId)).length, 2);
  });

  await t.test('staff deletes a suspended server and everything it contains', async () => {
    const response = await remove(targetId, bearer(signAccessToken(staffId)));
    assert.equal(response.status, 204);

    assert.deepEqual(await counts(targetId), {
      servers: 0,
      channels: 0,
      categories: 0,
      memberships: 0,
      invitations: 0,
      bans: 0,
      transfers: 0,
      suspensions: 0,
    });

    const [audit, ...rest] = await prisma.staffServerDeletion.findMany({
      where: { serverId: targetId },
    });
    assert.equal(rest.length, 0);
    assert.equal(audit!.serverName, 'Investigado');
    assert.equal(audit!.ownerId, ownerId);
    assert.equal(audit!.reason, reason);
    assert.equal(audit!.deletedBy, staffId);

    // Se borró todo lo viejo del servidor: el server.created publicado (guarda el
    // nombre) y el membership.added pendiente (obsoleto). Solo quedan los de borrado.
    const outbox = await outboxOf(targetId);
    assert.ok(!outbox.some(({ type }) => type === 'server.created'));
    assert.ok(!outbox.some(({ type }) => type === 'membership.added'));
    const deletion = outbox.filter(({ type }) => type.endsWith('.deleted'));
    assert.deepEqual(deletion.map(({ type }) => type).sort(), [
      'channel.deleted',
      'channel.deleted',
      'server.deleted',
    ]);
    for (const { payload } of deletion) {
      const data = payload as Record<string, unknown>;
      assert.equal(data.deletedBy, staffId);
      assert.equal(data.reason, undefined);
      assert.ok(deletion.every(({ publishedAt }) => publishedAt === null));
    }
  });

  await t.test('the other server, with the same name and members, is intact', async () => {
    assert.deepEqual(await counts(otherId), { ...seeded, suspensions: 0 });
    assert.equal((await outboxOf(otherId)).length, 2);
    assert.equal(
      await prisma.membership.count({ where: { userId: memberId, serverId: otherId } }),
      1,
    );
  });

  await t.test('the deletion cannot be undone or repeated', async () => {
    assert.equal((await remove(targetId, bearer(signAccessToken(staffId)))).status, 404);
    assert.equal(await prisma.staffServerDeletion.count({ where: { serverId: targetId } }), 1);
    // Nadie puede volver a entrar: el link de invitación desapareció con el servidor.
    const joined = await fetch(`${base}/servers/${targetId}/channels`, {
      headers: { 'x-user-id': memberId },
    });
    assert.equal(joined.status, 404);
  });

  await t.test('concurrent deletions: exactly one succeeds and one audit row', async () => {
    const id = randomUUID();
    extraIds.push(id);
    await prisma.server.create({ data: { id, ownerId, name: 'Carrera' } });
    await prisma.channel.create({ data: { serverId: id, name: 'c', type: 'TEXT', position: 0 } });
    const staff = bearer(signAccessToken(staffId));
    const statuses = (
      await Promise.all(Array.from({ length: 4 }, () => remove(id, staff, 'Carrera')))
    )
      .map(({ status }) => status)
      .sort();
    assert.deepEqual(statuses, [204, 404, 404, 404]);
    assert.equal(await prisma.staffServerDeletion.count({ where: { serverId: id } }), 1);
    const events = await outboxOf(id);
    assert.equal(events.filter(({ type }) => type === 'server.deleted').length, 1);
  });
});
