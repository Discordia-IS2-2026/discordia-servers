import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import test from 'node:test';
import { prisma } from '../../src/infra/database/prisma.js';
import { mediaUrl } from '../helpers/media.js';
import { assertProblemDetails } from '../helpers/problem-details.js';

const availablePort = async (): Promise<number> => {
  const probe = createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const address = probe.address();
  assert.ok(address && typeof address === 'object');
  const port = address.port;
  await new Promise<void>((resolve, reject) =>
    probe.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
};

const request = (url: string, init: RequestInit = {}): Promise<Response> => {
  const headers = new Headers(init.headers);
  headers.set('connection', 'close');
  return fetch(url, { ...init, headers });
};

const waitUntilReady = async (
  url: string,
  processExited: () => boolean,
  startupOutput: () => string,
): Promise<void> => {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (processExited())
      throw new Error(`application process exited during startup\n${startupOutput()}`);
    try {
      if ((await request(`${url}/livez`)).status === 200) return;
    } catch {
      // The TCP listener may not be ready yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`application did not become ready within 10 seconds\n${startupOutput()}`);
};

test('built application serves critical flows through a real process and PostgreSQL', async (t) => {
  const port = await availablePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const ownerId = randomUUID();
  const joiningUserId = randomUUID();
  const serverIds = new Set<string>();
  let stdout = '';
  let stderr = '';
  let exited = false;
  const child = spawn(process.execPath, ['dist/index.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      NODE_ENV: 'test',
      PORT: String(port),
      RABBITMQ_AUTH_PORT: '0',
      LOG_LEVEL: 'silent',
      RABBITMQ_URL: process.env.RABBITMQ_URL ?? 'amqp://unused',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk: Buffer) => {
    stdout += chunk.toString();
  });
  child.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  child.once('exit', () => {
    exited = true;
  });

  t.after(async () => {
    try {
      if (!exited) {
        await new Promise<void>((resolve) => {
          const timeout = setTimeout(() => child.kill('SIGKILL'), 5_000);
          child.once('exit', () => {
            clearTimeout(timeout);
            resolve();
          });
          child.kill('SIGTERM');
        });
      }

      const ids = [...serverIds];
      if (ids.length) {
        await prisma.outboxEvent.deleteMany({
          where: {
            OR: ids.map((serverId) => ({
              payload: { path: ['serverId'], equals: serverId },
            })),
          },
        });
        await prisma.channel.deleteMany({ where: { serverId: { in: ids } } });
        await prisma.category.deleteMany({ where: { serverId: { in: ids } } });
        await prisma.server.deleteMany({ where: { id: { in: ids } } });
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  await waitUntilReady(
    baseUrl,
    () => exited,
    () =>
      `exitCode: ${child.exitCode}\nsignal: ${child.signalCode}\nstdout:\n${stdout}\nstderr:\n${stderr}`,
  );
  assert.equal((await request(`${baseUrl}/livez`)).status, 200);
  assert.equal((await request(`${baseUrl}/readyz`)).status, 200);

  const invalid = await request(`${baseUrl}/servers`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-user-id': ownerId },
    body: JSON.stringify({ name: '   ' }),
  });
  await assertProblemDetails(invalid, {
    status: 400,
    detail: 'name must contain between 1 and 100 characters',
    instance: '/servers',
  });

  const createServerResponse = await request(`${baseUrl}/servers`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-user-id': ownerId },
    body: JSON.stringify({ name: 'E2E community' }),
  });
  const createdServer = await createServerResponse.json();
  assert.equal(createServerResponse.status, 201, JSON.stringify(createdServer));
  serverIds.add(createdServer.id);
  assert.equal(
    await prisma.membership.count({ where: { serverId: createdServer.id, userId: ownerId } }),
    1,
  );
  assert.equal(await prisma.channel.count({ where: { serverId: createdServer.id } }), 2);
  assert.equal(
    await prisma.outboxEvent.count({
      where: { payload: { path: ['serverId'], equals: createdServer.id } },
    }),
    2,
  );

  const roleIds: string[] = [];
  for (const name of ['Member', 'Moderator']) {
    const response = await request(`${baseUrl}/servers/${createdServer.id}/roles`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-user-id': ownerId },
      body: JSON.stringify({ name }),
    });
    assert.equal(response.status, 201);
    roleIds.push((await response.json()).id);
  }
  const reordered = await request(`${baseUrl}/servers/${createdServer.id}/roles/order`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', 'x-user-id': ownerId },
    body: JSON.stringify({ roleIds }),
  });
  assert.equal(reordered.status, 200);
  assert.deepEqual(
    (await reordered.json()).data.map((role: { id: string }) => role.id),
    roleIds,
  );
  assert.deepEqual(
    (
      await prisma.role.findMany({
        where: { serverId: createdServer.id },
        orderBy: { position: 'desc' },
      })
    ).map((role) => role.id),
    roleIds,
  );

  const roleContextResponse = await request(
    `${baseUrl}/servers/${createdServer.id}/roles/management-context`,
    {
      headers: { 'x-user-id': ownerId },
    },
  );
  assert.equal(roleContextResponse.status, 200);
  assert.equal(roleContextResponse.headers.get('cache-control'), 'private, no-store');
  const roleContext = await roleContextResponse.json();
  assert.equal(roleContext.actor.isOwner, true);
  assert.equal(roleContext.actor.canCreateRoles, true);
  assert.deepEqual(
    roleContext.roles.map((role: { id: string }) => role.id),
    roleIds,
  );

  const ownerServersResponse = await request(`${baseUrl}/servers/me`, {
    headers: { 'x-user-id': ownerId },
  });
  assert.equal(ownerServersResponse.status, 200);
  assert.deepEqual(await ownerServersResponse.json(), {
    data: [
      {
        id: createdServer.id,
        name: createdServer.name,
        iconUrl: createdServer.iconUrl,
        bannerUrl: null,
        ownerId,
        status: 'active',
      },
    ],
  });

  const createInvitationResponse = await request(`${baseUrl}/servers/${createdServer.id}/invites`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-user-id': ownerId },
    body: JSON.stringify({ maxUses: 2 }),
  });
  const invitation = await createInvitationResponse.json();
  assert.equal(createInvitationResponse.status, 201, JSON.stringify(invitation));
  assert.equal(
    (await prisma.invitation.findUniqueOrThrow({ where: { id: invitation.id } })).code,
    invitation.code,
  );

  const previewResponse = await request(`${baseUrl}/invites/${invitation.code}`, {
    headers: { 'x-user-id': joiningUserId },
  });
  assert.equal(previewResponse.status, 200);
  assert.deepEqual(await previewResponse.json(), {
    serverId: createdServer.id,
    serverName: createdServer.name,
    serverIconUrl: createdServer.iconUrl,
  });
  assert.equal(
    (await prisma.invitation.findUniqueOrThrow({ where: { id: invitation.id } })).uses,
    0,
  );

  const joinResponse = await request(`${baseUrl}/invites/${invitation.code}/join`, {
    method: 'POST',
    headers: { 'x-user-id': joiningUserId },
  });
  assert.equal(joinResponse.status, 200);
  assert.deepEqual(await joinResponse.json(), {
    serverId: createdServer.id,
    alreadyMember: false,
  });
  assert.equal(
    await prisma.membership.count({
      where: { serverId: createdServer.id, userId: joiningUserId },
    }),
    1,
  );
  assert.equal(
    (await prisma.invitation.findUniqueOrThrow({ where: { id: invitation.id } })).uses,
    1,
  );

  const repeatedJoin = await request(`${baseUrl}/invites/${invitation.code}/join`, {
    method: 'POST',
    headers: { 'x-user-id': joiningUserId },
  });
  assert.equal(repeatedJoin.status, 200);
  assert.deepEqual(await repeatedJoin.json(), {
    serverId: createdServer.id,
    alreadyMember: true,
  });
  assert.equal(
    (await prisma.invitation.findUniqueOrThrow({ where: { id: invitation.id } })).uses,
    1,
  );
  assert.equal(
    await prisma.outboxEvent.count({
      where: {
        type: 'membership.added',
        payload: { path: ['userId'], equals: joiningUserId },
      },
    }),
    1,
  );

  const joinedUserServersResponse = await request(`${baseUrl}/servers/me`, {
    headers: { 'x-user-id': joiningUserId },
  });
  assert.equal(joinedUserServersResponse.status, 200);
  assert.deepEqual(await joinedUserServersResponse.json(), {
    data: [
      {
        id: createdServer.id,
        name: createdServer.name,
        iconUrl: createdServer.iconUrl,
        bannerUrl: null,
        ownerId,
        status: 'active',
      },
    ],
  });

  // SCRUM-53: the owner edits the settings and the joined member sees them.
  // The custom banner needs boost level 2 (15 active boosts); billing is not part of this run.
  await prisma.serverBoost.createMany({
    data: Array.from({ length: 15 }, () => ({
      serverId: createdServer.id,
      userId: randomUUID(),
      status: 'ACTIVE' as const,
      pricePoints: 100,
    })),
  });
  const bannerUrl = mediaUrl('server_banner/4dfe70ed-1ea9-4537-a571-b3a100a2037f.webp');
  const updateResponse = await request(`${baseUrl}/servers/${createdServer.id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', 'x-user-id': ownerId },
    body: JSON.stringify({ name: 'E2E renamed', bannerUrl }),
  });
  const updated = await updateResponse.json();
  assert.equal(updateResponse.status, 200, JSON.stringify(updated));
  assert.equal(updated.bannerUrl, bannerUrl);
  const forbiddenUpdate = await request(`${baseUrl}/servers/${createdServer.id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', 'x-user-id': joiningUserId },
    body: JSON.stringify({ name: 'Not allowed' }),
  });
  assert.equal(forbiddenUpdate.status, 403);
  const joinedAfterUpdate = await request(`${baseUrl}/servers/me`, {
    headers: { 'x-user-id': joiningUserId },
  });
  assert.deepEqual((await joinedAfterUpdate.json()).data[0], {
    id: createdServer.id,
    name: 'E2E renamed',
    iconUrl: createdServer.iconUrl,
    bannerUrl,
    ownerId,
    status: 'active',
  });
  assert.equal(
    await prisma.outboxEvent.count({
      where: { type: 'server.updated', payload: { path: ['serverId'], equals: createdServer.id } },
    }),
    1,
  );

  const revokeResponse = await request(
    `${baseUrl}/servers/${createdServer.id}/invites/${invitation.id}`,
    { method: 'DELETE', headers: { 'x-user-id': ownerId } },
  );
  const revoked = await revokeResponse.json();
  assert.equal(revokeResponse.status, 200, JSON.stringify(revoked));
  assert.equal(
    (
      await prisma.invitation.findUniqueOrThrow({ where: { id: invitation.id } })
    ).revokedAt?.toISOString(),
    revoked.revokedAt,
  );
  assert.equal(
    await prisma.outboxEvent.count({
      where: {
        type: 'invitation.revoked',
        payload: { path: ['invitationId'], equals: invitation.id },
      },
    }),
    1,
  );

  await t.test(
    'accepted transfer lets the previous owner leave without affecting the new owner',
    async () => {
      const createTransferResponse = await request(
        `${baseUrl}/servers/${createdServer.id}/ownership-transfers`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-user-id': ownerId },
          body: JSON.stringify({ recipientId: joiningUserId }),
        },
      );
      const transfer = await createTransferResponse.json();
      assert.equal(createTransferResponse.status, 201, JSON.stringify(transfer));
      assert.equal(transfer.status, 'PENDING');
      assert.equal(
        (await prisma.server.findUniqueOrThrow({ where: { id: createdServer.id } })).ownerId,
        ownerId,
      );

      const acceptResponse = await request(
        `${baseUrl}/servers/${createdServer.id}/ownership-transfers/${transfer.id}/accept`,
        { method: 'POST', headers: { 'x-user-id': joiningUserId } },
      );
      const accepted = await acceptResponse.json();
      assert.equal(acceptResponse.status, 200, JSON.stringify(accepted));
      assert.equal(accepted.status, 'ACCEPTED');
      assert.ok(accepted.resolvedAt);
      assert.equal(
        (await prisma.server.findUniqueOrThrow({ where: { id: createdServer.id } })).ownerId,
        joiningUserId,
      );
      assert.equal(
        await prisma.membership.count({
          where: { serverId: createdServer.id, userId: { in: [ownerId, joiningUserId] } },
        }),
        2,
      );
      const transferredEvents = await prisma.outboxEvent.findMany({
        where: {
          type: 'ownership.transferred',
          payload: { path: ['transferId'], equals: transfer.id },
        },
      });
      assert.equal(transferredEvents.length, 1);
      // requestedAt: cuándo se pidió la transferencia (lo usa notifications para el aviso).
      const storedTransfer = await prisma.ownershipTransfer.findUniqueOrThrow({
        where: { id: transfer.id },
      });
      const transferredAt = transferredEvents[0]?.occurredAt.toISOString();
      assert.deepEqual(transferredEvents[0]?.payload, {
        transferId: transfer.id,
        serverId: createdServer.id,
        previousOwnerId: ownerId,
        newOwnerId: joiningUserId,
        transferredAt,
        requestedAt: storedTransfer.createdAt.toISOString(),
      });
      const { requestedAt } = transferredEvents[0]?.payload as { requestedAt: string };
      assert.equal(requestedAt, new Date(requestedAt).toISOString(), 'requestedAt is ISO 8601');
      assert.equal(requestedAt, transfer.createdAt);
      assert.ok(Date.parse(requestedAt) <= Date.parse(transferredAt!));

      const previousOwnerBeforeLeave = await request(`${baseUrl}/servers/me`, {
        headers: { 'x-user-id': ownerId },
      });
      assert.equal(previousOwnerBeforeLeave.status, 200);
      assert.equal((await previousOwnerBeforeLeave.json()).data[0]?.ownerId, joiningUserId);

      const leaveResponse = await request(`${baseUrl}/servers/${createdServer.id}/members/me`, {
        method: 'DELETE',
        headers: { 'x-user-id': ownerId },
      });
      assert.equal(leaveResponse.status, 200);
      assert.deepEqual(await leaveResponse.json(), { serverId: createdServer.id, leftNow: true });

      const previousOwnerServers = await request(`${baseUrl}/servers/me`, {
        headers: { 'x-user-id': ownerId },
      });
      assert.equal(previousOwnerServers.status, 200);
      assert.deepEqual(await previousOwnerServers.json(), { data: [] });
      await assertProblemDetails(
        await request(`${baseUrl}/servers/${createdServer.id}/channels`, {
          headers: { 'x-user-id': ownerId },
        }),
        {
          status: 403,
          detail: 'only server members can view channels',
          instance: `/servers/${createdServer.id}/channels`,
        },
      );

      const newOwnerServers = await request(`${baseUrl}/servers/me`, {
        headers: { 'x-user-id': joiningUserId },
      });
      assert.equal(newOwnerServers.status, 200);
      assert.equal((await newOwnerServers.json()).data[0]?.ownerId, joiningUserId);
      assert.equal(
        await prisma.membership.count({
          where: { serverId: createdServer.id, userId: joiningUserId },
        }),
        1,
      );
      assert.equal(
        await prisma.membership.count({ where: { serverId: createdServer.id, userId: ownerId } }),
        0,
      );
      assert.equal(
        await prisma.outboxEvent.count({
          where: {
            type: 'membership.revoked',
            payload: { path: ['serverId'], equals: createdServer.id },
          },
        }),
        1,
      );
    },
  );

  await t.test('rejected transfer keeps the owner and the owner cannot leave', async () => {
    const rejectingOwnerId = randomUUID();
    const rejectingRecipientId = randomUUID();
    const createResponse = await request(`${baseUrl}/servers`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-user-id': rejectingOwnerId },
      body: JSON.stringify({ name: 'Rejected transfer community' }),
    });
    const server = await createResponse.json();
    assert.equal(createResponse.status, 201, JSON.stringify(server));
    serverIds.add(server.id);

    const inviteResponse = await request(`${baseUrl}/servers/${server.id}/invites`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-user-id': rejectingOwnerId },
      body: JSON.stringify({ maxUses: 1 }),
    });
    const invite = await inviteResponse.json();
    assert.equal(inviteResponse.status, 201, JSON.stringify(invite));
    const join = await request(`${baseUrl}/invites/${invite.code}/join`, {
      method: 'POST',
      headers: { 'x-user-id': rejectingRecipientId },
    });
    assert.equal(join.status, 200);

    const createTransfer = await request(`${baseUrl}/servers/${server.id}/ownership-transfers`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-user-id': rejectingOwnerId },
      body: JSON.stringify({ recipientId: rejectingRecipientId }),
    });
    const transfer = await createTransfer.json();
    assert.equal(createTransfer.status, 201, JSON.stringify(transfer));

    const rejectResponse = await request(
      `${baseUrl}/servers/${server.id}/ownership-transfers/${transfer.id}/reject`,
      { method: 'POST', headers: { 'x-user-id': rejectingRecipientId } },
    );
    const rejected = await rejectResponse.json();
    assert.equal(rejectResponse.status, 200, JSON.stringify(rejected));
    assert.equal(rejected.status, 'REJECTED');
    assert.ok(rejected.resolvedAt);
    assert.equal(
      (await prisma.server.findUniqueOrThrow({ where: { id: server.id } })).ownerId,
      rejectingOwnerId,
    );
    assert.equal(
      await prisma.outboxEvent.count({
        where: {
          type: 'ownership.transferred',
          payload: { path: ['transferId'], equals: transfer.id },
        },
      }),
      0,
    );

    await assertProblemDetails(
      await request(`${baseUrl}/servers/${server.id}/members/me`, {
        method: 'DELETE',
        headers: { 'x-user-id': rejectingOwnerId },
      }),
      {
        status: 409,
        detail: 'the server owner must transfer ownership or delete the server before leaving',
        instance: `/servers/${server.id}/members/me`,
      },
    );
    assert.equal(
      await prisma.membership.count({
        where: { serverId: server.id, userId: rejectingOwnerId },
      }),
      1,
    );
  });

  await assertProblemDetails(await request(`${baseUrl}/does-not-exist?secret=hidden`), {
    status: 404,
    detail: 'route not found',
    instance: '/does-not-exist',
  });
  const wrongMethod = await request(`${baseUrl}/servers`);
  await assertProblemDetails(wrongMethod, {
    status: 405,
    detail: 'method not allowed',
    instance: '/servers',
  });
  assert.equal(wrongMethod.headers.get('allow'), 'POST');

  assert.equal(
    exited,
    false,
    `application exited unexpectedly\nstdout:\n${stdout}\nstderr:\n${stderr}`,
  );
});
