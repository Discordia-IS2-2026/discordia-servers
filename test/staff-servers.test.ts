import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { assertProblemDetails } from './helpers/problem-details.js';

process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';
process.env.RABBITMQ_URL ??= 'amqp://localhost';
const { createApp } = await import('../src/app.js');

const ownerId = '22222222-2222-4222-8222-222222222222';
const row = (n: number, memberships: number) => ({
  id: `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`,
  name: `Server ${n}`,
  iconUrl: n === 1 ? 'https://media.discordia.test/1.png' : null,
  ownerId,
  createdAt: new Date(Date.UTC(2026, 9, 10 - n)),
  _count: { memberships },
});

test('GET /staff/servers HTTP contract', async (t) => {
  let rows = [row(1, 3), row(2, 1), row(3, 7)];
  const queries: Record<string, unknown>[] = [];
  const db = {
    server: {
      findMany: async (query: Record<string, unknown>) => {
        queries.push(query);
        return rows.slice(0, query.take as number);
      },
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
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}/staff/servers`;
  const list = (query = '', role: string | null = 'staff') =>
    fetch(base + query, { headers: role === null ? {} : { 'x-user-role': role } });

  await t.test('staff sees every server with memberCount and fixed status', async () => {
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
        status: 'active',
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
        _count: { select: { memberships: true } },
      },
    });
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
      await assertProblemDetails(await list('?limit=999', role), {
        status: 403,
        detail: 'staff role required',
        instance: '/staff/servers',
      });
    }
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
    ]) {
      await assertProblemDetails(await list(query), { status: 400, instance: '/staff/servers' });
    }
    assert.equal((await list('?limit=100')).status, 200);
    assert.equal((await list(`?q=${'x'.repeat(100)}`)).status, 200);
  });

  await t.test('only GET is allowed', async () => {
    const response = await fetch(base, { method: 'POST', headers: { 'x-user-role': 'staff' } });
    await assertProblemDetails(response, { status: 405, instance: '/staff/servers' });
    assert.equal(response.headers.get('allow'), 'GET');
  });
});
