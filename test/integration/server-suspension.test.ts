import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../../src/app.js';
import { prisma as sharedPrisma } from '../../src/infra/database/prisma.js';
import { hasServerAccess } from '../../src/realtime/protocol.js';
import { createIsolatedPrisma } from '../helpers/isolated-schema.js';
import { assertProblemDetails } from '../helpers/problem-details.js';
import { bearer, signAccessToken, TEST_JWT_SECRET } from '../helpers/tokens.js';
import { ALL_PERMISSIONS } from '../../src/modules/roles/permissions.js';

// CA 1 y CA 2 de "Suspender servidor completo" contra PostgreSQL real.
test('server suspension blocks every member operation and reactivation restores it', async (t) => {
  const prisma = await createIsolatedPrisma(t);
  t.after(() => sharedPrisma.$disconnect());
  const app = createApp(
    prisma,
    {},
    {},
    { secret: TEST_JWT_SECRET },
    { secret: TEST_JWT_SECRET, isSessionRevoked: async () => false },
  );
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(
    () =>
      new Promise<void>((resolve, reject) =>
        app.close((error) => (error ? reject(error) : resolve())),
      ),
  );
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const call = (
    method: string,
    path: string,
    userId?: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) =>
    fetch(base + path, {
      method,
      headers: {
        ...(userId ? { 'x-user-id': userId } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const ok = async (response: Response, status = 200) => {
    assert.equal(response.status, status, await response.clone().text());
    return response.status === 204 ? null : response.json();
  };

  const ownerId = randomUUID();
  const memberId = randomUUID();
  const outsiderId = randomUUID();
  const staffId = randomUUID();
  const staff = bearer(signAccessToken(staffId));

  // Servidor investigado (A) y otro servidor del mismo miembro (B), creados por la API real.
  const serverA = await ok(await call('POST', '/servers', ownerId, { name: 'Investigado' }), 201);
  const serverB = await ok(await call('POST', '/servers', memberId, { name: 'Ajeno' }), 201);
  const invitation = await ok(
    await call('POST', `/servers/${serverA.id}/invites`, ownerId, {}),
    201,
  );
  await ok(await call('POST', `/invites/${invitation.code}/join`, memberId));
  const category = await ok(
    await call('POST', `/servers/${serverA.id}/categories`, ownerId, { name: 'Texto' }),
    201,
  );
  const transfer = await ok(
    await call('POST', `/servers/${serverA.id}/ownership-transfers`, ownerId, {
      recipientId: memberId,
    }),
    201,
  );
  const [channelA] = await ok(await call('GET', `/servers/${serverA.id}/channels`, memberId));
  const [channelB] = await ok(await call('GET', `/servers/${serverB.id}/channels`, memberId));
  const membershipCheck = (channelId: string, userId = memberId) =>
    call('GET', `/internal/channels/${channelId}/membership?userId=${userId}`);
  const realtime = (serverId: string, userId = memberId) =>
    call(
      'GET',
      `/servers/${serverId}/realtime`,
      undefined,
      undefined,
      bearer(signAccessToken(userId, 'user')),
    );

  const snapshot = async () => ({
    memberships: await prisma.membership.findMany({
      where: { serverId: serverA.id },
      orderBy: { userId: 'asc' },
    }),
    channels: await prisma.channel.findMany({
      where: { serverId: serverA.id },
      orderBy: { id: 'asc' },
    }),
    categories: await prisma.category.findMany({ where: { serverId: serverA.id } }),
    invitations: await prisma.invitation.findMany({ where: { serverId: serverA.id } }),
    transfers: await prisma.ownershipTransfer.findMany({ where: { serverId: serverA.id } }),
  });
  const before = await snapshot();
  assert.equal(before.memberships.length, 2);

  await t.test('CA 1: staff confirms the suspension', async () => {
    const body = await ok(
      await call(
        'POST',
        `/staff/servers/${serverA.id}/suspend`,
        undefined,
        { reason: 'denuncia' },
        staff,
      ),
    );
    assert.equal(body.status, 'suspended');
    assert.equal(body.memberCount, 2);
  });

  await t.test('CA 1: no member (owner included) can read or change anything', async () => {
    const suspended = { status: 403, detail: 'server is suspended' };
    const blocked: Array<[string, string, string, unknown?]> = [
      // lecturas
      ['GET', `/servers/${serverA.id}/channels`, memberId],
      ['GET', `/servers/${serverA.id}/categories`, memberId],
      ['GET', `/servers/${serverA.id}/members`, memberId],
      ['GET', `/servers/${serverA.id}/channels`, ownerId],
      ['GET', `/servers/${serverA.id}/bans`, ownerId],
      ['GET', `/invites/${invitation.code}`, outsiderId],
      // escrituras del owner
      ['POST', `/servers/${serverA.id}/channels`, ownerId, { name: 'nuevo', type: 'TEXT' }],
      ['PATCH', `/servers/${serverA.id}/channels/${channelA.id}`, ownerId, { name: 'renombrado' }],
      ['DELETE', `/servers/${serverA.id}/channels/${channelA.id}`, ownerId, { confirm: true }],
      ['POST', `/servers/${serverA.id}/categories`, ownerId, { name: 'Otra' }],
      ['PATCH', `/servers/${serverA.id}/categories/${category.id}`, ownerId, { position: 0 }],
      ['POST', `/servers/${serverA.id}/invites`, ownerId, {}],
      ['DELETE', `/servers/${serverA.id}/invites/${invitation.id}`, ownerId],
      ['POST', `/servers/${serverA.id}/bans`, ownerId, { userId: memberId }],
      ['DELETE', `/servers/${serverA.id}/bans/${outsiderId}`, ownerId],
      ['DELETE', `/servers/${serverA.id}`, ownerId, { confirmationName: 'Investigado' }],
      // operaciones de miembros y transferencias pendientes (P4)
      ['DELETE', `/servers/${serverA.id}/members/me`, memberId],
      ['POST', `/invites/${invitation.code}/join`, outsiderId],
      ['POST', `/invites/${invitation.code}/join`, memberId],
      ['POST', `/servers/${serverA.id}/ownership-transfers`, ownerId, { recipientId: memberId }],
      ['POST', `/servers/${serverA.id}/ownership-transfers/${transfer.id}/accept`, memberId],
      ['POST', `/servers/${serverA.id}/ownership-transfers/${transfer.id}/reject`, memberId],
      ['POST', `/servers/${serverA.id}/ownership-transfers/${transfer.id}/cancel`, ownerId],
    ];
    for (const [method, path, userId, body] of blocked) {
      await assertProblemDetails(await call(method, path, userId, body), {
        ...suspended,
        instance: path.split('?')[0],
      });
    }
  });

  await t.test(
    'CA 1: messaging/voice see 200 { allowed: false } and realtime is denied',
    async () => {
      assert.deepEqual(await ok(await membershipCheck(channelA.id)), {
        allowed: false,
        serverId: serverA.id,
        channelType: 'TEXT',
        permissions: [],
        blockedWords: [],
      });
      assert.deepEqual(await ok(await membershipCheck(channelA.id, ownerId)), {
        allowed: false,
        serverId: serverA.id,
        channelType: 'TEXT',
        permissions: [],
        blockedWords: [],
      });
      await assertProblemDetails(await realtime(serverA.id), {
        status: 403,
        detail: 'server membership denied',
      });
      assert.equal(await hasServerAccess(prisma, serverA.id, ownerId), false);
    },
  );

  await t.test('CA 1: the suspended server is still listed with its status (P3)', async () => {
    const { data } = await ok(await call('GET', '/servers/me', memberId));
    assert.deepEqual(
      data.map((server: { id: string; status: string }) => [server.id, server.status]),
      [
        [serverB.id, 'active'],
        [serverA.id, 'suspended'],
      ],
    );
  });

  await t.test('CA 1: other servers of the same member are not affected', async () => {
    assert.equal(
      (await ok(await call('GET', `/servers/${serverB.id}/channels`, memberId))).length,
      2,
    );
    assert.deepEqual(await ok(await membershipCheck(channelB.id)), {
      allowed: true,
      serverId: serverB.id,
      channelType: 'TEXT',
      permissions: [...ALL_PERMISSIONS],
      blockedWords: [],
      serverName: 'Ajeno',
      channelName: channelB.name,
    });
    assert.equal((await realtime(serverB.id)).status, 200);
  });

  await t.test('CA 1: content, memberships and pending transfers are preserved', async () => {
    assert.deepEqual(await snapshot(), before);
    assert.equal(before.transfers[0]!.status, 'PENDING');
  });

  await t.test('CA 2: staff lifts the suspension and access comes back as it was', async () => {
    const body = await ok(
      await call('POST', `/staff/servers/${serverA.id}/reactivate`, undefined, undefined, staff),
    );
    assert.equal(body.status, 'active');

    // Mismas filas (ids, joinedAt, canales): nada se reconstruyó.
    assert.deepEqual(await snapshot(), before);
    assert.equal(
      (await ok(await call('GET', `/servers/${serverA.id}/channels`, memberId))).length,
      2,
    );
    assert.equal(
      (await ok(await call('GET', `/servers/${serverA.id}/members`, memberId))).data.length,
      2,
    );
    assert.deepEqual(await ok(await membershipCheck(channelA.id)), {
      allowed: true,
      serverId: serverA.id,
      channelType: 'TEXT',
      permissions: ['CONNECT_VOICE', 'MENTION_ROLES', 'SEND_MESSAGES', 'VIEW_CHANNEL'],
      blockedWords: [],
      serverName: 'Investigado',
      channelName: channelA.name,
    });
    assert.equal((await realtime(serverA.id)).status, 200);
    const { data } = await ok(await call('GET', '/servers/me', memberId));
    assert.ok(data.every((server: { status: string }) => server.status === 'active'));

    // La transferencia que quedó pendiente se puede retomar.
    const accepted = await ok(
      await call(
        'POST',
        `/servers/${serverA.id}/ownership-transfers/${transfer.id}/accept`,
        memberId,
      ),
    );
    assert.equal(accepted.status, 'ACCEPTED');
  });

  await t.test('history and outbox record both transitions', async () => {
    const history = await ok(
      await call('GET', `/staff/servers/${serverA.id}/suspensions`, undefined, undefined, staff),
    );
    assert.equal(history.data.length, 1);
    assert.equal(history.data[0].reason, 'denuncia');
    assert.equal(history.data[0].suspendedBy, staffId);
    assert.equal(history.data[0].reactivatedBy, staffId);

    const events = await prisma.outboxEvent.findMany({
      where: { type: { in: ['server.suspended', 'server.reactivated'] } },
      orderBy: { occurredAt: 'asc' },
    });
    assert.deepEqual(
      events.map((event) => event.type),
      ['server.suspended', 'server.reactivated'],
    );
    const suspendedPayload = events[0]!.payload as { serverId: string; channelIds: string[] };
    assert.equal(suspendedPayload.serverId, serverA.id);
    assert.deepEqual(
      [...suspendedPayload.channelIds].sort(),
      before.channels.map((channel) => channel.id).sort(),
    );
  });

  await t.test('concurrent suspensions: exactly one wins, one open suspension', async () => {
    const responses = await Promise.all(
      Array.from({ length: 4 }, () =>
        call(
          'POST',
          `/staff/servers/${serverB.id}/suspend`,
          undefined,
          { reason: 'carrera' },
          staff,
        ),
      ),
    );
    assert.deepEqual(responses.map((response) => response.status).sort(), [200, 409, 409, 409]);
    assert.equal(
      await prisma.serverSuspension.count({ where: { serverId: serverB.id, reactivatedAt: null } }),
      1,
    );
  });

  await t.test('the partial unique index rejects a second open suspension', async () => {
    await assert.rejects(
      prisma.serverSuspension.create({
        data: { serverId: serverB.id, reason: 'duplicada', suspendedBy: staffId },
      }),
      { code: 'P2002' },
    );
  });
});
