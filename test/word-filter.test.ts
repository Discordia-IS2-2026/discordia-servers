import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { assertProblemDetails } from './helpers/problem-details.js';

process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';
process.env.RABBITMQ_URL ??= 'amqp://localhost';
const { createApp } = await import('../src/app.js');

const FORBIDDEN = 'only the server owner or an administrator can manage the blocked words';

test('server word filter HTTP contract', async (t) => {
  const serverId = randomUUID();
  const ownerId = randomUUID();
  const adminId = randomUUID();
  const memberId = randomUUID();
  const outsiderId = randomUUID();
  const members = new Set<string>([adminId, memberId]);
  const actorRoles: Record<string, { permissions: string[] }[]> = {
    [adminId]: [{ permissions: ['ADMINISTRATOR'] }],
    [memberId]: [{ permissions: ['MANAGE_ROLES', 'SEND_MESSAGES'] }],
  };

  let exists = true;
  let suspendedAt: Date | null = null;
  let blockedWords: string[] = [];
  let transactions = 0;
  let writes = 0;

  const tx = {
    server: {
      findUnique: async () =>
        exists ? { id: serverId, ownerId, suspendedAt, blockedWords } : null,
      update: async ({ data }: { data: { blockedWords: string[] } }) => {
        writes++;
        blockedWords = data.blockedWords;
        return { blockedWords };
      },
    },
    membership: {
      findUnique: async ({ where }: { where: { serverId_userId: { userId: string } } }) => {
        const userId = where.serverId_userId.userId;
        if (!members.has(userId)) return null;
        return { roles: (actorRoles[userId] ?? []).map((role) => ({ role })) };
      },
    },
  };
  const db = {
    $transaction: async (
      work: (transaction: typeof tx) => unknown,
      options: { isolationLevel: string },
    ) => {
      assert.equal(options.isolationLevel, 'Serializable');
      transactions++;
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
  const path = `/servers/${serverId}/word-filter`;
  const request = (body: unknown, user: string | null = ownerId, method = 'PUT', target = path) =>
    fetch(base + target, {
      method,
      headers: { 'content-type': 'application/json', ...(user ? { 'x-user-id': user } : {}) },
      ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
    });

  await t.test('a new server has an empty list', async () => {
    const response = await request(undefined, ownerId, 'GET');
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(await response.json(), { serverId, words: [], canManage: true });
  });

  await t.test('the owner adds and removes words (CA2)', async () => {
    const added = await request({ words: [' Troll ', 'spoiler', 'TROLL'] });
    assert.equal(added.status, 200);
    assert.deepEqual(await added.json(), {
      serverId,
      words: ['troll', 'spoiler'],
      canManage: true,
    });
    assert.deepEqual(blockedWords, ['troll', 'spoiler']);

    const removed = await request({ words: ['spoiler'] });
    assert.deepEqual(await removed.json(), { serverId, words: ['spoiler'], canManage: true });
    assert.deepEqual(
      await (await request(undefined, ownerId, 'GET')).json(),
      { serverId, words: ['spoiler'], canManage: true },
      'the read reflects the new list',
    );
  });

  await t.test('saving the same list does not write', async () => {
    const before = writes;
    const response = await request({ words: ['Spoiler'] });
    assert.equal(response.status, 200);
    assert.equal(writes, before);
  });

  await t.test('an administrator can manage the list', async () => {
    assert.equal((await request(undefined, adminId, 'GET')).status, 200);
    const response = await request({ words: ['spoiler', 'camión'] }, adminId);
    assert.deepEqual(await response.json(), {
      serverId,
      words: ['spoiler', 'camión'],
      canManage: true,
    });
  });

  await t.test('plain members and outsiders can neither read nor edit it', async () => {
    const before = [...blockedWords];
    for (const user of [memberId, outsiderId]) {
      await assertProblemDetails(await request(undefined, user, 'GET'), {
        status: 403,
        detail: FORBIDDEN,
        instance: path,
      });
      await assertProblemDetails(await request({ words: [] }, user), {
        status: 403,
        detail: FORBIDDEN,
      });
    }
    assert.deepEqual(blockedWords, before);
  });

  await t.test('a suspended server rejects moderators, outsiders keep their 403', async () => {
    suspendedAt = new Date();
    for (const method of ['GET', 'PUT']) {
      await assertProblemDetails(await request({ words: [] }, ownerId, method), {
        status: 403,
        detail: 'server is suspended',
      });
    }
    await assertProblemDetails(await request(undefined, outsiderId, 'GET'), {
      status: 403,
      detail: FORBIDDEN,
    });
    suspendedAt = null;
  });

  await t.test('validates body, identity, server and methods', async () => {
    const before = transactions;
    for (const body of [
      null,
      [],
      {},
      { words: 'troll' },
      { words: ['dos palabras'] },
      { words: ['a'.repeat(33)] },
      { words: ['troll'], extra: 1 },
      { words: Array.from({ length: 101 }, (_, i) => `w${i}`) },
    ]) {
      await assertProblemDetails(await request(body), { status: 400, instance: path });
    }
    await assertProblemDetails(await request({ words: [] }, null), { status: 401 });
    await assertProblemDetails(
      await request({ words: [] }, ownerId, 'PUT', '/servers/bad/word-filter'),
      {
        status: 400,
        instance: '/servers/bad/word-filter',
      },
    );
    for (const method of ['POST', 'PATCH', 'DELETE']) {
      const response = await request({ words: [] }, ownerId, method);
      await assertProblemDetails(response, { status: 405, instance: path });
      assert.equal(response.headers.get('allow'), 'GET, PUT');
    }
    assert.equal(transactions, before);

    exists = false;
    await assertProblemDetails(await request(undefined, ownerId, 'GET'), {
      status: 404,
      detail: 'server not found',
    });
    exists = true;
  });
});
