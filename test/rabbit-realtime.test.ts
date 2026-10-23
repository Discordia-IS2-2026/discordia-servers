import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import {
  issueSubscription,
  orderRoutingKey,
  parseSubscriptionLogin,
  subscriptionLogin,
} from '../src/realtime/protocol.js';
import { authorizeSubscription } from '../src/realtime/authorization.js';
import { ServerEventsPublisher } from '../src/realtime/publisher.js';
import { RabbitSubscriptions } from '../src/realtime/subscriptions.js';

const serverId = randomUUID();
const otherServerId = randomUUID();
const ownerId = randomUUID();
const memberId = randomUUID();
const outsiderId = randomUUID();
const secret = 'test-secret';
function fixture() {
  const members = new Set([memberId]);
  const db = {
    server: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        where.id === serverId ? { id: serverId, ownerId } : null,
    },
    membership: {
      findUnique: async ({
        where,
      }: {
        where: { serverId_userId: { serverId: string; userId: string } };
      }) =>
        where.serverId_userId.serverId === serverId && members.has(where.serverId_userId.userId)
          ? {}
          : null,
      findMany: async () => [...members].map((userId) => ({ userId })),
    },
  } as unknown as PrismaClient;
  return { db, members };
}
const signed = (userId: string, type = 'access', expiresIn = 3600) =>
  jwt.sign({ sub: userId, type }, secret, { expiresIn });

test('subscription grants require access JWT and membership and create independent queues', async () => {
  const { db } = fixture();
  const first = await issueSubscription(db, secret, serverId, signed(ownerId));
  const second = await issueSubscription(db, secret, serverId, signed(ownerId));
  const member = await issueSubscription(db, secret, serverId, signed(memberId));
  assert.notEqual(first.queue, second.queue);
  assert.notEqual(first.queue, member.queue);
  assert.equal(first.destination, `/exchange/discordia.realtime/${orderRoutingKey(serverId)}`);
  await assert.rejects(
    issueSubscription(db, secret, serverId, signed(outsiderId)),
    /membership denied/,
  );
  await assert.rejects(
    issueSubscription(db, secret, serverId, signed(ownerId, 'refresh')),
    /access token/,
  );
  await assert.rejects(issueSubscription(db, secret, serverId, 'invalid'), /access token/);
  await assert.rejects(
    issueSubscription(db, secret, otherServerId, signed(ownerId)),
    /membership denied/,
  );
  await assert.rejects(
    issueSubscription(db, secret, serverId, signed(ownerId), async () => true),
    /revoked/,
  );
});

test('broker permissions restrict the topic and queue and deny publishing, wildcards and forged identities', async () => {
  const { db, members } = fixture();
  const token = signed(memberId);
  const grant = await issueSubscription(db, secret, serverId, token);
  const params = (extra: Record<string, string> = {}) =>
    new URLSearchParams({ username: grant.login, vhost: '/', ...extra });
  assert.equal(await authorizeSubscription(db, secret, 'user', params({ password: token })), true);
  assert.equal(
    await authorizeSubscription(db, secret, 'user', params({ password: signed(outsiderId) })),
    false,
  );
  assert.equal(await authorizeSubscription(db, secret, 'vhost', params()), true);
  assert.equal(
    await authorizeSubscription(
      db,
      secret,
      'resource',
      params({ resource: 'queue', name: grant.queue, permission: 'read' }),
    ),
    true,
  );
  assert.equal(
    await authorizeSubscription(
      db,
      secret,
      'resource',
      params({ resource: 'queue', name: 'someone-elses-queue', permission: 'read' }),
    ),
    false,
  );
  assert.equal(
    await authorizeSubscription(
      db,
      secret,
      'resource',
      params({ resource: 'exchange', name: 'discordia.realtime', permission: 'write' }),
    ),
    false,
  );
  const topic = { resource: 'topic', name: 'discordia.realtime', permission: 'read' };
  assert.equal(
    await authorizeSubscription(
      db,
      secret,
      'topic',
      params({ ...topic, routing_key: orderRoutingKey(serverId) }),
    ),
    true,
  );
  assert.equal(
    await authorizeSubscription(
      db,
      secret,
      'topic',
      params({ ...topic, routing_key: orderRoutingKey(otherServerId) }),
    ),
    false,
  );
  assert.equal(
    await authorizeSubscription(db, secret, 'topic', params({ ...topic, routing_key: 'server.#' })),
    false,
  );
  members.clear();
  assert.equal(await authorizeSubscription(db, secret, 'user', params({ password: token })), false);
  assert.equal(
    await authorizeSubscription(
      db,
      secret,
      'topic',
      params({ ...topic, routing_key: orderRoutingKey(serverId) }),
    ),
    false,
  );
  assert.equal(parseSubscriptionLogin('guest'), undefined);
});

