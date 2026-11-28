import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http';
import { BadRequestError, MethodNotAllowedError } from '../../http/errors.js';
import { isUuid } from '../../http/identity.js';
import { sendJson } from '../../http/json.js';
import type { AuditLogService } from './audit-log.service.js';
import { parseListAuditLog } from './dtos/list-audit-log.dto.js';

export class AuditLogController {
  constructor(
    private readonly service: AuditLogService,
    private readonly authenticate: (headers: IncomingHttpHeaders) => Promise<string>,
  ) {}

  async list(req: IncomingMessage, res: ServerResponse, serverId: string | undefined) {
    if (req.method !== 'GET') throw new MethodNotAllowedError(['GET']);
    const userId = await this.authenticate(req.headers);
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    const query = new URL(req.url ?? '/', 'http://localhost').searchParams;
    res.setHeader('Cache-Control', 'private, no-store');
    sendJson(res, 200, await this.service.list(serverId, userId, parseListAuditLog(query)));
  }

  async participants(req: IncomingMessage, res: ServerResponse, serverId: string | undefined) {
    if (req.method !== 'GET') throw new MethodNotAllowedError(['GET']);
    const userId = await this.authenticate(req.headers);
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    if (new URL(req.url ?? '/', 'http://localhost').searchParams.size)
      throw new BadRequestError('query contains unknown fields');
    res.setHeader('Cache-Control', 'private, no-store');
    sendJson(res, 200, await this.service.participants(serverId, userId));
  }
}
