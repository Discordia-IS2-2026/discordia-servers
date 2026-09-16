import type { IncomingMessage, ServerResponse } from 'node:http';
import { HttpError } from '../../http/errors.js';
import { getUserId, isUuid } from '../../http/identity.js';
import { readJson, sendJson } from '../../http/json.js';
import { loggerFor } from '../../logging/logger.js';
import type { ChannelsService } from './channels.service.js';
import { parseCreateChannel } from './dtos/create-channel.dto.js';

const logger = loggerFor('channels');

export class ChannelsController {
  constructor(private readonly service: ChannelsService) {}

  async create(req: IncomingMessage, res: ServerResponse, serverId: string | undefined) {
    if (req.method !== 'POST') {
      res.setHeader('allow', 'POST');
      sendJson(res, 405, { error: 'method not allowed' });
      return;
    }
    try {
      if (!isUuid(serverId)) throw new HttpError(400, 'serverId must be a UUID');
      const userId = getUserId(req.headers);
      const input = parseCreateChannel(await readJson(req));
      const channel = await this.service.create(serverId, userId, input);
      sendJson(res, 201, channel);
    } catch (error) {
      if (error instanceof HttpError) {
        sendJson(res, error.status, { error: error.message });
      } else if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'P2003'
      ) {
        sendJson(res, 409, { error: 'server or category changed; retry the request' });
      } else {
        logger.error({ error }, 'channel creation failed');
        sendJson(res, 500, { error: 'internal server error' });
      }
    }
  }
}
