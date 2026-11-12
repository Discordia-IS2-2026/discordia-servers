import type { IncomingMessage, ServerResponse } from 'node:http';
import { BadRequestError, MethodNotAllowedError } from '../../http/errors.js';
import { getUserId, isUuid } from '../../http/identity.js';
import { sendJson } from '../../http/json.js';
import { parseServerActivityPeriod } from './period.js';
import type { MemberGrowthService } from './member-growth.service.js';

export class MemberGrowthController {
  constructor(private readonly service: MemberGrowthService) {}

  async get(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'GET') throw new MethodNotAllowedError(['GET']);
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    const query = new URL(req.url ?? '/', 'http://localhost').searchParams;
    if ([...query.keys()].some((key) => key !== 'period') || query.getAll('period').length !== 1) {
      throw new BadRequestError('exactly one period is required');
    }
    const period = parseServerActivityPeriod(query.get('period'));
    res.setHeader('Cache-Control', 'private, no-store');
    sendJson(res, 200, await this.service.get(serverId, getUserId(req.headers), period));
  }
}
