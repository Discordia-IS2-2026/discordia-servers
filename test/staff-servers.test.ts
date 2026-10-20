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

const ownerId = '22222222-2222-4222-8222-222222222222';
const staffId = '33333333-3333-4333-8333-333333333333';
const suspendedAt = new Date('2026-10-15T12:00:00.000Z');
const suspension = {
  id: '44444444-4444-4444-8444-444444444444',
  reason: 'denuncia en investigación',
  suspendedBy: staffId,
  suspendedAt,
  reactivatedBy: null,
  reactivatedAt: null,
};
const row = (n: number, memberships: number, suspended = false) => ({
  id: `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`,
  name: `Server ${n}`,
  iconUrl: n === 1 ? 'https://media.discordia.test/1.png' : null,
  ownerId,
  createdAt: new Date(Date.UTC(2026, 9, 10 - n)),
  suspendedAt: suspended ? suspendedAt : null,
  _count: { memberships },
  suspensions: suspended ? [suspension] : [],
});

test('GET /staff/servers HTTP contract', async (t) => {
  let rows = [row(1, 3), row(2, 1, true), row(3, 7)];
  const queries: Record<string, unknown>[] = [];
  const db = {
    server: {
      findMany: async (query: Record<string, unknown>) => {
        queries.push(query);
        return rows.slice(0, query.take as number);
      },
    },
  } as unknown as PrismaClient;
  const revoked = new Set<string>();
  const app = createApp(
    db,
    {},
    {},
    {},
    { secret: TEST_JWT_SECRET, isSessionRevoked: async (userId) => revoked.has(userId) },
  );
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(
    () =>
      new Promise<void>((resolve, reject) =>
        app.close((error) => (error ? reject(error) : resolve())),
      ),
  );
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}/staff/servers`;
  const staffToken = signAccessToken(staffId);
  const list = (query = '', token: string | null = staffToken) =>
    fetch(base + query, { headers: token === null ? {} : bearer(token) });

  await t.test('staff sees every server with memberCount, status and open suspension', async () => {
    queries.length = 0;
    const response = await list();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    const body = await response.json();
    assert.deepEqual(body, {
      data: rows.map((r) => ({
        id: r.id,
        name: r.name,
        iconUrl: r.iconUrl,
        ownerId: r.ownerId,
        memberCount: r._count.memberships,
        createdAt: r.createdAt.toISOString(),
        status: r.suspendedAt ? 'suspended' : 'active',
        suspension: r.suspendedAt
          ? {
              id: suspension.id,
              reason: suspension.reason,
              suspendedBy: staffId,
              suspendedAt: suspendedAt.toISOString(),
              reactivatedBy: null,
              reactivatedAt: null,
            }
          : null,
      })),
      nextCursor: null,
    });
    assert.deepEqual(queries[0], {
      where: {},
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 51,
      select: {
        id: true,
        name: true,
        iconUrl: true,
        ownerId: true,
        createdAt: true,
        suspendedAt: true,
        _count: { select: { memberships: true } },
        suspensions: {
          where: { reactivatedAt: null },
          take: 1,
          select: {
            id: true,
            reason: true,
            suspendedBy: true,
            suspendedAt: true,
            reactivatedBy: true,
            reactivatedAt: true,
          },
        },
      },
    });
  });

  await t.test('status filters by the current suspension state', async () => {
    queries.length = 0;
    assert.equal((await list('?status=suspended')).status, 200);
    assert.equal((await list('?status=active')).status, 200);
    assert.deepEqual(
      queries.map((query) => query.where),
      [{ suspendedAt: { not: null } }, { suspendedAt: null }],
    );
  });

  await t.test('q is trimmed and becomes an insensitive contains filter', async () => {
    queries.length = 0;
    assert.equal((await list(`?q=${encodeURIComponent('  50%_off\\ ')}`)).status, 200);
    assert.deepEqual(queries[0]?.where, {
      name: { contains: '50\\%\\_off\\\\', mode: 'insensitive' },
    });

    queries.length = 0;
    assert.equal((await list('?q=%20%20')).status, 200);
    assert.deepEqual(queries[0]?.where, {});
  });

  await t.test('returns nextCursor only when there is another page', async () => {
    queries.length = 0;
    const response = await list('?limit=2');
    const body = await response.json();
    assert.equal(body.data.length, 2);
    assert.equal(typeof body.nextCursor, 'string');
    assert.equal(queries[0]?.take, 3);

    queries.length = 0;
    assert.equal((await list(`?limit=2&cursor=${body.nextCursor}`)).status, 200);
    const last = rows[1]!;
    assert.deepEqual(queries[0]?.where, {
      OR: [
        { createdAt: { lt: last.createdAt } },
        { createdAt: last.createdAt, id: { lt: last.id } },
      ],
    });
  });

  await t.test('rejects non-staff with 403 before validating the query', async () => {
    queries.length = 0;
    for (const role of [null, 'user', 'STAFF', '']) {
      await assertProblemDetails(await list('?limit=999', signAccessToken(staffId, role)), {
        status: 403,
        detail: 'staff role required',
        instance: '/staff/servers',
      });
    }
    assert.equal(queries.length, 0);
  });

  await t.test('C7: the role comes from a verified JWT, never from X-User-Role', async () => {
    queries.length = 0;
    const forged = await fetch(base, { headers: { 'x-user-role': 'staff' } });
    await assertProblemDetails(forged, { status: 401, instance: '/staff/servers' });
    for (const token of [
      'not-a-jwt',
      signAccessToken(staffId, 'staff', { secret: 'another-secret' }),
      signAccessToken(staffId, 'staff', { type: 'refresh' }),
    ]) {
      await assertProblemDetails(await list('', token), {
        status: 401,
        instance: '/staff/servers',
      });
    }
    revoked.add(staffId);
    await assertProblemDetails(await list(), {
      status: 401,
      detail: 'access token revoked',
      instance: '/staff/servers',
    });
    revoked.delete(staffId);
    assert.equal(queries.length, 0);
  });

  await t.test('rejects invalid query parameters with 400', async () => {
    rows = [];
    for (const query of [
      '?limit=0',
      '?limit=101',
      '?limit=abc',
      '?cursor=not-a-cursor',
      '?q=a&q=b',
      `?q=${'x'.repeat(101)}`,
      '?name=foo',
      '?status=deleted',
      '?status=active&status=suspended',
    ]) {
      await assertProblemDetails(await list(query), { status: 400, instance: '/staff/servers' });
    }
    assert.equal((await list('?limit=100')).status, 200);
    assert.equal((await list(`?q=${'x'.repeat(100)}`)).status, 200);
  });

  await t.test('only GET is allowed', async () => {
    const response = await fetch(base, { method: 'POST', headers: bearer(staffToken) });
    await assertProblemDetails(response, { status: 405, instance: '/staff/servers' });
    assert.equal(response.headers.get('allow'), 'GET');
  });
});
