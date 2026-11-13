import type { IncomingMessage, ServerResponse } from 'node:http';
import { BadRequestError, MethodNotAllowedError } from '../../http/errors.js';
import { getUserId, isUuid } from '../../http/identity.js';
import { readJson, sendJson } from '../../http/json.js';
import { parseCreateReport } from './dtos/create-report.dto.js';
import { parseListReports } from './dtos/list-reports.dto.js';
import { parseResolveReport } from './dtos/resolve-report.dto.js';
import type { ReportsService } from './reports.service.js';

export class ReportsController {
  constructor(private readonly service: ReportsService) {}

  async collection(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
  ): Promise<void> {
    if (req.method === 'GET') {
      const query = new URL(req.url ?? '/', 'http://localhost').searchParams;
      const parsed = parseListReports(serverId, query);
      const userId = getUserId(req.headers);
      res.setHeader('Cache-Control', 'private, no-store');
      sendJson(res, 200, await this.service.list(parsed.serverId, userId, parsed.input));
      return;
    }
    if (req.method !== 'POST') throw new MethodNotAllowedError(['GET', 'POST']);
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');

    const userId = getUserId(req.headers);
    const input = parseCreateReport(await readJson(req));
    sendJson(res, 201, await this.service.create(serverId, userId, input));
  }

  async resolve(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
    reportId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'PATCH') throw new MethodNotAllowedError(['PATCH']);
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    if (!isUuid(reportId)) throw new BadRequestError('reportId must be a UUID');

    const userId = getUserId(req.headers);
    const input = parseResolveReport(await readJson(req));
    sendJson(res, 200, await this.service.resolve(serverId, reportId, userId, input));
  }
}
