import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Client } from '@stomp/stompjs';
import type { IStompSocket } from '@stomp/stompjs';
import WebSocket from 'ws';
import jwt from 'jsonwebtoken';
import { Client as PgClient } from 'pg';
import { config } from '../../src/config/index.js';

interface Grant {
  login: string;
  passcode: string;
  queue: string;
  destination: string;
  host: string;
}
interface Fixture {
  id: string;
  name: string;
  access: string;
}
interface Notification {
  serverId: string;
  type: string;
}
const apiUrl = process.env.REALTIME_TEST_API_URL ?? 'http://127.0.0.1:3000';
const brokerUrl = process.env.REALTIME_TEST_BROKER_URL ?? 'ws://127.0.0.1:15674/ws';
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(condition: () => unknown, label: string) {
  const deadline = Date.now() + 12_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timeout: ${label}`);
    await delay(50);
  }
}
async function api<T>(route: string, access: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(`${apiUrl}${route}`, {
    method,
    headers: { authorization: `Bearer ${access}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const result: unknown = response.status === 204 ? null : await response.json();
  assert.ok(response.ok, `${method} ${route}: ${response.status}`);
  return result as T;
}

test(
  'direct RabbitMQ fanout isolates servers and enforces JWT, topics, queues and revoked memberships',
  { timeout: 60_000 },
  async (t) => {
    assert.ok(config.jwtSecret, 'JWT_SECRET must match the running gateway/Servers stack');
    const ownerA = randomUUID(),
      ownerB = randomUUID(),
      memberA = randomUUID();
    const sign = (userId: string) =>
      jwt.sign({ sub: userId, type: 'access', rol: 'user' }, config.jwtSecret, { expiresIn: '1h' });
    const tokens = { a: sign(ownerA), b: sign(ownerB), member: sign(memberA) };
    const database = new PgClient({ connectionString: config.database.url });
    const fixtures: Fixture[] = [],
      clients: Client[] = [];
    await database.connect();
    t.after(async () => {
      await Promise.all(clients.map((client) => client.deactivate({ force: true })));
      try {
        for (const server of fixtures) {
          await api(`/servers/${server.id}`, server.access, 'DELETE', {
            confirmationName: server.name,
          });
          await database.query('DELETE FROM "OutboxEvent" WHERE payload->>\'serverId\' = $1', [
            server.id,
          ]);
        }
      } finally {
        await database.end();
      }
    });
    for (const [label, access] of [
      ['A', tokens.a],
      ['B', tokens.b],
    ]) {
      const server = await api<{ id: string; name: string }>('/servers', access, 'POST', {
        name: `Rabbit E2E ${label} ${randomUUID().slice(0, 8)}`,
      });
      fixtures.push({ ...server, access });
    }
    const [a, b] = fixtures;
    await database.query('INSERT INTO "Membership" (id,"serverId","userId") VALUES ($1,$2,$3)', [
      randomUUID(),
      a!.id,
      memberA,
    ]);
    const c1 = await api<{ id: string }>(`/servers/${a!.id}/channels`, tokens.a, 'POST', {
      name: 'first',
      type: 'TEXT',
    });
    const c2 = await api<{ id: string }>(`/servers/${a!.id}/channels`, tokens.a, 'POST', {
      name: 'second',
      type: 'TEXT',
    });

    function connect(grant: Grant, override: { destination?: string; queue?: string } = {}) {
      const messages: Notification[] = [];
      let stopped = false;
      const client = new Client({
        webSocketFactory: () => new WebSocket(brokerUrl) as unknown as IStompSocket,
        connectHeaders: { login: grant.login, passcode: grant.passcode, host: grant.host },
        reconnectDelay: 0,
        connectionTimeout: 10_000,
        heartbeatIncoming: 0,
        heartbeatOutgoing: 0,
      });
      clients.push(client);
      const state = {
        client,
        messages,
        get stopped() {
          return stopped;
        },
      };
      return new Promise<typeof state>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('broker connect timeout')), 12_000);
        client.onStompError = () => {
          clearTimeout(timer);
          reject(new Error('STOMP access denied'));
        };
        client.onWebSocketClose = () => {
          stopped = true;
        };
        client.onConnect = () => {
          client.watchForReceipt('ready', () => {
            clearTimeout(timer);
            resolve(state);
          });
          client.subscribe(
            override.destination ?? grant.destination,
            (message) => messages.push(JSON.parse(message.body) as Notification),
            {
              id: 'order',
              receipt: 'ready',
              ack: 'auto',
              'x-queue-name': override.queue ?? grant.queue,
              durable: 'false',
              exclusive: 'true',
              'auto-delete': 'true',
            },
          );
        };
        client.activate();
      });
    }
    const grants = await Promise.all([
      api<Grant>(`/servers/${a!.id}/realtime`, tokens.a),
      api<Grant>(`/servers/${a!.id}/realtime`, tokens.a),
      api<Grant>(`/servers/${a!.id}/realtime`, tokens.member),
      api<Grant>(`/servers/${b!.id}/realtime`, tokens.b),
    ]);
    const [a1, a2, member, other] = await Promise.all(grants.map((grant) => connect(grant)));
    await t.test('one real reorder reaches all viewers of A and none of B', async () => {
      await api(`/servers/${a!.id}/channels/${c2.id}`, tokens.a, 'PATCH', { position: 0 });
      await until(
        () => a1!.messages.length && a2!.messages.length && member!.messages.length,
        'fanout',
      );
      await delay(200);
      assert.equal(other!.messages.length, 0);
      assert.ok(a1!.messages.every((event) => event.serverId === a!.id));
    });
    await t.test(
      'broker denies another server, wildcards, another queue and publishing',
      async () => {
        for (const override of [
          { destination: `/exchange/discordia.realtime/server.${b!.id}.order.updated` },
          { destination: '/exchange/discordia.realtime/server.#' },
          { queue: grants[2]!.queue },
        ]) {
          const grant = await api<Grant>(`/servers/${a!.id}/realtime`, tokens.a);
          await assert.rejects(connect(grant, override), /access denied/);
        }
        const grant = await api<Grant>(`/servers/${a!.id}/realtime`, tokens.a);
        const probe = await connect(grant);
        probe.client.publish({ destination: grant.destination, body: '{}' });
        await until(() => probe.stopped, 'broker closes the unauthorized publisher');
        assert.ok(a1!.messages.every((event) => event.serverId === a!.id));
      },
    );
    await t.test('leaving revokes an existing subscription and blocks a new one', async () => {
      const count = member!.messages.length;
      await api(`/servers/${a!.id}/members/me`, tokens.member, 'DELETE');
      await api(`/servers/${a!.id}/channels/${c1.id}`, tokens.a, 'PATCH', { position: 0 });
      await until(() => member!.stopped, 'revoked connection');
      assert.equal(member!.messages.length, count);
      const response = await fetch(`${apiUrl}/servers/${a!.id}/realtime`, {
        headers: { authorization: `Bearer ${tokens.member}` },
      });
      assert.equal(response.status, 403);
      assert.equal(other!.messages.length, 0);
    });
  },
);
