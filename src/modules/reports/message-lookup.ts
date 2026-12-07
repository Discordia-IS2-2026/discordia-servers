import { HttpError } from '../../http/errors.js';
import { isUuid } from '../../http/identity.js';

/**
 * Adjunto de un mensaje reportado, como lo devuelve messaging (ver "Adjuntos" y
 * "GIFs" en su contrato). Solo se guardan los campos conocidos.
 */
// type (no interface) para que Prisma lo acepte como valor JSON.
export type ReportedAttachment = {
  url: string;
  name: string;
  contentType: string;
  sizeBytes: number;
  kind?: 'gif';
  stillUrl?: string;
  gifUrl?: string;
  width?: number;
  height?: number;
};

/** Lo que servers necesita de un mensaje reportado; vive en discordia-messaging. */
export interface ReportedMessage {
  messageId: string;
  channelId: string;
  authorId: string;
  content: string;
  attachments: ReportedAttachment[];
}

const MAX_ATTACHMENTS = 10;
const isHttpUrl = (value: unknown): value is string =>
  typeof value === 'string' && /^https?:\/\//i.test(value) && value.length <= 2048;
const isDimension = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value > 0;

/**
 * Adjuntos válidos de la respuesta de messaging. Uno mal formado se descarta (no
 * bloquea el reporte); sin el campo (messaging viejo) queda [].
 */
export const parseReportedAttachments = (value: unknown): ReportedAttachment[] => {
  if (!Array.isArray(value)) return [];
  const attachments: ReportedAttachment[] = [];
  for (const item of value.slice(0, MAX_ATTACHMENTS)) {
    if (typeof item !== 'object' || item === null) continue;
    const data = item as Record<string, unknown>;
    if (
      !isHttpUrl(data.url) ||
      typeof data.name !== 'string' ||
      typeof data.contentType !== 'string' ||
      typeof data.sizeBytes !== 'number'
    ) {
      continue;
    }
    attachments.push({
      url: data.url,
      name: data.name.slice(0, 255),
      contentType: data.contentType.slice(0, 255),
      sizeBytes: data.sizeBytes,
      ...(data.kind === 'gif' ? { kind: 'gif' as const } : {}),
      ...(isHttpUrl(data.stillUrl) ? { stillUrl: data.stillUrl } : {}),
      ...(isHttpUrl(data.gifUrl) ? { gifUrl: data.gifUrl } : {}),
      ...(isDimension(data.width) ? { width: data.width } : {}),
      ...(isDimension(data.height) ? { height: data.height } : {}),
    });
  }
  return attachments;
};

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
      attachments: parseReportedAttachments(data.attachments),
    };
  }
}
