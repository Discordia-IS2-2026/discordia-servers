import type { IncomingMessage, ServerResponse } from 'node:http';
import { BadRequestError, MethodNotAllowedError } from '../../http/errors.js';
import { getUserId, isUuid } from '../../http/identity.js';
import { readJson, sendJson } from '../../http/json.js';
import { parseCreateOwnershipTransfer } from './dtos/create-ownership-transfer.dto.js';
import type { OwnershipService } from './ownership.service.js';

export class OwnershipController {
  constructor(private readonly service: OwnershipService) {}

  async create(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'POST') throw new MethodNotAllowedError(['POST']);
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');

    const ownerId = getUserId(req.headers);
    const input = parseCreateOwnershipTransfer(await readJson(req));
    const result = await this.service.create(serverId, ownerId, input);
    sendJson(res, result.created ? 201 : 200, result.transfer);
  }
}
