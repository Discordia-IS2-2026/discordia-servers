import assert from 'node:assert/strict';
import test from 'node:test';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import type { DomainEvent } from '../../src/modules/outbox/domain-event.js';

process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';
process.env.RABBITMQ_URL ??= 'amqp://localhost';
const { OutboxRelay } = await import('../../src/modules/outbox/outbox-relay.js');

const fixture = (publish: (event: DomainEvent) => Promise<void>, empty = false) => {
  const row = {
    id: 'event-1',
    type: 'channel.deleted',
    payload: { channelId: 'channel-1' },
    occurredAt: new Date('2026-09-23T00:00:00Z'),
    attempts: 0,
  };
  const updates: Array<{ where: { id: string }; data: Record<string, unknown> }> = [];
  let queries = 0;
  const tx = {
    $queryRaw: async (query: TemplateStringsArray) => {
      queries++;
      assert.match(query.join(''), /FOR UPDATE SKIP LOCKED/);
      assert.match(query.join(''), /"publishedAt" IS NULL/);
      assert.match(query.join(''), /"nextRetryAt" <= CURRENT_TIMESTAMP/);
      return empty ? [] : [row];
    },
    outboxEvent: {
      update: async (update: (typeof updates)[number]) => {
        updates.push(update);
      },
    },
  };
  const db = {
    $transaction: async (work: (transaction: typeof tx) => Promise<unknown>) => work(tx),
  } as unknown as PrismaClient;
  return { relay: new OutboxRelay(db, { publish }, 5), row, updates, queries: () => queries };
};

test('outbox marks published only after the broker confirms, preserving event identity', async () => {
  let confirm!: () => void;
  const confirmed = new Promise<void>((resolve) => {
    confirm = resolve;
  });
  let sent: DomainEvent | undefined;
  const { relay, row, updates } = fixture(async (event) => {
    sent = event;
    await confirmed;
  });
  const pending = relay.publishNext();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(updates.length, 0);
  assert.deepEqual(sent, {
    eventId: row.id,
    type: row.type,
    payload: row.payload,
    occurredAt: row.occurredAt,
  });
  confirm();
  assert.equal(await pending, true);
  assert.ok(updates[0]?.data.publishedAt instanceof Date);
  assert.equal(updates[0]?.data.nextRetryAt, null);
});

test('failed delivery stays pending with capped exponential retry and the same eventId', async () => {
  const received: string[] = [];
  const { relay, updates, row } = fixture(async (event) => {
    received.push(event.eventId);
    throw new Error('broker unavailable');
  });
  for (const attempts of [0, 2, 30]) {
    row.attempts = attempts;
    const before = Date.now();
    assert.equal(await relay.publishNext(), true);
    const update = updates.at(-1)!.data;
    assert.equal(update.publishedAt, undefined);
    assert.deepEqual(update.attempts, { increment: 1 });
    const delay = Math.min(300_000, 1000 * 2 ** Math.min(attempts, 9));
    assert.ok((update.nextRetryAt as Date).getTime() >= before + delay);
    assert.ok((update.nextRetryAt as Date).getTime() <= Date.now() + delay);
  }
  assert.deepEqual(received, [row.id, row.id, row.id]);
});

test('empty outbox does not publish; stopping prevents further polling', async () => {
  const { relay, queries } = fixture(async () => {
    assert.fail('nothing to publish');
  }, true);
  assert.equal(await relay.publishNext(), false);
  relay.start();
  relay.start();
  await new Promise((resolve) => setTimeout(resolve, 20));
  await relay.stop();
  const count = queries();
  assert.ok(count > 1);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(queries(), count);
});

test('shutdown waits for the in-flight publication', async () => {
  let confirm!: () => void;
  let started!: () => void;
  const ready = new Promise<void>((resolve) => {
    started = resolve;
  });
  const pending = new Promise<void>((resolve) => {
    confirm = resolve;
  });
  const { relay, updates } = fixture(async () => {
    started();
    await pending;
  });
  relay.start();
  await ready;
  let stopped = false;
  const stopping = relay.stop().then(() => {
    stopped = true;
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(stopped, false);
  confirm();
  await stopping;
  assert.equal(updates.length, 1);
});
