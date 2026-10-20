import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { assertProblemDetails } from './helpers/problem-details.js';

process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';
process.env.RABBITMQ_URL ??= 'amqp://localhost';
const { createApp } = await import('../src/app.js');

const serverId = '11111111-1111-4111-8111-111111111111';
const ownerId = '22222222-2222-4222-8222-222222222222';
const memberId = '44444444-4444-4444-8444-444444444444';
const otherMemberId = '66666666-6666-4666-8666-666666666666';
const outsiderId = '55555555-5555-4555-8555-555555555555';

test('internal resolve-mentions HTTP contract', async (t) => {
  // El owner califica porque tiene su propia Membership; el outsider no.
  const members = new Set<string>([ownerId, memberId, otherMemberId]);
  let serverExists = true;
  let failure = false;
  let serverLookups = 0;
  let membershipQueries = 0;

  const db = {
    server: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        serverLookups++;
        return serverExists && where.id === serverId ? { id: serverId, ownerId } : null;
      },
    },
    membership: {
      findMany: async ({ where }: { where: { serverId: string; userId: { in: string[] } } }) => {
        membershipQueries++;
        if (failure) throw new Error('private database details');
        return where.userId.in
          .filter((userId) => members.has(userId))
          .map((userId) => ({ userId }));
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
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const path = `/internal/servers/${serverId}/mentions`;
  const request = (query: string) => fetch(`${base}${path}${query}`);
  const resolve = async (userIds: string[]): Promise<string[]> => {
    const response = await request(`?userIds=${userIds.join(',')}`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/json');
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    const body = (await response.json()) as { userIds: string[] };
    assert.deepEqual(Object.keys(body), ['userIds']);
    return body.userIds;
  };

  await t.test('keeps only real members and preserves the requested order', async () => {
    assert.deepEqual(await resolve([memberId, outsiderId]), [memberId]);
    assert.deepEqual(await resolve([memberId, ownerId, otherMemberId]), [
      memberId,
      ownerId,
      otherMemberId,
    ]);
    assert.deepEqual(await resolve([otherMemberId, memberId]), [otherMemberId, memberId]);
    assert.deepEqual(await resolve([outsiderId]), []);
  });

  await t.test('counts the owner as a member and deduplicates repeated ids', async () => {
    assert.deepEqual(await resolve([ownerId]), [ownerId]);
    assert.deepEqual(await resolve([memberId, memberId, memberId]), [memberId]);
  });

  await t.test('does not require an identity header', async () => {
    const response = await fetch(`${base}${path}?userIds=${memberId}`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { userIds: [memberId] });
  });

  await t.test(
    'rejects missing, malformed, repeated and unknown parameters before database access',
    async () => {
      const before = { serverLookups, membershipQueries };
      const tooMany = Array.from({ length: 101 }, (_unused, index) =>
        index.toString(16).padStart(8, '0').replace(/$/, '-0000-4000-8000-000000000000'),
      );
      for (const query of [
        '',
        '?userIds=',
        '?userIds=%20',
        '?userIds=bad',
        '?userIds=null',
        `?userIds=${memberId},`,
        `?userIds=,${memberId}`,
        `?userIds=${memberId}&userIds=${ownerId}`,
        `?userIds=${memberId}&serverId=${serverId}`,
      ]) {
        await assertProblemDetails(await request(query), { status: 400, instance: path });
      }
      await assertProblemDetails(await request(`?userIds=${tooMany.join(',')}`), {
        status: 400,
        instance: path,
      });
      for (const id of ['null', 'bad', serverId.replace(/^1/, 'g')]) {
        const invalidPath = `/internal/servers/${id}/mentions`;
        await assertProblemDetails(await fetch(`${base}${invalidPath}?userIds=${memberId}`), {
          status: 400,
          detail: 'serverId must be a UUID',
          instance: invalidPath,
        });
      }
      assert.deepEqual({ serverLookups, membershipQueries }, before);
    },
  );

  await t.test('missing server returns shared Problem Details', async () => {
    serverExists = false;
    await assertProblemDetails(await request(`?userIds=${memberId}`), {
      status: 404,
      detail: 'server not found',
      instance: path,
    });
    serverExists = true;
  });

  await t.test('wrong methods return 405 and unexpected failures do not leak', async () => {
    for (const method of ['POST', 'PATCH', 'DELETE', 'PUT']) {
      const response = await fetch(`${base}${path}?userIds=${memberId}`, { method });
      await assertProblemDetails(response, { status: 405, instance: path });
      assert.equal(response.headers.get('allow'), 'GET');
    }
    failure = true;
    const problem = await assertProblemDetails(await request(`?userIds=${memberId}`), {
      status: 500,
      detail: 'internal server error',
      instance: path,
    });
    assert.equal(JSON.stringify(problem).includes('private'), false);
    failure = false;
  });
});
