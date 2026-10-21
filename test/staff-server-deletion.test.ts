import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { assertProblemDetails } from './helpers/problem-details.js';
import { bearer, signAccessToken, TEST_JWT_SECRET } from './helpers/tokens.js';

process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';
process.env.RABBITMQ_URL ??= 'amqp://localhost';
const { createApp } = await import('../src/app.js');

const serverId = '11111111-1111-4111-8111-111111111111';
const missingServerId = '11111111-1111-4111-8111-999999999999';
const ownerId = '22222222-2222-4222-8222-222222222222';
const staffId = '33333333-3333-4333-8333-333333333333';
const userId = '44444444-4444-4444-8444-444444444444';
const channelIds = ['55555555-5555-4555-8555-000000000001', '55555555-5555-4555-8555-000000000002'];
const channelCreatedAt = new Date('2026-09-20T10:00:00.000Z');

// Base en memoria con lo justo que usa el borrado; $transaction ejecuta sobre la misma base.
const fakeDb = (suspendedAt: Date | null = null) => {
  const state = {
    exists: true,
    calls: [] as string[],
    audit: [] as Record<string, unknown>[],
    outbox: [] as Array<{ id: string; type: string; payload: Record<string, unknown> }>,
  };
  const db = {
    $transaction: async (work: (tx: unknown) => unknown) => work(db),
    server: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        state.exists && where.id === serverId
          ? { id: serverId, name: 'Investigado', ownerId, suspendedAt }
          : null,
      delete: async () => {
        state.calls.push('server');
        state.exists = false;
      },
    },
    channel: {
      findMany: async () => channelIds.map((id) => ({ id, createdAt: channelCreatedAt })),
      deleteMany: async () => {
        state.calls.push('channels');
      },
    },
    category: {
      deleteMany: async () => {
        state.calls.push('categories');
      },
    },
    staffServerDeletion: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        state.calls.push('audit');
        state.audit.push(data);
        return data;
      },
    },
    outboxEvent: {
      deleteMany: async () => {
        state.calls.push('published-outbox');
      },
      createMany: async ({ data }: { data: typeof state.outbox }) => {
        state.calls.push('outbox');
        state.outbox.push(...structuredClone(data));
      },
    },
  };
  return { db: db as unknown as PrismaClient, state };
};

