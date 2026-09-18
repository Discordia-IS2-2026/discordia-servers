import type { IncomingMessage, ServerResponse } from 'node:http';
import { MethodNotAllowedError } from '../../http/errors.js';
import { getUserId } from '../../http/identity.js';
import { readJson, sendJson } from '../../http/json.js';
import { parseCreateServer } from './dtos/create-server.dto.js';
import type { ServersService } from './servers.service.js';

export class ServersController {
  constructor(private readonly service: ServersService) {}

  async listCurrentUser(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'GET') {
      throw new MethodNotAllowedError(['GET']);
    }

    const userId = getUserId(req.headers);
    sendJson(res, 200, await this.service.listForUser(userId));
  }

  async create(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'POST') {
      throw new MethodNotAllowedError(['POST']);
    }

    const userId = getUserId(req.headers);
    const input = parseCreateServer(await readJson(req));
    sendJson(res, 201, await this.service.create(userId, input));
  }
}
