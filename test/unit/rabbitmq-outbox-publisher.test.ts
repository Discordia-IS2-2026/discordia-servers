import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import type { connect, Options } from 'amqplib';
import { RabbitMQOutboxPublisher } from '../../src/modules/outbox/rabbitmq-outbox-publisher.js';
import type { DomainEvent } from '../../src/modules/outbox/domain-event.js';

const event: DomainEvent = {
  eventId: 'event-1',
  type: 'channel.deleted',
  occurredAt: new Date('2026-09-23T00:00:00Z'),
  payload: { serverId: 'server-1', channelId: 'channel-1', deletedBy: 'owner-1' },
};
type Publish = (
  exchange: string,
  key: string,
  body: Buffer,
  options: Options.Publish,
  callback: (error: Error | null) => void,
) => boolean;

const fixture = (publish: Publish, timeoutMs = 1000) => {
  const channel = Object.assign(new EventEmitter(), {
    assertExchange: async (name: string, type: string, options: unknown) => {
      assert.equal(name, 'discordia.servers');
      assert.equal(type, 'topic');
      assert.deepEqual(options, { durable: true });
    },
    publish,
  });
  let connections = 0;
  const connector = (async () => {
    connections++;
    return Object.assign(new EventEmitter(), {
      createConfirmChannel: async () => channel,
      close: async () => {
        channel.emit('close');
      },
    });
  }) as unknown as typeof connect;
  return {
    channel,
    connections: () => connections,
    publisher: new RabbitMQOutboxPublisher(
      'amqp://test',
      'discordia.servers',
      timeoutMs,
      connector,
    ),
  };
};

test('publishes durable mandatory events compatible with Messaging and waits for confirm', async () => {
  let confirm!: (error: Error | null) => void;
  const { publisher } = fixture((exchange, key, body, options, callback) => {
    assert.equal(exchange, 'discordia.servers');
    assert.equal(key, 'channel.deleted');
    assert.equal(options.persistent, true);
    assert.equal(options.mandatory, true);
    assert.equal(options.messageId, event.eventId);
    const wire = JSON.parse(body.toString());
    assert.deepEqual(wire, {
      ...event.payload,
      eventId: event.eventId,
      type: event.type,
      occurredAt: event.occurredAt.toISOString(),
      payload: event.payload,
    });
    confirm = callback;
    return false; // Backpressure is not a delivery failure; the confirmation decides.
  });
  let published = false;
  const pending = publisher.publish(event).then(() => {
    published = true;
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(published, false);
  confirm(null);
  await pending;
  publisher.close();
});

test('unroutable messages are retried even if the broker confirms them', async () => {
  const { publisher, channel } = fixture((_exchange, _key, _body, options, callback) => {
    channel.emit('return', { properties: { messageId: options.messageId } });
    callback(null);
    return true;
  });
  await assert.rejects(publisher.publish(event), /No RabbitMQ queue/);
  assert.equal(channel.listenerCount('return'), 0);
  publisher.close();
});

test('broker nack resets the connection and the next attempt reconnects', async () => {
  let fail = true;
  const { publisher, connections } = fixture((_exchange, _key, _body, _options, callback) => {
    callback(fail ? new Error('nack') : null);
    return true;
  });
  await assert.rejects(publisher.publish(event), /nack/);
  fail = false;
  await publisher.publish(event);
  assert.equal(connections(), 2);
  publisher.close();
});

test('missing confirms time out and close the connection', async () => {
  const { publisher, channel } = fixture(() => true, 10);
  await assert.rejects(publisher.publish(event), /timed out/);
  assert.equal(channel.listenerCount('return'), 0);
  publisher.close();
});

test('connection closing before confirm rejects publication', async () => {
  const { publisher, channel } = fixture(() => {
    queueMicrotask(() => channel.emit('close'));
    return true;
  });
  await assert.rejects(publisher.publish(event), /closed before confirmation/);
  publisher.close();
});
