import { connect } from 'amqplib';
import type { ChannelModel, ConfirmChannel, Message } from 'amqplib';
import type { DomainEvent } from './domain-event.js';
import type { OutboxPublisher } from './outbox-publisher.js';

// Retain the documented envelope while exposing payload fields at the top level
// for the existing discordia-messaging consumers (event.channelId, event.userId).
export const serializeEvent = (event: DomainEvent): Buffer =>
  Buffer.from(
    JSON.stringify({
      ...event.payload,
      eventId: event.eventId,
      type: event.type,
      occurredAt: event.occurredAt.toISOString(),
      payload: event.payload,
    }),
  );

export class RabbitMQOutboxPublisher implements OutboxPublisher {
  private connection?: ChannelModel;
  private channel?: ConfirmChannel;
  private generation = 0;

  constructor(
    private readonly url: string,
    private readonly exchange: string,
    private readonly timeoutMs = 10_000,
    private readonly connector: typeof connect = connect,
    private readonly options: {
      routingKey?: (event: DomainEvent) => string;
      mandatory?: boolean;
    } = {},
  ) {}

  async start(): Promise<void> {
    await this.getChannel();
  }

  private async getChannel(): Promise<ConfirmChannel> {
    if (this.channel) return this.channel;
    const generation = this.generation;
    const connection = await this.connector(this.url, { timeout: this.timeoutMs });
    connection.on('error', () => {
      if (this.connection === connection) this.reset();
    });
    connection.on('close', () => {
      if (this.connection === connection) this.reset();
    });
    if (generation !== this.generation) {
      void connection.close().catch(() => undefined);
      throw new Error('RabbitMQ connection attempt expired');
    }
    this.connection = connection;
    const channel = await connection.createConfirmChannel();
    channel.on('error', () => {
      if (this.connection === connection) this.reset();
    });
    channel.on('close', () => {
      if (this.connection === connection) this.reset();
    });
    await channel.assertExchange(this.exchange, 'topic', { durable: true });
    if (generation !== this.generation) throw new Error('RabbitMQ channel attempt expired');
    this.channel = channel;
    return channel;
  }

  // The relay publishes sequentially. Every message waits for its own broker confirm.
  async publish(event: DomainEvent): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.publishConfirmed(event),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error('RabbitMQ publish timed out')), this.timeoutMs);
        }),
      ]);
    } catch (error) {
      this.reset();
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  private async publishConfirmed(event: DomainEvent): Promise<void> {
    const channel = await this.getChannel();
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        channel.off('return', onReturn);
        channel.off('close', onClose);
      };
      const onReturn = (message: Message) => {
        if (message.properties.messageId !== event.eventId) return;
        cleanup();
        reject(new Error(`No RabbitMQ queue is bound for ${event.type}`));
      };
      const onClose = () => {
        cleanup();
        reject(new Error('RabbitMQ channel closed before confirmation'));
      };
      channel.on('return', onReturn);
      channel.on('close', onClose);
      try {
        channel.publish(
          this.exchange,
          this.options.routingKey?.(event) ?? event.type,
          serializeEvent(event),
          {
            persistent: true,
            mandatory: this.options.mandatory ?? true,
            contentType: 'application/json',
            messageId: event.eventId,
            type: event.type,
          },
          (error) => {
            cleanup();
            if (error) reject(error);
            else resolve();
          },
        );
      } catch (error) {
        cleanup();
        reject(error);
      }
    });
  }

  private reset(): void {
    const connection = this.connection;
    this.connection = undefined;
    this.channel = undefined;
    this.generation++;
    if (connection) void connection.close().catch(() => undefined);
  }

  close(): void {
    this.reset();
  }
}
