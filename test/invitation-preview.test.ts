import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { assertProblemDetails } from './helpers/problem-details.js';

process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';
process.env.RABBITMQ_URL ??= 'amqp://localhost';
const { createApp } = await import('../src/app.js');

const code = 'a'.repeat(32);
const userId = '22222222-2222-4222-8222-222222222222';
const serverId = '11111111-1111-4111-8111-111111111111';

test('GET invitation preview HTTP contract', async (t) => {
  let reads = 0;
  let transactionCalls = 0;
  let invitation: {
    expiresAt: Date | null;
    maxUses: number | null;
    uses: number;
    revokedAt: Date | null;
    server: { id: string; name: string; iconUrl: string | null };
  } | null = {
    expiresAt: null,
    maxUses: 2,
    uses: 1,
    revokedAt: null,
    server: {
      id: serverId,
      name: 'Engineering',
      iconUrl: 'https://media.discordia.test/icon.png',
    },
  };
  const db = {
    invitation: {
      findUnique: async () => {
        reads++;
        return invitation;
      },
    },
    $transaction: async () => {
      transactionCalls++;
      throw new Error('preview must not open a transaction');
    },
  } as unknown as PrismaClient;
  const app = createApp(db);
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(
    () =>
      new Promise<void>((resolve, reject) =>
        app.close((error) => (error ? reject(error) : resolve())),
      ),
  );
  const baseUrl = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const preview = (targetCode = code, headers: Record<string, string> = { 'x-user-id': userId }) =>
    fetch(`${baseUrl}/invites/${targetCode}`, { headers });

  const response = await preview();
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    serverId,
    serverName: 'Engineering',
    serverIconUrl: 'https://media.discordia.test/icon.png',
  });
  assert.equal(invitation.uses, 1);
  assert.equal(transactionCalls, 0);

  const readsBeforeUnauthorized = reads;
  await assertProblemDetails(await preview(code, {}), {
    status: 401,
    instance: `/invites/${code}`,
  });
  assert.equal(reads, readsBeforeUnauthorized);

  const unavailable = [
    null,
    { ...invitation, expiresAt: new Date(Date.now() - 1) },
    { ...invitation, revokedAt: new Date() },
    { ...invitation, maxUses: 1, uses: 1 },
  ];
  for (const value of unavailable) {
    invitation = value;
    await assertProblemDetails(await preview(), {
      status: 404,
      detail: 'invitation is invalid or unavailable',
      instance: `/invites/${code}`,
    });
  }

  await assertProblemDetails(await preview('invalid'), {
    status: 404,
    detail: 'invitation is invalid or unavailable',
    instance: '/invites/invalid',
  });

  const wrongMethod = await fetch(`${baseUrl}/invites/${code}`, {
    method: 'POST',
    headers: { 'x-user-id': userId },
  });
  await assertProblemDetails(wrongMethod, {
    status: 405,
    detail: 'method not allowed',
    instance: `/invites/${code}`,
  });
  assert.equal(wrongMethod.headers.get('allow'), 'GET');
  assert.equal(transactionCalls, 0);
});
