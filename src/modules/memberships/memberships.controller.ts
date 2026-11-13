import type { IncomingMessage, ServerResponse } from 'node:http';
import { BadRequestError, MethodNotAllowedError } from '../../http/errors.js';
import { getOptionalUserId, getUserId, isUuid } from '../../http/identity.js';
import { sendJson } from '../../http/json.js';
import { parseListMembers } from './dtos/list-members.dto.js';
import { parseResolveMentions } from './dtos/resolve-mentions.dto.js';
import type { MembershipsService } from './memberships.service.js';

export class MembershipsController {
  constructor(private readonly service: MembershipsService) {}

  async kick(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
    membershipId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'DELETE') throw new MethodNotAllowedError(['DELETE']);
    if (!isUuid(serverId) || !isUuid(membershipId))
      throw new BadRequestError('serverId and membershipId must be UUIDs');
    await this.service.kick(serverId, getUserId(req.headers), membershipId);
    res.writeHead(204);
    res.end();
  }

  async list(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'GET') throw new MethodNotAllowedError(['GET']);

    const query = new URL(req.url ?? '/', 'http://localhost').searchParams;
    const parsed = parseListMembers(serverId, query);
    const userId = getUserId(req.headers);
    sendJson(res, 200, await this.service.list(parsed.serverId, userId, parsed.input));
  }

  async leave(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'DELETE') throw new MethodNotAllowedError(['DELETE']);
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');

    const userId = getUserId(req.headers);
    sendJson(res, 200, await this.service.leave(serverId, userId));
  }

  async resolveMentions(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'GET') throw new MethodNotAllowedError(['GET']);

    const query = new URL(req.url ?? '/', 'http://localhost').searchParams;
    const input = parseResolveMentions(serverId, query);
    const authorId = getOptionalUserId(req.headers);
    const result = await this.service.resolveMentions(input.serverId, authorId, input);
    res.setHeader('Cache-Control', 'private, no-store');
    sendJson(res, 200, result);
  }
}
