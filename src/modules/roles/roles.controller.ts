import type { IncomingMessage, ServerResponse } from 'node:http';
import { BadRequestError, MethodNotAllowedError } from '../../http/errors.js';
import { getUserId, isUuid } from '../../http/identity.js';
import { readJson, sendJson } from '../../http/json.js';
import { parseCreateRole } from './dtos/create-role.dto.js';
import type { RolesService } from './roles.service.js';

export class RolesController {
  constructor(private readonly service: RolesService) {}

  async create(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'POST') throw new MethodNotAllowedError(['POST']);
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    const userId = getUserId(req.headers);
    const input = parseCreateRole(await readJson(req));
    sendJson(res, 201, await this.service.create(serverId, userId, input));
  }
}
