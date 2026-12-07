import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/infra/database/prisma.js';
import type { MessageLookup, ReportedMessage } from '../../src/modules/reports/index.js';
import { assertProblemDetails } from '../helpers/problem-details.js';

const expectProblem = (response: Response, status: number, instance: string, code?: string) =>
  assertProblemDetails(response, { status, instance, ...(code ? { code } : {}) });

test('server reports against PostgreSQL', async (t) => {
  const ownerId = randomUUID();
  const adminId = randomUUID();
  const reporterId = randomUUID();
  const targetId = randomUUID();
  const outsiderId = randomUUID();
  const server = await prisma.server.create({ data: { name: 'Reports integration', ownerId } });
  const otherServer = await prisma.server.create({ data: { name: 'Other server', ownerId } });
  for (const userId of [ownerId, adminId, reporterId, targetId]) {
    await prisma.membership.create({ data: { serverId: server.id, userId } });
  }
  const adminRole = await prisma.role.create({
    data: { serverId: server.id, name: 'Admins', position: 0, permissions: ['ADMINISTRATOR'] },
  });
  await prisma.membershipRole.create({
    data: {
      roleId: adminRole.id,
      membershipId: (
        await prisma.membership.findUniqueOrThrow({
          where: { serverId_userId: { serverId: server.id, userId: adminId } },
        })
      ).id,
    },
  });
  const channel = await prisma.channel.create({
    data: { serverId: server.id, name: 'general', type: 'TEXT', position: 0 },
  });
  const otherChannel = await prisma.channel.create({
    data: { serverId: otherServer.id, name: 'general', type: 'TEXT', position: 0 },
  });

  const messages = new Map<string, ReportedMessage>();
  const addMessage = (channelId: string, authorId: string, content: string) => {
    const message: ReportedMessage = {
      messageId: randomUUID(),
      channelId,
      authorId,
      content,
      attachments: [],
    };
    messages.set(message.messageId, message);
    return message;
  };
  const messageLookup: MessageLookup = { find: async (id) => messages.get(id) ?? null };

  const app = createApp(prisma, {}, {}, {}, {}, { messageLookup });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const baseUrl = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const reportsPath = `/servers/${server.id}/reports`;

  t.after(async () => {
    try {
      if (app.listening) {
        await new Promise<void>((resolve, reject) =>
          app.close((error) => (error ? reject(error) : resolve())),
        );
      }
      for (const serverId of [server.id, otherServer.id]) {
        await prisma.outboxEvent.deleteMany({
          where: { payload: { path: ['serverId'], equals: serverId } },
        });
        await prisma.channel.deleteMany({ where: { serverId } });
      }
      await prisma.server.deleteMany({ where: { id: { in: [server.id, otherServer.id] } } });
    } finally {
      await prisma.$disconnect();
    }
  });

  const report = (body: Record<string, unknown>, actorId = reporterId) =>
    fetch(baseUrl + reportsPath, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-user-id': actorId },
      body: JSON.stringify(body),
    });
  const list = (actorId: string, query = '') =>
    fetch(`${baseUrl}${reportsPath}${query}`, { headers: { 'x-user-id': actorId } });
  const resolve = (reportId: string, status: string, actorId = adminId) =>
    fetch(`${baseUrl}${reportsPath}/${reportId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', 'x-user-id': actorId },
      body: JSON.stringify({ status }),
    });
  const reportEvents = (type: string) =>
    prisma.outboxEvent.findMany({
      where: { type, payload: { path: ['serverId'], equals: server.id } },
      orderBy: { createdAt: 'asc' },
    });

  await t.test('CA 1: a member reports a user and every reviewer is notified', async () => {
    const response = await report({ targetType: 'USER', userId: targetId, reason: '  spam  ' });
    assert.equal(response.status, 201);
    const body = await response.json();
    assert.equal(body.targetType, 'USER');
    assert.equal(body.targetUserId, targetId);
    assert.equal(body.reporterId, reporterId);
    assert.equal(body.reason, 'spam');
    assert.equal(body.status, 'PENDING');
    assert.equal(body.messageId, null);

    const [event] = await reportEvents('report.created');
    assert.ok(event);
    const payload = event.payload as Record<string, unknown>;
    assert.equal(payload.reportId, body.id);
    assert.equal(payload.targetType, 'USER');
    // Solo ids: ni el motivo ni el contenido viajan en el evento.
    assert.equal('reason' in payload, false);
    assert.deepEqual([...(payload.reviewerIds as string[])].sort(), [ownerId, adminId].sort());
  });

  await t.test('CA 1: a message report keeps a copy of its content', async () => {
    const message = addMessage(channel.id, targetId, 'mensaje ofensivo');
    const image = {
      url: 'https://media.test/attachment/foto.png',
      name: 'foto.png',
      contentType: 'image/png',
      sizeBytes: 2048,
    };
    message.attachments = [image];
    const response = await report({
      targetType: 'MESSAGE',
      messageId: message.messageId,
      reason: 'insultos',
    });
    assert.equal(response.status, 201);
    const body = await response.json();
    assert.equal(body.targetUserId, targetId);
    assert.equal(body.channelId, channel.id);
    assert.equal(body.messageContent, 'mensaje ofensivo');
    assert.deepEqual(body.messageAttachments, [image]);

    // El autor lo edita en messaging: el moderador sigue viendo lo reportado.
    message.content = 'editado';
    message.attachments = [];
    const listed = await (await list(adminId)).json();
    const stored = listed.data.find((item: { id: string }) => item.id === body.id);
    assert.equal(stored.messageContent, 'mensaje ofensivo');
    assert.deepEqual(stored.messageAttachments, [image]);
  });

  await t.test('CA 2: a second pending report on the same content is rejected', async () => {
    const response = await report({ targetType: 'USER', userId: targetId, reason: 'otra vez' });
    const problem = await expectProblem(response, 409, reportsPath, 'REPORT_ALREADY_PENDING');
    assert.equal(problem.detail, 'you already have a pending report on this content');
    const pending = await prisma.serverReport.count({
      where: { serverId: server.id, reporterId, targetUserId: targetId, targetType: 'USER' },
    });
    assert.equal(pending, 1);
  });

  await t.test('CA 2: concurrent duplicates leave exactly one pending report', async () => {
    const message = addMessage(channel.id, targetId, 'carrera');
    const body = { targetType: 'MESSAGE', messageId: message.messageId, reason: 'race' };
    const statuses = (await Promise.all([report(body), report(body), report(body)]))
      .map((response) => response.status)
      .sort();
    assert.deepEqual(statuses, [201, 409, 409]);
    assert.equal(await prisma.serverReport.count({ where: { messageId: message.messageId } }), 1);
  });

  await t.test('other members can still report the same content', async () => {
    const response = await report(
      { targetType: 'USER', userId: targetId, reason: 'yo también' },
      adminId,
    );
    assert.equal(response.status, 201);
  });

  await t.test('only reviewers list reports, newest first', async () => {
    await expectProblem(await list(reporterId), 403, reportsPath);
    await expectProblem(await list(outsiderId), 403, reportsPath);

    for (const actorId of [ownerId, adminId]) {
      const response = await list(actorId);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      const { data } = await response.json();
      assert.equal(data.length, 4);
      const times = data.map((item: { createdAt: string }) => item.createdAt);
      assert.deepEqual(times, [...times].sort().reverse());
    }

    const firstPage = await (await list(ownerId, '?limit=3')).json();
    assert.equal(firstPage.data.length, 3);
    assert.ok(firstPage.nextCursor);
    const secondPage = await (
      await list(ownerId, `?limit=3&cursor=${firstPage.nextCursor}`)
    ).json();
    assert.equal(secondPage.data.length, 1);
    assert.equal(secondPage.nextCursor, null);
  });

  await t.test('resolving closes the report once and allows reporting again', async () => {
    const [pending] = await prisma.serverReport.findMany({
      where: { serverId: server.id, reporterId, targetType: 'USER' },
    });
    assert.ok(pending);

    await expectProblem(
      await resolve(pending.id, 'RESOLVED', reporterId),
      403,
      `${reportsPath}/${pending.id}`,
    );

    const response = await resolve(pending.id, 'DISMISSED');
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.status, 'DISMISSED');
    assert.equal(body.resolvedBy, adminId);
    assert.ok(body.resolvedAt);

    await expectProblem(
      await resolve(pending.id, 'RESOLVED', ownerId),
      409,
      `${reportsPath}/${pending.id}`,
      'REPORT_ALREADY_CLOSED',
    );

    const [event] = await reportEvents('report.resolved');
    assert.ok(event);
    const payload = event.payload as Record<string, unknown>;
    assert.equal(payload.reportId, pending.id);
    assert.equal(payload.status, 'DISMISSED');

    const dismissed = await (await list(ownerId, '?status=DISMISSED')).json();
    assert.deepEqual(
      dismissed.data.map((item: { id: string }) => item.id),
      [pending.id],
    );

    const again = await report({ targetType: 'USER', userId: targetId, reason: 'sigue' });
    assert.equal(again.status, 201);
  });

  await t.test('rejects invalid targets', async () => {
    await expectProblem(
      await report({ targetType: 'USER', userId: reporterId, reason: 'yo' }),
      400,
      reportsPath,
    );
    const own = addMessage(channel.id, reporterId, 'mío');
    await expectProblem(
      await report({ targetType: 'MESSAGE', messageId: own.messageId, reason: 'x' }),
      400,
      reportsPath,
    );
    await expectProblem(
      await report({ targetType: 'USER', userId: outsiderId, reason: 'x' }),
      404,
      reportsPath,
    );
    const foreign = addMessage(otherChannel.id, ownerId, 'de otro servidor');
    await expectProblem(
      await report({ targetType: 'MESSAGE', messageId: foreign.messageId, reason: 'x' }),
      404,
      reportsPath,
    );
    await expectProblem(
      await report({ targetType: 'MESSAGE', messageId: randomUUID(), reason: 'x' }),
      404,
      reportsPath,
    );
    await expectProblem(
      await report({ targetType: 'USER', userId: targetId, reason: '   ' }),
      400,
      reportsPath,
    );
    await expectProblem(
      await report({ targetType: 'USER', userId: targetId, reason: 'x' }, outsiderId),
      403,
      reportsPath,
    );
  });

  await t.test('a suspended server accepts no reports', async () => {
    await prisma.server.update({ where: { id: server.id }, data: { suspendedAt: new Date() } });
    try {
      await expectProblem(
        await report({ targetType: 'USER', userId: ownerId, reason: 'x' }),
        403,
        reportsPath,
      );
      await expectProblem(await list(ownerId), 403, reportsPath);
    } finally {
      await prisma.server.update({ where: { id: server.id }, data: { suspendedAt: null } });
    }
  });

  await t.test('the database itself rejects a second pending report', async () => {
    await assert.rejects(
      prisma.serverReport.create({
        data: {
          serverId: server.id,
          reporterId: adminId,
          targetType: 'USER',
          targetUserId: targetId,
          reason: 'directo',
        },
      }),
      (error: unknown) => (error as { code?: string }).code === 'P2002',
    );
  });

  await t.test('deleting the server deletes its reports', async () => {
    const temp = await prisma.server.create({ data: { name: 'Temp', ownerId } });
    await prisma.serverReport.create({
      data: {
        serverId: temp.id,
        reporterId,
        targetType: 'USER',
        targetUserId: targetId,
        reason: 'x',
      },
    });
    await prisma.server.delete({ where: { id: temp.id } });
    assert.equal(await prisma.serverReport.count({ where: { serverId: temp.id } }), 0);
  });
});
