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
const channelIds = ['55555555-5555-4555-8555-000000000001', '55555555-5555-4555-8555-000000000002'];
const createdAt = new Date('2026-10-01T00:00:00.000Z');

interface SuspensionRow {
  id: string;
  serverId: string;
  reason: string;
  suspendedBy: string;
  suspendedAt: Date;
  reactivatedBy: string | null;
  reactivatedAt: Date | null;
}

// Base en memoria con lo justo que usa el módulo staff; $transaction ejecuta sobre la misma base.
const fakeDb = () => {
  const state = {
    suspendedAt: null as Date | null,
    suspensions: [] as SuspensionRow[],
    outbox: [] as Array<{ type: string; payload: Record<string, unknown> }>,
    writes: 0,
  };
  const pick = (row: SuspensionRow) => ({
    id: row.id,
    reason: row.reason,
    suspendedBy: row.suspendedBy,
    suspendedAt: row.suspendedAt,
    reactivatedBy: row.reactivatedBy,
    reactivatedAt: row.reactivatedAt,
  });
  const open = () => state.suspensions.find((row) => row.reactivatedAt === null);
  const db = {
    $transaction: async (work: (tx: unknown) => unknown) => work(db),
    server: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        where.id === serverId ? { id: serverId, suspendedAt: state.suspendedAt } : null,
      findUniqueOrThrow: async () => ({
        id: serverId,
        name: 'Investigado',
        iconUrl: null,
        ownerId,
        createdAt,
        suspendedAt: state.suspendedAt,
        _count: { memberships: 4 },
        suspensions: open() ? [pick(open()!)] : [],
      }),
      update: async ({ data }: { data: { suspendedAt: Date | null } }) => {
        state.writes++;
        state.suspendedAt = data.suspendedAt;
      },
    },
    serverSuspension: {
      create: async ({
        data,
      }: {
        data: Omit<SuspensionRow, 'id' | 'reactivatedBy' | 'reactivatedAt'>;
      }) => {
        state.writes++;
        const row = {
          id: `44444444-4444-4444-8444-00000000000${state.suspensions.length + 1}`,
          reactivatedBy: null,
          reactivatedAt: null,
          ...data,
        };
        state.suspensions.push(row);
        return row;
      },
      findFirstOrThrow: async () => {
        const row = open();
        if (!row) throw new Error('no open suspension');
        return { id: row.id };
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<SuspensionRow> }) => {
        state.writes++;
        Object.assign(
          state.suspensions.find((row) => row.id === where.id)!,
          data,
        );
      },
      findMany: async () => [...state.suspensions].reverse().map(pick),
    },
    channel: { findMany: async () => channelIds.map((id) => ({ id })) },
    outboxEvent: {
      createMany: async ({ data }: { data: typeof state.outbox }) => {
        state.outbox.push(...structuredClone(data));
      },
    },
  };
  return { db: db as unknown as PrismaClient, state };
};

