import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import type { MediaObjects, StoredMediaObject } from '../src/modules/emojis/index.js';
import { assertProblemDetails } from './helpers/problem-details.js';

process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';
process.env.RABBITMQ_URL ??= 'amqp://localhost';
const { createApp } = await import('../src/app.js');

const BASE_URL = 'http://localhost:9000/discordia-media';

type Row = {
  id: string;
  serverId: string;
  name: string;
  objectKey: string;
  url: string;
  contentType: string;
  sizeBytes: number;
  animated: boolean;
  createdBy: string;
  createdAt: Date;
  deletedAt: Date | null;
  deletedBy: string | null;
};

const pick = (row: Row, select: Record<string, boolean>) =>
  Object.fromEntries(Object.keys(select).map((key) => [key, row[key as keyof Row]]));

const key = (ext = 'png') => `emoji/${randomUUID()}.${ext}`;

test('server custom emojis HTTP contract', async (t) => {
  const serverId = randomUUID();
  const ownerId = randomUUID();
  const adminId = randomUUID();
  const emojiManagerId = randomUUID();
  const memberId = randomUUID();
  const outsiderId = randomUUID();
  const members = new Set<string>([adminId, emojiManagerId, memberId]);
  const actorRoles: Record<string, { permissions: string[] }[]> = {
    [adminId]: [{ permissions: ['ADMINISTRATOR'] }],
    [emojiManagerId]: [{ permissions: ['MANAGE_EMOJIS'] }],
    [memberId]: [{ permissions: ['MANAGE_ROLES', 'SEND_MESSAGES'] }],
  };

  let suspendedAt: Date | null = null;
  let activeBoosts = 0;
  const rows: Row[] = [];
  const files = new Map<string, StoredMediaObject>();
  const deletedFiles: string[] = [];
  const upload = (contentType = 'image/png', sizeBytes = 1024, ext = 'png') => {
    const objectKey = key(ext);
    files.set(objectKey, { contentType, sizeBytes });
    return objectKey;
  };

  const serverEmoji = {
    findMany: async ({
      where,
      select,
    }: {
      where: Record<string, unknown>;
      select: Record<string, boolean>;
    }) => {
      const ids = (where.id as { in?: string[] } | undefined)?.in;
      const server = where.server as
        { OR: [{ ownerId: string }, { memberships: { some: { userId: string } } }] } | undefined;
      return rows
        .filter((row) => (where.serverId ? row.serverId === where.serverId : true))
        .filter((row) => (ids ? ids.includes(row.id) : true))
        .filter((row) => ('deletedAt' in where ? row.deletedAt === null : true))
        .filter(() => {
          if (!server) return true;
          if (suspendedAt) return false;
          const userId = server.OR[0].ownerId;
          return userId === ownerId || members.has(userId);
        })
        .map((row) => pick(row, select));
    },
    count: async ({ where }: { where: { serverId: string } }) =>
      rows.filter((row) => row.serverId === where.serverId && row.deletedAt === null).length,
    findFirst: async ({
      where,
    }: {
      where: { id?: string; serverId: string; name?: { equals: string } };
    }) =>
      rows.find(
        (row) =>
          row.serverId === where.serverId &&
          row.deletedAt === null &&
          (where.id === undefined || row.id === where.id) &&
          (where.name === undefined || row.name.toLowerCase() === where.name.equals.toLowerCase()),
      ) ?? null,
    findUnique: async ({ where }: { where: { objectKey: string } }) =>
      rows.find((row) => row.objectKey === where.objectKey) ?? null,
    create: async ({
      data,
      select,
    }: {
      data: Omit<Row, 'id' | 'createdAt' | 'deletedAt' | 'deletedBy'>;
      select: Record<string, boolean>;
    }) => {
      const row: Row = {
        ...data,
        id: randomUUID(),
        createdAt: new Date(),
        deletedAt: null,
        deletedBy: null,
      };
      rows.push(row);
      return pick(row, select);
    },
    update: async ({
      where,
      data,
    }: {
      where: { id: string };
      data: { deletedAt: Date; deletedBy: string };
    }) => {
      const row = rows.find((candidate) => candidate.id === where.id)!;
      Object.assign(row, data);
      return row;
    },
  };
  const tx = {
    server: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        where.id === serverId ? { id: serverId, ownerId, suspendedAt } : null,
    },
    membership: {
      findUnique: async ({ where }: { where: { serverId_userId: { userId: string } } }) => {
        const userId = where.serverId_userId.userId;
        if (!members.has(userId)) return null;
        return { roles: (actorRoles[userId] ?? []).map((role) => ({ role })) };
      },
    },
    serverEmoji,
    serverBoost: { count: async () => activeBoosts },
  };
  const db = {
    $transaction: async (
      work: (transaction: typeof tx) => unknown,
      options: { isolationLevel: string },
    ) => {
      assert.equal(options.isolationLevel, 'Serializable');
      return work(tx);
    },
    serverEmoji,
  } as unknown as PrismaClient;
  const media: MediaObjects = {
    find: async (objectKey) => files.get(objectKey) ?? null,
    delete: async (objectKey) => {
      deletedFiles.push(objectKey);
      files.delete(objectKey);
    },
  };

  const app = createApp(db, {}, {}, {}, {}, {}, { media, mediaPublicBaseUrl: BASE_URL });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(
    () =>
      new Promise<void>((resolve, reject) =>
        app.close((error) => (error ? reject(error) : resolve())),
      ),
  );
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const path = `/servers/${serverId}/emojis`;
  const request = (method: string, target: string, user: string | null, body?: unknown) =>
    fetch(base + target, {
      method,
      headers: { 'content-type': 'application/json', ...(user ? { 'x-user-id': user } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const create = (name: unknown, objectKey: string, user = ownerId) =>
    request('POST', path, user, { name, objectKey });

  await t.test('CA1: the owner, administrators and MANAGE_EMOJIS upload emojis', async () => {
    const png = upload();
    const response = await create('party_blob', png);
    assert.equal(response.status, 201);
    const emoji = await response.json();
    assert.equal(emoji.name, 'party_blob');
    assert.equal(emoji.serverId, serverId);
    assert.equal(emoji.url, `${BASE_URL}/${png}`);
    assert.equal(emoji.animated, false);
    assert.equal(emoji.createdBy, ownerId);

    const gif = await create('dance', upload('image/gif', 2048, 'gif'), adminId);
    assert.equal(gif.status, 201);
    assert.equal((await gif.json()).animated, true);
    assert.equal(
      (await create('wave', upload('image/webp', 10, 'webp'), emojiManagerId)).status,
      201,
    );

    // Cualquier miembro ve la lista; canManage le dice a la UI si muestra la gestión.
    const list = await request('GET', path, memberId);
    assert.equal(list.status, 200);
    const body = await list.json();
    assert.deepEqual(
      body.emojis.map((item: { name: string }) => item.name),
      ['party_blob', 'dance', 'wave'],
    );
    assert.equal(body.capacity, 50);
    // Los niveles de boost amplían el cupo (5, 15 y 30 boosts).
    for (const [boosts, capacity] of [
      [5, 100],
      [15, 150],
      [30, 250],
    ] as const) {
      activeBoosts = boosts;
      assert.equal((await (await request('GET', path, memberId)).json()).capacity, capacity);
    }
    activeBoosts = 0;
    assert.equal(body.canManage, false);
    assert.equal((await (await request('GET', path, emojiManagerId)).json()).canManage, true);
    assert.equal(deletedFiles.length, 0);
  });

  await t.test(
    'CA2: invalid files, repeated names and a full server are rejected and the file is discarded',
    async () => {
      const cases: [unknown, string, number, string | undefined][] = [
        ['x', upload(), 400, undefined],
        ['con espacio', upload(), 400, undefined],
        ['big', upload('image/png', 5 * 1024 * 1024 + 1), 422, 'emoji_invalid_file'],
        ['jpeg', upload('image/jpeg'), 422, 'emoji_invalid_file'],
        ['PARTY_BLOB', upload(), 409, 'emoji_name_taken'],
      ];
      for (const [name, objectKey, status, code] of cases) {
        const response = await create(name, objectKey);
        assert.equal(response.status, status, String(name));
        const problem = await response.json();
        if (code) assert.equal(problem.code, code);
        assert.ok(deletedFiles.includes(objectKey), `${String(name)} discards its file`);
      }
      // Un archivo que no se subió nunca.
      const missing = await create('ghost', key());
      assert.equal(missing.status, 422);
      assert.equal((await missing.json()).code, 'emoji_invalid_file');

      // Capacidad: 3 ya cargados, se llena hasta 50 y el siguiente se rechaza.
      for (let index = rows.length; index < 50; index++) {
        assert.equal((await create(`emoji_${index}`, upload())).status, 201);
      }
      const full = upload();
      const response = await create('one_more', full);
      assert.equal(response.status, 422);
      assert.equal((await response.json()).code, 'emoji_capacity_reached');
      assert.ok(deletedFiles.includes(full));
      assert.equal(rows.filter((row) => row.deletedAt === null).length, 50);
    },
  );

  await t.test(
    'CA3: deleting frees capacity and the name but keeps the image for history',
    async () => {
      const target = rows.find((row) => row.name === 'party_blob')!;
      const response = await request('DELETE', `${path}/${target.id}`, emojiManagerId);
      assert.equal(response.status, 204);
      assert.equal(target.deletedBy, emojiManagerId);
      assert.ok(!deletedFiles.includes(target.objectKey), 'the file stays in the storage');

      const list = await (await request('GET', path, memberId)).json();
      assert.equal(list.emojis.length, 49);
      assert.ok(!list.emojis.some((item: { id: string }) => item.id === target.id));

      // El histórico se sigue dibujando: resolve lo devuelve como no disponible.
      const resolved = await request('GET', `/servers/emojis?ids=${target.id}`, outsiderId);
      assert.equal(resolved.status, 200);
      assert.deepEqual((await resolved.json()).emojis, [
        {
          id: target.id,
          serverId,
          name: 'party_blob',
          url: target.url,
          animated: false,
          available: false,
        },
      ]);
      // Messaging ya no lo acepta en mensajes ni reacciones nuevos.
      const usable = await request(
        'GET',
        `/internal/emojis?ids=${target.id}&userId=${memberId}`,
        null,
      );
      assert.deepEqual((await usable.json()).emojis, []);

      // El nombre quedó libre y hay lugar de nuevo.
      assert.equal((await create('party_blob', upload())).status, 201);
      assert.equal((await request('DELETE', `${path}/${target.id}`, ownerId)).status, 404);
    },
  );

  await t.test(
    'CA4: members without permission and outsiders cannot upload or delete',
    async () => {
      const emoji = rows.find((row) => row.deletedAt === null)!;
      for (const user of [memberId, outsiderId]) {
        const objectKey = upload();
        const created = await create('nope', objectKey, user);
        await assertProblemDetails(created, { status: 403 });
        // Sin permiso no se toca el archivo (podría ser de otra carga en curso).
        assert.ok(!deletedFiles.includes(objectKey));
        await assertProblemDetails(await request('DELETE', `${path}/${emoji.id}`, user), {
          status: 403,
        });
      }
      assert.equal(emoji.deletedAt, null);
      await assertProblemDetails(await request('GET', path, outsiderId), { status: 403 });
    },
  );

  await t.test('messaging only gets emojis the author can use', async () => {
    const active = rows.find((row) => row.deletedAt === null)!;
    const usable = (userId: string) =>
      request('GET', `/internal/emojis?ids=${active.id}&userId=${userId}`, null).then((r) =>
        r.json(),
      );
    assert.deepEqual((await usable(memberId)).emojis, [
      { id: active.id, serverId, name: active.name, animated: active.animated },
    ]);
    assert.deepEqual((await usable(outsiderId)).emojis, []);
    assert.equal(
      (await request('GET', '/internal/emojis?ids=bad&userId=' + memberId, null)).status,
      400,
    );
    assert.equal((await request('GET', `/internal/emojis?ids=${active.id}`, null)).status, 400);
  });

  await t.test('a suspended server rejects everything', async () => {
    suspendedAt = new Date();
    t.after(() => {
      suspendedAt = null;
    });
    await assertProblemDetails(await request('GET', path, memberId), { status: 403 });
    await assertProblemDetails(await create('later', upload()), { status: 403 });
    suspendedAt = null;
  });

  await t.test('validates body, identity, ids and methods', async () => {
    await assertProblemDetails(await create('ok_name', 'avatar/abc.png'), { status: 400 });
    await assertProblemDetails(await create('ok_name', '../emoji/x.png'), { status: 400 });
    await assertProblemDetails(
      await request('POST', path, ownerId, { name: 'a', objectKey: key(), extra: 1 }),
      { status: 400 },
    );
    await assertProblemDetails(await request('GET', path, null), { status: 401 });
    await assertProblemDetails(await request('GET', '/servers/bad/emojis', ownerId), {
      status: 400,
    });
    await assertProblemDetails(await request('DELETE', `${path}/bad`, ownerId), { status: 400 });
    await assertProblemDetails(await request('PUT', path, ownerId, {}), { status: 405 });
    await assertProblemDetails(await request('GET', '/servers/emojis', ownerId), { status: 400 });
    await assertProblemDetails(await request('GET', `/servers/${randomUUID()}/emojis`, ownerId), {
      status: 404,
    });
  });
});
