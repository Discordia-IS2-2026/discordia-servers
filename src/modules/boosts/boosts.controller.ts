import type { IncomingMessage, ServerResponse } from 'node:http';
import { BadRequestError, MethodNotAllowedError } from '../../http/errors.js';
import { getUserId, isUuid } from '../../http/identity.js';
import { sendJson } from '../../http/json.js';
import type { BoostsService } from './boosts.service.js';

export class BoostsController {
  constructor(private readonly service: BoostsService) {}

  /** `GET` y `POST /servers/{serverId}/boosts`. */
  async collection(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'GET' && req.method !== 'POST') {
      throw new MethodNotAllowedError(['GET', 'POST']);
    }
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    const userId = getUserId(req.headers);
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method === 'GET') {
      sendJson(res, 200, await this.service.get(serverId, userId));
      return;
    }
    // Sin body: el precio lo decide billing y el actor sale de la identidad.
    req.resume();
    sendJson(res, 201, await this.service.boost(serverId, userId));
  }

  /** `DELETE /servers/{serverId}/boosts/{boostId}`. */
  async item(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
    boostId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'DELETE') throw new MethodNotAllowedError(['DELETE']);
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    if (!isUuid(boostId)) throw new BadRequestError('boostId must be a UUID');
    const userId = getUserId(req.headers);
    res.setHeader('Cache-Control', 'private, no-store');
    sendJson(res, 200, await this.service.withdraw(serverId, userId, boostId));
  }
}
