import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../../src/app.js';
import { prisma as sharedPrisma } from '../../src/infra/database/prisma.js';
import { createIsolatedPrisma } from '../helpers/isolated-schema.js';
import { assertProblemDetails } from '../helpers/problem-details.js';
import { bearer, signAccessToken, TEST_JWT_SECRET } from '../helpers/tokens.js';

// Schema aislado: "staff ve todos" necesita conocer exactamente qué servidores existen.
test('staff server listing against PostgreSQL', async (t) => {
  const prisma = await createIsolatedPrisma(t);
  t.after(() => sharedPrisma.$disconnect());
  const app = createApp(
    prisma,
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
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}/staff/servers`;
  const list = async (params: Record<string, string> = {}) => {
    const response = await fetch(`${base}?${new URLSearchParams(params)}`, {
      headers: bearer(signAccessToken(randomUUID())),
    });
    assert.equal(response.status, 200);
    return (await response.json()) as {
      data: { id: string; name: string; memberCount: number; createdAt: string }[];
      nextCursor: string | null;
    };
  };
  const listAll = async (params: Record<string, string> = {}) => {
    const ids: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await list({ ...params, ...(cursor ? { cursor } : {}) });
      ids.push(...page.data.map((item) => item.id));
      cursor = page.nextCursor;
    } while (cursor);
    return ids;
  };

  // Varios servidores comparten createdAt para ejercitar el desempate por id.
  const tie = new Date('2026-10-01T12:00:00.000Z');
  const names = [
    'Gaming Club',
    'gamers unidos',
    'Estudio',
    '50% off',
    '500 off',
    'snake_case',
    'snakeXcase',
    'back\\slash',
    'Ñandú',
  ];
  const servers = [];
  for (const [index, name] of names.entries()) {
    servers.push(
      await prisma.server.create({
        data: {
          name,
          ownerId: randomUUID(),
          createdAt: index < 4 ? tie : new Date(tie.getTime() + index * 1000),
        },
      }),
    );
  }
  const memberCounts = [3, 0, 1, 2, 0, 0, 0, 0, 5];
  for (const [index, count] of memberCounts.entries()) {
    for (let i = 0; i < count; i++) {
      await prisma.membership.create({
        data: { serverId: servers[index]!.id, userId: randomUUID() },
      });
    }
  }
  const expectedOrder = [...servers]
    .sort(
      (a, b) =>
        b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
    )
    .map((server) => server.id);

  await t.test('staff sees every server with its name, memberCount and createdAt', async () => {
    const body = await list();
    assert.deepEqual(
      body.data.map((item) => item.id),
      expectedOrder,
    );
    assert.equal(body.nextCursor, null);
    for (const [index, server] of servers.entries()) {
      const item = body.data.find((candidate) => candidate.id === server.id);
      assert.equal(item?.name, server.name);
      assert.equal(item?.memberCount, memberCounts[index]);
      assert.equal(item?.createdAt, server.createdAt.toISOString());
    }
  });

  await t.test(
    'cursor pagination has no duplicates or gaps, including createdAt ties',
    async () => {
      for (const limit of ['1', '2', '3', '4']) {
        assert.deepEqual(await listAll({ limit }), expectedOrder);
      }
    },
  );

  await t.test('search is partial and case insensitive', async () => {
    const found = async (q: string) =>
      (await listAll({ q })).map((id) => servers.find((s) => s.id === id)!.name).sort();
    assert.deepEqual(await found('GAM'), ['Gaming Club', 'gamers unidos']);
    assert.deepEqual(await found('  club '), ['Gaming Club']);
    assert.deepEqual(await found('ñANDÚ'), ['Ñandú']);
    assert.deepEqual(await found('inexistente'), []);
    assert.deepEqual(await listAll({ q: 'gam', limit: '1' }), await listAll({ q: 'gam' }));
  });

  await t.test('LIKE wildcards and backslash in q are matched literally', async () => {
    const found = async (q: string) =>
      (await listAll({ q })).map((id) => servers.find((s) => s.id === id)!.name).sort();
    assert.deepEqual(await found('50%'), ['50% off']);
    assert.deepEqual(await found('%'), ['50% off']);
    assert.deepEqual(await found('snake_case'), ['snake_case']);
    assert.deepEqual(await found('_'), ['snake_case']);
    assert.deepEqual(await found('k\\s'), ['back\\slash']);
    assert.deepEqual(await found("'; DROP TABLE"), []);
  });

  await t.test('non-staff callers are rejected', async () => {
    // Sin token (aunque se falsifique X-User-Role) es 401; un token sin rol staff, 403.
    for (const headers of [{}, { 'x-user-role': 'staff' }]) {
      await assertProblemDetails(await fetch(base, { headers }), {
        status: 401,
        instance: '/staff/servers',
      });
    }
    await assertProblemDetails(
      await fetch(base, { headers: bearer(signAccessToken(randomUUID(), 'user')) }),
      { status: 403, instance: '/staff/servers' },
    );
  });
});
