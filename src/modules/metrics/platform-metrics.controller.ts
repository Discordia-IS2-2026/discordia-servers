import type { IncomingMessage, ServerResponse } from 'node:http';
import { BadRequestError, MethodNotAllowedError } from '../../http/errors.js';
import { sendJson } from '../../http/json.js';
import type { StaffAuthenticator } from '../../http/staff-auth.js';
import { parseServerActivityPeriod } from './period.js';
import type { PlatformMetricsService } from './platform-metrics.service.js';

export class PlatformMetricsController {
  constructor(
    private readonly service: PlatformMetricsService,
    private readonly authenticate: StaffAuthenticator,
  ) {}

  async get(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'GET') throw new MethodNotAllowedError(['GET']);
    await this.authenticate(req.headers);
    const query = new URL(req.url ?? '/', 'http://localhost').searchParams;
    if ([...query.keys()].some((key) => key !== 'period') || query.getAll('period').length !== 1) {
      throw new BadRequestError('exactly one period is required');
    }
    const period = parseServerActivityPeriod(query.get('period'));
    res.setHeader('Cache-Control', 'private, no-store');
    sendJson(res, 200, await this.service.get(period));
  }
}
