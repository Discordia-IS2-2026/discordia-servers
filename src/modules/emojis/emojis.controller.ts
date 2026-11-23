import type { IncomingMessage, ServerResponse } from 'node:http';
import { BadRequestError, MethodNotAllowedError } from '../../http/errors.js';
import { getUserId, isUuid } from '../../http/identity.js';
import { readJson, sendJson } from '../../http/json.js';
import { parseCreateEmoji, parseEmojiIds } from './dtos/create-emoji.dto.js';
import type { EmojisService } from './emojis.service.js';

const searchParams = (req: IncomingMessage): URLSearchParams =>
  new URL(req.url ?? '/', 'http://localhost').searchParams;

export class EmojisController {
  constructor(private readonly service: EmojisService) {}

  /** `GET` y `POST /servers/{serverId}/emojis`. */
  async collection(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'GET' && req.method !== 'POST') {
      throw new MethodNotAllowedError(['GET', 'POST']);
    }
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    const userId = getUserId(req.headers);
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method === 'GET') {
      sendJson(res, 200, await this.service.list(serverId, userId));
      return;
    }
    const input = parseCreateEmoji(await readJson(req));
    sendJson(res, 201, await this.service.create(serverId, userId, input));
  }

  /** `DELETE /servers/{serverId}/emojis/{emojiId}`. */
  async item(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
    emojiId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'DELETE') throw new MethodNotAllowedError(['DELETE']);
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    if (!isUuid(emojiId)) throw new BadRequestError('emojiId must be a UUID');
    const userId = getUserId(req.headers);
    await this.service.remove(serverId, userId, emojiId.toLowerCase());
    res.writeHead(204);
    res.end();
  }

  /** `GET /servers/emojis?ids=`: resolver emojis para dibujarlos (cualquier usuario). */
  async resolve(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'GET') throw new MethodNotAllowedError(['GET']);
    getUserId(req.headers);
    const ids = parseEmojiIds(searchParams(req).get('ids'), isUuid);
    // Nombre, imagen y servidor no cambian nunca; solo `available` puede pasar a false.
    res.setHeader('Cache-Control', 'private, max-age=60');
    sendJson(res, 200, { emojis: await this.service.resolve(ids) });
  }

  /** `GET /internal/emojis?ids=&userId=`: messaging valida mensajes y reacciones. */
  async usable(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'GET') throw new MethodNotAllowedError(['GET']);
    const params = searchParams(req);
    const userId = params.get('userId');
    if (!isUuid(userId)) throw new BadRequestError('userId must be a UUID');
    const ids = parseEmojiIds(params.get('ids'), isUuid);
    sendJson(res, 200, { emojis: await this.service.usable(ids, userId.toLowerCase()) });
  }
}
