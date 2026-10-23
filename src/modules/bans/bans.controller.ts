import type { IncomingMessage, ServerResponse } from 'node:http';
import { BadRequestError, MethodNotAllowedError } from '../../http/errors.js';
import { getUserId, isUuid } from '../../http/identity.js';
import { readJson, sendJson } from '../../http/json.js';
import type { BansService } from './bans.service.js';
import { parseCreateBan } from './dtos/create-ban.dto.js';
import { parseListBans } from './dtos/list-bans.dto.js';

export class BansController {
  constructor(private readonly service: BansService) {}

  async list(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'GET') throw new MethodNotAllowedError(['GET', 'POST']);

    const query = new URL(req.url ?? '/', 'http://localhost').searchParams;
    const parsed = parseListBans(serverId, query);
    const userId = getUserId(req.headers);
    res.setHeader('Cache-Control', 'private, no-store');
    sendJson(res, 200, await this.service.list(parsed.serverId, userId, parsed.input));
  }

  async create(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'POST') throw new MethodNotAllowedError(['GET', 'POST']);
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');

    const userId = getUserId(req.headers);
    const input = parseCreateBan(await readJson(req));
    const { ban, created } = await this.service.create(serverId, userId, input);
    sendJson(res, created ? 201 : 200, ban);
  }

  async revoke(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
    targetUserId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'DELETE') throw new MethodNotAllowedError(['DELETE']);
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    if (!isUuid(targetUserId)) throw new BadRequestError('userId must be a UUID');

    const userId = getUserId(req.headers);
    await this.service.revoke(serverId, userId, targetUserId);
    res.writeHead(204);
    res.end();
  }
}
