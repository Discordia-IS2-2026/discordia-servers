import type { IncomingMessage, ServerResponse } from 'node:http';
import { BadRequestError, MethodNotAllowedError } from '../../http/errors.js';
import { getUserId, isUuid } from '../../http/identity.js';
import { readJson, sendJson } from '../../http/json.js';
import { parseSetMemberTimeout } from './dtos/set-member-timeout.dto.js';
import type { MemberTimeoutsService } from './timeouts.service.js';

export class MemberTimeoutsController {
  constructor(private readonly service: MemberTimeoutsService) {}

  /** GET /servers/{serverId}/members/me/timeout: el aislamiento propio. */
  async mine(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'GET') throw new MethodNotAllowedError(['GET']);
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    const userId = getUserId(req.headers);
    res.setHeader('Cache-Control', 'private, no-store');
    sendJson(res, 200, await this.service.mine(serverId, userId));
  }

  /** PUT aísla (o reemplaza el aislamiento); DELETE lo levanta. */
  async handle(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
    membershipId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'PUT' && req.method !== 'DELETE')
      throw new MethodNotAllowedError(['PUT', 'DELETE']);
    if (!isUuid(serverId) || !isUuid(membershipId))
      throw new BadRequestError('serverId and membershipId must be UUIDs');
    const actorId = getUserId(req.headers);

    if (req.method === 'PUT') {
      const input = parseSetMemberTimeout(await readJson(req));
      sendJson(res, 200, await this.service.set(serverId, actorId, membershipId, input));
      return;
    }
    await this.service.lift(serverId, actorId, membershipId);
    res.writeHead(204);
    res.end();
  }
}
