import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { MAX_VISIBILITY_USER_IDS } from '../src/modules/channels/dtos/channel-visibility.dto.js';
import { assertProblemDetails } from './helpers/problem-details.js';

process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';
process.env.RABBITMQ_URL ??= 'amqp://localhost';
const { createApp } = await import('../src/app.js');

const serverId = '11111111-1111-4111-8111-111111111111';
const ownerId = '22222222-2222-4222-8222-222222222222';
const channelId = '33333333-3333-4333-8333-333333333333';
const ana = '44444444-4444-4444-8444-444444444444';
const bruno = '55555555-5555-4555-8555-555555555555';
const carla = '66666666-6666-4666-8666-666666666666';
const outsiderId = '77777777-7777-4777-8777-777777777777';

interface Override {
  roleId: string;
  position: number;
  allow: string[];
  deny: string[];
}

/** Prisma falso que respeta los `where` que usa el endpoint. */
const setup = async (t: test.TestContext) => {
  const state = {
    channelExists: true,
    serverExists: true,
    suspendedAt: null as Date | null,
    defaults: ['VIEW_CHANNEL'],
    /** userId → permisos de cada rol asignado (el id del rol es `${userId}:${i}` o el dado). */
    members: new Map<string, { id: string; permissions: string[] }[]>(),
    overrides: [] as Override[],
    failure: false,
  };
  const calls = { transactions: 0, memberships: [] as string[][], overrides: [] as string[][] };
  const tx = {
    channel: {
      findUnique: async () =>
        state.channelExists ? { id: channelId, serverId, type: 'TEXT' } : null,
    },
    server: {
      findUnique: async () =>
        state.serverExists
          ? {
              id: serverId,
              ownerId,
              defaultPermissions: state.defaults,
              suspendedAt: state.suspendedAt,
            }
          : null,
    },
    membership: {
      findMany: async ({ where }: { where: { serverId: string; userId: { in: string[] } } }) => {
        assert.equal(where.serverId, serverId);
        calls.memberships.push(where.userId.in);
        return where.userId.in
          .filter((userId) => state.members.has(userId))
          .map((userId) => ({
            userId,
            roles: (state.members.get(userId) ?? []).map((role) => ({ role })),
          }));
      },
    },
    channelRolePermission: {
      findMany: async ({
        where,
      }: {
        where: { channelId: string; serverId: string; roleId: { in: string[] } };
      }) => {
        assert.deepEqual([where.channelId, where.serverId], [channelId, serverId]);
        calls.overrides.push(where.roleId.in);
        return state.overrides
          .filter((override) => where.roleId.in.includes(override.roleId))
          .map(({ position, ...override }) => ({ ...override, role: { position } }));
      },
    },
  };
  const db = {
    $transaction: async (work: (repository: typeof tx) => unknown) => {
      calls.transactions++;
      if (state.failure) throw new Error('private database details');
      return work(tx);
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
  const path = `/internal/channels/${channelId}/visibility`;
  const post = (body: unknown, init: RequestInit = {}) =>
    fetch(base + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      ...init,
    });
  const visible = async (userIds: string[]) => {
    const response = await post({ userIds });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    const body = (await response.json()) as {
      channelId: string;
      serverId: string;
      visibleUserIds: string[];
    };
    assert.deepEqual([body.channelId, body.serverId], [channelId, serverId]);
    return body.visibleUserIds;
  };
  return { state, calls, base, path, post, visible };
};

test('owner and members with VIEW_CHANNEL see the channel; outsiders do not', async (t) => {
  const { state, calls, visible } = await setup(t);
  state.members.set(ana, []);
  state.members.set(bruno, [{ id: 'mod', permissions: ['SEND_MESSAGES'] }]);

  assert.deepEqual(await visible([ana, outsiderId, ownerId, bruno]), [ana, ownerId, bruno]);
  // El owner no se busca entre las memberships: ve todo igual.
  assert.deepEqual(calls.memberships, [[ana, outsiderId, bruno]]);
});

test('roles grant VIEW_CHANNEL when the server defaults do not', async (t) => {
  const { state, visible } = await setup(t);
  state.defaults = ['SEND_MESSAGES'];
  state.members.set(ana, [{ id: 'reader', permissions: ['VIEW_CHANNEL'] }]);
  state.members.set(bruno, [{ id: 'talker', permissions: ['SEND_MESSAGES'] }]);
  state.members.set(carla, [{ id: 'admin', permissions: ['ADMINISTRATOR'] }]);

  assert.deepEqual(await visible([ana, bruno, carla, ownerId]), [ana, carla, ownerId]);
});

test('channel overrides apply per member, by role position; ADMINISTRATOR ignores them', async (t) => {
  const { state, calls, visible } = await setup(t);
  state.members.set(ana, [{ id: 'muted', permissions: [] }]);
  state.members.set(bruno, [
    { id: 'muted', permissions: [] },
    { id: 'staff', permissions: [] },
  ]);
  state.members.set(carla, [
    { id: 'muted', permissions: [] },
    { id: 'admin', permissions: ['ADMINISTRATOR'] },
  ]);
  state.overrides = [
    { roleId: 'muted', position: 1, allow: [], deny: ['VIEW_CHANNEL'] },
    { roleId: 'staff', position: 5, allow: ['VIEW_CHANNEL'], deny: [] },
  ];

  // Ana: deny. Bruno: el allow de staff (más alto) gana. Carla: admin.
  assert.deepEqual(await visible([ana, bruno, carla]), [bruno, carla]);
  // Una sola lectura de overrides, con la unión de roles de los que no son admin.
  assert.deepEqual(calls.overrides, [['muted', 'staff']]);
});

test('without roles there is no override query; a suspended server hides the channel from everyone', async (t) => {
  const { state, calls, visible } = await setup(t);
  state.members.set(ana, []);
  assert.deepEqual(await visible([ana]), [ana]);
  assert.deepEqual(calls.overrides, []);

  state.suspendedAt = new Date();
  assert.deepEqual(await visible([ana, ownerId]), []);
  assert.equal(calls.memberships.length, 1, 'no membership query while suspended');
});

test('ids are deduplicated and lower-cased, keeping the requested order; an empty list is fine', async (t) => {
  const { state, calls, visible } = await setup(t);
  state.members.set(ana, []);
  state.members.set(bruno, []);

  assert.deepEqual(await visible([bruno.toUpperCase(), ana, bruno]), [bruno, ana]);
  assert.deepEqual(await visible([]), []);
  assert.equal(calls.memberships.length, 1, 'an empty list does not query memberships');
});

test('rejects malformed bodies and ids before touching the database', async (t) => {
  const { calls, base, path, post } = await setup(t);
  const tooMany = Array.from(
    { length: MAX_VISIBILITY_USER_IDS + 1 },
    (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
  );
  for (const body of [
    null,
    [],
    {},
    { userIds: 'nope' },
    { userIds: [ana, 'bad'] },
    { userIds: [ana], extra: true },
    { userIds: tooMany },
  ]) {
    await assertProblemDetails(await post(body), { status: 400, instance: path });
  }
  const invalidPath = '/internal/channels/bad/visibility';
  await assertProblemDetails(
    await fetch(base + invalidPath, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userIds: [ana] }),
    }),
    { status: 400, detail: 'channelId must be a UUID', instance: invalidPath },
  );
  await assertProblemDetails(await post({ userIds: [ana] }, { headers: {} }), {
    status: 415,
    instance: path,
  });
  for (const method of ['GET', 'PUT', 'DELETE']) {
    const response = await fetch(base + path, { method });
    await assertProblemDetails(response, { status: 405, instance: path });
    assert.equal(response.headers.get('allow'), 'POST');
  }
  assert.equal(calls.transactions, 0);
});

