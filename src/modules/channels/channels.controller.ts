import type { IncomingMessage, ServerResponse } from 'node:http';
import { BadRequestError, MethodNotAllowedError } from '../../http/errors.js';
import { getUserId, isUuid } from '../../http/identity.js';
import { readJson, sendJson } from '../../http/json.js';
import type { ChannelsService } from './channels.service.js';
import { parseCreateChannel } from './dtos/create-channel.dto.js';
import { parseUpdateChannel } from './dtos/update-channel.dto.js';

export class ChannelsController {
  constructor(private readonly service: ChannelsService) {}

  async delete(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
    channelId: string | undefined,
  ) {
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    if (!isUuid(channelId)) throw new BadRequestError('channelId must be a UUID');
    const userId = getUserId(req.headers);
    const body: unknown = await readJson(req);
    if (
      typeof body !== 'object' ||
      body === null ||
      Array.isArray(body) ||
      Object.keys(body).length !== 1 ||
      !('confirm' in body) ||
      body.confirm !== true
    ) {
      throw new BadRequestError('explicit confirmation required: send { "confirm": true }');
    }
    await this.service.delete(serverId, channelId, userId);
    res.writeHead(204);
    res.end();
  }

  async update(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
    channelId: string | undefined,
  ) {
    if (req.method !== 'PATCH') {
      throw new MethodNotAllowedError(['PATCH', 'DELETE']);
    }
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    if (!isUuid(channelId)) throw new BadRequestError('channelId must be a UUID');
    const userId = getUserId(req.headers);
    const input = parseUpdateChannel(await readJson(req));
    const channel = await this.service.update(serverId, channelId, userId, input);
    sendJson(res, 200, channel);
  }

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
