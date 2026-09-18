import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import test from 'node:test';
import { prisma } from '../../src/infra/database/prisma.js';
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

const waitUntilReady = async (url: string, processExited: () => boolean): Promise<void> => {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (processExited()) throw new Error('application process exited during startup');
    try {
      if ((await request(`${url}/livez`)).status === 200) return;
    } catch {
      // The TCP listener may not be ready yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('application did not become ready within 10 seconds');
};

test('built application serves critical flows through a real process and PostgreSQL', async (t) => {
  const port = await availablePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const ownerId = randomUUID();
  const joiningUserId = randomUUID();
  let stdout = '';
  let stderr = '';
  let exited = false;
  const child = spawn(process.execPath, ['dist/index.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      NODE_ENV: 'test',
      PORT: String(port),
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

      const servers = await prisma.server.findMany({ where: { ownerId }, select: { id: true } });
      const serverIds = servers.map(({ id }) => id);
      if (serverIds.length) {
        await prisma.outboxEvent.deleteMany({
          where: {
            OR: serverIds.map((serverId) => ({
              payload: { path: ['serverId'], equals: serverId },
            })),
          },
        });
        await prisma.channel.deleteMany({ where: { serverId: { in: serverIds } } });
        await prisma.category.deleteMany({ where: { serverId: { in: serverIds } } });
        await prisma.server.deleteMany({ where: { id: { in: serverIds } } });
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  await waitUntilReady(baseUrl, () => exited);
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
        ownerId,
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
        ownerId,
      },
    ],
  });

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
