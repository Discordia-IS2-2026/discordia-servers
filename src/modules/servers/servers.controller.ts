import type { IncomingMessage, ServerResponse } from 'node:http';
import { BadRequestError, MethodNotAllowedError } from '../../http/errors.js';
import { getUserId, isUuid } from '../../http/identity.js';
import { parseDeleteServer } from './dtos/delete-server.dto.js';
import { readJson, sendJson } from '../../http/json.js';
import { parseCreateServer } from './dtos/create-server.dto.js';
import { parseUpdateServer } from './dtos/update-server.dto.js';
import type { ServersService } from './servers.service.js';
import { listServerTemplates } from './servers.templates.js';

export class ServersController {
  constructor(
    private readonly service: ServersService,
    private readonly mediaPublicBaseUrl: string,
  ) {}

  async delete(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'DELETE') throw new MethodNotAllowedError(['PATCH', 'DELETE']);
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    const userId = getUserId(req.headers);
    const confirmationName = parseDeleteServer(await readJson(req));
    await this.service.delete(serverId, userId, confirmationName);
    res.writeHead(204);
    res.end();
  }

  async update(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'PATCH') throw new MethodNotAllowedError(['PATCH', 'DELETE']);
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    const userId = getUserId(req.headers);
    const input = parseUpdateServer(await readJson(req), this.mediaPublicBaseUrl);
    sendJson(res, 200, await this.service.update(serverId, userId, input));
  }

  async listCurrentUser(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'GET') {
      throw new MethodNotAllowedError(['GET']);
    }

    const userId = getUserId(req.headers);
    sendJson(res, 200, await this.service.listForUser(userId));
  }

  /** Catálogo de plantillas para "Crear servidor". Es fijo: no toca la base. */
  listTemplates(req: IncomingMessage, res: ServerResponse): void {
    if (req.method !== 'GET') throw new MethodNotAllowedError(['GET']);
    getUserId(req.headers);
    sendJson(res, 200, listServerTemplates());
  }

  async listCommon(
    req: IncomingMessage,
    res: ServerResponse,
    targetUserId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'GET') throw new MethodNotAllowedError(['GET']);
    if (!isUuid(targetUserId)) throw new BadRequestError('userId must be a UUID');

    const viewerId = getUserId(req.headers);
    sendJson(res, 200, await this.service.listCommonWith(viewerId, targetUserId));
  }

  async create(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'POST') {
      throw new MethodNotAllowedError(['POST']);
    }

    const userId = getUserId(req.headers);
    const input = parseCreateServer(await readJson(req), this.mediaPublicBaseUrl);
    sendJson(res, 201, await this.service.create(userId, input));
  }
}
