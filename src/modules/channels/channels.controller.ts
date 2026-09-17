import type { IncomingMessage, ServerResponse } from 'node:http';
import { BadRequestError, MethodNotAllowedError } from '../../http/errors.js';
import { getUserId, isUuid } from '../../http/identity.js';
import { readJson, sendJson } from '../../http/json.js';
import type { ChannelsService } from './channels.service.js';
import { parseCreateChannel } from './dtos/create-channel.dto.js';

export class ChannelsController {
  constructor(private readonly service: ChannelsService) {}

  async create(req: IncomingMessage, res: ServerResponse, serverId: string | undefined) {
    if (req.method !== 'POST') {
      throw new MethodNotAllowedError(['POST']);
    }
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    const userId = getUserId(req.headers);
    const input = parseCreateChannel(await readJson(req));
    const channel = await this.service.create(serverId, userId, input);
    sendJson(res, 201, channel);
  }
}
