import type { IncomingMessage, ServerResponse } from 'node:http';
import { BadRequestError, MethodNotAllowedError } from '../../http/errors.js';
import { getUserId, isUuid } from '../../http/identity.js';
import { sendJson } from '../../http/json.js';
import type { MembershipsService } from './memberships.service.js';

export class MembershipsController {
  constructor(private readonly service: MembershipsService) {}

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
}
