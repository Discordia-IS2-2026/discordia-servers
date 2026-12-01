import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { assertProblemDetails } from './helpers/problem-details.js';

process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';
process.env.RABBITMQ_URL ??= 'amqp://localhost';
const { createApp } = await import('../src/app.js');
const { mediaUrl } = await import('./helpers/media.js');

const serverId = '11111111-1111-4111-8111-111111111111';
const ownerId = '22222222-2222-4222-8222-222222222222';
const adminId = '33333333-3333-4333-8333-333333333333';
const memberId = '44444444-4444-4444-8444-444444444444';
const strangerId = '55555555-5555-4555-8555-555555555555';
const createdAt = new Date('2026-09-15T12:00:00.000Z');
const icon = mediaUrl('server_icon/dc4b5647-6ff3-46fd-a143-8913c4c8abb3.png');
const banner = mediaUrl('server_banner/d6714ade-61b0-4433-a056-4003cac85a7f.webp');

test('PATCH /servers/{serverId} HTTP contract', async (t) => {
  let serverExists = true;
  let suspended = false;
  let clock = Date.parse('2026-10-29T15:00:00.000Z');
  const server = {
    id: serverId,
    name: 'Study',
    iconUrl: null as string | null,
    bannerUrl: null as string | null,
    ownerId,
    createdAt,
    updatedAt: createdAt,
  };
  const outboxEvents: { id: string; type: string; payload: Record<string, unknown> }[] = [];
  // Nivel 2 de boost: el banner personalizado está habilitado.
  let activeBoosts = 15;
  const permissionsByUser: Record<string, string[]> = {
    [adminId]: ['ADMINISTRATOR'],
    [memberId]: ['VIEW_CHANNEL', 'SEND_MESSAGES', 'MANAGE_ROLES', 'CREATE_INVITES'],
  };
  const tx = {
    server: {
      findUnique: async () =>
        serverExists ? { ...server, suspendedAt: suspended ? createdAt : null } : null,
      update: async ({ data }: { data: Partial<typeof server> }) => {
        clock += 1000;
        Object.assign(server, data, { updatedAt: new Date(clock) });
        return { ...server, suspendedAt: null };
      },
    },
    membership: {
      findUnique: async ({
        where,
      }: {
        where: { serverId_userId: { serverId: string; userId: string } };
      }) => {
        const permissions = permissionsByUser[where.serverId_userId.userId];
        return permissions ? { roles: [{ role: { id: 'role', permissions } }] } : null;
      },
    },
    serverBoost: { count: async () => activeBoosts },
    outboxEvent: {
      createMany: async ({ data }: { data: typeof outboxEvents }) => {
        outboxEvents.push(...data);
        return { count: data.length };
      },
    },
  };
  const db = {
    $transaction: async (work: (value: typeof tx) => unknown) => {
      const snapshot = structuredClone(server);
      const eventCount = outboxEvents.length;
      try {
        return await work(tx);
      } catch (error) {
        Object.assign(server, snapshot);
        outboxEvents.splice(eventCount);
        throw error;
      }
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
  const request = (
    body: unknown,
    user: string | null = ownerId,
    options: { method?: string; target?: string; raw?: string } = {},
  ) =>
    fetch(base + (options.target ?? `/servers/${serverId}`), {
      method: options.method ?? 'PATCH',
      headers: { 'content-type': 'application/json', ...(user ? { 'x-user-id': user } : {}) },
      body: options.raw ?? JSON.stringify(body),
    });
  const unchanged = async (work: () => Promise<void>) => {
    const before = structuredClone(server);
    const events = outboxEvents.length;
    await work();
    assert.deepEqual(server, before);
    assert.equal(outboxEvents.length, events);
  };

  await t.test('owner edits name, icon and banner and gets the updated server (CA1)', async () => {
    const response = await request({ name: ' Renamed ', iconUrl: icon, bannerUrl: banner });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      id: serverId,
      name: 'Renamed',
      iconUrl: icon,
      bannerUrl: banner,
      ownerId,
      createdAt: createdAt.toISOString(),
      updatedAt: server.updatedAt.toISOString(),
    });
    assert.equal(outboxEvents.length, 1);
    assert.equal(outboxEvents[0]!.type, 'server.updated');
    assert.deepEqual(outboxEvents[0]!.payload, {
      serverId,
      name: 'Renamed',
      iconUrl: icon,
      bannerUrl: banner,
      changedFields: ['name', 'iconUrl', 'bannerUrl'],
      updatedBy: ownerId,
      updatedAt: server.updatedAt.toISOString(),
    });
  });

  await t.test('an administrator edits, and null removes the images (CA1)', async () => {
    const response = await request({ iconUrl: null, bannerUrl: null }, adminId);
    assert.equal(response.status, 200);
    const body = (await response.json()) as { iconUrl: string | null; bannerUrl: string | null };
    assert.equal(body.iconUrl, null);
    assert.equal(body.bannerUrl, null);
    assert.equal(server.name, 'Renamed');
    assert.deepEqual(outboxEvents.at(-1)!.payload.changedFields, ['iconUrl', 'bannerUrl']);
    assert.equal(outboxEvents.at(-1)!.payload.updatedBy, adminId);
  });

  await t.test(
    'icons and banners outside the media storage are 400 without changes (D3)',
    async () => {
      await unchanged(async () => {
        for (const field of ['iconUrl', 'bannerUrl']) {
          for (const url of [
            'https://evil.example/server_icon/x.png',
            mediaUrl('../other-bucket/x.png'),
          ]) {
            await assertProblemDetails(await request({ name: 'Valid', [field]: url }), {
              status: 400,
              detail: `${field} must be a URL from the Discordia media service (${mediaUrl('...')})`,
            });
          }
        }
      });
    },
  );

  await t.test('repeating the current values is 200 without an event', async () => {
    await unchanged(async () => {
      const response = await request({ name: 'Renamed', iconUrl: null });
      assert.equal(response.status, 200);
      assert.equal(((await response.json()) as { name: string }).name, 'Renamed');
    });
  });

  await t.test('a custom banner needs boost level 2 (15 boosts)', async () => {
    activeBoosts = 14;
    try {
      await unchanged(async () => {
        const response = await request({
          bannerUrl: mediaUrl('server_banner/b3a93c26-963d-4dfd-a905-9a3e84e07031.png'),
        });
        assert.equal(response.status, 403);
        assert.equal(((await response.json()) as { code: string }).code, 'CUSTOM_BANNER_LOCKED');
      });
      // Quitar el banner o editar otros campos sigue permitido sin nivel.
      const response = await request({ name: 'Sin boosts', bannerUrl: null });
      assert.equal(response.status, 200);
    } finally {
      activeBoosts = 15;
    }
  });

  await t.test('members without ADMINISTRATOR and non-members get 403 (CA2)', async () => {
    await unchanged(async () => {
      for (const user of [memberId, strangerId]) {
        await assertProblemDetails(await request({ name: 'Hijacked' }, user), {
          status: 403,
          detail: 'only the server owner or an administrator can edit the server',
        });
      }
    });
  });

  await t.test('invalid data is 400 and nothing is saved (CA3)', async () => {
    await unchanged(async () => {
      for (const body of [
        null,
        [],
        'name',
        {},
        { name: '' },
        { name: '   ' },
        { name: 'x'.repeat(101) },
        { iconUrl: '' },
        { bannerUrl: 42 },
        { name: 'Valid', bannerUrl: '' },
        { name: 'Valid', ownerId: strangerId },
      ]) {
        await assertProblemDetails(await request(body), { status: 400 });
      }
      await assertProblemDetails(await request(undefined, ownerId, { raw: '{' }), {
        status: 400,
        detail: 'invalid JSON body',
      });
      await assertProblemDetails(
        await request({ name: 'x' }, ownerId, { target: '/servers/not-a-uuid' }),
        { status: 400, detail: 'serverId must be a UUID' },
      );
    });
  });

  await t.test('identity, size and method errors keep their usual contract', async () => {
    await unchanged(async () => {
      await assertProblemDetails(await request({ name: 'x' }, null), { status: 401 });
      await assertProblemDetails(
        await request(undefined, ownerId, {
          raw: JSON.stringify({ name: 'x'.repeat(17 * 1024) }),
        }),
        { status: 413 },
      );
      const put = await request({ name: 'x' }, ownerId, { method: 'PUT' });
      await assertProblemDetails(put, { status: 405 });
      assert.equal(put.headers.get('allow'), 'PATCH, DELETE');
    });
  });

  await t.test('suspended servers are 403 and missing servers are 404', async () => {
    await unchanged(async () => {
      suspended = true;
      await assertProblemDetails(await request({ name: 'x' }), {
        status: 403,
        detail: 'server is suspended',
      });
      suspended = false;
      serverExists = false;
      await assertProblemDetails(await request({ name: 'x' }), {
        status: 404,
        detail: 'server not found',
      });
      serverExists = true;
    });
  });
});
