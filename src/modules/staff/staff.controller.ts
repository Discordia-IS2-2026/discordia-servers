import type { IncomingMessage, ServerResponse } from 'node:http';
import { BadRequestError, MethodNotAllowedError } from '../../http/errors.js';
import { isUuid } from '../../http/identity.js';
import { readJson, sendJson } from '../../http/json.js';
import type { StaffAuthenticator } from '../../http/staff-auth.js';
import type { MetricsService } from '../metrics/metrics.service.js';
import { parseServerActivityPeriod } from '../metrics/period.js';
import { parseDeleteStaffServer } from './dtos/delete-staff-server.dto.js';
import { parseListStaffServers } from './dtos/list-staff-servers.dto.js';
import { parseSuspendServer } from './dtos/suspend-server.dto.js';
import type { StaffService } from './staff.service.js';

// En todos los handlers el rol se valida antes que la query o el body, para no revelar nada a quien no es staff.
export class StaffController {
  constructor(
    private readonly service: StaffService,
    private readonly authenticate: StaffAuthenticator,
    private readonly metrics: MetricsService,
  ) {}

  async serverDossier(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'GET') throw new MethodNotAllowedError(['GET']);
    await this.authenticate(req.headers);
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    res.setHeader('Cache-Control', 'private, no-store');
    sendJson(res, 200, await this.service.serverDossier(serverId));
  }

  async serverActivity(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'GET') throw new MethodNotAllowedError(['GET']);
    await this.authenticate(req.headers);
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    const query = new URL(req.url ?? '/', 'http://localhost').searchParams;
    if ([...query.keys()].some((key) => key !== 'period') || query.getAll('period').length !== 1) {
      throw new BadRequestError('exactly one period is required');
    }
    const period = parseServerActivityPeriod(query.get('period'));
    res.setHeader('Cache-Control', 'private, no-store');
    sendJson(res, 200, await this.metrics.getForStaff(serverId, period));
  }

  async userDossier(
    req: IncomingMessage,
    res: ServerResponse,
    userId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'GET') throw new MethodNotAllowedError(['GET']);
    await this.authenticate(req.headers);
    if (!isUuid(userId)) throw new BadRequestError('userId must be a UUID');
    res.setHeader('Cache-Control', 'private, no-store');
    sendJson(res, 200, await this.service.userDossier(userId));
  }

  async listServers(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'GET') throw new MethodNotAllowedError(['GET']);
    await this.authenticate(req.headers);

    const query = new URL(req.url ?? '/', 'http://localhost').searchParams;
    const input = parseListStaffServers(query);
    res.setHeader('Cache-Control', 'private, no-store');
    sendJson(res, 200, await this.service.listServers(input));
  }

  async suspend(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'POST') throw new MethodNotAllowedError(['POST']);
    const staffId = await this.authenticate(req.headers);
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    const input = parseSuspendServer(await readJson(req));
    sendJson(res, 200, await this.service.suspend(serverId, staffId, input));
  }

  async reactivate(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'POST') throw new MethodNotAllowedError(['POST']);
    const staffId = await this.authenticate(req.headers);
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    sendJson(res, 200, await this.service.reactivate(serverId, staffId));
  }

  async deleteServer(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'DELETE') throw new MethodNotAllowedError(['DELETE']);
    const staffId = await this.authenticate(req.headers);
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    const input = parseDeleteStaffServer(await readJson(req));
    await this.service.deleteServer(serverId, staffId, input);
    res.writeHead(204);
    res.end();
  }

  async listSuspensions(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'GET') throw new MethodNotAllowedError(['GET']);
    await this.authenticate(req.headers);
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    res.setHeader('Cache-Control', 'private, no-store');
    sendJson(res, 200, await this.service.listSuspensions(serverId));
  }
}
