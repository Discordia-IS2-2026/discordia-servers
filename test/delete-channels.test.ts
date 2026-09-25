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
const channelId = '33333333-3333-4333-8333-333333333333';
const otherId = '44444444-4444-4444-8444-444444444444';

test('DELETE channels requires permission and explicit confirmation', async (t) => {
  let deleted = false;
  let shifted = false;
  const events: Array<{ type: string; payload: unknown }> = [];
  const tx = {
    outboxEvent: {
      createMany: async ({ data }: { data: Array<{ type: string; payload: unknown }> }) => {
        events.push(...data);
      },
    },
    server: { findUnique: async () => ({ id: serverId, ownerId }) },
    channel: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        !deleted && where.id === channelId
          ? { id: channelId, serverId, categoryId: null, position: 1 }
          : null,
      delete: async () => {
        deleted = true;
      },
      updateMany: async (args: unknown) => {
        assert.deepEqual(args, {
          where: { serverId, categoryId: null, position: { gt: 1 } },
          data: { position: { decrement: 1 } },
        });
        shifted = true;
      },
    },
  };
  const db = {
    $transaction: async (work: (tx: unknown) => unknown) => work(tx),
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
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}/servers/${serverId}/channels/`;
  const request = (body: unknown, user: string | null = ownerId, id = channelId) =>
    fetch(base + id, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json', ...(user ? { 'x-user-id': user } : {}) },
      body: JSON.stringify(body),
    });
  await t.test('missing, false and invalid confirmation never delete', async () => {
    for (const body of [
      {},
      { confirm: false },
      { confirm: 'true' },
      null,
      [],
      { confirm: true, admin: true },
    ]) {
      await assertProblemDetails(await request(body), {
        status: 400,
        detail: 'explicit confirmation required: send { "confirm": true }',
        instance: `/servers/${serverId}/channels/${channelId}`,
      });
      assert.equal(deleted, false);
      assert.equal(shifted, false);
    }
  });
  await t.test('rejects unauthorized users and invalid resources without deleting', async () => {
    assert.equal((await request({ confirm: true }, otherId)).status, 403);
    assert.equal((await request({ confirm: true }, null)).status, 401);
    assert.equal((await request({ confirm: true }, ownerId, otherId)).status, 404);
    assert.equal((await request({ confirm: true }, ownerId, 'bad')).status, 400);
    assert.equal(deleted, false);
    assert.equal(shifted, false);
    assert.deepEqual(events, []);
  });
  await t.test('confirmed deletion returns no content and closes the position gap', async () => {
    const response = await request({ confirm: true });
    assert.equal(response.status, 204);
    assert.equal(await response.text(), '');
    assert.equal(deleted, true);
    assert.equal(shifted, true);
    assert.equal(events.length, 1);
    assert.equal(events[0]?.type, 'channel.deleted');
    assert.deepEqual(events[0]?.payload, {
      serverId,
      channelId,
      deletedBy: ownerId,
      deletedAt: (events[0]?.payload as { deletedAt: string }).deletedAt,
    });
    assert.equal((await request({ confirm: true })).status, 404);
    assert.equal(events.length, 1);
  });
});