const startApp = async (
  t: test.TestContext,
  db: PrismaClient,
  isSessionRevoked = async () => false,
) => {
  const app = createApp(db, {}, {}, {}, { secret: TEST_JWT_SECRET, isSessionRevoked });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(
    () =>
      new Promise<void>((resolve, reject) =>
        app.close((error) => (error ? reject(error) : resolve())),
      ),
  );
  return `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
};

const validBody = { reason: 'Incumple los términos', confirmationName: 'Investigado' };

test('DELETE /staff/servers/:id HTTP contract', async (t) => {
  const { db, state } = fakeDb();
  const base = await startApp(t, db);
  const staff = bearer(signAccessToken(staffId));
  const remove = (
    body: unknown = validBody,
    headers: Record<string, string> = staff,
    id = serverId,
  ) =>
    fetch(`${base}/staff/servers/${id}`, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });

  await t.test('only staff with a valid token reaches the service, before the body', async () => {
    // Body inválido a propósito: el rol se valida antes y no se revela nada más.
    await assertProblemDetails(await remove({}, {}), { status: 401 });
    await assertProblemDetails(await remove({}, { 'x-user-id': staffId, 'x-user-role': 'staff' }), {
      status: 401,
    });
    await assertProblemDetails(await remove({}, bearer(signAccessToken(userId, 'user'))), {
      status: 403,
    });
    await assertProblemDetails(
      await remove({}, bearer(signAccessToken(staffId, 'staff', { type: 'refresh' }))),
      { status: 401 },
    );
    await assertProblemDetails(
      await remove({}, bearer(signAccessToken(staffId, 'staff', { secret: 'other' }))),
      { status: 401 },
    );
    assert.deepEqual(state.calls, []);
  });

  await t.test('validates the id, the reason and the exact confirmation name', async () => {
    await assertProblemDetails(await remove(validBody, staff, 'bad'), { status: 400 });
    for (const body of [
      null,
      [],
      {},
      { confirmationName: 'Investigado' },
      { reason: '   ', confirmationName: 'Investigado' },
      { reason: 'x'.repeat(513), confirmationName: 'Investigado' },
      { reason: 1, confirmationName: 'Investigado' },
      { reason: 'spam' },
      { reason: 'spam', confirmationName: '' },
      { reason: 'spam', confirmationName: 'x'.repeat(101) },
      { ...validBody, extra: true },
      { ...validBody, confirmationName: 'investigado' },
      { ...validBody, confirmationName: ' Investigado ' },
    ]) {
      await assertProblemDetails(await remove(body), { status: 400 });
    }
    assert.ok(!state.calls.includes('server'));
  });

  await t.test('other methods return 405 with Allow: DELETE', async () => {
    const response = await fetch(`${base}/staff/servers/${serverId}`, { headers: staff });
    await assertProblemDetails(response, { status: 405 });
    assert.equal(response.headers.get('allow'), 'DELETE');
  });

  await t.test('an unknown server is 404', async () => {
    await assertProblemDetails(await remove(validBody, staff, missingServerId), { status: 404 });
  });

  await t.test('deletes permanently, audits and emits the owner deletion events', async () => {
    state.calls.length = 0;
    const response = await remove();
    assert.equal(response.status, 204);
    assert.equal(await response.text(), '');

    // Auditoría, borrado y eventos en la transacción; la poda de la outbox, después del commit.
    assert.deepEqual(state.calls, [
      'audit',
      'channels',
      'categories',
      'server',
      'outbox',
      'published-outbox',
    ]);
    assert.equal(state.audit.length, 1);
    const [audit] = state.audit;
    assert.equal(audit!.serverId, serverId);
    assert.equal(audit!.serverName, 'Investigado');
    assert.equal(audit!.ownerId, ownerId);
    assert.equal(audit!.reason, 'Incumple los términos');
    assert.equal(audit!.deletedBy, staffId);
    assert.ok(audit!.deletedAt instanceof Date);

    assert.deepEqual(
      state.outbox.map(({ type }) => type),
      ['channel.deleted', 'channel.deleted', 'server.deleted'],
    );
    assert.equal(new Set(state.outbox.map(({ id }) => id)).size, 3);
    assert.deepEqual(
      state.outbox.slice(0, 2).map(({ payload }) => payload.channelId),
      channelIds,
    );
    for (const { payload } of state.outbox) {
      assert.equal(payload.serverId, serverId);
      assert.equal(payload.deletedBy, staffId);
      // El motivo es información del staff: no viaja a los otros servicios.
      assert.equal(payload.reason, undefined);
    }
    assert.equal(state.outbox[0]!.payload.channelCreatedAt, channelCreatedAt.toISOString());
  });

  await t.test('repeating the deletion is 404 and changes nothing', async () => {
    const before = state.calls.length;
    await assertProblemDetails(await remove(), { status: 404 });
    assert.equal(state.calls.length, before);
  });
});

test('staff can delete a suspended server', async (t) => {
  const { db, state } = fakeDb(new Date('2026-10-16T00:00:00.000Z'));
  const base = await startApp(t, db);
  const response = await fetch(`${base}/staff/servers/${serverId}`, {
    method: 'DELETE',
    headers: { 'content-type': 'application/json', ...bearer(signAccessToken(staffId)) },
    body: JSON.stringify(validBody),
  });
  assert.equal(response.status, 204);
  assert.equal(state.exists, false);
});

test('a revoked staff session cannot delete', async (t) => {
  const { db, state } = fakeDb();
  const base = await startApp(t, db, async () => true);
  const response = await fetch(`${base}/staff/servers/${serverId}`, {
    method: 'DELETE',
    headers: { 'content-type': 'application/json', ...bearer(signAccessToken(staffId)) },
    body: JSON.stringify(validBody),
  });
  await assertProblemDetails(response, { status: 401 });
  assert.deepEqual(state.calls, []);
});
