import { HttpError } from '../../http/errors.js';
import { isUuid } from '../../http/identity.js';

/** Lo que servers necesita de un mensaje reportado; vive en discordia-messaging. */
export interface ReportedMessage {
  messageId: string;
  channelId: string;
  authorId: string;
  content: string;
}

export interface MessageLookup {
  /** null si no existe o ya fue borrado. */
  find(messageId: string): Promise<ReportedMessage | null>;
}

const messagingUnavailable = () => new HttpError(503, 'messaging is unavailable');

/** GET /internal/messages/{messageId} en discordia-messaging. */
export class HttpMessageLookup implements MessageLookup {
  constructor(
    private readonly baseUrl: string,
    private readonly internalToken: string | undefined = process.env.INTERNAL_SERVICE_TOKEN,
    private readonly request: typeof fetch = fetch,
  ) {}

  async find(messageId: string): Promise<ReportedMessage | null> {
    let response: Response;
    try {
      response = await this.request(
        `${this.baseUrl}/internal/messages/${encodeURIComponent(messageId)}`,
        {
          headers: this.internalToken ? { 'x-internal-token': this.internalToken } : {},
          signal: AbortSignal.timeout(5000),
        },
      );
    } catch {
      throw messagingUnavailable();
    }
    if (response.status === 404) return null;
    if (!response.ok) throw messagingUnavailable();

    const body: unknown = await response.json().catch(() => null);
    if (typeof body !== 'object' || body === null) throw messagingUnavailable();
    const data = body as Record<string, unknown>;
    if (
      data.messageId !== messageId ||
      !isUuid(data.channelId) ||
      !isUuid(data.authorId) ||
      typeof data.content !== 'string'
    ) {
      throw messagingUnavailable();
    }
    return {
      messageId,
      channelId: data.channelId,
      authorId: data.authorId,
      content: data.content,
    };
  }
}