test('staff suspension endpoints HTTP contract', async (t) => {
  const { db, state } = fakeDb();
  const app = createApp(
    db,
    {},
    {},
    {},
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
  const staff = bearer(signAccessToken(staffId));
  const json = { 'content-type': 'application/json' };
  const suspend = (body: unknown, id = serverId, headers: Record<string, string> = staff) =>
    fetch(`${base}/staff/servers/${id}/suspend`, {
      method: 'POST',
      headers: { ...json, ...headers },
      body: JSON.stringify(body),
    });
  const reactivate = (id = serverId, headers: Record<string, string> = staff) =>
    fetch(`${base}/staff/servers/${id}/reactivate`, { method: 'POST', headers });
  const history = (id = serverId) =>
    fetch(`${base}/staff/servers/${id}/suspensions`, { headers: staff });

  await t.test(
    'only staff with a valid token reaches the service, before body validation',
    async () => {
      const userToken = bearer(signAccessToken(ownerId, 'user'));
      await assertProblemDetails(await suspend({}, serverId, userToken), {
        status: 403,
        detail: 'staff role required',
      });
      await assertProblemDetails(await suspend({ reason: 'x' }, serverId, {}), { status: 401 });
      await assertProblemDetails(
        await suspend({ reason: 'x' }, serverId, { 'x-user-role': 'staff' }),
        {
          status: 401,
        },
      );
      await assertProblemDetails(await reactivate(serverId, userToken), { status: 403 });
      assert.equal(state.writes, 0);
    },
  );

  await t.test('suspend requires a non-empty reason (P5)', async () => {
    for (const body of [
      {},
      { reason: null },
      { reason: 42 },
      { reason: '' },
      { reason: '   ' },
      { reason: 'x'.repeat(513) },
      { reason: 'ok', extra: true },
      [],
    ]) {
      await assertProblemDetails(await suspend(body), { status: 400 });
    }
    await assertProblemDetails(await suspend({ reason: 'x' }, 'not-a-uuid'), { status: 400 });
    assert.equal(state.writes, 0);
  });

  await t.test(
    'suspend blocks the server, keeps a history row and emits server.suspended',
    async () => {
      const response = await suspend({ reason: '  denuncia por spam  ' });
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.equal(body.status, 'suspended');
      assert.equal(body.memberCount, 4);
      assert.equal(body.suspension.reason, 'denuncia por spam');
      assert.equal(body.suspension.suspendedBy, staffId);
      assert.equal(body.suspension.reactivatedAt, null);
      assert.ok(state.suspendedAt);

      assert.equal(state.outbox.length, 1);
      assert.equal(state.outbox[0]!.type, 'server.suspended');
      assert.deepEqual(state.outbox[0]!.payload, {
        serverId,
        suspensionId: body.suspension.id,
        suspendedBy: staffId,
        suspendedAt: state.suspendedAt.toISOString(),
        reason: 'denuncia por spam',
        channelIds,
      });
    },
  );

  await t.test('suspending twice is a 409 without new writes or events', async () => {
    const writes = state.writes;
    await assertProblemDetails(await suspend({ reason: 'otra vez' }), {
      status: 409,
      detail: 'server is already suspended',
    });
    assert.equal(state.writes, writes);
    assert.equal(state.outbox.length, 1);
  });

  await t.test(
    'reactivate clears the state, closes the history row and emits server.reactivated',
    async () => {
      const response = await reactivate();
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.equal(body.status, 'active');
      assert.equal(body.suspension, null);
      assert.equal(state.suspendedAt, null);

      const closed = state.suspensions[0]!;
      assert.equal(closed.reactivatedBy, staffId);
      assert.ok(closed.reactivatedAt);
      assert.equal(state.outbox.length, 2);
      assert.deepEqual(state.outbox[1], {
        ...state.outbox[1],
        type: 'server.reactivated',
        payload: {
          serverId,
          suspensionId: closed.id,
          reactivatedBy: staffId,
          reactivatedAt: closed.reactivatedAt!.toISOString(),
        },
      });
    },
  );

  await t.test('reactivating an active server is a 409', async () => {
    await assertProblemDetails(await reactivate(), {
      status: 409,
      detail: 'server is not suspended',
    });
    assert.equal(state.outbox.length, 2);
  });

  await t.test('history lists every suspension, newest first (P6)', async () => {
    assert.equal((await suspend({ reason: 'segunda denuncia' })).status, 200);
    const response = await history();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    const body = await response.json();
    assert.deepEqual(
      body.data.map((row: { reason: string; reactivatedAt: string | null }) => [
        row.reason,
        row.reactivatedAt === null,
      ]),
      [
        ['segunda denuncia', true],
        ['denuncia por spam', false],
      ],
    );
  });

  await t.test('unknown servers are 404', async () => {
    await assertProblemDetails(await suspend({ reason: 'x' }, missingServerId), { status: 404 });
    await assertProblemDetails(await reactivate(missingServerId), { status: 404 });
    await assertProblemDetails(await history(missingServerId), { status: 404 });
  });

  await t.test('methods and content type', async () => {
    const getSuspend = await fetch(`${base}/staff/servers/${serverId}/suspend`, { headers: staff });
    await assertProblemDetails(getSuspend, { status: 405 });
    assert.equal(getSuspend.headers.get('allow'), 'POST');
    const postHistory = await fetch(`${base}/staff/servers/${serverId}/suspensions`, {
      method: 'POST',
      headers: staff,
    });
    await assertProblemDetails(postHistory, { status: 405 });
    assert.equal(postHistory.headers.get('allow'), 'GET');
    const textBody = await fetch(`${base}/staff/servers/${serverId}/suspend`, {
      method: 'POST',
      headers: { ...staff, 'content-type': 'text/plain' },
      body: 'reason',
    });
    await assertProblemDetails(textBody, { status: 415 });
  });
});