test('order events go directly to clients and deletion integration remains compatible with Messaging', async () => {
  const integrations: string[] = [];
  const clients: unknown[] = [];
  const checked: string[] = [];
  const publisher = new ServerEventsPublisher(
    {
      publish: async (event) => {
        integrations.push(event.type);
      },
    },
    {
      publish: async (event) => {
        clients.push(event.payload);
      },
    },
    async (id) => {
      checked.push(id);
    },
  );
  for (const type of ['server.order.updated', 'channel.deleted'])
    await publisher.publish({
      eventId: randomUUID(),
      occurredAt: new Date(),
      type,
      payload: { serverId, channelId: randomUUID() },
    });
  assert.deepEqual(integrations, ['channel.deleted']);
  assert.deepEqual(clients, [{ serverId }, { serverId }]);
  assert.deepEqual(checked, [serverId, serverId]);
});

test('integration failures do not prevent frontend invalidation and revocation', async () => {
  const delivered: string[] = [];
  const publisher = new ServerEventsPublisher(
    {
      publish: async () => {
        throw new Error('integration unavailable');
      },
    },
    {
      publish: async () => {
        delivered.push('notification');
      },
    },
    async () => {
      delivered.push('authorization');
    },
  );
  await assert.rejects(
    publisher.publish({
      eventId: randomUUID(),
      type: 'membership.revoked',
      occurredAt: new Date(),
      payload: { serverId },
    }),
    /integration unavailable/,
  );
  assert.deepEqual(delivered, ['authorization', 'notification']);
});

test('before delivery, invalid sessions are removed without touching other servers or authorized viewers', async () => {
  const { db, members } = fixture();
  const owner = await issueSubscription(db, secret, serverId, signed(ownerId));
  const member = await issueSubscription(db, secret, serverId, signed(memberId));
  const expired = subscriptionLogin({
    ...parseSubscriptionLogin(owner.login)!,
    expiresAt: Math.floor(Date.now() / 1000) - 1,
    issuedAt: Math.floor(Date.now() / 1000) - 60,
  });
  const other = owner.login.replace(serverId, otherServerId);
  members.clear();
  const removed: string[] = [];
  const request = (async (_url: string | URL | Request, options?: RequestInit) => {
    if (options?.method === 'DELETE') {
      removed.push(String(_url));
      return new Response(null, { status: 204 });
    }
    return Response.json(
      [owner.login, member.login, expired, other, 'guest'].map((destination) => ({
        destination,
        destination_type: 'queue',
        routing_key: orderRoutingKey(serverId),
      })),
    );
  }) as typeof fetch;
  await new RabbitSubscriptions(
    'http://rabbit',
    'amqp://guest:guest@rabbit',
    db,
    async () => false,
    request,
  ).beforePublish(serverId);
  assert.deepEqual(
    removed.map((url) => decodeURIComponent(url.split('/').at(-1)!)).sort(),
    [expired, member.login].sort(),
  );
});