test('the maximum batch fits in the 16 KiB body limit', async (t) => {
  const { visible } = await setup(t);
  const users = Array.from(
    { length: MAX_VISIBILITY_USER_IDS },
    (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
  );
  assert.deepEqual(await visible(users), []);
});

test('missing channel or server is a 404; unexpected failures are a 500 without details', async (t) => {
  const { state, path, post } = await setup(t);
  state.channelExists = false;
  await assertProblemDetails(await post({ userIds: [ana] }), {
    status: 404,
    detail: 'channel not found',
    instance: path,
  });
  state.channelExists = true;
  state.serverExists = false;
  await assertProblemDetails(await post({ userIds: [ana] }), {
    status: 404,
    detail: 'server not found',
    instance: path,
  });
  state.serverExists = true;
  state.failure = true;
  const problem = await assertProblemDetails(await post({ userIds: [ana] }), {
    status: 500,
    detail: 'internal server error',
    instance: path,
  });
  assert.equal(JSON.stringify(problem).includes('private'), false);
});

test('requires x-internal-token when INTERNAL_SERVICE_TOKEN is set', async (t) => {
  const { post } = await setup(t);
  process.env.INTERNAL_SERVICE_TOKEN = 'secreto';
  t.after(() => {
    delete process.env.INTERNAL_SERVICE_TOKEN;
  });
  const headers = (token?: string) => ({
    'content-type': 'application/json',
    ...(token ? { 'x-internal-token': token } : {}),
  });
  assert.equal((await post({ userIds: [ana] }, { headers: headers() })).status, 401);
  assert.equal((await post({ userIds: [ana] }, { headers: headers('mal') })).status, 401);
  assert.equal((await post({ userIds: [ana] }, { headers: headers('secreto') })).status, 200);
});
