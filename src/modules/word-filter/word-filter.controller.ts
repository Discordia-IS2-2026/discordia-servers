import type { IncomingMessage, ServerResponse } from 'node:http';
import { BadRequestError, MethodNotAllowedError } from '../../http/errors.js';
import { getUserId, isUuid } from '../../http/identity.js';
import { readJson, sendJson } from '../../http/json.js';
import { parseUpdateWordFilter } from './dtos/update-word-filter.dto.js';
import type { WordFilterService } from './word-filter.service.js';

export class WordFilterController {
  constructor(private readonly service: WordFilterService) {}

  /** `GET` y `PUT /servers/{serverId}/word-filter`. */
  async handle(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'GET' && req.method !== 'PUT') {
      throw new MethodNotAllowedError(['GET', 'PUT']);
    }
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    const userId = getUserId(req.headers);
    res.setHeader('Cache-Control', 'private, no-store');
    const result =
      req.method === 'GET'
        ? await this.service.get(serverId, userId)
        : await this.service.update(serverId, userId, parseUpdateWordFilter(await readJson(req)));
    sendJson(res, 200, result);
  }
}
