import { connect } from 'amqplib';
import type { Channel, ChannelModel, ConsumeMessage } from 'amqplib';
import type { Server } from 'socket.io';
import { loggerFor } from '../logging/logger.js';
import { ORDER_EVENT, serverRoom } from './server-order.js';

const logger = loggerFor('server-order-consumer');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function handleOrderEvent(io: Server, channel: Channel, message: ConsumeMessage): void {
  try {
    const event: unknown = JSON.parse(message.content.toString('utf8'));
    if (
      !event ||
      typeof event !== 'object' ||
      !('serverId' in event) ||
      typeof event.serverId !== 'string' ||
      !UUID.test(event.serverId) ||
      !('eventId' in event) ||
      typeof event.eventId !== 'string' ||
      !event.eventId
    ) {
      channel.nack(message, false, false);
      return;
    }
    if (message.fields.routingKey === 'membership.revoked') {
      if (!('userId' in event) || typeof event.userId !== 'string') {
        channel.nack(message, false, false);
        return;
      }
      for (const socket of io.sockets.sockets.values()) {
        if (socket.data.serverId === event.serverId && socket.data.userId === event.userId)
          socket.disconnect(true);
      }
    } else if (message.fields.routingKey === 'server.deleted') {
      io.in(serverRoom(event.serverId)).disconnectSockets(true);
    } else {
      io.to(serverRoom(event.serverId)).emit(ORDER_EVENT, { serverId: event.serverId });
    }
    channel.ack(message);
  } catch (error) {
    if (error instanceof SyntaxError) channel.nack(message, false, false);
    else {
      logger.error({ err: error }, 'order fanout failed');
      channel.nack(message, false, true);
    }
  }
}

/** Each instance needs its own queue: a shared queue would notify only one instance. */
export class ServerOrderConsumer {
  private connection?: ChannelModel;
  private retry?: ReturnType<typeof setTimeout>;
  private stopped = false;
  constructor(
    private readonly io: Server,
    private readonly url: string,
    private readonly exchange: string,
  ) {}

  async start(): Promise<void> {
    if (this.stopped) return;
    const connection = await connect(this.url);
    this.connection = connection;
    connection.on('error', (error) =>
      logger.error({ err: error }, 'order consumer connection error'),
    );
    connection.on('close', () => {
      if (this.connection !== connection) return;
      this.connection = undefined;
      this.scheduleReconnect();
    });
    try {
      const channel = await connection.createChannel();
      channel.on('error', (error) => logger.error({ err: error }, 'order consumer channel error'));
      channel.on('close', () => {
        if (this.connection === connection && !this.stopped)
          void connection.close().catch(() => undefined);
      });
      await channel.assertExchange(this.exchange, 'topic', { durable: true });
      const { queue } = await channel.assertQueue('', { exclusive: true, autoDelete: true });
      for (const key of [ORDER_EVENT, 'membership.revoked', 'server.deleted', 'channel.deleted']) {
        await channel.bindQueue(queue, this.exchange, key);
      }
      await channel.prefetch(20);
      await channel.consume(
        queue,
        (message) => {
          if (message) handleOrderEvent(this.io, channel, message);
        },
        { noAck: false },
      );
      // Recover state for connected clients after a RabbitMQ interruption.
      const servers = new Set(
        [...this.io.sockets.sockets.values()].map((socket) => socket.data.serverId as string),
      );
      for (const serverId of servers)
        this.io.to(serverRoom(serverId)).emit(ORDER_EVENT, { serverId });
      logger.info({ queue }, 'server order consumer ready');
    } catch (error) {
      this.connection = undefined;
      await connection.close().catch(() => undefined);
      throw error;
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.retry) return;
    this.retry = setTimeout(() => {
      this.retry = undefined;
      void this.start().catch((error: unknown) => {
        logger.error({ err: error }, 'order consumer reconnect failed');
        this.scheduleReconnect();
      });
    }, 2000);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.retry);
    await this.connection?.close();
  }
}
