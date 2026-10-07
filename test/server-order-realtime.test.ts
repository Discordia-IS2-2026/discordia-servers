import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import jwt from 'jsonwebtoken';
import { io as connect } from 'socket.io-client';
import type { Socket } from 'socket.io-client';
import type { Channel, ConsumeMessage } from 'amqplib';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import {
  createServerOrderSocket,
  ORDER_EVENT,
  SERVER_SOCKET_PATH,
} from '../src/realtime/server-order.js';

process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';
process.env.RABBITMQ_URL ??= 'amqp://localhost';
const { handleOrderEvent } = await import('../src/realtime/order-consumer.js');
const serverId = '11111111-1111-4111-8111-111111111111';
const ownerId = '22222222-2222-4222-8222-222222222222';
const memberId = '33333333-3333-4333-8333-333333333333';
const outsiderId = '44444444-4444-4444-8444-444444444444';
const secret = 'test-secret';
const signed = (userId: string, type = 'access') => jwt.sign({ sub: userId, type }, secret);

test('servers owns authenticated order subscriptions and RabbitMQ fanout', async (t) => {
  const http = createServer();
  const db = {
    server: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        where.id === serverId ? { id: serverId, ownerId } : null,
    },
    membership: {
      findUnique: async ({ where }: { where: { serverId_userId: { userId: string } } }) =>
        where.serverId_userId.userId === memberId ? { userId: memberId } : null,
    },
  } as unknown as PrismaClient;
  const io = createServerOrderSocket(http, db, secret);
  await new Promise<void>((resolve) => http.listen(0, resolve));
  const url = `http://localhost:${(http.address() as AddressInfo).port}`;
  const clients: Socket[] = [];
  const client = (token: string, target = serverId) => {
    const socket = connect(url, {
      path: SERVER_SOCKET_PATH,
      transports: ['websocket'],
      auth: { token, userId: outsiderId },
      query: { serverId: target },
      forceNew: true,
      reconnection: false,
    });
    clients.push(socket);
    return socket;
  };
  const connected = (socket: Socket) =>
    new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('connect_error', reject);
    });
  t.after(async () => {
    clients.forEach((socket) => socket.disconnect());
    await new Promise<void>((resolve) => io.close(() => resolve()));
  });

  const owner = client(signed(ownerId));
  const member = client(signed(memberId));
  await Promise.all([connected(owner), connected(member)]);
  await t.test('requires access JWT and membership; ignores supplied userId', async () => {
    await assert.rejects(connected(client(signed(outsiderId))), /subscription denied/);
    await assert.rejects(connected(client(signed(ownerId, 'refresh'))), /subscription denied/);
    await assert.rejects(connected(client('invalid')), /subscription denied/);
    await assert.rejects(connected(client(signed(ownerId), 'invalid')), /subscription denied/);
  });
  const acknowledged: ConsumeMessage[] = [];
  const rejected: unknown[][] = [];
  const ch = {
    ack: (message: ConsumeMessage) => acknowledged.push(message),
    nack: (...args: unknown[]) => rejected.push(args),
  } as unknown as Channel;
  const message = (key: string, event: unknown) =>
    ({
      fields: { routingKey: key },
      content: Buffer.from(JSON.stringify(event)),
    }) as ConsumeMessage;
  await t.test(
    'RabbitMQ notifications reach server subscribers and repeated events remain safe',
    async () => {
      for (let i = 0; i < 2; i++) {
        const notification = new Promise((resolve) => member.once(ORDER_EVENT, resolve));
        handleOrderEvent(io, ch, message(ORDER_EVENT, { eventId: 'same-event', serverId }));
        assert.deepEqual(await notification, { serverId });
      }
      assert.equal(acknowledged.length, 2);
      handleOrderEvent(io, ch, message(ORDER_EVENT, null));
      assert.equal(rejected.length, 1);
    },
  );
  await t.test('revocation disconnects only the affected member of that server', async () => {
    const disconnected = new Promise((resolve) => member.once('disconnect', resolve));
    handleOrderEvent(
      io,
      ch,
      message('membership.revoked', { eventId: 'revoked', serverId, userId: memberId }),
    );
    assert.equal(await disconnected, 'io server disconnect');
    assert.equal(owner.connected, true);
  });
});
